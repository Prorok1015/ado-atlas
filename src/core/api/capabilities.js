// Token capabilities: which Azure DevOps scope each request needs, and what the current
// connection's token has been seen to allow (unknown / ok / denied).
// ADO can't report a PAT's scopes to a PAT-authenticated caller, so the state is learned
// from responses: req() (http-auth.js) records ok/denied per request and the connect dialog
// records its probes. State is persisted per org + auth fingerprint, so a new token or a
// different account starts from "unknown".
// Global component (AdoCaps). Loads right after core.js, in index.html and in background.js
// importScripts; reads getConfig / AdoLib / chrome.storage at call time only.
(function (global) {
  "use strict";

  // Scope names as the ADO "New token" page shows them. labelKey/whyKey are i18n keys for the UI;
  // the English text here is the fallback. Write access can't be probed without writing, so
  // workItemsWrite is only ever learned from a real write.
  const CAPABILITIES = {
    workItems: {
      required: true, probe: true,
      scope: "Work Items · Read", scopeKey: "caps.scope.workRead",
      label: "Work items", labelKey: "caps.workItems.label",
      why: "this token can't read work items.", whyKey: "caps.workItems.why",
    },
    workItemsWrite: {
      required: true, probe: false,
      scope: "Work Items · Read & write", scopeKey: "setup.pat.scopeWork",
      label: "Editing work items", labelKey: "caps.workItemsWrite.label",
      why: "changes, comments and new items can't be saved.", whyKey: "caps.workItemsWrite.why",
    },
    projectTeam: {
      required: false, probe: true,
      scope: "Project and Team · Read", scopeKey: "setup.pat.scopeProject",
      label: "Projects and teams", labelKey: "caps.projectTeam.label",
      why: "without it, you type the project name yourself and the Assigned list only shows recent assignees.", whyKey: "caps.projectTeam.why",
    },
    identitySearch: {
      required: false, probe: true,
      scope: "Identity · Read", scopeKey: "caps.scope.identity",
      label: "Organization-wide people search", labelKey: "caps.identitySearch.label",
      why: "without it, @mentions and the Assigned picker only suggest people from your project's teams.", whyKey: "caps.identitySearch.why",
    },
  };

  const STATES = new Set(["ok", "denied"]);
  const STORAGE_KEY = "adoCaps:v1";
  // A PAT's scopes can be edited without changing its value, so a denial is re-learned after a while.
  const DENIED_TTL_MS = 12 * 60 * 60 * 1000;

  const READ_ONLY_POST = /\/_apis\/wit\/(wiql|workitemsbatch)\b/;

  // Which capability a request exercises; null = none of ours (connectionData, profile,
  // accounts, unknown hosts) — a 401 there says something about the token itself.
  function capabilityFor(method, url) {
    let p;
    try { p = new URL(url).pathname; } catch (_) { p = String(url || "").split("?")[0]; }
    p = p.toLowerCase();
    const m = String(method || "GET").toUpperCase();
    if (/\/_apis\/connectiondata\b/.test(p)) return null;
    if (/\/_apis\/identitypicker\//.test(p)) return "identitySearch";
    if (/\/_apis\/(projects|teams)(\/|$)/.test(p)) return "projectTeam";
    if (/\/_apis\/(wit|work)\//.test(p)) {
      const read = m === "GET" || m === "HEAD" || (m === "POST" && READ_ONLY_POST.test(p));
      return read ? "workItems" : "workItemsWrite";
    }
    return null;
  }

  // A 401 on a core read means the token is bad. On anything else the token may just lack that
  // one scope, so the caller re-checks the token before asking the user to reconnect.
  function needsRecheck(cap) {
    return !!cap && cap !== "workItems";
  }

  // What a 401/403 on `cap` should do. 403 on a write is ambiguous (area-path ACLs answer 403
  // too), so only optional read capabilities take a 403 as a scope denial.
  function deniedBy(cap, status) {
    if (!cap || !CAPABILITIES[cap]) return false;
    if (status === 401) return true;
    return status === 403 && !CAPABILITIES[cap].required;
  }

  function createStore({ read, write, fingerprint, now = Date.now, deniedTtlMs = DENIED_TTL_MS } = {}) {
    let fp = null;
    let org = "";
    let caps = {};
    let dismissed = {};
    let loaded = false;
    let loading = null;
    const listeners = [];

    function notify() {
      for (const fn of listeners) { try { fn(); } catch (_) { /* a listener must not break recording */ } }
    }

    async function load() {
      if (loaded) return;
      if (loading) return loading;
      loading = (async () => {
        try {
          const id = await fingerprint();
          const raw = (id && await read()) || null;
          const same = !!raw && raw.fp === id.fp;
          const changed = fp !== (id ? id.fp : "");
          fp = id ? id.fp : "";
          org = id ? id.org : "";
          caps = same && raw.caps ? raw.caps : {};
          dismissed = same && raw.dismissed ? raw.dismissed : {};
          loaded = true;
          if (changed) notify();
        } finally {
          loading = null;
        }
      })();
      return loading;
    }

    function invalidate() { loaded = false; }

    async function persist() {
      if (!fp) return;
      try { await write({ fp, caps, dismissed }); } catch (_) { /* in-memory state still holds for the session */ }
    }

    function get(cap) {
      const e = caps[cap];
      if (!e || !STATES.has(e.state)) return "unknown";
      if (e.state === "denied" && now() - (e.at || 0) > deniedTtlMs) return "unknown";
      return e.state;
    }

    async function record(cap, state) {
      if (!CAPABILITIES[cap] || !STATES.has(state)) return;
      if (loaded && get(cap) === state) return;
      await load();
      if (get(cap) === state) return;
      caps = { ...caps, [cap]: { state, at: now() } };
      await persist();
      notify();
    }

    function deniedList() {
      return Object.keys(CAPABILITIES).filter(c => get(c) === "denied");
    }

    async function dismiss(hintId) {
      await load();
      dismissed = { ...dismissed, [hintId]: true };
      await persist();
      notify();
    }

    return {
      load, invalidate, get, record, deniedList, dismiss,
      isDismissed: hintId => !!dismissed[hintId],
      org: () => org,
      onChange(fn) { listeners.push(fn); },
    };
  }

  async function sha256Hex(s) {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, "0")).join("");
  }

  // Only a truncated hash of the PAT is stored: enough to notice the token changed, useless as a credential.
  async function connectionFingerprint() {
    const c = await getConfig();
    if (!c.org) return null;
    let who;
    if (c.authMode === "oauth") {
      const cl = (AdoLib.jwtClaims && AdoLib.jwtClaims(c.oauthAccess)) || {};
      who = "oauth:" + (cl.oid || cl.upn || cl.unique_name || c.oauthClientId || "");
    } else {
      if (!c.pat) return null;
      who = "pat:" + (await sha256Hex(c.pat)).slice(0, 16);
    }
    return { fp: c.org.toLowerCase() + "|" + who, org: c.org };
  }

  const store = createStore({
    read: async () => (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY],
    write: v => chrome.storage.local.set({ [STORAGE_KEY]: v }),
    fingerprint: connectionFingerprint,
  });

  const AdoCaps = { CAPABILITIES, STORAGE_KEY, capabilityFor, needsRecheck, deniedBy, createStore, store };
  global.AdoCaps = AdoCaps;
  if (typeof module !== "undefined" && module.exports) module.exports = AdoCaps;
})(typeof globalThis !== "undefined" ? globalThis : window);
