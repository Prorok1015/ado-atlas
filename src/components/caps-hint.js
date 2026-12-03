// One-line "your token can't do X" footer for the places where a missing optional scope
// actually changes what the user sees (@mention dropdown, Assigned picker). Dismissible;
// a dismissal is stored per connection by AdoCaps, so it returns only after the token changes.
// Global component (CapsHint). Reads AdoCaps, htmlEsc, window.i18n, App.setup at call time.
// Loads before card-picker.js and mention.js.
(function (global) {
  'use strict';

  const L = (k, fallback, p) => (global.i18n ? global.i18n.t(k, fallback, p) : fallback);

  function scopeName(cap) {
    const c = global.AdoCaps && global.AdoCaps.CAPABILITIES[cap];
    return c ? L(c.scopeKey, c.scope) : '';
  }

  function tokensUrl() {
    const org = global.AdoCaps ? global.AdoCaps.store.org() : '';
    return org ? `https://dev.azure.com/${encodeURIComponent(org)}/_usersSettings/tokens` : 'https://dev.azure.com/_usersSettings/tokens';
  }

  // Hints in priority order; the first denied, undismissed one wins.
  const HINTS = {
    people: [
      { id: 'people.projectTeam', cap: 'projectTeam', key: 'caps.hint.recentOnly', text: 'Showing recent assignees only — your token can’t read the project’s teams.' },
      { id: 'people.identity', cap: 'identitySearch', key: 'caps.hint.teamOnly', text: 'Showing team members only — your token can’t search the whole organization.' },
    ],
    assignee: [
      { id: 'people.projectTeam', cap: 'projectTeam', key: 'caps.hint.recentOnly', text: 'Showing recent assignees only — your token can’t read the project’s teams.' },
    ],
  };

  function pick(where) {
    const caps = global.AdoCaps;
    if (!caps) return null;
    for (const h of HINTS[where] || []) {
      if (caps.store.get(h.cap) === 'denied' && !caps.store.isDismissed(h.id)) return h;
    }
    return null;
  }

  function html(h) {
    return `<div class="caps-hint" data-caps-hint="${htmlEsc(h.id)}">`
      + `<ui-icon name="alert-triangle"></ui-icon>`
      + `<span class="caps-hint-text">${htmlEsc(L(h.key, h.text))} `
      + `<a href="#" data-caps-fix>${htmlEsc(L('caps.hint.howToFix', 'How to fix'))}</a></span>`
      + `<button type="button" class="caps-hint-x" data-caps-dismiss title="${htmlEsc(L('caps.hint.dismiss', 'Dismiss'))}" aria-label="${htmlEsc(L('caps.hint.dismiss', 'Dismiss'))}">×</button>`
      + `</div>`;
  }

  function fixHtml(h) {
    return htmlEsc(L('caps.hint.fix', 'Add “{scope}” to your token, then reconnect.', { scope: scopeName(h.cap) })) + ' '
      + `<a href="${htmlEsc(tokensUrl())}" target="_blank" rel="noopener noreferrer">${htmlEsc(L('caps.hint.openTokens', 'Token settings ↗'))}</a> · `
      + `<a href="#" data-caps-reconnect>${htmlEsc(L('caps.hint.reconnect', 'Reconnect…'))}</a>`;
  }

  // Handlers run on mousedown with preventDefault so the editor/picker underneath keeps focus.
  function wire(root, h, onDismiss) {
    const el = root && root.querySelector('[data-caps-hint]');
    if (!el) return;
    el.addEventListener('mousedown', e => {
      const t = e.target;
      if (t.closest('a[target=_blank]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (t.closest('[data-caps-dismiss]')) {
        el.remove();
        global.AdoCaps.store.dismiss(h.id);
        if (onDismiss) onDismiss();
      } else if (t.closest('[data-caps-fix]')) {
        el.querySelector('.caps-hint-text').innerHTML = fixHtml(h);
      } else if (t.closest('[data-caps-reconnect]')) {
        if (global.App && global.App.setup) global.App.setup.showSetup(true);
      }
    });
    el.addEventListener('click', e => { if (!e.target.closest('a[target=_blank]')) e.preventDefault(); });
  }

  global.CapsHint = { pick, html, wire, scopeName, tokensUrl };
})(typeof globalThis !== 'undefined' ? globalThis : window);
