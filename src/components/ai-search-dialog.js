// AI search UI (AISearchDialog): the request dialog (idle → running → result | error), the
// floating card that tracks a minimized search, and the "applied" strip above the results that
// shows the conditions an AI search put into the filters. The search itself is
// aiSearchService.search (src/ai/ai-search-service.js); its stage events feed the step list.
// Model settings live in AISettingsDialog (ai-settings-dialog.js), opened from the provider pill.
// Reads at call time: aiSearchService, aiProviderRegistry, AIShared, AISearchLib, AISettingsDialog,
// FilterBuilderModal, filterManager, api, App.backend/App.prefs, LayerManager, i18n, htmlEsc and
// the bare `currentUser` (app.js). Loads after ai-settings-dialog.js; wired from init.js
// (toolbar button, Ctrl/Cmd+Shift+F) and command-palette.js.
(function (global) {
  'use strict';

  const fmt = (s, p) => String(s).replace(/\{(\w+)\}/g, (m, k) => (p && p[k] != null ? p[k] : m));
  const L = (k, fallback, p) => (global.i18n ? global.i18n.t(k, fallback, p) : fmt(fallback, p));
  const esc = s => htmlEsc(String(s == null ? '' : s));
  const S = () => global.AIShared;
  const Lib = () => global.AISearchLib;
  const LEVELS = ['auto', 'fast', 'balanced', 'thorough'];
  // Shortcut hints use the app-wide style ("Ctrl+Shift+F", localized key names; ⌘ on Mac).
  const keys = k => (global.i18n && global.i18n.kbd ? global.i18n.kbd(k) : k.join('+'));

  // ---- state -----------------------------------------------------------------------------------
  let overlay = null;
  const el = {};
  let isOpen = false;
  let view = 'idle';
  let provider = null;
  let providerAvail = 'unsupported';
  let level = 'auto';
  let run = null;          // AIShared run of the search in flight
  let job = null;          // the search in flight / last finished: { query, refine, steps, state, details, ... }
  let result = null;       // shown in the result view: { query, ir, warnings, dismissed, level, count }
  let pending = null;      // a result that finished while the dialog was minimized
  let lastRequest = null;  // { query, refine } for "Try again"
  let hints = null;        // project data for chips and descriptions, loaded per open
  let tickTimer = null;
  let countToken = 0;

  // ---- project data ------------------------------------------------------------------------------

  function filterFields() {
    try { return (global.api && global.api.getFilterFields) ? global.api.getFilterFields() : []; } catch (e) { return []; }
  }

  function categoryOf(state) {
    const app = global.App;
    return app && app.backend && app.backend.getStateCategory ? app.backend.getStateCategory(state) : null;
  }

  function today() {
    if (global.aiSearchService) return global.aiSearchService.today();
    return Lib().localToday(new Date());
  }

  function lastSegment(path) {
    const parts = String(path || '').split('\\');
    return parts[parts.length - 1];
  }

  // Fields, current sprint and tags for the "Try" chips and the plain-words descriptions.
  async function loadHints() {
    const fields = filterFields();
    const byId = {};
    for (const f of fields) byId[f.id] = f;
    const h = { byId, iterations: [], current: -1, tags: [], today: today() };
    const api = global.api;
    try {
      if (api && api.iterations) {
        h.iterations = await api.iterations();
        const ann = Lib().annotateIterations(h.iterations, h.today);
        h.current = ann.findIndex(s => / \(current\)$/.test(s));
      }
    } catch (e) { console.warn('AI search: sprints unavailable for hints', e); }
    try {
      if (api && api.tags) h.tags = await api.tags();
    } catch (e) { console.warn('AI search: tags unavailable for hints', e); }
    return h;
  }

  function sprintName(offset) {
    if (!hints || hints.current < 0) return '';
    const it = hints.iterations[hints.current + (offset || 0)];
    return it ? lastSegment(it.path) : '';
  }

  function me() {
    try { return (typeof currentUser !== 'undefined' && currentUser) || ''; } catch (e) { return ''; }
  }

  // ---- describing conditions in plain words ------------------------------------------------------

  const MACRO_WORDS = () => ({
    '@open': L('ai.search.val.open', 'open'),
    '@done': L('ai.search.val.done', 'done'),
    '@inprogress': L('ai.search.val.inprogress', 'in progress'),
    '@proposed': L('ai.search.val.proposed', 'not started'),
    '@removed': L('ai.search.val.removed', 'removed'),
  });

  function fmtDate(iso) {
    const lang = (global.i18n && global.i18n.getLang && global.i18n.getLang()) || undefined;
    try {
      return new Intl.DateTimeFormat(lang === 'pseudo' ? undefined : lang, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));
    } catch (e) { return iso; }
  }

  function rangeText(r) {
    if (r.from && r.to) return r.from === r.to ? fmtDate(r.from) : `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
    if (r.from) return L('ai.search.val.since', 'since {date}', { date: fmtDate(r.from) });
    if (r.to) return L('ai.search.val.until', 'until {date}', { date: fmtDate(r.to) });
    return '';
  }

  function valueWord(field, v) {
    if (v === '' || v == null) return L('ai.search.val.empty', '(empty)');
    if (v === '@me') return L('ai.search.val.me', 'me');
    if (field && field.id === 'iteration') {
      const m = String(v).match(/^@currentiteration\s*(?:([-+])\s*(\d+))?$/i);
      if (m) return !m[1] ? L('ai.search.val.current', 'current') : m[1] === '-' ? L('ai.search.val.prevSprint', 'previous') : L('ai.search.val.nextSprint', 'next');
      return lastSegment(v);
    }
    if (field && field.id === 'area') return lastSegment(v);
    if (field && Lib().isDateField(field)) {
      const r = Lib().resolveDateRange(String(v), hints ? hints.today : today());
      if (r) return rangeText(r);
    }
    return String(v);
  }

  // → { field, value, extra } for one FilterIR condition.
  function describe(cond) {
    const field = hints && hints.byId[cond.field];
    const label = field ? field.displayName : cond.field;
    const op = String(cond.op || '=').toUpperCase();
    const vals = Array.isArray(cond.value) ? cond.value : [cond.value];
    const negative = op === '<>' || op === 'NOT IN' || op === 'NOT CONTAINS' || op === 'NOT UNDER';
    let value, extra = '';

    const macro = cond.field === 'state' && field ? Lib().macroForStates(vals, field.allowedValues, categoryOf) : null;
    if (macro) {
      value = MACRO_WORDS()[macro];
      extra = vals.join(', ');
    } else if (cond.field === 'iteration' && vals.length === 1 && /^@currentiteration/i.test(String(vals[0]))) {
      value = valueWord(field, vals[0]);
      const m = String(vals[0]).match(/([-+])\s*(\d+)/);
      extra = sprintName(m ? (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10) : 0);
    } else {
      value = vals.map(v => valueWord(field, v)).join(', ');
    }

    if (op === 'CONTAINS') value = L('ai.search.val.contains', 'contains {value}', { value });
    else if (op === 'NOT CONTAINS') value = L('ai.search.val.notContains', 'doesn’t contain {value}', { value });
    else if (op === 'UNDER') value = L('ai.search.val.under', 'under {value}', { value });
    else if (negative) value = L('ai.search.val.not', 'not {value}', { value });
    else if (['>', '<', '>=', '<='].includes(op)) value = `${op} ${value}`;
    return { field: label, value, extra };
  }

  // FilterIR → [[cond]] cards (OR of ANDs).
  function cardsOf(ir) {
    const root = ir && ir.where;
    if (!root || !Array.isArray(root.rules)) return [];
    if (root.rules.every(r => r && r.kind === 'condition')) return root.rules.length ? [root.rules] : [];
    return root.rules.filter(c => c && Array.isArray(c.rules) && c.rules.length).map(c => c.rules.filter(r => r && r.kind === 'condition'));
  }

  function hasConditions(ir) {
    return cardsOf(ir).some(c => c.length);
  }

  function withoutCondition(ir, ci, ri) {
    const next = JSON.parse(JSON.stringify(ir));
    const cards = next.where.rules.filter(c => c && Array.isArray(c.rules) && c.rules.length);
    if (cards[ci]) cards[ci].rules.splice(ri, 1);
    next.where.rules = next.where.rules.filter(c => !(c && Array.isArray(c.rules)) || c.rules.length);
    return next;
  }

  function condsHtml(ir, removable, compact) {
    const cards = cardsOf(ir);
    const parts = [];
    cards.forEach((card, ci) => {
      if (ci > 0) parts.push(`<span class="ais-and ais-or">${esc(L('ai.search.or', 'or'))}</span>`);
      card.forEach((cond, ri) => {
        const d = describe(cond);
        if (ri > 0 && !compact) parts.push(`<span class="ais-and">${esc(L('ai.search.and', 'and'))}</span>`);
        const rm = removable
          ? `<button type="button" class="ais-rm" data-rm="${ci}:${ri}" aria-label="${esc(L('ai.search.removeCond', 'Remove condition: {field} {value}', { field: d.field, value: d.value }))}"><ui-icon name="x"></ui-icon></button>`
          : '';
        const extra = d.extra && !compact ? `<span class="f">(${esc(d.extra)})</span>` : '';
        const value = compact && d.extra && cond.field === 'iteration' ? d.extra : d.value;
        parts.push(`<span class="ais-cond"><span class="f">${esc(d.field)}</span>${compact ? esc(value) : `<b>${esc(value)}</b>`}${extra}${rm}</span>`);
      });
    });
    return parts.join('');
  }

  // ---- live count ----------------------------------------------------------------------------------

  // WIQL id query only (api.count); providers without it fall back to the list search.
  async function countIR(ir) {
    const api = global.api;
    if (!api || !hasConditions(ir)) return null;
    if (typeof api.count === 'function') return api.count({ filters: ir });
    const items = await api.search({ filters: ir });
    return { n: items.length, capped: !!items.truncated };
  }

  function itemsText(c) {
    if (!c) return '';
    const n = c.capped ? `${c.n}+` : String(c.n);
    return c.n === 1 && !c.capped ? L('ai.search.oneItem', '1 item') : L('ai.search.items', '{n} items', { n });
  }

  // ---- DOM -------------------------------------------------------------------------------------------

  function kbd(text) {
    return `<span class="ais-kbd">${esc(text)}</span>`;
  }

  function initDOM() {
    if (overlay) return;
    level = localStorage.getItem('aiSearchReasoningLevel') || 'auto';
    if (!LEVELS.includes(level)) level = 'auto';

    overlay = document.createElement('div');
    overlay.id = 'ai-search-modal';
    overlay.className = 'ais-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="ais-box" id="ais-box" role="dialog" aria-modal="true" aria-labelledby="ais-title">
        <div class="ais-head">
          <ui-icon name="sparkles" class="ais-spark"></ui-icon>
          <h2 id="ais-title" data-i18n="ai.title">AI search</h2>
          <span class="ai-beta-badge-text" data-i18n="ai.beta">BETA</span>
          ${kbd(keys(['mod', 'shift', 'F']))}
          <button type="button" class="ais-x" data-act="close" data-i18n-aria-label="common.close" aria-label="Close"><ui-icon name="x"></ui-icon></button>
        </div>

        <div class="ais-view" id="ais-idle">
          <p class="ais-sub" data-i18n="ai.search.subtitle">Describe what you’re looking for. AI turns it into filters you can check before applying.</p>
          <label for="ais-input" class="ais-first" data-i18n="ai.search.request">Request</label>
          <textarea id="ais-input" rows="3" maxlength="800" data-i18n-placeholder="ai.search.placeholder" placeholder="e.g. my open issues in the current sprint"></textarea>
          <div id="ais-try-wrap" hidden>
            <span class="ais-lbl" data-i18n="ai.search.try">Try</span>
            <div class="ais-chips" id="ais-try"></div>
          </div>
          <span class="ais-lbl" id="ais-mode-lbl" data-i18n="ai.search.mode">Search mode</span>
          <div class="ais-row">
            <div class="seg ais-seg" role="radiogroup" aria-labelledby="ais-mode-lbl">
              ${LEVELS.map(l => `<button type="button" role="radio" data-level="${l}" data-i18n="ai.reasoning.${l}">${l}</button>`).join('')}
            </div>
            <span class="ais-hint" id="ais-mode-hint"></span>
          </div>
          <div class="ais-note" id="ais-note" hidden></div>
          <div class="ais-row ais-opts">
            <button type="button" class="ais-pill" id="ais-pill" data-act="settings"></button>
            <label class="ais-check"><input type="checkbox" id="ais-review"> <span data-i18n="ai.search.review">Review before applying</span></label>
          </div>
          <div class="ais-foot">
            <span class="ais-grow"></span>
            <button type="button" class="btn" data-act="close" data-i18n="common.cancel">Cancel</button>
            <button type="button" class="btn save" id="ais-submit" data-act="submit"><span data-i18n="ai.search">Search</span> ${kbd(keys(['mod', 'enter']))}</button>
          </div>
        </div>

        <div class="ais-view" id="ais-running" hidden></div>
        <div class="ais-view" id="ais-result" hidden></div>
        <div class="ais-view" id="ais-error" hidden></div>
        <div class="ais-sr" id="ais-live" aria-live="assertive"></div>
      </div>`;
    document.body.appendChild(overlay);

    for (const [k, id] of Object.entries({
      box: 'ais-box', idle: 'ais-idle', running: 'ais-running', result: 'ais-result', error: 'ais-error',
      input: 'ais-input', tryWrap: 'ais-try-wrap', tryChips: 'ais-try', hint: 'ais-mode-hint', note: 'ais-note',
      pill: 'ais-pill', review: 'ais-review', submit: 'ais-submit', live: 'ais-live',
    })) el[k] = document.getElementById(id);
    el.seg = overlay.querySelector('.ais-seg');

    el.review.checked = reviewPref();
    el.review.addEventListener('change', () => {
      if (global.App && global.App.prefs) global.App.prefs.set('aiSearchReview', el.review.checked ? '1' : '0');
    });
    el.input.addEventListener('input', updateSubmit);
    el.input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
        e.preventDefault();
        if (!el.submit.disabled) submit();
      }
    });
    el.tryChips.addEventListener('click', e => {
      const chip = e.target.closest('[data-q]');
      if (!chip) return;
      el.input.value = chip.dataset.q;
      updateSubmit();
      el.input.focus();
    });
    el.seg.addEventListener('click', e => {
      const b = e.target.closest('[data-level]');
      if (b) setLevel(b.dataset.level);
    });
    el.seg.addEventListener('keydown', e => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      setLevel(LEVELS[(LEVELS.indexOf(level) + d + LEVELS.length) % LEVELS.length]);
      el.seg.querySelector(`[data-level="${level}"]`).focus();
    });

    overlay.addEventListener('click', onClick);
    // Escape: minimizes a running search (it keeps going), closes otherwise. Only when this
    // dialog is the top layer, so the cloud-consent prompt keeps its own Escape.
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !isOpen || e.defaultPrevented) return;
      const stack = global.LayerManager ? global.LayerManager.stack : [];
      if (stack.length && stack[stack.length - 1].element !== overlay) return;
      e.preventDefault();
      close();
    });

    if (global.i18n) {
      global.i18n.applyDOM(overlay);
      global.i18n.onChange(() => {
        global.i18n.applyDOM(overlay);
        renderIdleDynamic();
        if (view !== 'idle') render(view);
        renderCard();
        Strip.render();
      });
    }
    if (global.AISettingsDialog && global.AISettingsDialog.onSaved) {
      global.AISettingsDialog.onSaved(() => { if (isOpen) refreshProvider(); });
    }
  }

  function reviewPref() {
    const v = global.App && global.App.prefs ? global.App.prefs.get('aiSearchReview') : null;
    return v !== '0';
  }

  function onClick(e) {
    if (e.target === overlay) { close(); return; }
    const rm = e.target.closest('[data-rm]');
    if (rm && result) {
      const [ci, ri] = rm.dataset.rm.split(':').map(Number);
      result.ir = withoutCondition(result.ir, ci, ri);
      renderResult();
      recount();
      const next = el.result.querySelector('[data-rm]') || el.result.querySelector('.ais-refine input');
      if (next) next.focus();
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') close();
    else if (act === 'submit') submit();
    else if (act === 'settings') openSettings();
    else if (act === 'stop') stopSearch();
    else if (act === 'minimize') close();
    else if (act === 'edit' || act === 'rephrase') backToIdle(job ? job.query : '');
    else if (act === 'retry') retry();
    else if (act === 'thorough') { setLevel('thorough'); retry(); }
    else if (act === 'fast') { setLevel('fast'); retry(); }
    else if (act === 'apply') applyResult(result);
    else if (act === 'builder') openBuilder(result);
    else if (act === 'refine') refine();
    else if (act === 'fix') fixWarning(Number(b.dataset.w));
    else if (act === 'dismiss') dismissWarning(Number(b.dataset.w));
  }

  function openSettings() {
    if (global.AISettingsDialog) global.AISettingsDialog.open();
  }

  function setLevel(l) {
    level = LEVELS.includes(l) ? l : 'auto';
    localStorage.setItem('aiSearchReasoningLevel', level);
    renderLevel();
  }

  function renderLevel() {
    if (!el.seg) return;
    el.seg.querySelectorAll('[data-level]').forEach(b => {
      const on = b.dataset.level === level;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.title = L(`ai.reasoning.${b.dataset.level}Title`, '');
    });
    el.hint.textContent = provider ? providerNote(level, provider) : '';
  }

  function providerNote(lvl, p) {
    const where = S().isOnDevice(p) ? 'device' : 'cloud';
    const notes = {
      device: {
        auto: L('ai.reasoning.note.device.auto', 'On-device: picks Fast, Balanced or Thorough from how complex the query is.'),
        fast: L('ai.reasoning.note.device.fast', 'On-device: one pass over a short field list. Quickest, may miss details.'),
        balanced: L('ai.reasoning.note.device.balanced', 'On-device: picks the relevant fields, resolves names, tags and dates, then builds the filter.'),
        thorough: L('ai.reasoning.note.device.thorough', 'On-device: adds a pass that restates the query before building the filter. Slowest.'),
      },
      cloud: {
        auto: L('ai.reasoning.note.cloud.auto', 'Cloud: picks Fast, Balanced or Thorough from how complex the query is.'),
        fast: L('ai.reasoning.note.cloud.fast', 'Cloud: 1 request with a compact project summary. Cheapest.'),
        balanced: L('ai.reasoning.note.cloud.balanced', 'Cloud: 1 request with all project fields, values and examples.'),
        thorough: L('ai.reasoning.note.cloud.thorough', 'Cloud: 2 requests, the second checks the filter against project values; reasoning models think longer. Costs the most.'),
      },
    };
    return notes[where][lvl] || '';
  }

  function modelName(p) {
    if (!p) return '';
    if (S().isOnDevice(p)) return 'Gemini Nano';
    return (p.config && p.config.modelName) || p.displayName || p.id;
  }

  function renderPill() {
    const state = !provider ? 'err' : providerAvail === 'available' ? 'ok' : providerAvail === 'unsupported' ? 'err' : 'warn';
    const text = !provider
      ? L('ai.search.noModel', 'No AI model')
      : L('ai.search.pill', '{model} · {where}', {
        model: modelName(provider),
        where: S().isOnDevice(provider) ? L('ai.search.where.device', 'on device') : L('ai.search.where.cloud', 'cloud'),
      });
    el.pill.innerHTML = `<span class="ais-dot ${state}"></span><span>${esc(text)}</span><ui-icon name="chevron-down"></ui-icon>`;
    el.pill.setAttribute('aria-label', L('ai.search.pillLabel', 'AI model: {model}. Open AI settings', { model: text }));
  }

  function renderNote() {
    let html = '';
    let kind = 'info';
    const settingsBtn = `<button type="button" class="btn ais-sm" data-act="settings">${esc(L('ai.search.err.aiSettings', 'AI settings'))}</button>`;
    if (!provider || providerAvail === 'unsupported') {
      kind = 'err';
      html = `<span>${esc(L('ai.search.setupNeeded', 'No AI model is ready. Choose one in AI settings to search.'))}</span>${settingsBtn}`;
    } else if (providerAvail === 'downloadable' && S().isOnDevice(provider)) {
      html = `<span>${esc(L('ai.info.nanoReady', 'Built-in Gemini Nano model is ready to download. Searching will download the model first (~22MB download, ~250MB unpacked).'))}</span>`;
    } else if (providerAvail === 'downloadable') {
      kind = 'err';
      html = `<span>${esc(L('ai.search.needsKey', 'This cloud connection has no API key yet. Add it in AI settings.'))}</span>${settingsBtn}`;
    } else if (providerAvail === 'downloading') {
      html = `<span>${esc(L('ai.search.downloadingNote', 'The on-device model is downloading. A search waits for it to finish.'))}</span>`;
    }
    el.note.hidden = !html;
    el.note.className = 'ais-note ' + kind;
    el.note.innerHTML = html;
  }

  function usable() {
    if (!provider || providerAvail === 'unsupported') return false;
    return !(providerAvail === 'downloadable' && !S().isOnDevice(provider));
  }

  function updateSubmit() {
    if (!el.submit) return;
    el.submit.disabled = !el.input.value.trim() || !usable() || !!run;
  }

  function renderIdleDynamic() {
    renderLevel();
    renderPill();
    renderNote();
    renderTry();
    updateSubmit();
  }

  async function refreshProvider() {
    const reg = global.aiProviderRegistry;
    try {
      provider = reg ? await reg.getActive() : null;
      providerAvail = provider ? await provider.getAvailability() : 'unsupported';
    } catch (e) {
      provider = null;
      providerAvail = 'unsupported';
    }
    renderIdleDynamic();
  }

  // "Try" chips built from this project's real types, states, sprint and tags, so every
  // example is something the search can actually match.
  function examples() {
    if (!hints) return [];
    const types = (hints.byId.type && hints.byId.type.allowedValues) || [];
    const states = (hints.byId.state && hints.byId.state.allowedValues) || [];
    const en = !global.i18n || global.i18n.getLang() === 'en';
    const plural = t => (en ? (/[^aeiou]y$/i.test(t) ? t.slice(0, -1) + 'ies' : /s$/i.test(t) ? t : t + 's').toLowerCase() : t);
    const sprint = sprintName(0);
    const doing = states.find(s => categoryOf(s) === 'inprogress');
    const todo = states.find(s => categoryOf(s) === 'proposed');
    const out = [];
    if (types[0]) {
      out.push(sprint
        ? L('ai.search.ex.openInSprint', 'open {types} in {sprint}', { types: plural(types[0]), sprint })
        : L('ai.search.ex.open', 'open {types}', { types: plural(types[0]) }));
    }
    const t2 = types.find(t => /task/i.test(t)) || types[1] || types[0];
    if (t2) {
      out.push(doing
        ? L('ai.search.ex.myInState', 'my {types} in {state}', { types: plural(t2), state: doing })
        : L('ai.search.ex.my', 'my {types}', { types: plural(t2) }));
    }
    const tag = hints.tags.find(t => /[a-z]{3}/i.test(t));
    if (tag) out.push(L('ai.search.ex.tagChanged', '{tag} items changed this week', { tag }));
    if (todo && hints.byId.assigned) out.push(L('ai.search.ex.unassigned', 'unassigned work in {state}', { state: todo }));
    return out.slice(0, 4);
  }

  function renderTry() {
    const list = examples();
    el.tryWrap.hidden = !list.length;
    el.tryChips.innerHTML = list.map(q => `<button type="button" class="ais-chip" data-q="${esc(q)}">${esc(q)}</button>`).join('');
  }

  function announce(text) {
    if (!el.live) return;
    el.live.textContent = '';
    setTimeout(() => { el.live.textContent = text; }, 30);
  }

  function render(v) {
    view = v;
    for (const k of ['idle', 'running', 'result', 'error']) el[k].hidden = k !== v;
    el.box.setAttribute('aria-busy', String(v === 'running'));
    el.box.setAttribute('role', v === 'error' ? 'alertdialog' : 'dialog');
    if (v === 'running') renderRunning();
    else if (v === 'result') renderResult();
    else if (v === 'error') renderError();
  }

  // ---- running ---------------------------------------------------------------------------------------

  const STEP_TEXT = {
    download: () => [L('ai.search.step.download', 'Downloading the on-device model'), L('ai.search.step.downloadDone', 'Downloaded the on-device model')],
    fields: () => [L('ai.search.step.fields', 'Picking the fields the request is about'), L('ai.search.step.fieldsDone', 'Picked fields: {fields}')],
    entities: () => [L('ai.search.step.entities', 'Matching names and dates'), L('ai.search.step.entitiesDone', 'Matched {list}')],
    intent: () => [L('ai.search.step.intent', 'Restating the request'), L('ai.search.step.intentDone', 'Restated the request')],
    build: () => [L('ai.search.step.build', 'Building the filter'), L('ai.search.step.buildDone', 'Built the filter')],
    verify: () => [L('ai.search.step.verify', 'Double-checking the filter'), L('ai.search.step.verifyDone', 'Double-checked the filter')],
    validate: () => [L('ai.search.step.validate', 'Checking values against the project'), L('ai.search.step.validateDone', 'Checked values against the project')],
  };

  function stepText(id) {
    const [todo, done] = STEP_TEXT[id] ? STEP_TEXT[id]() : [id, id];
    const state = job.state[id];
    if (id === 'download' && state === 'now' && job.downloadPct != null) return `${todo} (${job.downloadPct}%)…`;
    if (state === 'now') return `${todo}…`;
    if (state !== 'done') return todo;
    const d = job.details[id];
    if (id === 'fields' && d && d.ids && d.ids.length) {
      return fmt(done, { fields: d.ids.map(i => (hints && hints.byId[i] ? hints.byId[i].displayName : i)).join(', ') });
    }
    if (id === 'fields') return L('ai.search.step.fieldsNone', 'Picked the fields');
    if (id === 'entities') {
      const list = [];
      for (const [k, v] of Object.entries((d && d.people) || {})) {
        list.push(`“${k}” → ${v === '@me' ? (me() || L('ai.search.val.me', 'me')) : v}`);
      }
      for (const [k, v] of Object.entries((d && d.dates) || {})) {
        const r = Lib().resolveDateRange(String(v), hints ? hints.today : today());
        const f = hints && hints.byId[k] ? hints.byId[k].displayName : k;
        list.push(`${f} → ${r ? rangeText(r) : v}`);
      }
      return list.length ? fmt(done, { list: list.join(', ') }) : L('ai.search.step.entitiesNone', 'No names or dates to match');
    }
    return done;
  }

  function levelLabel(l) {
    return L(`ai.reasoning.${l}`, l.charAt(0).toUpperCase() + l.slice(1));
  }

  function metaText() {
    const secs = Math.max(0, Math.round((Date.now() - job.startedAt) / 1000));
    const mode = job.requestedLevel === 'auto' && job.level
      ? `${levelLabel('auto')} (${levelLabel(job.level)})`
      : levelLabel(job.requestedLevel);
    return L('ai.search.meta', '{model} · {mode} · {seconds} s', {
      model: job.onDevice ? L('ai.search.model.device', 'On-device model') : L('ai.search.model.cloud', 'Cloud model'),
      mode, seconds: secs,
    });
  }

  function stepsHtml() {
    return job.steps.map(step => {
      const st = job.state[step] || 'todo';
      const ic = st === 'done' ? '<ui-icon name="check"></ui-icon>' : '';
      return `<li class="${st}"><span class="ic" aria-hidden="true">${ic}</span><span>${esc(stepText(step))}</span></li>`;
    }).join('');
  }

  function renderRunning() {
    if (!job) return;
    el.running.innerHTML = `
      <div class="ais-query">${esc(job.query)}</div>
      <ol class="ais-steps" aria-live="polite">${stepsHtml()}</ol>
      <div class="ais-meta" id="ais-meta">${esc(metaText())}</div>
      <div class="ais-foot">
        ${kbd(keys(['esc']))}<span class="ais-hint">${esc(L('ai.search.escHint', 'minimizes — the search keeps running'))}</span>
        <span class="ais-grow"></span>
        <button type="button" class="btn ais-danger" data-act="stop">${esc(L('ai.search.stop', 'Stop'))}</button>
        <button type="button" class="btn save" data-act="minimize" title="${esc(L('ai.search.minimizeTitle', 'Hide this dialog; the search continues in the background'))}">${esc(L('ai.search.minimize', 'Minimize'))}</button>
      </div>`;
  }

  function updateRunning() {
    if (isOpen && view === 'running') {
      const ol = el.running.querySelector('.ais-steps');
      if (ol) ol.innerHTML = stepsHtml();
      else renderRunning();
    }
    renderCard();
  }

  function onStage(e) {
    if (!job) return;
    if (e.type === 'plan') {
      job.level = e.level;
      const pre = job.steps.filter(s => s === 'download');
      job.steps = pre.concat(e.steps);
    } else if (e.type === 'start') {
      job.state[e.step] = 'now';
      job.current = e.step;
    } else if (e.type === 'done') {
      job.state[e.step] = 'done';
      if (e.detail) job.details[e.step] = e.detail;
    }
    updateRunning();
  }

  function stepPosition() {
    if (!job) return { n: 0, total: 0 };
    const idx = job.steps.findIndex(s => job.state[s] === 'now');
    const done = job.steps.filter(s => job.state[s] === 'done').length;
    return { n: idx >= 0 ? idx + 1 : Math.min(done + 1, job.steps.length), total: job.steps.length, done };
  }

  // ---- search ------------------------------------------------------------------------------------------

  async function submit() {
    const query = el.input.value.trim();
    if (!query || !usable()) return;
    await startSearch({ query });
  }

  async function startSearch({ query, refine }) {
    const p = provider;
    if (!p) return;
    if (run) run.abort();
    if (!(await S().confirmCloudUse(p))) return;

    const r = S().startRun({ timeoutMs: S().RUN_CAP_MS });
    run = r;
    const isCurrent = () => run === r;
    const onDevice = S().isOnDevice(p);
    const resolved = level === 'auto' ? Lib().determineReasoningLevel(query) : level;
    job = {
      query, refine, onDevice, requestedLevel: level, level: resolved,
      steps: Lib().planSteps(onDevice, resolved), state: {}, details: {}, current: null,
      startedAt: Date.now(), error: null, outcome: null,
    };
    // The first step spins while the project's fields and values load, before any model call.
    job.state[job.steps[0]] = 'now';
    lastRequest = { query, refine };
    result = null;
    pending = null;
    updateSubmit();
    if (isOpen) {
      render('running');
      const min = el.running.querySelector('[data-act="minimize"]');
      if (min) min.focus();
    }
    renderCard();
    clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      const m = isOpen && view === 'running' ? document.getElementById('ais-meta') : null;
      if (m && job) m.textContent = metaText();
    }, 1000);

    try {
      const avail = await p.getAvailability();
      if (avail === 'downloadable' || avail === 'downloading') {
        job.steps.unshift('download');
        job.state = { download: 'now' };
        job.downloadPct = 0;
        updateRunning();
        await S().raceSignal(p.ensureReady(progress => {
          if (!isCurrent()) return;
          job.downloadPct = Math.round(progress * 100);
          updateRunning();
        }), r.signal);
        job.state.download = 'done';
        job.state[job.steps[1]] = 'now';
        S().throwIfAborted(r.signal);
      }
      const res = await global.aiSearchService.search(query, {
        provider: p, reasoningLevel: level, signal: r.signal, onStage,
        refine: refine ? { ir: refine.ir } : undefined,
      });
      if (!isCurrent() || r.signal.aborted) throw S().abortError();
      finishRun(r);
      job.outcome = 'done';
      const res2 = { query, ir: res.ir, warnings: res.warnings || [], dismissed: new Set(), level: res.level, count: null, counting: true };
      if (isOpen) {
        if (el.review.checked) {
          result = res2;
          render('result');
          announce(L('ai.search.readyAnnounce', 'Results ready. Review the conditions before applying.'));
          recount();
        } else {
          applyResult(res2);
        }
      } else {
        pending = res2;
        renderCard();
        countIR(res2.ir).then(c => { res2.count = c; res2.counting = false; renderCard(); })
          .catch(() => { res2.counting = false; renderCard(); });
      }
    } catch (e) {
      if (!isCurrent()) return;
      const capped = r.timedOut;
      // A call that timed out leaves its parallel siblings running; stop them.
      if (!r.signal.aborted) r.abort();
      finishRun(r);
      if (S().isAbortError(e) && !capped && e.name !== 'AICallTimeoutError') {
        // Stopped by the user: back to an editable request, nothing applied.
        job.outcome = 'stopped';
        renderCard();
        if (isOpen) backToIdle(job.query);
        return;
      }
      job.outcome = 'error';
      job.error = classify(e, capped);
      if (isOpen) {
        render('error');
        announce(job.error.title);
      }
      renderCard();
    }
  }

  function finishRun(r) {
    r.dispose();
    if (run === r) run = null;
    clearInterval(tickTimer);
    updateSubmit();
  }

  function stopSearch() {
    if (run) run.abort();
  }

  function retry() {
    if (!lastRequest) return;
    if (!isOpen) open();
    startSearch(lastRequest);
  }

  function backToIdle(query) {
    if (!isOpen) return;
    render('idle');
    if (query != null) el.input.value = query;
    updateSubmit();
    el.input.focus();
  }

  // ---- errors --------------------------------------------------------------------------------------------

  const STEP_DURING = {
    fields: () => L('ai.search.during.fields', 'picking fields'),
    entities: () => L('ai.search.during.entities', 'matching names and dates'),
    tags: () => L('ai.search.during.tags', 'matching tags'),
    people: () => L('ai.search.during.people', 'matching names'),
    dates: () => L('ai.search.during.dates', 'matching dates'),
    intent: () => L('ai.search.during.intent', 'restating the request'),
    build: () => L('ai.search.during.build', 'building the filter'),
    verify: () => L('ai.search.during.verify', 'double-checking the filter'),
  };

  function classify(e, capped) {
    const raw = (e && (e.stack || e.message)) ? String(e.message || e) : String(e);
    const onDevice = job ? job.onDevice : false;
    const timeoutActions = ['settings', 'fast', 'retry'];
    const slowBody = onDevice
      ? L('ai.search.err.timeoutDevice', 'It may still be loading. Try again, pick Fast mode, or use a cloud model in AI settings.')
      : L('ai.search.err.timeoutCloud', 'The provider may be busy. Try again, pick Fast mode, or choose another model in AI settings.');
    if (e && e.name === 'AICallTimeoutError') {
      const what = (STEP_DURING[e.part] || STEP_DURING[e.step] || STEP_DURING.build)();
      // Step numbers count the download step too when one was shown.
      const offset = job && job.steps[0] === 'download' ? 1 : 0;
      return {
        kind: 'timeout', icon: 'clock',
        title: L('ai.search.err.callTimeout', 'The model didn’t answer while {step} (step {n} of {total}).', { step: what, n: e.index + offset, total: e.total + offset }),
        body: slowBody,
        details: L('ai.search.err.callTimeoutDetails', 'No answer within {seconds} s for one model call.', { seconds: Math.round(e.ms / 1000) }),
        actions: timeoutActions,
      };
    }
    if (capped) {
      return {
        kind: 'timeout', icon: 'clock',
        title: L('ai.search.err.runCap', 'The search ran for {minutes} minutes and was stopped.', { minutes: Math.round(S().RUN_CAP_MS / 60000) }),
        body: slowBody, details: raw, actions: timeoutActions,
      };
    }
    if (e && e.name === 'AISearchNoFilterError') {
      return {
        kind: 'nofilter', icon: 'alert-circle',
        title: L('ai.search.err.noFilter', 'Nothing in this request matches the project'),
        body: L('ai.search.err.noFilterBody', 'None of the conditions fit this project’s fields and values. Rephrase the request or check what was left out.'),
        list: (e.warnings || []).map(w => warningText(w)),
        actions: ['rephrase', 'thorough', 'retry'],
      };
    }
    if (e && (e.name === 'AIUnavailableError' || !provider)) {
      return {
        kind: 'unavailable', icon: 'alert-circle',
        title: L('ai.search.err.unavailable', 'No AI model is ready'),
        body: L('ai.search.setupNeeded', 'No AI model is ready. Choose one in AI settings to search.'),
        details: raw, actions: ['settings', 'retry'],
      };
    }
    if (e && (e.name === 'SyntaxError' || /json|parse|unexpected token|unterminated/i.test(raw))) {
      return {
        kind: 'parse', icon: 'alert-circle',
        title: L('ai.search.err.parse', 'Couldn’t turn this into filters'),
        body: L('ai.search.err.parseBody', 'The AI answer wasn’t a valid filter. Try again, rephrase, or switch to Thorough mode.'),
        details: raw, actions: ['rephrase', 'thorough', 'retry'],
      };
    }
    return {
      kind: 'generic', icon: 'alert-circle',
      title: L('ai.search.err.generic', 'The search failed'),
      body: L('ai.search.err.genericBody', 'Something went wrong while talking to the AI model. Try again; if it keeps failing, check AI settings.'),
      details: raw, actions: ['settings', 'retry'],
    };
  }

  const ACTION_LABEL = {
    settings: () => L('ai.search.err.aiSettings', 'AI settings'),
    fast: () => L('ai.search.err.useFast', 'Use Fast'),
    thorough: () => L('ai.search.err.useThorough', 'Use Thorough'),
    rephrase: () => L('ai.search.err.rephrase', 'Rephrase'),
    retry: () => L('ai.search.tryAgain', 'Try again'),
  };

  function renderError() {
    const err = job && job.error;
    if (!err) return;
    const list = err.list && err.list.length ? `<ul class="ais-err-list">${err.list.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '';
    const det = err.details ? `<details class="ais-det"><summary>${esc(L('ai.search.err.details', 'Technical details'))}</summary><code>${esc(err.details)}</code></details>` : '';
    el.error.innerHTML = `
      <div class="ais-query">${esc(job.query)}</div>
      <div class="ais-err" role="alert">
        <ui-icon name="${err.icon}" class="ais-err-ic"></ui-icon>
        <div><b>${esc(err.title)}</b><span>${esc(err.body)}</span>${list}${det}</div>
      </div>
      <div class="ais-foot">
        <span class="ais-grow"></span>
        ${err.actions.map(a => `<button type="button" class="btn${a === 'retry' ? ' save' : ''}" data-act="${a}">${esc(ACTION_LABEL[a]())}</button>`).join('')}
      </div>`;
    const primary = el.error.querySelector('.btn.save');
    if (primary) setTimeout(() => primary.focus(), 0);
  }

  // ---- result ----------------------------------------------------------------------------------------------

  function warningText(w) {
    if (!w || typeof w !== 'object') return String(w);
    let field = hints && hints.byId[w.field] ? hints.byId[w.field].displayName : w.field;
    // Mid-sentence in the message; German keeps nouns capitalised.
    if (field && !/^de/i.test(document.documentElement.lang || '')) field = String(field).toLowerCase();
    if (w.code === 'unknownValue' || w.code === 'unmatched') {
      const base = L('ai.search.warn.noValue', 'This project has no “{value}” {field}.', { value: w.value, field: field || '' });
      return w.suggestion ? `${base} ${L('ai.search.warn.didYouMean', 'Did you mean {suggestion}?', { suggestion: w.suggestion })}` : `${base} ${L('ai.search.warn.leftOut', 'It was left out.')}`;
    }
    if (w.code === 'unknownField') return L('ai.search.warn.unknownField', '“{field}” isn’t a field in this project, so it was skipped.', { field: w.field });
    return w.message || String(w.value || '');
  }

  function openWarnings(r) {
    return (r.warnings || []).map((w, i) => ({ w, i })).filter(x => !r.dismissed.has(x.i));
  }

  function renderResult() {
    const r = result;
    if (!r) return;
    const warns = openWarnings(r).map(({ w, i }) => {
      const sug = w && w.suggestion;
      const fix = sug ? `<button type="button" class="btn ais-sm save" data-act="fix" data-w="${i}">${esc(L('ai.search.warn.use', 'Use {value}', { value: sug }))}</button>` : '';
      return `<div class="ais-warn" role="alert"><ui-icon name="alert-triangle" class="ais-warn-ic"></ui-icon><span class="t">${esc(warningText(w))}</span>${fix}<button type="button" class="btn ais-sm ais-ghost" data-act="dismiss" data-w="${i}">${esc(L('ai.search.warn.remove', 'Remove'))}</button></div>`;
    }).join('');
    const any = hasConditions(r.ir);
    let count;
    if (!any) count = esc(L('ai.search.noConditions', 'No conditions left. Refine the search or open the filter builder.'));
    else if (r.counting) count = esc(L('ai.search.counting', 'Counting matching items…'));
    else if (r.count) count = L('ai.search.matches', 'Matches {items}', { items: `<b>${esc(itemsText(r.count))}</b>` });
    else count = esc(L('ai.search.countUnavailable', 'The number of matching items shows after applying.'));
    el.result.innerHTML = `
      <div class="ais-query"><span>${esc(r.query)}</span><button type="button" class="ais-link" data-act="edit">${esc(L('ai.search.edit', 'Edit'))}</button></div>
      <span class="ais-lbl">${esc(L('ai.search.understood', 'Understood as'))}</span>
      <div class="ais-conds">${any ? condsHtml(r.ir, true, false) : ''}</div>
      ${warns}
      <div class="ais-count" aria-live="polite">${count}</div>
      <div class="ais-refine">
        <input type="text" id="ais-refine" maxlength="400" placeholder="${esc(L('ai.search.refinePlaceholder', 'Refine… e.g. “only high priority”'))}" aria-label="${esc(L('ai.search.refineLabel', 'Refine the search'))}">
        <button type="button" class="btn" data-act="refine">${esc(L('ai.search.refine', 'Refine'))}</button>
      </div>
      <div class="ais-foot">
        <button type="button" class="ais-link" data-act="builder">${esc(L('ai.search.openBuilder', 'Open in filter builder'))}</button>
        <span class="ais-grow"></span>
        <button type="button" class="btn" data-act="close">${esc(L('common.cancel', 'Cancel'))}</button>
        <button type="button" class="btn save" data-act="apply"${any ? '' : ' disabled'}>${esc(L('ai.search.apply', 'Apply filters'))}</button>
      </div>`;
    const ref = el.result.querySelector('#ais-refine');
    ref.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); refine(); } });
  }

  async function recount() {
    const r = result;
    if (!r) return;
    const my = ++countToken;
    r.counting = true;
    r.count = null;
    if (view === 'result') updateCount();
    try {
      const c = await countIR(r.ir);
      if (my !== countToken) return;
      r.count = c;
    } catch (e) {
      if (my !== countToken) return;
      console.warn('AI search: count failed', e);
      r.count = null;
    }
    r.counting = false;
    if (view === 'result' && result === r) updateCount();
  }

  function updateCount() {
    const r = result;
    const node = el.result.querySelector('.ais-count');
    if (!node || !r) return;
    if (!hasConditions(r.ir)) node.textContent = L('ai.search.noConditions', 'No conditions left. Refine the search or open the filter builder.');
    else if (r.counting) node.textContent = L('ai.search.counting', 'Counting matching items…');
    else if (r.count) node.innerHTML = L('ai.search.matches', 'Matches {items}', { items: `<b>${esc(itemsText(r.count))}</b>` });
    else node.textContent = L('ai.search.countUnavailable', 'The number of matching items shows after applying.');
  }

  // "Use X": put the suggested value in, on every card, next to the conditions the model kept.
  function fixWarning(i) {
    const r = result;
    const w = r && r.warnings[i];
    if (!w || !w.suggestion) return;
    const ir = JSON.parse(JSON.stringify(r.ir));
    if (!ir.where || !Array.isArray(ir.where.rules)) ir.where = { kind: 'group', logic: 'OR', rules: [] };
    let cards = ir.where.rules.filter(c => c && Array.isArray(c.rules));
    if (!cards.length) {
      cards = [{ id: Math.random().toString(36).slice(2, 9), kind: 'group', logic: 'AND', rules: [] }];
      ir.where.rules = cards;
    }
    for (const card of cards) {
      const same = card.rules.find(c => c && c.field === w.field && (c.op === '=' || c.op === 'IN'));
      if (same) {
        const vals = Array.isArray(same.value) ? same.value : [same.value];
        if (!vals.includes(w.suggestion)) { same.op = 'IN'; same.value = vals.concat([w.suggestion]); }
      } else {
        card.rules.push({ id: Math.random().toString(36).slice(2, 9), kind: 'condition', field: w.field, op: '=', value: w.suggestion });
      }
    }
    r.ir = ir;
    r.dismissed.add(i);
    renderResult();
    recount();
  }

  function dismissWarning(i) {
    if (!result) return;
    result.dismissed.add(i);
    renderResult();
    const next = el.result.querySelector('[data-act="fix"], [data-act="dismiss"]') || el.result.querySelector('[data-act="apply"]');
    if (next) next.focus();
  }

  function refine() {
    const input = el.result.querySelector('#ais-refine');
    const text = input ? input.value.trim() : '';
    if (!text || !result || !usable()) return;
    startSearch({ query: `${result.query}; ${text}`, refine: { ir: result.ir } });
  }

  function clearQuickSearch() {
    const search = document.getElementById('search');
    if (search) search.value = '';
    const clr = document.getElementById('search-clear');
    if (clr) clr.style.display = 'none';
  }

  function applyResult(r) {
    if (!r || !hasConditions(r.ir) || !global.filterManager) return;
    clearQuickSearch();
    if (isOpen) close();
    Strip.apply(r);
  }

  function openBuilder(r) {
    if (!r || !global.FilterBuilderModal) return;
    close();
    localStorage.removeItem('fbDraftFilter');
    global.FilterBuilderModal.open(r.ir, newIR => {
      if (!global.filterManager) return;
      clearQuickSearch();
      if (Strip.sig(newIR) === Strip.sig(r.ir)) Strip.apply({ ...r, ir: newIR });
      else global.filterManager.setIR(newIR);
    });
  }

  // ---- background card ----------------------------------------------------------------------------------

  let card = null;
  let cardDismissed = false;

  function initCard() {
    if (card) return;
    card = document.createElement('div');
    card.id = 'ai-background-status';
    card.className = 'ais-card';
    card.setAttribute('role', 'status');
    card.hidden = true;
    document.body.appendChild(card);
    card.addEventListener('click', e => {
      const b = e.target.closest('[data-card]');
      if (!b) return;
      const act = b.dataset.card;
      if (act === 'stop') stopSearch();
      else if (act === 'open') open();
      else if (act === 'dismiss') { cardDismissed = true; if (job && job.outcome === 'done') pending = null; renderCard(); }
      else if (act === 'review') reviewPending();
      else if (act === 'apply') { const r = pending; pending = null; renderCard(); applyResult(r); }
      else if (act === 'retry') { cardDismissed = true; renderCard(); retry(); }
    });
  }

  function renderCard() {
    initCard();
    const show = !isOpen && job && !cardDismissed && (run || (job.outcome === 'done' && pending) || job.outcome === 'error');
    card.hidden = !show;
    if (!show) return;
    const spark = '<ui-icon name="sparkles" class="ais-spark"></ui-icon>';
    const q = `“${esc(job.query)}”`;
    if (run) {
      const pos = stepPosition();
      card.innerHTML = `
        <div class="top">${spark}<span>${esc(L('ai.bg.step', 'AI search · step {n} of {total}', { n: pos.n, total: pos.total }))}</span></div>
        <div class="q">${q}</div>
        <progress class="ais-track" max="${pos.total}" value="${pos.done}" aria-label="${esc(L('ai.bg.progress', 'Search progress'))}"></progress>
        <div class="acts"><button type="button" class="btn ais-danger" data-card="stop">${esc(L('ai.search.stop', 'Stop'))}</button><button type="button" class="btn" data-card="open">${esc(L('ai.bg.open', 'Open'))}</button></div>`;
      return;
    }
    if (job.outcome === 'done' && pending) {
      const n = openWarnings(pending).length;
      const bits = [];
      if (pending.count) bits.push(esc(itemsText(pending.count)));
      if (n) bits.push(`<span class="w">${esc(n === 1 ? L('ai.bg.oneCheck', '1 thing to check') : L('ai.bg.checks', '{n} things to check', { n }))}</span>`);
      card.innerHTML = `
        <div class="top"><ui-icon name="check" class="ok"></ui-icon><span>${esc(L('ai.bg.ready', 'Results ready'))}</span>
          <button type="button" class="ais-x" data-card="dismiss" aria-label="${esc(L('ai.bg.dismiss', 'Dismiss'))}"><ui-icon name="x"></ui-icon></button></div>
        <div class="q">${q}</div>
        ${bits.length ? `<div class="q">${bits.join(' · ')}</div>` : ''}
        <div class="acts"><button type="button" class="btn" data-card="review">${esc(L('ai.bg.review', 'Review'))}</button><button type="button" class="btn save" data-card="apply"${hasConditions(pending.ir) ? '' : ' disabled'}>${esc(L('ai.bg.apply', 'Apply'))}</button></div>`;
      return;
    }
    const err = job.error || { title: '' };
    card.innerHTML = `
      <div class="top"><ui-icon name="alert-circle" class="err"></ui-icon><span>${esc(L('ai.bg.failedTitle', 'AI search failed'))}</span></div>
      <div class="q">${q} · ${esc(err.title)}</div>
      <div class="acts"><button type="button" class="btn" data-card="dismiss">${esc(L('ai.bg.dismiss', 'Dismiss'))}</button><button type="button" class="btn save" data-card="retry">${esc(L('ai.search.tryAgain', 'Try again'))}</button></div>`;
  }

  function reviewPending() {
    const r = pending;
    if (!r) return;
    pending = null;
    open();
    result = r;
    render('result');
    if (!r.count && !r.counting) recount();
  }

  // ---- applied strip ---------------------------------------------------------------------------------------

  // Shown above the results while the active filters are exactly what an AI search applied.
  // Any other filter change (chips, builder, saved filter, project switch) hides it.
  const Strip = (() => {
    let node = null;
    let state = null;       // { query, ir, count, sig }
    let applying = false;
    let subscribed = false;
    let token = 0;

    const sig = ir => JSON.stringify(Lib().compactIR(ir));

    function ensure() {
      if (node) return;
      node = document.createElement('div');
      node.id = 'ai-strip';
      node.className = 'ais-strip';
      node.setAttribute('role', 'region');
      node.hidden = true;
      const main = document.getElementById('main');
      if (main && main.parentNode) main.parentNode.insertBefore(node, main);
      else document.body.appendChild(node);
      node.addEventListener('click', e => {
        const rm = e.target.closest('[data-rm]');
        if (rm && state) {
          const [ci, ri] = rm.dataset.rm.split(':').map(Number);
          const ir = withoutCondition(state.ir, ci, ri);
          if (!hasConditions(ir)) { clear(); return; }
          set(ir);
          const next = node.querySelector('[data-rm]') || node.querySelector('[data-strip="refine"]');
          if (next) next.focus();
          return;
        }
        const b = e.target.closest('[data-strip]');
        if (!b || !state) return;
        if (b.dataset.strip === 'clear') clear();
        else if (b.dataset.strip === 'refine') reopen();
      });
    }

    function subscribe() {
      if (subscribed || !global.filterManager) return;
      subscribed = true;
      global.filterManager.onChange(ir => {
        if (applying || !state) return;
        if (sig(ir) !== state.sig) hide();
      });
    }

    function set(ir) {
      state.ir = ir;
      state.count = null;
      applying = true;
      try { global.filterManager.setIR(ir); } finally { applying = false; }
      state.sig = sig(global.filterManager.getIR());
      renderStrip();
      refreshCount();
    }

    function apply(r) {
      ensure();
      subscribe();
      state = { query: r.query, ir: r.ir, count: r.count || null, warnings: r.warnings, dismissed: r.dismissed, level: r.level };
      set(r.ir);
      if (r.count) { state.count = r.count; renderStrip(); }
    }

    async function refreshCount() {
      const my = ++token;
      try {
        const c = await countIR(state.ir);
        if (my !== token || !state) return;
        state.count = c;
        renderStrip();
      } catch (e) {
        console.warn('AI search strip: count failed', e);
      }
    }

    function hide() {
      state = null;
      token++;
      if (node) { node.hidden = true; node.innerHTML = ''; }
    }

    function clear() {
      hide();
      if (global.filterManager) global.filterManager.setIR(null);
    }

    function reopen() {
      const s = state;
      open();
      result = { query: s.query, ir: s.ir, warnings: s.warnings || [], dismissed: s.dismissed || new Set(), level: s.level, count: s.count, counting: false };
      job = job || { query: s.query };
      render('result');
      // After LayerManager's own first-field focus.
      setTimeout(() => { const input = el.result.querySelector('#ais-refine'); if (input) input.focus(); }, 40);
    }

    function renderStrip() {
      if (!node) return;
      if (!state) { node.hidden = true; return; }
      node.hidden = false;
      node.setAttribute('aria-label', L('ai.strip.label', 'Filters from AI search'));
      node.innerHTML = `
        <ui-icon name="sparkles" class="ais-spark"></ui-icon>
        <span class="q">“${esc(state.query)}”</span>
        ${condsHtml(state.ir, true, true)}
        <span class="n" aria-live="polite">${esc(itemsText(state.count))}</span>
        <button type="button" class="btn ais-sm" data-strip="refine">${esc(L('ai.strip.refine', 'Refine'))}</button>
        <button type="button" class="btn ais-sm" data-strip="clear">${esc(L('ai.strip.clear', 'Clear'))}</button>`;
    }

    return { apply, render: renderStrip, hide, clear, sig, get state() { return state; } };
  })();

  // ---- open / close ------------------------------------------------------------------------------------------

  async function open(initialQuery) {
    initDOM();
    initCard();
    const wasOpen = isOpen;
    isOpen = true;
    cardDismissed = false;
    overlay.hidden = false;
    if (!wasOpen && global.LayerManager) global.LayerManager.open(overlay);
    renderCard();

    if (run && job) {
      render('running');
    } else if (pending) {
      reviewPending();
    } else if (!wasOpen) {
      render('idle');
    }
    if (view === 'idle') {
      if (initialQuery) el.input.value = initialQuery;
      el.review.checked = reviewPref();
      setTimeout(() => el.input.focus(), 30);
    }

    renderIdleDynamic();
    refreshProvider();
    const h = await loadHints();
    hints = h;
    if (isOpen) {
      renderTry();
      if (view === 'result') {
        // Re-rendered so chips use the project's field labels; keep the caret where it was.
        const had = el.result.contains(document.activeElement) ? document.activeElement.id : '';
        renderResult();
        const back = had && document.getElementById(had);
        if (back) back.focus();
      } else if (view === 'running') {
        updateRunning();
      }
    }
  }

  function close() {
    if (!overlay || !isOpen) return;
    isOpen = false;
    overlay.hidden = true;
    if (global.LayerManager) global.LayerManager.close(overlay);
    // A shown result that wasn't applied is dropped; a running search goes on in the card.
    if (view === 'result') result = null;
    if (view === 'error' && job) job.outcome = 'closed';
    if (!run) view = 'idle';
    renderCard();
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  // ---- API used by the toolbar button and the filter builder -----------------------------------------------

  function hasPendingResult() { return pending !== null; }
  function getPendingResult() { return pending ? pending.ir : null; }
  function clearPendingResult() { pending = null; if (card) renderCard(); }
  function applyPendingResult() { if (pending) reviewPending(); }

  global.AISearchDialog = {
    open, close, toggle,
    hasPendingResult, getPendingResult, clearPendingResult, applyPendingResult,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
