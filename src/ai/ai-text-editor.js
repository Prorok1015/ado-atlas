// AI text editor: the menu opened from a markdown editor's selection (bubble, ✦ toolbar button,
// Ctrl/Cmd+J), the translate submenu, the "set up AI" card, and the inline suggestion card that
// shows a result before anything is written (edit / acceptance criteria / test steps / titles).
// Pure logic lives in ai-edit-lib.js (AIEditLib). Reads at call time: aiProviderRegistry,
// LayerManager, AISettingsDialog, AIShared (consent, runs), AdoLib, App.state/App.prefs/App.backend,
// api, typeList, canCreateItem, setStatus, withLoad, refresh, openItem,
// denyOnForbidden. Loads after ai-edit-lib.js and the providers.
(function (global) {
  'use strict';

  const L = (k, fallback, p) => (typeof window !== 'undefined' && window.i18n) ? window.i18n.t(k, p) : fallback;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const K = () => global.AIEditLib;

  const VIEW_MARGIN = 8;
  const MENU_GAP = 6;
  const CHROME_ID = 'chrome-prompt-api';

  // Place the menu below the anchor, flip above when it doesn't fit, and clamp into the viewport.
  function computeMenuPosition(anchor, size, viewport) {
    const m = VIEW_MARGIN;
    const below = anchor.bottom + MENU_GAP;
    const above = anchor.top - MENU_GAP - size.height;
    let top;
    if (below + size.height <= viewport.height - m) top = below;
    else if (above >= m) top = above;
    else top = (viewport.height - anchor.bottom >= anchor.top) ? below : above;
    top = Math.max(m, Math.min(viewport.height - size.height - m, top));
    const left = Math.max(m, Math.min(viewport.width - size.width - m, anchor.left));
    return { left: Math.round(left), top: Math.round(top) };
  }

  function toRect(a) {
    if (a && typeof a.left === 'number') return { left: a.left, top: a.top, right: a.right ?? a.left, bottom: a.bottom ?? a.top };
    return { left: a.x, top: a.y, right: a.x, bottom: a.y };
  }

  // App-wide shortcut style ("Ctrl+J", localized; ⌘J on Mac).
  const keyLabel = k => (window.i18n && window.i18n.kbd ? window.i18n.kbd(k) : k.join('+'));
  const shortcutLabel = () => keyLabel(['mod', 'J']);

  // ---- Environment helpers ------------------------------------------------------------------
  function prefJson(key, fallback) {
    try {
      const v = global.App && App.prefs ? App.prefs.get(key) : null;
      return v ? JSON.parse(v) : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function prefSet(key, value) {
    try { if (global.App && App.prefs) App.prefs.set(key, value); } catch (_) { /* best-effort UI memory */ }
  }

  function notify(msg, err) {
    if (typeof global.setStatus === 'function') global.setStatus(msg, err);
  }

  function nid(id) {
    return global.App && App.backend ? App.backend.nid(id) : String(id).replace(/^\w+:/, '');
  }

  async function resolveProvider() {
    const reg = global.aiProviderRegistry;
    const ai = reg ? await reg.getActive() : null;
    if (!ai) return { ai: null, usable: false };
    return { ai, usable: (await ai.getAvailability()) === 'available' };
  }

  function providerInfo(ai) {
    if (!ai) return { short: '', model: '', cloud: false };
    if (ai.id === CHROME_ID) {
      return { short: L('ai.editor.provider.chromeShort', 'On device'), model: L('ai.editor.provider.chrome', 'Chrome built-in AI'), cloud: false };
    }
    const cfg = ai.config || {};
    const short = cfg.providerType === 'openai' ? 'OpenAI' : cfg.providerType === 'gemini' ? 'Gemini' : (ai.displayName || 'AI');
    return { short, model: cfg.modelName || ai.displayName || short, cloud: true };
  }

  // typeList skips hidden types, and "Test Case" is one in the stock processes, so ask ADO.
  async function testCaseTypeAvailable() {
    const list = typeof typeList !== 'undefined' && Array.isArray(typeList) ? typeList : [];
    if (list.some(t => t && t.name === K().TEST_CASE_TYPE)) return true;
    try {
      return typeof api !== 'undefined' && api.hasWorkItemType ? await api.hasWorkItemType(K().TEST_CASE_TYPE) : true;
    } catch (_) {
      return true;   // unknown: let the create call report the real error
    }
  }

  // The side-panel work item the editor belongs to, or null (comment editors elsewhere, no item).
  function itemContext(editor) {
    const S = global.App && App.state;
    if (!S || S.cur == null || !S.orig) return null;
    const inSide = editor && (editor === S.descEditor || editor === S.acEditor || (editor.container && editor.container.closest && editor.container.closest('#side')));
    if (!inSide) return null;
    const node = S.store && S.store.nodes ? S.store.nodes[S.cur] : null;
    const titleEl = document.getElementById('s_title');
    return {
      id: S.cur,
      type: node ? node.type : '',
      title: titleEl ? titleEl.value : (S.orig.title || ''),
      desc: S.descEditor ? S.descEditor.value : '',
      ac: S.acEditor ? S.acEditor.value : '',
      titleEl,
      acEditor: S.acEditor && S.orig.has_ac ? S.acEditor : null,
    };
  }

  function sameItem(id) {
    return !!(global.App && App.state && App.state.cur === id);
  }

  // ---- Popover (menu / setup) and submenu ----------------------------------------------------
  let popEl = null;       // menu or setup card, fixed-positioned
  let subEl = null;       // translate submenu
  let ctx = null;         // { editor, start, end, original, anchor, item }
  let openToken = 0;
  let keysBound = false;

  function makeLayer(id, cls) {
    const el = document.createElement('div');
    el.id = id;
    el.className = cls;
    el.style.display = 'none';
    // Buttons must not steal the textarea's focus/selection on click; inputs still need it.
    el.addEventListener('mousedown', e => {
      if (!e.target.closest('input, textarea, [contenteditable]')) e.preventDefault();
      e.stopPropagation();
    });
    el.addEventListener('mouseup', e => e.stopPropagation());
    document.body.appendChild(el);
    return el;
  }

  function ensureDom() {
    if (!popEl) popEl = makeLayer('ai-text-editor-popover', 'ai-text-editor-popover ai-pop');
    if (!subEl) subEl = makeLayer('ai-text-editor-sub', 'ai-text-editor-popover ai-pop ai-sub');
    if (!keysBound) {
      keysBound = true;
      window.addEventListener('keydown', onGlobalKey, true);
      document.addEventListener('mousedown', onOutsideMouseDown, true);
      window.addEventListener('scroll', onViewportChange, true);
      window.addEventListener('resize', onViewportChange);
    }
  }

  const shown = el => !!el && el.style.display !== 'none';
  function isOpen() { return shown(popEl); }

  function topLayer() {
    const lm = window.LayerManager;
    return lm && lm.stack.length ? lm.stack[lm.stack.length - 1].element : null;
  }

  // Capture phase: Escape closes only the innermost AI layer, before the app's global handler
  // (which would close the side panel) sees it.
  function onGlobalKey(e) {
    if (e.key !== 'Escape') return;
    const top = topLayer();
    if (shown(subEl) && (!top || top === subEl)) {
      e.preventDefault(); e.stopPropagation();
      closeSub(true);
    } else if (shown(popEl) && (!top || top === popEl)) {
      e.preventDefault(); e.stopPropagation();
      closeMenu();
    } else if (card && card.el.contains(document.activeElement) && (!top || top.contains(card.el))) {
      e.preventDefault(); e.stopPropagation();
      discardCard(true);
    }
  }
  function onOutsideMouseDown(e) {
    if (!isOpen()) return;
    if (popEl.contains(e.target) || subEl.contains(e.target)) return;
    if (e.target.closest && e.target.closest('.ai-selection-indicator, #ai-fmt-btn')) return;
    closeMenu();
  }
  // The menu follows its editor when an ancestor scrolls; it closes once the anchor leaves the
  // viewport, or on resize.
  function onViewportChange(e) {
    if (!isOpen()) return;
    if (e && e.type === 'scroll') {
      if (e.target && e.target.nodeType === 1 && (popEl.contains(e.target) || subEl.contains(e.target))) return;
      const ta = ctx && ctx.editor.textarea;
      if (ta && ta.isConnected && e.target !== ta) {
        const top = ta.getBoundingClientRect().top;
        const dy = top - ctx.taTop;
        if (Math.abs(dy) < 1) return;
        ctx.taTop = top;
        const a = ctx.anchor;
        ctx.anchor = { left: a.left, right: a.right, top: a.top + dy, bottom: a.bottom + dy };
        if (ctx.anchor.bottom > 0 && ctx.anchor.top < window.innerHeight) {
          closeSub(false);
          popEl.style.top = `${Math.round(parseFloat(popEl.style.top) + dy)}px`;
          return;
        }
      } else if (ta && e.target === ta) {
        return;
      }
    }
    closeMenu();
  }

  function place(el, anchorRect) {
    el.style.right = '';
    el.style.visibility = 'hidden';
    el.style.display = 'block';
    const pos = computeMenuPosition(anchorRect, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.style.visibility = '';
  }

  function showPop(anchorRect) {
    place(popEl, anchorRect);
    if (window.LayerManager) window.LayerManager.open(popEl, null, { isPopover: true });
  }

  function closeSub(focusTrigger) {
    if (!shown(subEl)) return;
    subEl.style.display = 'none';
    if (window.LayerManager) window.LayerManager.close(subEl);
    const trig = popEl && popEl.querySelector('[data-act="translate"]');
    if (trig) {
      trig.setAttribute('aria-expanded', 'false');
      if (focusTrigger) trig.focus();
    }
  }

  function closeMenu() {
    openToken++;
    closeSub(false);
    if (shown(popEl)) {
      popEl.style.display = 'none';
      if (window.LayerManager) window.LayerManager.close(popEl);   // restores focus to the trigger
    }
    ctx = null;
  }

  // ---- Menu ---------------------------------------------------------------------------------
  const EDIT_ITEMS = [
    { act: 'fix', icon: 'check', key: 'ai.editor.action.fix', label: 'Fix grammar', num: 1 },
    { act: 'professional', icon: 'type', key: 'ai.editor.action.professional', label: 'Make professional', num: 2 },
    { act: 'shorten', icon: 'minus', key: 'ai.editor.action.shorten', label: 'Shorten', num: 3 },
    { act: 'expand', icon: 'plus', key: 'ai.editor.action.expand', label: 'Expand', num: 4 },
  ];
  const ITEM_ACTIONS = {
    acceptance: { icon: 'check-square', key: 'ai.editor.action.acceptance', label: 'Write acceptance criteria' },
    testSteps: { icon: 'flask', key: 'ai.editor.action.testSteps', label: 'Write test steps' },
    userStory: { icon: 'user', key: 'ai.editor.action.userStory', label: 'Rewrite as user story' },
    title: { icon: 'heading', key: 'ai.editor.action.title', label: 'Suggest a title' },
  };

  function menuItem({ act, icon, label, right = '', disabled = false, hint = '', extra = '' }) {
    return `<button type="button" class="ai-item" role="menuitem" tabindex="-1" data-act="${esc(act)}"${disabled ? ' aria-disabled="true"' : ''}${extra}>`
      + `<ui-icon name="${esc(icon)}"></ui-icon><span class="ai-item-l">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span>`
      + (right ? `<span class="ai-item-r">${right}</span>` : '') + '</button>';
  }

  function renderMenu(ai) {
    const hasText = !!ctx.original.trim();
    const item = ctx.item;
    const recent = prefJson('aiRecentPrompts', []).filter(x => typeof x === 'string').slice(0, 5);
    const info = providerInfo(ai);
    let html = `<div class="ai-ask"><ui-icon name="sparkles"></ui-icon>`
      + `<input type="text" tabindex="-1" class="ai-ask-in" placeholder="${esc(L('ai.editor.ask.placeholder', 'Ask AI to edit… e.g. “make it a checklist”'))}" aria-label="${esc(L('ai.editor.ask.label', 'Ask AI'))}"${hasText ? '' : ' disabled'}>`
      + `<span class="ai-kbd">${esc(shortcutLabel())}</span></div>`;
    if (recent.length && hasText) {
      html += `<div class="ai-sec" role="presentation">${esc(L('ai.editor.section.recent', 'Recent'))}</div>`;
      html += recent.map((r, i) => menuItem({ act: 'recent', icon: 'clock', label: r, extra: ` data-i="${i}"` })).join('');
    }
    html += `<div class="ai-sec" role="presentation">${esc(L('ai.editor.section.edit', 'Edit selection'))}</div>`;
    html += EDIT_ITEMS.map(a => menuItem({ act: a.act, icon: a.icon, label: L(a.key, a.label), right: String(a.num), disabled: !hasText })).join('');
    html += menuItem({ act: 'translate', icon: 'globe', label: L('ai.editor.action.translate', 'Translate'), right: '▸', disabled: !hasText, extra: ' aria-haspopup="menu" aria-expanded="false"' });
    if (item) {
      const rows = [];
      if (item.acEditor) rows.push(menuItem({ act: 'acceptance', icon: ITEM_ACTIONS.acceptance.icon, label: L(ITEM_ACTIONS.acceptance.key, ITEM_ACTIONS.acceptance.label) }));
      if (K().canWriteTestSteps(item.type)) {
        const noType = ctx.hasTestCase === false;
        rows.push(menuItem({ act: 'testSteps', icon: ITEM_ACTIONS.testSteps.icon, label: L(ITEM_ACTIONS.testSteps.key, ITEM_ACTIONS.testSteps.label), disabled: noType,
          hint: noType ? L('ai.editor.steps.noType', 'This project has no “Test Case” work item type.') : '' }));
      }
      rows.push(menuItem({ act: 'userStory', icon: ITEM_ACTIONS.userStory.icon, label: L(ITEM_ACTIONS.userStory.key, ITEM_ACTIONS.userStory.label), disabled: !hasText && !item.title.trim() }));
      if (item.titleEl && !item.titleEl.disabled) rows.push(menuItem({ act: 'title', icon: ITEM_ACTIONS.title.icon, label: L(ITEM_ACTIONS.title.key, ITEM_ACTIONS.title.label) }));
      if (rows.length) html += `<div class="ai-sec" role="presentation">${esc(L('ai.editor.section.item', 'For this work item'))}</div>` + rows.join('');
    }
    html += `<div class="ai-foot"><span class="ai-dot" aria-hidden="true"></span><span class="ai-foot-l">${esc(info.model)} · ${esc(info.cloud ? L('ai.editor.foot.cloud', 'cloud') : L('ai.editor.foot.device', 'on device'))}</span>`
      + `<button type="button" class="ai-link" role="menuitem" tabindex="-1" data-act="settings">${esc(L('ai.editor.foot.settings', 'AI settings'))}</button></div>`;
    popEl.className = 'ai-text-editor-popover ai-pop ai-menu';
    popEl.setAttribute('role', 'menu');
    popEl.setAttribute('aria-label', L('ai.editor.title', 'AI text editing'));
    popEl.innerHTML = html;
    popEl.onclick = onMenuClick;
    popEl.onkeydown = onMenuKey;
    popEl.onmousemove = e => {
      const b = e.target.closest('.ai-item, .ai-link');
      if (b && document.activeElement !== b && !popEl.querySelector('.ai-ask-in:focus')) b.focus({ preventScroll: true });
    };
  }

  const menuItems = () => [...popEl.querySelectorAll('.ai-item, .ai-link')].filter(b => b.getAttribute('aria-disabled') !== 'true');

  function focusMenuItem(i) {
    const items = menuItems();
    if (!items.length) return;
    items[(i + items.length) % items.length].focus();
  }

  function onMenuClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    e.preventDefault();
    activate(b);
  }

  function onMenuKey(e) {
    const ask = popEl.querySelector('.ai-ask-in');
    const inAsk = e.target === ask;
    const items = menuItems();
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); inAsk ? focusMenuItem(0) : focusMenuItem(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (inAsk) focusMenuItem(-1); else if (i <= 0 && ask && !ask.disabled) ask.focus(); else focusMenuItem(i - 1); }
    else if (e.key === 'Home' && !inAsk) { e.preventDefault(); focusMenuItem(0); }
    else if (e.key === 'End' && !inAsk) { e.preventDefault(); focusMenuItem(-1); }
    else if (e.key === 'Tab') { e.preventDefault(); if (inAsk) focusMenuItem(0); else if (ask && !ask.disabled) ask.focus(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (inAsk) { if (ask.value.trim()) runCustom(ask.value); }
      else if (i >= 0) activate(items[i]);
    }
    else if (e.key === ' ' && !inAsk && i >= 0) { e.preventDefault(); activate(items[i]); }
    else if (e.key === 'ArrowRight' && !inAsk && items[i] && items[i].dataset.act === 'translate') { e.preventDefault(); openSub(); }
    else if (!inAsk && !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      const b = popEl.querySelector(`[data-act="${EDIT_ITEMS[+e.key - 1].act}"]`);
      if (b && b.getAttribute('aria-disabled') !== 'true') activate(b);
    }
    else if (!inAsk && ask && !ask.disabled && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      ask.focus();   // typing on an item starts a custom instruction; the key lands in the input
    }
  }

  function activate(b) {
    const act = b.dataset.act;
    if (act === 'settings') { closeMenu(); if (window.AISettingsDialog) window.AISettingsDialog.open(); return; }
    if (act === 'translate') { openSub(); return; }
    if (act === 'recent') {
      const r = prefJson('aiRecentPrompts', [])[+b.dataset.i];
      if (r) runCustom(r);
      return;
    }
    const c = ctx;
    closeMenu();
    if (!c) return;
    if (ITEM_ACTIONS[act] && act !== 'userStory') { openCard(act, c); return; }
    openCard('edit', c, { mode: act });
  }

  function runCustom(text) {
    const instruction = String(text || '').trim();
    if (!instruction || !ctx) return;
    prefSet('aiRecentPrompts', JSON.stringify(K().pushRecent(prefJson('aiRecentPrompts', []), instruction, 5)));
    const c = ctx;
    closeMenu();
    openCard('edit', c, { mode: 'custom', instruction });
  }

  // ---- Translate submenu --------------------------------------------------------------------
  let subState = null;   // { query, list, idx, detected }

  function openSub() {
    if (!ctx || !popEl) return;
    const trig = popEl.querySelector('[data-act="translate"]');
    subState = { query: '', idx: 0, detected: K().detectLanguage(ctx.original) };
    subEl.setAttribute('role', 'menu');
    subEl.setAttribute('aria-label', L('ai.editor.translate.label', 'Translate to'));
    subEl.innerHTML = `<input type="text" tabindex="-1" class="ai-sub-in" placeholder="${esc(L('ai.editor.translate.search', 'Search language…'))}" aria-label="${esc(L('ai.editor.translate.search', 'Search language…'))}" aria-controls="ai-sub-list"><div class="ai-sub-list" id="ai-sub-list"></div>`;
    renderSubList();
    const input = subEl.querySelector('.ai-sub-in');
    input.oninput = () => { subState.query = input.value; subState.idx = 0; renderSubList(); };
    input.onkeydown = onSubKey;
    subEl.onclick = e => {
      const b = e.target.closest('[data-lang]');
      if (b) { e.preventDefault(); pickLanguage(b.dataset.lang); }
    };
    subEl.onmousemove = e => {
      const b = e.target.closest('[data-lang]');
      if (b && +b.dataset.i !== subState.idx) { subState.idx = +b.dataset.i; markSub(); }
    };
    subEl.style.visibility = 'hidden';
    subEl.style.display = 'flex';
    const m = popEl.getBoundingClientRect(), t = trig.getBoundingClientRect();
    const w = subEl.offsetWidth, h = subEl.offsetHeight;
    let left = m.right + 4;
    if (left + w > window.innerWidth - VIEW_MARGIN) left = Math.max(VIEW_MARGIN, m.left - 4 - w);
    const top = Math.max(VIEW_MARGIN, Math.min(window.innerHeight - h - VIEW_MARGIN, t.top - 4));
    subEl.style.left = `${Math.round(left)}px`;
    subEl.style.top = `${Math.round(top)}px`;
    subEl.style.visibility = '';
    trig.setAttribute('aria-expanded', 'true');
    if (window.LayerManager) window.LayerManager.open(subEl, null, { isPopover: true });
    input.focus();
  }

  function subRows() {
    const recentCodes = prefJson('aiTranslateRecent', []).filter(c => K().language(c)).slice(0, 3);
    const recent = recentCodes.map(c => K().language(c));
    const rest = K().LANGUAGES.filter(l => !recentCodes.includes(l.code));
    const q = subState.query;
    return { recent: K().filterLanguages(q, recent), rest: K().filterLanguages(q, rest) };
  }

  function renderSubList() {
    const { recent, rest } = subRows();
    subState.list = [...recent, ...rest];
    const row = (l, i) => `<button type="button" class="ai-item" role="menuitem" tabindex="-1" id="ai-lang-${l.code}" data-lang="${l.code}" data-i="${i}" lang="${l.code}">`
      + `<span class="ai-item-l">${esc(l.name)}</span><span class="ai-item-r">${l.code === subState.detected ? esc(L('ai.editor.translate.detected', 'detected')) : ''}</span></button>`;
    let html = '';
    if (recent.length) html += `<div class="ai-sec" role="presentation">${esc(L('ai.editor.translate.lastUsed', 'Last used'))}</div>` + recent.map((l, i) => row(l, i)).join('');
    if (rest.length) html += `<div class="ai-sec" role="presentation">${esc(L('ai.editor.translate.all', 'All languages'))}</div>` + rest.map((l, i) => row(l, i + recent.length)).join('');
    if (!subState.list.length) html = `<div class="ai-empty">${esc(L('ai.editor.translate.none', 'No matching language'))}</div>`;
    subEl.querySelector('.ai-sub-list').innerHTML = html;
    markSub();
  }

  function markSub() {
    const input = subEl.querySelector('.ai-sub-in');
    subEl.querySelectorAll('[data-lang]').forEach(b => {
      const on = +b.dataset.i === subState.idx;
      b.classList.toggle('hot', on);
      const r = b.querySelector('.ai-item-r');
      const det = b.dataset.lang === subState.detected ? L('ai.editor.translate.detected', 'detected') : '';
      r.innerHTML = on ? `${det ? esc(det) + ' ' : ''}<span class="ai-kbd">${esc(keyLabel(['enter']))}</span>` : esc(det);
      if (on) { input.setAttribute('aria-activedescendant', b.id); b.scrollIntoView({ block: 'nearest' }); }
    });
  }

  function onSubKey(e) {
    const n = subState.list.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (n) { subState.idx = (subState.idx + 1) % n; markSub(); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (n) { subState.idx = (subState.idx - 1 + n) % n; markSub(); } }
    else if (e.key === 'Enter') { e.preventDefault(); const l = subState.list[subState.idx]; if (l) pickLanguage(l.code); }
    else if (e.key === 'ArrowLeft' && !e.target.value) { e.preventDefault(); closeSub(true); }
    else if (e.key === 'Tab') e.preventDefault();
  }

  function pickLanguage(code) {
    prefSet('aiTranslateRecent', JSON.stringify(K().pushRecent(prefJson('aiTranslateRecent', []), code, 3)));
    const c = ctx;
    closeMenu();
    if (c) openCard('edit', c, { mode: 'translate', target: code });
  }

  // ---- Set-up card --------------------------------------------------------------------------
  function renderSetup(onReady) {
    popEl.className = 'ai-text-editor-popover ai-pop ai-setup';
    popEl.setAttribute('role', 'dialog');
    popEl.setAttribute('aria-labelledby', 'ai-setup-h');
    popEl.removeAttribute('aria-label');
    popEl.onkeydown = null;
    popEl.onmousemove = null;
    popEl.innerHTML = `<h3 id="ai-setup-h">${esc(L('ai.editor.setup.title', 'Choose an AI model to use these actions'))}</h3>`
      + `<p>${esc(L('ai.editor.setup.intro', 'Pick one once — it is used for every AI action in ADO Atlas.'))}</p>`
      + `<div class="ai-opt"><ui-icon name="monitor" class="ai-opt-ic ok"></ui-icon><div class="ai-opt-t"><b>${esc(L('ai.editor.setup.device', 'On this device'))} <span class="ai-tag">${esc(L('ai.editor.setup.deviceTag', 'free · private'))}</span></b>`
      + `<span>${esc(L('ai.editor.setup.deviceText', 'Chrome’s built-in AI. Text never leaves your computer. Needs a one-time model download.'))}</span><div class="ai-opt-msg" role="status" aria-live="polite"></div></div>`
      + `<button type="button" class="ai-btn primary" data-setup="device">${esc(L('ai.editor.setup.enable', 'Enable'))}</button></div>`
      + `<div class="ai-opt"><ui-icon name="cloud" class="ai-opt-ic"></ui-icon><div class="ai-opt-t"><b>${esc(L('ai.editor.setup.cloud', 'Cloud'))}</b>`
      + `<span>${esc(L('ai.editor.setup.cloudText', 'OpenAI or Google Gemini with your own API key. Better quality; selected text is sent to that provider.'))}</span></div>`
      + `<button type="button" class="ai-btn" data-setup="cloud">${esc(L('ai.editor.setup.setUp', 'Set up'))}</button></div>`
      + `<div class="ai-setup-foot">${esc(L('ai.editor.setup.foot', 'Change this later in Settings → AI.'))}</div>`;
    popEl.onclick = e => {
      const b = e.target.closest('[data-setup]');
      if (!b) return;
      e.preventDefault();
      if (b.dataset.setup === 'cloud') {
        closeMenu();
        if (window.AISettingsDialog) window.AISettingsDialog.open();
      } else {
        enableOnDevice(b, onReady);
      }
    };
  }

  async function enableOnDevice(btn, onReady) {
    const msgEl = popEl.querySelector('.ai-opt-msg');
    const say = (t, err) => {
      msgEl.textContent = t;
      msgEl.classList.toggle('err', !!err);
      const over = popEl.getBoundingClientRect().bottom - (window.innerHeight - VIEW_MARGIN);
      if (over > 0) popEl.style.top = `${Math.max(VIEW_MARGIN, parseFloat(popEl.style.top) - over)}px`;
    };
    const token = openToken;
    const reg = global.aiProviderRegistry;
    const chromeAi = reg ? reg.getAll().find(p => p.id === CHROME_ID) : null;
    if (!chromeAi || !chromeAi.isSupported()) { say(L('ai.editor.setup.unavailable', 'Chrome’s built-in AI isn’t available in this browser or on this device. Use a cloud provider instead.'), true); return; }
    btn.disabled = true;
    try {
      say(L('ai.editor.setup.checking', 'Checking Chrome’s built-in AI…'));
      let avail = await chromeAi.getAvailability();
      if (token !== openToken) return;
      if (avail === 'downloadable' || avail === 'downloading') {
        say(avail === 'downloading' ? L('ai.editor.setup.downloadingNow', 'Chrome is already downloading the model. This can take a few minutes; keep this tab open.')
          : L('ai.editor.setup.downloading', 'Downloading the on-device model… {pct}%', { pct: 0 }));
        await chromeAi.ensureReady(p => { if (token === openToken) say(L('ai.editor.setup.downloading', 'Downloading the on-device model… {pct}%', { pct: Math.round(p * 100) })); });
        if (token !== openToken) return;
        avail = await chromeAi.getAvailability();
      }
      if (avail !== 'available') { say(L('ai.editor.setup.unavailable', 'Chrome’s built-in AI isn’t available in this browser or on this device. Use a cloud provider instead.'), true); btn.disabled = false; return; }
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) await chrome.storage.local.set({ ai_selected_provider: CHROME_ID });
      if (token === openToken) onReady(chromeAi);
    } catch (e) {
      if (token !== openToken) return;
      say(L('ai.editor.setup.failed', 'Could not enable on-device AI: {error}', { error: (e && e.message) || String(e) }), true);
      btn.disabled = false;
    }
  }

  // Shows the setup card at `anchorRect`; resolves once a provider is usable (or never).
  function showSetup(anchorRect, onReady) {
    ensureDom();
    closeMenu();
    const token = ++openToken;
    renderSetup(ai => {
      if (token !== openToken) return;
      onReady(ai);
    });
    showPop(anchorRect);
  }

  // ---- Public: open the menu ----------------------------------------------------------------
  // c = { editor, start, end, anchor }
  async function open(c) {
    if (!c || !c.editor) return;
    ensureDom();
    closeMenu();
    const token = ++openToken;
    const ta = c.editor.textarea;
    const next = { editor: c.editor, start: c.start, end: c.end, original: ta.value.slice(c.start, c.end), anchor: toRect(c.anchor) };
    next.item = itemContext(c.editor);
    if (!next.original.trim() && !next.item) return;
    next.taTop = ta.getBoundingClientRect().top;
    const tcCheck = next.item && K().canWriteTestSteps(next.item.type) ? testCaseTypeAvailable() : null;
    const { ai, usable } = await resolveProvider();
    if (token !== openToken) return;
    const dy = ta.getBoundingClientRect().top - next.taTop;   // scrolled while waiting
    next.taTop += dy;
    next.anchor = { ...next.anchor, top: next.anchor.top + dy, bottom: next.anchor.bottom + dy };
    ctx = next;
    if (!usable) {
      renderSetup(readyAi => {
        if (token !== openToken || !ctx) return;
        const anchor = ctx.anchor;
        renderMenu(readyAi);
        place(popEl, anchor);
        focusMenuItem(0);
      });
      showPop(ctx.anchor);
      return;
    }
    renderMenu(ai);
    showPop(ctx.anchor);
    if (tcCheck) tcCheck.then(v => {
      if (token !== openToken || !ctx) return;
      ctx.hasTestCase = v;
      const b = popEl.querySelector('[data-act="testSteps"]');
      if (v === false && b) {
        b.setAttribute('aria-disabled', 'true');
        b.querySelector('.ai-item-l').insertAdjacentHTML('beforeend', `<small>${esc(L('ai.editor.steps.noType', 'This project has no “Test Case” work item type.'))}</small>`);
        if (document.activeElement === b) focusMenuItem(0);
      }
    });
    setTimeout(() => {
      if (token !== openToken) return;
      const ask = popEl.querySelector('.ai-ask-in');
      if (ctx.original.trim()) focusMenuItem(0);
      else if (ask && !ask.disabled) ask.focus();
      else focusMenuItem(0);
    }, 20);
  }

  // ---- Suggestion card ----------------------------------------------------------------------
  let card = null;

  const KIND_META = {
    edit: { icon: 'sparkles' },
    acceptance: { icon: 'check-square' },
    testSteps: { icon: 'flask' },
    title: { icon: 'heading' },
  };

  function editLabel(card) {
    if (card.mode === 'translate') {
      const l = K().language(card.target);
      return L('ai.editor.action.translateTo', 'Translate to {lang}', { lang: l ? l.name : card.target });
    }
    if (card.mode === 'custom') return card.instruction.length > 60 ? card.instruction.slice(0, 57) + '…' : card.instruction;
    const a = EDIT_ITEMS.find(x => x.act === card.mode) || (ITEM_ACTIONS[card.mode] && { key: ITEM_ACTIONS[card.mode].key, label: ITEM_ACTIONS[card.mode].label });
    return a ? L(a.key, a.label) : card.mode;
  }

  function cardTitle(c) {
    if (c.kind === 'edit') return editLabel(c);
    const a = ITEM_ACTIONS[c.kind];
    return L(a.key, a.label);
  }

  function btn(act, label, cls = '', extra = '') {
    return `<button type="button" class="ai-btn ${cls}" data-card="${act}"${extra}>${label}</button>`;
  }
  const discardBtn = () => btn('discard', `${esc(L('ai.editor.btn.discard', 'Discard'))} <span class="ai-kbd">${esc(keyLabel(['esc']))}</span>`, 'ghost push');

  // kind: edit | acceptance | testSteps | title. c: selection context. o: { mode, target, instruction }
  function openCard(kind, c, o = {}) {
    discardCard(false);
    const item = c.item || itemContext(c.editor);
    if (kind !== 'edit' && !item) return;
    const el = document.createElement('div');
    el.className = 'ai-card';
    el.setAttribute('role', 'dialog');
    el.tabIndex = -1;
    card = {
      el, kind, editor: c.editor, start: c.start, end: c.end, original: c.original || '',
      mode: o.mode || kind, target: o.target, instruction: o.instruction || '',
      item, itemId: item ? item.id : null, hasTestCase: c.hasTestCase, attempt: 0, refine: null, result: '', tab: null, run: null, ai: null,
    };
    el.setAttribute('aria-label', cardTitle(card));
    el.innerHTML = `<div class="ai-card-h"><ui-icon name="${KIND_META[kind].icon}" class="ai-card-ic"></ui-icon><span class="ai-card-t"></span><span class="ai-tabs" role="tablist"></span><span class="ai-card-r"></span></div>`
      + '<div class="ai-card-b" aria-live="polite"></div><div class="ai-card-acts"></div><div class="ai-card-x"></div>';
    el.querySelector('.ai-card-t').textContent = cardTitle(card);
    el.addEventListener('click', onCardClick);
    el.addEventListener('keydown', onCardKey);
    el.addEventListener('change', onCardChange);
    c.editor.container.appendChild(el);
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
    runCard(card);
  }

  function discardCard(refocus) {
    if (!card) return;
    const c = card;
    card = null;
    if (c.run) c.run.abort();
    clearInterval(c.timer);
    const hadFocus = c.el.contains(document.activeElement);
    c.el.remove();
    if (refocus && hadFocus && c.editor.textarea.isConnected && c.editor.isEditMode) c.editor.textarea.focus();
  }

  function setRight(c, text) {
    c.el.querySelector('.ai-card-r').textContent = text;
  }

  function tickClock(c) {
    const source = c.kind === 'acceptance' ? L('ai.editor.ac.source', 'from description')
      : c.kind === 'testSteps' ? L('ai.editor.steps.source', 'from description and acceptance criteria') : '';
    const secs = ((c.endedAt || Date.now()) - c.startedAt) / 1000;
    const prov = c.ai ? `${providerInfo(c.ai).short} · ${secs.toFixed(1)} s` : '';
    setRight(c, [source, prov].filter(Boolean).join(' · '));
  }

  function buildRequest(c) {
    const nonce = Math.random().toString(36).slice(2, 15);
    const lib = K();
    const item = c.item ? { ...c.item, ...(itemContext(c.editor) || {}) } : null;
    if (c.kind === 'acceptance') return lib.buildAcceptancePrompt(item, { nonce });
    if (c.kind === 'testSteps') return lib.buildTestStepsPrompt(item, { nonce });
    if (c.kind === 'title') return lib.buildTitlePrompt(item, { nonce });
    const text = c.original.trim() || (item ? item.title : '');
    return lib.buildEditPrompt(c.mode, text, { nonce, target: c.target, instruction: c.instruction, title: item && item.title, refine: c.refine });
  }

  async function runCard(c) {
    if (c.run) c.run.abort();
    const myRun = global.AIShared.startRun();
    c.run = myRun;
    c.result = '';
    renderRunning(c);
    try {
      const { ai, usable } = await resolveProvider();
      if (card !== c || c.run !== myRun) return;
      if (!usable) {
        const r = c.el.getBoundingClientRect();
        showSetup({ left: r.left + 12, right: r.left + 12, top: r.top, bottom: r.top + 24 }, () => { closeMenu(); if (card === c) runCard(c); });
        renderError(c, L('ai.editor.setup.title', 'Choose an AI model to use these actions'));
        return;
      }
      const ok = await global.AIShared.confirmCloudUse(ai);
      if (card !== c || c.run !== myRun) return;
      if (!ok) { discardCard(true); return; }
      c.ai = ai;
      c.startedAt = Date.now();
      c.endedAt = 0;
      clearInterval(c.timer);
      c.timer = setInterval(() => tickClock(c), 100);
      tickClock(c);
      const req = buildRequest(c);
      // One action = one model call = one timer; it is the run's first call, so on-device gets the
      // longer first-call limit.
      const call = global.AIShared.withCallTimeout(myRun.signal, global.AIShared.callTimeoutFor(ai, true));
      const opts = { signal: call.signal, temperature: c.attempt > 0 ? 0.7 : 0.2 };
      if (req.schema) opts.responseConstraint = req.schema;
      let raw;
      try {
        if (c.kind === 'edit' && typeof ai.promptStream === 'function') {
          raw = await global.AIShared.raceSignal(ai.promptStream(req.system, req.user, { ...opts, onChunk: t => { if (card === c && c.run === myRun) renderStreaming(c, t); } }), call.signal);
        } else {
          raw = await global.AIShared.raceSignal(ai.prompt(req.system, req.user, opts), call.signal);
        }
      } finally {
        call.dispose();
        if (call.timedOut) myRun.timedOut = true;
      }
      if (card !== c || c.run !== myRun) return;
      finishClock(c);
      await renderDone(c, raw);
    } catch (err) {
      if (card !== c || c.run !== myRun) return;
      finishClock(c);
      if (myRun.timedOut) { renderError(c, L('ai.editor.timeout', 'The AI did not answer in time. Try again.')); return; }
      if (err && err.name === 'AbortError') return;
      console.error('AITextEditor action failed:', err);
      renderError(c, L('ai.editor.failed', 'AI request failed: {error}', { error: (err && err.message) || String(err) }));
    } finally {
      if (c.run === myRun) c.run = null;
    }
  }

  function finishClock(c) {
    clearInterval(c.timer);
    c.endedAt = Date.now();
    tickClock(c);
  }

  const bodyEl = c => c.el.querySelector('.ai-card-b');
  const actsEl = c => c.el.querySelector('.ai-card-acts');
  const extraEl = c => c.el.querySelector('.ai-card-x');

  function renderRunning(c) {
    c.el.classList.add('running');
    c.el.querySelector('.ai-tabs').innerHTML = '';
    const msg = c.kind === 'testSteps' ? L('ai.editor.steps.generating', 'Writing test steps…') : L('ai.editor.processing', 'AI is working…');
    bodyEl(c).innerHTML = `<div class="ai-loading" role="status"><span class="spin"></span><span>${esc(msg)}</span></div>`;
    actsEl(c).innerHTML = discardBtn();
    extraEl(c).innerHTML = '';
    setRight(c, '');
  }

  function renderStreaming(c, text) {
    bodyEl(c).innerHTML = `<div class="ai-text"></div>`;
    const t = bodyEl(c).firstChild;
    t.textContent = K().cleanResult(text);
    const cur = document.createElement('span');
    cur.className = 'ai-cursor';
    cur.setAttribute('aria-hidden', 'true');
    t.appendChild(cur);
  }

  function renderError(c, msg) {
    c.el.classList.remove('running');
    c.el.querySelector('.ai-tabs').innerHTML = '';
    bodyEl(c).innerHTML = `<div class="ai-note err" role="alert"></div>`;
    bodyEl(c).firstChild.textContent = msg;
    actsEl(c).innerHTML = btn('retry', esc(L('ai.editor.btn.retry', 'Try again'))) + discardBtn();
    extraEl(c).innerHTML = '';
  }

  function cardNote(c, msg, err) {
    let n = c.el.querySelector('.ai-card-note');
    if (!n) {
      n = document.createElement('div');
      n.className = 'ai-card-note';
      n.setAttribute('role', 'status');
      c.el.insertBefore(n, actsEl(c));
    }
    n.textContent = msg;
    n.classList.toggle('err', !!err);
  }

  function focusPrimary(c) {
    if (!c.el.contains(document.activeElement) && document.activeElement !== document.body) return;
    const p = c.el.querySelector('.ai-btn.primary:not([disabled])') || c.el.querySelector('.ai-btn');
    if (p) p.focus({ preventScroll: true });
  }

  async function renderDone(c, raw) {
    c.el.classList.remove('running');
    if (c.kind === 'edit') renderEditResult(c, raw);
    else if (c.kind === 'acceptance') renderAcceptance(c, raw);
    else if (c.kind === 'testSteps') await renderTestSteps(c, raw);
    else if (c.kind === 'title') renderTitles(c, raw);
    if (card !== c) return;
    c.el.scrollIntoView({ block: 'nearest' });
    focusPrimary(c);
  }

  // ---- edit kind ----
  function renderEditResult(c, raw) {
    const result = K().cleanResult(raw);
    if (!result) { renderError(c, L('ai.editor.empty', 'The AI returned an empty answer.')); return; }
    c.result = result;
    const unchanged = result === c.original.trim();
    const diffable = c.mode !== 'translate' && c.mode !== 'userStory' && !!c.original.trim();
    if (!c.tab) c.tab = diffable ? 'changes' : 'result';
    if (!diffable) c.tab = 'result';
    c.el.querySelector('.ai-tabs').innerHTML = diffable
      ? ['changes', 'result'].map(t => `<button type="button" role="tab" class="ai-tab${c.tab === t ? ' on' : ''}" aria-selected="${c.tab === t}" data-card="tab" data-tab="${t}">${esc(t === 'changes' ? L('ai.editor.tab.changes', 'Changes') : L('ai.editor.tab.result', 'Result'))}</button>`).join('')
      : '';
    renderEditBody(c);
    const replaceLabel = c.original ? L('ai.editor.btn.replace', 'Replace') : L('ai.editor.btn.insert', 'Insert');
    actsEl(c).innerHTML = btn('replace', esc(replaceLabel), 'primary', unchanged ? ' disabled' : '')
      + (c.original ? btn('insert', esc(L('ai.editor.btn.insertBelow', 'Insert below'))) : '')
      + btn('retry', esc(L('ai.editor.btn.retry', 'Try again')))
      + discardBtn();
    extraEl(c).innerHTML = `<div class="ai-refine"><input type="text" class="ai-refine-in" placeholder="${esc(L('ai.editor.refine.placeholder', 'Refine… e.g. “shorter”, “more formal”'))}" aria-label="${esc(L('ai.editor.refine.label', 'Refine the suggestion'))}"><span class="ai-kbd">${esc(keyLabel(['enter']))}</span></div>`;
    if (unchanged) cardNote(c, L('ai.editor.noChange', 'AI suggested no changes.'));
  }

  function renderEditBody(c) {
    const b = bodyEl(c);
    b.innerHTML = '<div class="ai-text"></div>';
    const t = b.firstChild;
    if (c.tab === 'changes') {
      t.innerHTML = K().wordDiff(c.original.trim(), c.result).map(s =>
        s.type === 'eq' ? esc(s.text) : `<${s.type}>${esc(s.text)}</${s.type}>`).join('');
    } else {
      t.textContent = c.result;
    }
  }

  function applyEdit(c, below) {
    const ed = c.editor, ta = ed.textarea;
    if (!ta.isConnected || ta.disabled || ta.value.slice(c.start, c.end) !== c.original) {
      cardNote(c, L('ai.editor.stale', 'The text changed while AI was working, so nothing was replaced.'), true);
      return;
    }
    let ok;
    if (below) {
      const sep = /\n\s*$/.test(c.original) ? '\n' : '\n\n';
      ok = ed.replaceRange(c.end, c.end, '', sep + c.result + (/\n\s*$/.test(c.original) ? '\n' : ''));
    } else {
      ok = ed.replaceRange(c.start, c.end, c.original, c.original ? K().preserveWhitespace(c.original, c.result) : c.result);
    }
    if (ok === false) { cardNote(c, L('ai.editor.stale', 'The text changed while AI was working, so nothing was replaced.'), true); return; }
    discardCard(false);
  }

  // ---- acceptance kind ----
  const checklistOn = () => {
    try { return global.App && App.prefs ? App.prefs.get('aiAcChecklist') !== '0' : true; } catch (_) { return true; }
  };

  function renderAcceptance(c, raw) {
    const md = K().formatCriteria(K().cleanResult(raw), false);
    if (!md) { renderError(c, L('ai.editor.empty', 'The AI returned an empty answer.')); return; }
    c.result = md;
    renderAcceptanceBody(c);
    actsEl(c).innerHTML = btn('addAc', esc(L('ai.editor.ac.add', 'Add to acceptance criteria')), 'primary')
      + btn('retry', esc(L('ai.editor.btn.retry', 'Try again'))) + discardBtn();
    extraEl(c).innerHTML = '';
  }

  function renderAcceptanceBody(c) {
    const on = checklistOn();
    const md = K().formatCriteria(c.result, on);
    const b = bodyEl(c);
    b.innerHTML = '<div class="ai-md"></div>'
      + `<label class="ai-chk"><input type="checkbox" data-card="checklist"${on ? ' checked' : ''}> ${esc(L('ai.editor.ac.checklist', 'Use a checklist (- [ ]) so items can be ticked off'))}</label>`;
    const view = b.firstChild;
    if (global.AdoLib && AdoLib.mdToHtml) view.innerHTML = AdoLib.mdToHtml(md, { allowImages: false });
    else view.textContent = md;
  }

  function addAcceptance(c) {
    if (!sameItem(c.itemId)) { cardNote(c, L('ai.editor.itemChanged', 'The side panel now shows another work item. Discard this suggestion and try again.'), true); return; }
    const ac = global.App && App.state ? App.state.acEditor : null;
    if (!ac || !ac.textarea.isConnected) { cardNote(c, L('ai.editor.ac.unavailable', 'This work item has no acceptance criteria field.'), true); return; }
    const text = K().formatCriteria(c.result, checklistOn());
    const existing = ac.value;
    let ok;
    if (!existing.trim()) ok = ac.replaceRange(0, existing.length, existing, text);
    else ok = ac.replaceRange(existing.length, existing.length, '', (existing.endsWith('\n') ? '\n' : '\n\n') + text);
    if (ok === false) { cardNote(c, L('ai.editor.stale', 'The text changed while AI was working, so nothing was replaced.'), true); return; }
    discardCard(false);
    ac.container.scrollIntoView({ block: 'nearest' });
    notify(L('ai.editor.ac.added', 'Added to acceptance criteria. Not saved yet.'));
  }

  // ---- test steps kind ----
  async function renderTestSteps(c, raw) {
    let parsed;
    try { parsed = K().parseTestStepsResponse(raw); }
    catch (_) { renderError(c, L('ai.editor.steps.unreadable', 'The AI answer could not be read as test steps. Try again.')); return; }
    c.steps = parsed.steps;
    c.stepsTitle = parsed.title || (c.item ? c.item.title : '');
    const b = bodyEl(c);
    const rows = c.steps.map((s, i) => stepRow(s, i)).join('');
    b.innerHTML = `<label class="ai-steps-title">${esc(L('ai.editor.steps.titleLabel', 'Test case title:'))} <input type="text" class="ai-steps-title-in" maxlength="255"></label>`
      + `<table class="ai-steps"><thead><tr><th>#</th><th>${esc(L('ai.editor.steps.colAction', 'Action'))}</th><th>${esc(L('ai.editor.steps.colExpected', 'Expected result'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
      + `<button type="button" class="ai-btn ghost ai-add-row" data-card="addRow"><ui-icon name="plus"></ui-icon> ${esc(L('ai.editor.steps.addRow', 'Add step'))}</button>`;
    b.querySelector('.ai-steps-title-in').value = c.stepsTitle;
    b.querySelectorAll('tbody tr').forEach((tr, i) => fillRow(tr, c.steps[i]));
    if (c.hasTestCase == null) c.hasTestCase = await testCaseTypeAvailable();
    if (card !== c) return;
    const noType = c.hasTestCase === false;
    const noRight = typeof canCreateItem !== 'undefined' && canCreateItem === false;
    actsEl(c).innerHTML = btn('createTc', esc(L('ai.editor.steps.create', 'Create test case')), 'primary', noType || noRight ? ' disabled' : '')
      + btn('copySteps', esc(L('ai.editor.steps.copy', 'Copy as table')))
      + btn('retry', esc(L('ai.editor.btn.retry', 'Try again'))) + discardBtn();
    extraEl(c).innerHTML = '<div class="ai-card-foot"></div>';
    extraEl(c).firstChild.textContent = noType ? L('ai.editor.steps.noType', 'This project has no “Test Case” work item type.')
      : L('ai.editor.steps.note', 'Creates a Test Case linked to #{id} with “Tested By”. You can edit steps before creating.', { id: nid(c.itemId) });
  }

  function stepRow(s, i) {
    const n = i + 1;
    return `<tr><td class="n">${n}</td>`
      + `<td><div class="ai-cell" contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="${esc(L('ai.editor.steps.colAction', 'Action'))} ${n}" data-f="action"></div></td>`
      + `<td><div class="ai-cell" contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="${esc(L('ai.editor.steps.colExpected', 'Expected result'))} ${n}" data-f="expected"></div></td>`
      + `<td class="x"><button type="button" class="ai-row-x" data-card="delRow" title="${esc(L('ai.editor.steps.removeRow', 'Remove step {n}', { n }))}" aria-label="${esc(L('ai.editor.steps.removeRow', 'Remove step {n}', { n }))}"><ui-icon name="x"></ui-icon></button></td></tr>`;
  }

  function fillRow(tr, s) {
    tr.querySelector('[data-f="action"]').textContent = s.action;
    tr.querySelector('[data-f="expected"]').textContent = s.expected;
  }

  function collectSteps(c) {
    const b = bodyEl(c);
    const title = (b.querySelector('.ai-steps-title-in') || { value: '' }).value.trim();
    const steps = [...b.querySelectorAll('tbody tr')].map(tr => ({
      action: tr.querySelector('[data-f="action"]').innerText.trim(),
      expected: tr.querySelector('[data-f="expected"]').innerText.trim(),
    })).filter(s => s.action || s.expected);
    return { title, steps };
  }

  function renumber(c) {
    bodyEl(c).querySelectorAll('tbody tr').forEach((tr, i) => {
      const n = i + 1;
      tr.querySelector('.n').textContent = n;
      const x = tr.querySelector('.ai-row-x');
      x.title = x.ariaLabel = L('ai.editor.steps.removeRow', 'Remove step {n}', { n });
    });
  }

  async function createTestCase(c, button) {
    if (!sameItem(c.itemId)) { cardNote(c, L('ai.editor.itemChanged', 'The side panel now shows another work item. Discard this suggestion and try again.'), true); return; }
    const { title, steps } = collectSteps(c);
    if (!title) { cardNote(c, L('ai.editor.steps.needTitle', 'Enter a test case title.'), true); return; }
    if (!steps.length) { cardNote(c, L('ai.editor.steps.needSteps', 'Add at least one step.'), true); return; }
    button.disabled = true;
    const label = button.textContent;
    button.textContent = L('ai.editor.steps.creating', 'Creating…');
    const run = async () => {
      const src = await api.item(c.itemId);
      return api.createItem({ type: K().TEST_CASE_TYPE, title, area: src.area, iteration: src.iteration, steps: AdoLib.buildTestStepsXml(steps), testedBy: c.itemId });
    };
    let res;
    try {
      res = typeof global.withLoad === 'function' ? await global.withLoad(L('ai.editor.steps.creating', 'Creating…'), run) : await run();
    } catch (e) {
      if (card !== c) return;
      button.disabled = false;
      button.textContent = label;
      const handled = typeof global.denyOnForbidden === 'function' && global.denyOnForbidden(e, 'create work items');
      if (!handled) cardNote(c, L('ai.editor.failed', 'AI request failed: {error}', { error: e.message }), true);
      return;
    }
    const newId = res.id;
    // No undo entry: ADO refuses the work-item DELETE for test artifacts (Test Management API only).
    const msg = L('ai.editor.steps.created', 'Created test case #{id}.', { id: nid(newId) });
    notify(msg);
    if (typeof global.refresh === 'function') global.refresh();
    if (card !== c) return;
    c.createdId = newId;
    bodyEl(c).innerHTML = '<div class="ai-note ok" role="status"></div>';
    bodyEl(c).firstChild.textContent = msg;
    actsEl(c).innerHTML = btn('openTc', esc(L('ai.editor.steps.open', 'Open test case')), 'primary') + btn('discard', esc(L('ai.editor.btn.close', 'Close')), 'ghost push');
    extraEl(c).innerHTML = '';
    const n = c.el.querySelector('.ai-card-note');
    if (n) n.remove();
    focusPrimary(c);
  }

  async function copySteps(c) {
    const { title, steps } = collectSteps(c);
    try {
      await navigator.clipboard.writeText(K().stepsToMarkdownTable(steps, title));
      cardNote(c, L('ai.editor.steps.copied', 'Test steps copied as a Markdown table.'));
    } catch (e) {
      cardNote(c, L('ai.editor.failed', 'AI request failed: {error}', { error: e.message }), true);
    }
  }

  // ---- title kind ----
  function renderTitles(c, raw) {
    const opts = K().parseTitleOptions(K().cleanResult(raw), 3);
    if (!opts.length) { renderError(c, L('ai.editor.title.none', 'The AI did not suggest any titles. Try again.')); return; }
    c.titles = opts;
    const b = bodyEl(c);
    b.innerHTML = `<div class="ai-chips" role="group"></div><div class="ai-hint"></div>`;
    const wrap = b.firstChild;
    opts.forEach((t, i) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ai-chip';
      chip.dataset.card = 'pickTitle';
      chip.dataset.i = String(i);
      chip.textContent = t;
      wrap.appendChild(chip);
    });
    b.querySelector('.ai-hint').textContent = L('ai.editor.title.pick', 'Pick a title to put it in the Title field. Nothing is saved until you save the item.');
    actsEl(c).innerHTML = btn('retry', esc(L('ai.editor.btn.retry', 'Try again'))) + discardBtn();
    extraEl(c).innerHTML = '';
    const first = wrap.querySelector('.ai-chip');
    if (first && (c.el.contains(document.activeElement) || document.activeElement === document.body)) setTimeout(() => first.focus({ preventScroll: true }), 0);
  }

  function pickTitle(c, chip) {
    if (!sameItem(c.itemId)) { cardNote(c, L('ai.editor.itemChanged', 'The side panel now shows another work item. Discard this suggestion and try again.'), true); return; }
    const input = document.getElementById('s_title');
    if (!input || input.disabled) return;
    const t = c.titles[+chip.dataset.i];
    input.focus();
    input.select();
    // insertText keeps it on the input's undo stack and fires `input` (dirty indicator).
    if (!document.execCommand('insertText', false, t)) {
      input.value = t;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    c.el.querySelectorAll('.ai-chip').forEach(x => x.classList.toggle('on', x === chip));
    chip.focus({ preventScroll: true });
    const d = c.el.querySelector('[data-card="discard"]');
    if (d) d.innerHTML = esc(L('ai.editor.btn.close', 'Close')) + ' <span class="ai-kbd">' + esc(keyLabel(['esc'])) + '</span>';
    notify(L('ai.editor.title.applied', 'Title updated. Not saved yet.'));
  }

  // ---- card events ----
  function onCardClick(e) {
    const c = card;
    if (!c || !c.el.contains(e.target)) return;
    const b = e.target.closest('[data-card]');
    if (!b || b.disabled) return;
    const act = b.dataset.card;
    if (act === 'checklist') return;
    e.preventDefault();
    if (act === 'discard') discardCard(true);
    else if (act === 'retry') { c.attempt++; c.tab = null; runCard(c); }
    else if (act === 'tab') { c.tab = b.dataset.tab; c.el.querySelectorAll('.ai-tab').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)); }); renderEditBody(c); }
    else if (act === 'replace') applyEdit(c, false);
    else if (act === 'insert') applyEdit(c, true);
    else if (act === 'addAc') addAcceptance(c);
    else if (act === 'createTc') createTestCase(c, b);
    else if (act === 'copySteps') copySteps(c);
    else if (act === 'pickTitle') pickTitle(c, b);
    else if (act === 'openTc') { const id = c.createdId; discardCard(false); if (typeof global.openItem === 'function') global.openItem(id); }
    else if (act === 'addRow') {
      const tbody = bodyEl(c).querySelector('tbody');
      const tmp = document.createElement('tbody');
      tmp.innerHTML = stepRow({ action: '', expected: '' }, tbody.children.length);
      const tr = tmp.firstElementChild;
      tbody.appendChild(tr);
      tr.querySelector('.ai-cell').focus();
    } else if (act === 'delRow') {
      const tr = b.closest('tr');
      const next = tr.nextElementSibling || tr.previousElementSibling;
      tr.remove();
      renumber(c);
      const f = next ? next.querySelector('.ai-row-x') : c.el.querySelector('.ai-add-row');
      if (f) f.focus();
    }
  }

  function onCardChange(e) {
    const c = card;
    if (!c || !e.target.matches('[data-card="checklist"]')) return;
    prefSet('aiAcChecklist', e.target.checked ? '1' : '0');
    const view = bodyEl(c).querySelector('.ai-md');
    const md = K().formatCriteria(c.result, e.target.checked);
    if (global.AdoLib && AdoLib.mdToHtml) view.innerHTML = AdoLib.mdToHtml(md, { allowImages: false });
    else view.textContent = md;
  }

  function onCardKey(e) {
    const c = card;
    if (!c) return;
    if (e.key === 'Enter' && e.target.classList.contains('ai-refine-in')) {
      e.preventDefault();
      const instruction = e.target.value.trim();
      if (!instruction || !c.result) return;
      c.refine = { previous: c.result, instruction };
      c.el.querySelector('.ai-card-t').textContent = `${editLabel(c)} · ${instruction.length > 40 ? instruction.slice(0, 37) + '…' : instruction}`;
      runCard(c);
    } else if (e.key === 'Enter' && e.target.classList.contains('ai-steps-title-in')) {
      e.preventDefault();
    }
  }

  // Item actions that don't need a selection (e.g. the "Write with AI" button of an empty field).
  function runItemAction(kind, editor) {
    if (!editor || !ITEM_ACTIONS[kind]) return;
    ensureDom();
    closeMenu();
    const c = { editor, start: 0, end: 0, original: '', item: itemContext(editor) };
    if (!c.item) return;
    if (kind === 'userStory') openCard('edit', c, { mode: 'userStory' });
    else openCard(kind, c);
  }

  function close() {
    closeMenu();
  }

  global.AITextEditor = {
    open,
    close,
    isOpen,
    runItemAction,
    // exposed for unit tests / QA
    _computeMenuPosition: computeMenuPosition,
    _providerInfo: providerInfo,
    _card: () => card,
  };

})(typeof globalThis !== 'undefined' ? globalThis : window);
