// AI summary of the open work item: an inline card at the top of the side panel, toggled by the
// panel header's sparkles button (#s_ai_summarize). Streams the answer when the provider can,
// caches one summary per item with the revision it was made from, and marks it stale once the item
// has a newer revision. Prompt building and answer parsing live in ai-edit-lib.js (AIEditLib).
// Reads at call time: aiProviderRegistry, AIShared, AIEditLib, AITextEditor (provider label),
// AISettingsDialog, AdoLib, App.state, api, i18n, LayerManager. side-panel.js calls onItemOpen()
// and close() when the panel switches items or closes.
(function (global) {
  'use strict';

  const L = (k, fallback, p) => (global.i18n ? global.i18n.t(k, p) : fallback);
  const K = () => global.AIEditLib;
  const S = () => global.AIShared;

  const cache = new Map();   // item id → { rev, lang, sections, hasComments, model, ms }
  let card = null;           // { el, itemId, run, timer, startedAt, state, entry, partial, revCheck }

  function curId() {
    return global.App && App.state ? App.state.cur : null;
  }

  function nodeOf(id) {
    const st = global.App && App.state && App.state.store;
    return st && st.nodes ? st.nodes[id] : null;
  }

  function currentRev(id) {
    const n = nodeOf(id);
    return n && n.rev != null ? Number(n.rev) : null;
  }

  function uiLang() {
    return global.i18n && typeof global.i18n.getLang === 'function' ? global.i18n.getLang() : 'en';
  }

  function providerLabel(ai) {
    const info = global.AITextEditor && AITextEditor.providerInfo ? AITextEditor.providerInfo(ai) : { short: '', model: '', cloud: true };
    return {
      header: [info.cloud ? info.short : info.model, info.cloud ? L('ai.editor.foot.cloud', 'cloud') : L('ai.editor.foot.device', 'on device')],
      model: info.model,
    };
  }

  function sectionLabels() {
    return {
      summary: L('ai.summary.section.summary', 'Summary'),
      key: L('ai.summary.section.key', 'Key points'),
      discussion: L('ai.summary.section.discussion', 'Discussion'),
      next: L('ai.summary.section.next', 'Next steps / blockers'),
    };
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(act, label, cls = '') {
    const b = el('button', `ai-btn ${cls}`.trim(), label);
    b.type = 'button';
    b.dataset.sum = act;
    return b;
  }

  // Model output is untrusted (comments can carry a prompt injection): inline markdown only,
  // never images, and plain text when the renderer is missing.
  function renderInline(target, md) {
    if (global.AdoLib && AdoLib.mdToHtml) target.innerHTML = AdoLib.mdToHtml(md, { allowImages: false });
    else target.textContent = md;
  }

  // ---- Card shell ---------------------------------------------------------------------------
  function trigger() {
    return document.getElementById('s_ai_summarize');
  }

  function setPressed(on) {
    const b = trigger();
    if (!b) return;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }

  function buildCard(itemId) {
    const root = el('section', 'ai-card ai-sum');
    root.id = 'ai-summary-card';
    root.tabIndex = -1;
    root.setAttribute('aria-label', L('ai.summary.title', 'AI summary'));
    root.innerHTML = '<div class="ai-card-h"><ui-icon name="sparkles" class="ai-card-ic"></ui-icon><span class="ai-card-t"></span>'
      + '<span class="ai-card-r"></span><button type="button" class="ai-sum-x" data-sum="close"><ui-icon name="x"></ui-icon></button></div>'
      + '<div class="ai-sum-stale" hidden></div><div class="ai-card-b ai-sum-b" aria-live="polite"></div>'
      + '<div class="ai-card-acts ai-sum-f"><span class="ai-sum-meta"></span><span class="ai-sum-btns"></span></div>';
    root.querySelector('.ai-card-t').textContent = L('ai.summary.title', 'AI summary');
    const x = root.querySelector('.ai-sum-x');
    x.title = x.ariaLabel = L('ai.summary.close', 'Close summary');
    root.addEventListener('click', onClick);
    return { el: root, itemId, run: null, timer: null, state: '', entry: null, partial: '' };
  }

  const part = (c, sel) => c.el.querySelector(sel);

  // Truncated with an ellipsis in a narrow panel; the tooltip keeps the full label.
  function setHeaderRight(c, parts) {
    const r = part(c, '.ai-card-r');
    r.textContent = '';
    r.title = (parts || []).filter(Boolean).join(' · ');
    (parts || []).filter(Boolean).forEach((t, i) => {
      if (i) r.appendChild(document.createTextNode(' '));
      r.appendChild(el('span', '', (i ? '· ' : '') + t));
    });
  }

  function setFooter(c, meta, buttons) {
    part(c, '.ai-sum-meta').textContent = meta || '';
    const box = part(c, '.ai-sum-btns');
    box.textContent = '';
    buttons.forEach(b => box.appendChild(b));
    part(c, '.ai-sum-f').hidden = !meta && !buttons.length;
  }

  function setStale(c, from, to) {
    const row = part(c, '.ai-sum-stale');
    c.el.classList.toggle('stale', from != null);
    row.hidden = from == null;
    row.textContent = '';
    if (from == null) return;
    row.appendChild(el('span', '', L('ai.summary.stale', 'The item changed after this summary (revision {from} → {to}).', { from, to })));
    const b = el('button', 'ai-link', L('ai.summary.regenerate', 'Regenerate'));
    b.type = 'button';
    b.dataset.sum = 'regen';
    row.appendChild(b);
  }

  function stopClock(c) {
    clearInterval(c.timer);
    c.timer = null;
  }

  // ---- States -------------------------------------------------------------------------------
  function renderLoading(c, msg) {
    c.state = 'loading';
    setStale(c, null);
    const body = part(c, '.ai-sum-b');
    body.textContent = '';
    const row = el('div', 'ai-loading');
    row.setAttribute('role', 'status');
    row.appendChild(el('span', 'spin'));
    row.appendChild(el('span', '', msg));
    body.appendChild(row);
    setFooter(c, '', [button('stop', L('ai.summary.stop', 'Stop'))]);
    tickLoading(c);
  }

  function tickLoading(c) {
    const secs = Math.floor((Date.now() - c.startedAt) / 1000);
    part(c, '.ai-sum-meta').textContent = L('ai.summary.writing', 'Writing summary… {sec} s', { sec: secs });
  }

  function renderSections(c, sections, streaming) {
    const body = part(c, '.ai-sum-b');
    body.textContent = '';
    const labels = sectionLabels();
    let last = null;
    for (const k of K().SUMMARY_SECTIONS) {
      const isText = k === 'summary';
      if (isText ? !sections.summary : !sections[k].length) continue;
      const sec = el('div', 'ai-sum-sec');
      sec.dataset.k = k;
      sec.appendChild(el('div', 'ai-sum-lbl', labels[k]));
      if (isText) {
        const p = el('div', 'ai-sum-p');
        renderInline(p, sections.summary);
        sec.appendChild(p);
        last = p;
      } else {
        const ul = el('ul', 'ai-sum-ul');
        sections[k].forEach(t => {
          const li = el('li');
          renderInline(li, t);
          ul.appendChild(li);
          last = li;
        });
        sec.appendChild(ul);
      }
      body.appendChild(sec);
    }
    if (streaming) {
      const cur = el('span', 'ai-cursor');
      cur.setAttribute('aria-hidden', 'true');
      const host = last ? (last.lastElementChild && last.lastElementChild.tagName === 'P' ? last.lastElementChild : last) : body;
      host.appendChild(cur);
    }
  }

  function renderResult(c, entry) {
    c.state = 'result';
    c.entry = entry;
    stopClock(c);
    renderSections(c, entry.sections, false);
    const rev = currentRev(c.itemId);
    setStale(c, rev != null && entry.rev != null && rev > entry.rev ? entry.rev : null, rev);
    const meta = [entry.model, L('ai.summary.seconds', '{sec} s', { sec: (entry.ms / 1000).toFixed(1) })];
    if (entry.rev != null) meta.push(L('ai.summary.revision', 'revision {rev}', { rev: entry.rev }));
    setFooter(c, meta.filter(Boolean).join(' · '), [button('copy', L('ai.summary.copy', 'Copy')), button('regen', L('ai.summary.regenerate', 'Regenerate'))]);
    watchRev(c);
  }

  function renderStopped(c) {
    c.state = 'stopped';
    stopClock(c);
    const sections = K().parseSummary(c.partial, { hasComments: c.hasComments });
    if (K().summaryIsEmpty(sections)) part(c, '.ai-sum-b').textContent = '';
    else renderSections(c, sections, false);
    setFooter(c, L('ai.summary.stopped', 'Stopped'), [button('regen', L('ai.summary.regenerate', 'Regenerate'))]);
  }

  function renderError(c, msg) {
    c.state = 'error';
    stopClock(c);
    setStale(c, null);
    const body = part(c, '.ai-sum-b');
    body.textContent = '';
    const note = el('div', 'ai-note err', msg);
    note.setAttribute('role', 'alert');
    body.appendChild(note);
    setFooter(c, '', [button('regen', L('ai.summary.retry', 'Retry')), button('settings', L('ai.summary.settings', 'AI settings'), 'ghost')]);
  }

  function renderNoProvider(c) {
    c.state = 'setup';
    stopClock(c);
    setStale(c, null);
    setHeaderRight(c, null);
    const body = part(c, '.ai-sum-b');
    body.textContent = '';
    body.appendChild(el('div', 'ai-sum-muted', L('ai.summary.noProvider', 'AI isn’t set up. You can use Chrome’s built-in AI or your own OpenAI / Gemini key.')));
    setFooter(c, '', [button('settings', L('ai.summary.setUp', 'Set up AI'), 'primary')]);
  }

  // A save in this panel (or a comment) bumps the cached node's rev without any event to listen to.
  function watchRev(c) {
    clearInterval(c.revCheck);
    c.revCheck = setInterval(() => {
      if (card !== c || c.state !== 'result') { clearInterval(c.revCheck); return; }
      const rev = currentRev(c.itemId);
      const stale = rev != null && c.entry.rev != null && rev > c.entry.rev;
      if (stale !== c.el.classList.contains('stale') || (stale && !part(c, '.ai-sum-stale').textContent.includes(String(rev)))) {
        setStale(c, stale ? c.entry.rev : null, rev);
      }
    }, 1500);
  }

  // ---- Data ---------------------------------------------------------------------------------
  const toText = s => {
    const t = global.AdoLib && AdoLib.htmlToText ? AdoLib.htmlToText(s || '') : String(s || '');
    return t.replace(/!\[[^\]]*\]\([^)]*\)/g, '[image]');
  };

  async function gatherItem(id, signal) {
    const node = nodeOf(id) || {};
    const orig = (global.App && App.state && App.state.orig) || {};
    const F = global.api && api.FIELD_REGISTRY;
    let fresh = null;
    try {
      if (F) fresh = await api.item(id, { fields: [F.title.ref, F.type.ref, F.state.ref, F.desc.ref, F.ac.ref], expandRelations: false, signal });
    } catch (e) {
      if (S().isAbortError(e)) throw e;
    }
    S().throwIfAborted(signal);
    let comments = [];
    try {
      if (global.api && api.comments) comments = await S().raceSignal(api.comments(id), signal);
    } catch (e) {
      if (S().isAbortError(e)) throw e;
    }
    S().throwIfAborted(signal);
    const f = fresh || {};
    const rev = Math.max(Number(f.rev) || 0, currentRev(id) || 0) || null;
    return {
      rev,
      item: {
        title: f.title || node.title || orig.title || '',
        type: node.type || f.type || '',
        state: node.state || f.state || '',
        desc: toText(fresh ? f.desc : orig.desc),
        ac: toText(fresh ? f.ac : orig.ac),
        comments: (comments || []).map(cm => ({ by: cm.by, text: toText(cm.text) })),
      },
    };
  }

  // ---- Run ----------------------------------------------------------------------------------
  async function run(c) {
    if (c.run) c.run.abort();
    const myRun = S().startRun({ timeoutMs: S().RUN_CAP_MS });
    c.run = myRun;
    c.partial = '';
    c.entry = null;
    clearInterval(c.revCheck);
    c.startedAt = Date.now();
    stopClock(c);
    renderLoading(c, L('ai.summary.reading', 'Reading the work item and its comments…'));
    c.timer = setInterval(() => { if (card === c && c.state === 'loading') tickLoading(c); }, 250);
    const live = () => card === c && c.run === myRun;
    try {
      const reg = global.aiProviderRegistry;
      const ai = reg ? await reg.getActive() : null;
      const usable = !!ai && (await ai.getAvailability()) === 'available';
      if (!live()) return;
      if (!usable) { renderNoProvider(c); return; }
      const label = providerLabel(ai);
      setHeaderRight(c, label.header);
      if (!(await S().confirmCloudUse(ai))) { if (live()) close(); return; }
      if (!live()) return;
      const { item, rev } = await gatherItem(c.itemId, myRun.signal);
      if (!live()) return;
      c.hasComments = item.comments.length > 0;
      const lang = uiLang();
      const req = K().buildSummaryPrompt(item, {
        nonce: Math.random().toString(36).slice(2, 15),
        lang,
        budget: S().isOnDevice(ai) ? K().SUMMARY_BUDGET_ON_DEVICE : K().SUMMARY_BUDGET_CLOUD,
      });
      renderLoading(c, L('ai.summary.waiting', 'Waiting for the model…'));
      const genStart = Date.now();
      const call = S().withCallTimeout(myRun.signal, S().callTimeoutFor(ai, true));
      let raw;
      try {
        const opts = { signal: call.signal, temperature: 0.2 };
        if (typeof ai.promptStream === 'function') {
          raw = await S().raceSignal(ai.promptStream(req.system, req.user, { ...opts, onChunk: t => { if (live()) onChunk(c, t); } }), call.signal);
        } else {
          raw = await S().raceSignal(ai.prompt(req.system, req.user, opts), call.signal);
        }
      } finally {
        call.dispose();
        if (call.timedOut) { myRun.timedOut = true; myRun.timeoutMs = call.ms; }
      }
      if (!live()) return;
      const sections = K().parseSummary(raw, { hasComments: c.hasComments });
      if (K().summaryIsEmpty(sections)) { renderError(c, L('ai.summary.empty', 'The model returned an empty summary.')); return; }
      const entry = { rev, lang, sections, model: label.model, ms: Date.now() - genStart };
      cache.set(c.itemId, entry);
      renderResult(c, entry);
    } catch (err) {
      if (!live()) return;
      if (myRun.timedOut) {
        renderError(c, L('ai.summary.timeout', 'The model didn’t respond in {sec} s.', { sec: Math.round((myRun.timeoutMs || S().RUN_CAP_MS) / 1000) }));
        return;
      }
      if (myRun.stopped) { renderStopped(c); return; }
      if (S().isAbortError(err)) return;
      console.error('AI summary failed:', err);
      renderError(c, L('ai.summary.failed', 'Couldn’t write the summary: {error}', { error: (err && err.message) || String(err) }));
    } finally {
      if (c.run === myRun) c.run = null;
      myRun.dispose();
    }
  }

  function onChunk(c, text) {
    c.partial = text;
    renderSections(c, K().parseSummary(text, { partial: true, hasComments: c.hasComments }), true);
  }

  // ---- Events -------------------------------------------------------------------------------
  async function copy(c, b) {
    if (!c.entry) return;
    try {
      await navigator.clipboard.writeText(K().summaryToMarkdown(c.entry.sections, sectionLabels()));
    } catch (e) {
      if (typeof global.setStatus === 'function') global.setStatus(e.message, true);
      return;
    }
    b.textContent = L('ai.summary.copied', 'Copied');
    setTimeout(() => { if (b.isConnected) b.textContent = L('ai.summary.copy', 'Copy'); }, 1500);
  }

  function onClick(e) {
    const c = card;
    const b = e.target.closest('[data-sum]');
    if (!c || !b || b.disabled) return;
    e.preventDefault();
    const act = b.dataset.sum;
    if (act === 'close') close(true);
    else if (act === 'stop') { if (c.run) c.run.abort(); }
    else if (act === 'regen') run(c);
    else if (act === 'copy') copy(c, b);
    else if (act === 'settings' && global.AISettingsDialog) AISettingsDialog.open();
  }

  function topLayer() {
    const lm = global.LayerManager;
    return lm && lm.stack.length ? lm.stack[lm.stack.length - 1].element : null;
  }

  // Capture phase, so Escape inside the card closes only the card, not the whole side panel.
  function onKey(e) {
    if (e.key !== 'Escape' || !card || !card.el.contains(document.activeElement)) return;
    const top = topLayer();
    if (top && !top.contains(card.el)) return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  }

  // ---- Public -------------------------------------------------------------------------------
  function open() {
    const id = curId();
    const head = document.querySelector('#side .shead');
    if (id == null || !head) return;
    close(false);
    const c = buildCard(id);
    card = c;
    head.after(c.el);
    setPressed(true);
    const entry = cache.get(id);
    if (entry && entry.lang === uiLang()) {
      activeProvider().then(ai => { if (card === c && ai) setHeaderRight(c, providerLabel(ai).header); });
      renderResult(c, entry);
    } else {
      run(c);
    }
  }

  function activeProvider() {
    const r = global.aiProviderRegistry;
    return r ? r.getActive().catch(() => null) : Promise.resolve(null);
  }

  function close(refocus) {
    if (!card) return;
    const c = card;
    card = null;
    if (c.run) c.run.abort();
    stopClock(c);
    clearInterval(c.revCheck);
    const hadFocus = c.el.contains(document.activeElement);
    c.el.remove();
    setPressed(false);
    if (refocus && hadFocus && trigger()) trigger().focus();
  }

  function toggle() {
    if (card && card.itemId === curId()) close(true);
    else open();
  }

  // The panel is about to show `id`: a card for another item closes and its run is aborted.
  function onItemOpen(id) {
    if (card && card.itemId !== id) close(false);
  }

  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('keydown', onKey, true);
  if (global.AISettingsDialog && AISettingsDialog.onSaved) {
    AISettingsDialog.onSaved(() => { if (card && (card.state === 'setup' || card.state === 'error')) run(card); });
  }

  global.AISummarizer = {
    toggle,
    open,
    close,
    onItemOpen,
    isOpen: () => !!card,
    // exposed for QA
    _cache: cache,
    _card: () => card,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
