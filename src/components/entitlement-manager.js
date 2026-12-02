(function (global) {
  'use strict';

  // EntitlementManager: single source of truth for the user's subscription tier
  // (Free / Pro / Team). Billing is paused (see ProCatalog.MONETIZATION_ENABLED): every
  // feature is free, and there is no activation flow. Kept so billing can return later.
  //
  // NOTE: this is the billing/premium gate. The unrelated per-item "follow"
  // feature lives in FollowManager (components/follow-manager.js).

  const STORAGE_KEY = 'entitlement';
  const GRACE_DAYS = 7;
  const GRACE_MS = GRACE_DAYS * 24 * 60 * 60 * 1000;

  const DEFAULT_STATE = {
    tier: 'free',          // 'free' | 'pro' | 'team'
    status: 'none',        // 'active' | 'past_due' | 'canceled' | 'none'
    expires_at: 0,         // epoch ms
    last_validated_at: 0   // epoch ms — basis for the offline grace period
  };

  const EntitlementManager = {
    _state: Object.assign({}, DEFAULT_STATE),
    _licenseKey: '',
    _devForcePro: false,   // chrome.storage.local.__dev_force_pro — manual testing toggle
    _listeners: [],

    async init() {
      try {
        const data = await chrome.storage.local.get([STORAGE_KEY, 'license_key', '__dev_force_pro']);
        if (data[STORAGE_KEY]) this._state = Object.assign({}, DEFAULT_STATE, data[STORAGE_KEY]);
        this._licenseKey = data.license_key || '';
        this._devForcePro = !!data.__dev_force_pro;
      } catch (e) {
        console.warn('EntitlementManager.init failed:', e);
      }
      this._notify();
      return this;
    },

    // True if the user currently has Pro/Team access. Honours a grace period so a
    // transient offline / validation failure does NOT lock out a paying user.
    isPro() {
      if (this._devForcePro) return true;
      const s = this._state;
      if (s.tier === 'free') return false;
      if (s.status === 'active') return true;
      if (Date.now() - (s.last_validated_at || 0) < GRACE_MS) return true;
      return false;
    },

    getTier() { return this._devForcePro ? 'pro' : this._state.tier; },
    getStatus() { return this._state.status; },
    getExpiry() { return this._state.expires_at; },

    // STUB (Stage 2): POST /api/license/validate; invoked from the background
    // alarm. On network error it MUST NOT downgrade (grace period covers it).
    async refresh() {
      return this.isPro();
    },

    async deactivate() {
      this._state = Object.assign({}, DEFAULT_STATE);
      this._licenseKey = '';
      try {
        await chrome.storage.local.set({ [STORAGE_KEY]: this._state, license_key: '' });
      } catch (e) { /* ignore */ }
      this._notify();
    },

    onChange(cb) { if (typeof cb === 'function') this._listeners.push(cb); },

    // ---- Entitlement guards ---------------------------------------------------------
    // A subscription can lapse at any time (expiry between sessions, or the background
    // alarm revalidating mid-session). Any feature that PERSISTS a value the user had to
    // be entitled to — a Pro theme in `theme`, Pro formatting rules, Pro templates — must
    // fall back to a free value when that happens, or an expired subscriber silently keeps
    // the paid feature forever.
    //
    // Wiring each feature to onChange() by hand does not scale: whoever forgets gets that
    // bug, silently. So features REGISTER a guard and this manager owns the lifecycle —
    // it guarantees every guard runs at boot and on every entitlement change.
    //
    //   EntitlementManager.registerGuard('theme', (em) => {
    //     if (allowed) return null;            // nothing to do
    //     revertToFreeValue();
    //     return 'Ultra Dark';                 // short label, for one aggregated notice
    //   });
    //
    // The guard MUST be silent: no paywall, no modal. gate() is for a user ACTION; a guard
    // answers "may we keep showing what they already have?" — throwing a paywall at boot
    // would be hostile.
    _guards: new Map(),

    registerGuard(id, fn) {
      if (typeof fn === 'function') this._guards.set(id, fn);
    },

    // Runs every guard and returns the labels of whatever was reverted, so the caller can
    // show ONE notice instead of N. Never throws: a broken guard must not take the others
    // (or the boot) down with it.
    enforceEntitlements() {
      const reverted = [];
      for (const [id, fn] of this._guards) {
        try {
          const label = fn(this);
          if (label) reverted.push(label);
        } catch (e) {
          console.warn('EntitlementManager: guard "' + id + '" failed:', e);
        }
      }
      return reverted;
    },

    _notify() {
      this._listeners.forEach(cb => { try { cb(this); } catch (e) { console.error(e); } });
    },

    // Silent test, no side effects — what guards use. Effective tiers come from ProCatalog,
    // which reports 'free' for everything while billing is paused, so this is always true.
    isEntitled(feature) {
      const cat = global.ProCatalog;
      const tier = cat ? cat.tier(feature) : 'free';
      if (tier === 'free') return true;
      if (this.isPro()) return true;
      return tier === 'preview';
    },

    // `if (!EM.gate('x')) return;` at a feature's entry point. There is no paywall any more,
    // so a non-entitled call simply returns false (unreachable while billing is paused).
    gate(feature) {
      return this.isEntitled(feature);
    }
  };

  global.EntitlementManager = EntitlementManager;

})(typeof globalThis !== 'undefined' ? globalThis : window);
