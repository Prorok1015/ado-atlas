// Lightweight in-app i18n runtime → window.i18n. Chrome's native chrome.i18n
// takes the language from the browser UI and cannot switch at runtime, so the
// in-app UI uses this layer instead (chrome.i18n / _locales is reserved for
// Web Store metadata only). Dictionaries are flat "key -> string" JSON under
// locales/<lang>.json, fetched on demand. English is the base/fallback: it is
// loaded first and awaited during init() so a translation is always available,
// then any missing key falls back en -> the key itself (nothing disappears).
//
// Pattern: IIFE + export to global, matching the other components. Depends on
// global.formatMessage (lib.js) for interpolation and global.i18nDetectLang
// (i18n-init.js) for the initial language. References them lazily at call time,
// so script order among siblings is not load-order sensitive.
(function (global) {
  'use strict';

  const FALLBACK = 'en';
  const RTL_LANGS = new Set(/* 'ar', 'he' — populate when RTL locales are added */);

  let lang = FALLBACK;
  let dict = {};         // active dictionary
  let fallbackDict = {}; // English, loaded once and kept resident
  const listeners = [];

  function cleanGlobalIds(val) {
    if (typeof val === 'string' && val.indexOf(':') >= 0) {
      const idx = val.indexOf(':');
      const prefix = val.slice(0, idx);
      const isGlobalId = prefix === 'ado' || (global.App && global.App.backend && typeof global.App.backend.get === 'function' && global.App.backend.get(prefix));
      if (isGlobalId) {
        if (global.App && global.App.backend && typeof global.App.backend.nid === 'function') {
          return global.App.backend.nid(val);
        }
        return val.slice(idx + 1);
      }
    }
    if (Array.isArray(val)) {
      return val.map(cleanGlobalIds);
    }
    if (val && typeof val === 'object') {
      const copy = {};
      for (const [k, v] of Object.entries(val)) {
        copy[k] = cleanGlobalIds(v);
      }
      return copy;
    }
    return val;
  }

  async function load(l) {
    try {
      const res = await fetch(chrome.runtime.getURL(`src/locales/${l}.json`));
      return res.ok ? await res.json() : {};
    } catch (e) {
      return {};
    }
  }

  // Plural categories differ per language (ru: one/few/many), so counts use an
  // ICU-style select inside ONE key — keeps key parity across locales:
  //   "{count, plural, one {# item} other {# items}}"   ('=0' exact matches too)
  let pluralRules = null, pluralLang = null;
  function pluralCat(n) {
    if (pluralLang !== lang) {
      pluralLang = lang;
      try { pluralRules = new Intl.PluralRules(lang === 'pseudo' ? 'en' : lang); }
      catch (e) { pluralRules = new Intl.PluralRules('en'); }
    }
    return pluralRules.select(n);
  }
  function expandPlurals(tmpl, params) {
    if (!params || typeof tmpl !== 'string' || tmpl.indexOf(', plural,') < 0) return tmpl;
    let out = '', i = 0;
    while (i < tmpl.length) {
      const m = /\{(\w+), plural,/g;
      m.lastIndex = i;
      const hit = m.exec(tmpl);
      if (!hit) { out += tmpl.slice(i); break; }
      out += tmpl.slice(i, hit.index);
      // parse "sel {text} sel {text} ... }" with brace depth
      let j = m.lastIndex, depth = 0, sel = '', body = '', cases = {};
      for (; j < tmpl.length; j++) {
        const c = tmpl[j];
        if (depth === 0) {
          if (c === '}') break;
          if (c === '{') { depth = 1; body = ''; continue; }
          if (/\s/.test(c)) { continue; }
          sel += c;
        } else {
          if (c === '{') depth++;
          if (c === '}' && --depth === 0) { cases[sel] = body; sel = ''; continue; }
          body += c;
        }
      }
      const n = Number(params[hit[1]]);
      const pick = cases['=' + n] != null ? cases['=' + n] : (cases[pluralCat(n)] != null ? cases[pluralCat(n)] : (cases.other || ''));
      out += pick.replace(/#/g, String(params[hit[1]]));
      i = j + 1;
    }
    return out;
  }

  function interpolate(tmpl, params) {
    tmpl = expandPlurals(tmpl, params);
    return (typeof global.formatMessage === 'function')
      ? global.formatMessage(tmpl, params)
      : String(tmpl == null ? '' : tmpl);
  }

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
  // Shortcut label in the app's one style: "Ctrl+Shift+F" (localized key names,
  // e.g. "Strg" in German) or Mac symbols "⌘⇧F". keys: 'mod'|'shift'|'alt'|'enter'|'esc'|letter.
  function kbd(keys) {
    const mac = { mod: '⌘', shift: '⇧', alt: '⌥', enter: '↵', esc: 'Esc' };
    if (isMac) return keys.map(k => mac[k] || k).join('');
    const name = { mod: 'kbd.ctrl', shift: 'kbd.shift', alt: 'kbd.alt', enter: 'kbd.enter', esc: 'kbd.esc' };
    return keys.map(k => (name[k] ? i18n.t(name[k]) : k)).join('+');
  }

  const i18n = {
    // Load the English fallback (awaited so t() is usable immediately), then
    // apply the initial language silently (caller renders + applyDOM once).
    async init(initialLang) {
      fallbackDict = await load(FALLBACK);
      const detect = (typeof global.i18nDetectLang === 'function') ? global.i18nDetectLang() : FALLBACK;
      await this.setLang(initialLang || detect, { silent: true });
      return this;
    },

    // Resolve key -> string. Lookup order: active dict -> English -> the key.
    t(key, fallbackOrParams, params) {
      let tmpl, actualParams;
      if (typeof fallbackOrParams === 'string') {
        tmpl = (key in dict) ? dict[key]
             : (key in fallbackDict) ? fallbackDict[key]
             : fallbackOrParams;
        actualParams = params;
      } else {
        tmpl = (key in dict) ? dict[key]
             : (key in fallbackDict) ? fallbackDict[key]
             : key;
        actualParams = fallbackOrParams;
      }
      return interpolate(tmpl, cleanGlobalIds(actualParams));
    },

    kbd,

    // Number/date formatting locale for Intl (pseudo → en).
    locale() { return lang === 'pseudo' ? 'en' : lang; },

    getLang() { return lang; },

    availableLangs() { return ['en', 'ru', 'es', 'de']; },

    async setLang(l, opts = {}) {
      lang = l || FALLBACK;
      dict = (lang === FALLBACK) ? fallbackDict : await load(lang);
      // Persist via App.prefs: writes chrome.storage.local['ado.lang'] (read by the
      // service worker for notification i18n) and mirrors localStorage['ado.lang']
      // (read synchronously by i18n-init.js pre-boot). Fall back to direct writes if
      // the prefs layer isn't present (e.g. i18n used standalone).
      if (typeof App !== 'undefined' && App.prefs) {
        App.prefs.set('lang', lang);
      } else {
        try { localStorage.setItem('ado.lang', lang); } catch (e) {}
        try { chrome.storage.local.set({ 'ado.lang': lang }); } catch (e) {}
      }
      document.documentElement.setAttribute('lang', lang);
      document.documentElement.setAttribute('dir', RTL_LANGS.has(lang) ? 'rtl' : 'ltr');
      if (!opts.silent) {
        this.applyDOM();
        listeners.forEach(cb => { try { cb(lang); } catch (e) {} });
      }
      return lang;
    },

    // Subscribe to language changes; dynamic/self-rendered panels re-render here.
    onChange(cb) { if (typeof cb === 'function') listeners.push(cb); },

    // Translate static markup tagged with data-i18n* attributes. The element's
    // own content stays as the English default, so untranslated keys degrade
    // gracefully. Call with a sub-root to (re)translate a freshly built panel.
    applyDOM(root = document) {
      root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = i18n.t(el.dataset.i18n); });
      root.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = i18n.t(el.dataset.i18nTitle); });
      root.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.placeholder = i18n.t(el.dataset.i18nPlaceholder); });
      root.querySelectorAll('[data-i18n-aria-label]').forEach(el => { el.setAttribute('aria-label', i18n.t(el.dataset.i18nAriaLabel)); });
      root.querySelectorAll('[data-i18n-html]').forEach(el => { el.innerHTML = i18n.t(el.dataset.i18nHtml); });
      // Rich help bubbles use a custom data-tooltip-html attribute (not title);
      // data-i18n-tooltip carries the key and the value may contain HTML.
      root.querySelectorAll('[data-i18n-tooltip]').forEach(el => { el.setAttribute('data-tooltip-html', i18n.t(el.dataset.i18nTooltip)); });
    }
  };

  global.i18n = i18n;
})(typeof globalThis !== 'undefined' ? globalThis : window);
