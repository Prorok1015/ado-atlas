// ADO REST client (split from core/api.js). OAuth (Entra ID PKCE), auth headers, projUrl/orgUrl, req() HTTP wrapper, mapWorkItem.
// Bare shared scope: loaded in order (core→…→facade) as classic <script> (index.html)
// AND via background.js importScripts. The api.* facade is assembled last in facade.js.
// ---------- OAuth (Microsoft Entra ID, auth-code + PKCE) ----------
function oauthRedirectUri() { return chrome.identity.getRedirectURL(); }   // https://<extid>.chromiumapp.org/
function randB64Url(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return AdoLib.base64UrlEncode(a); }
async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return AdoLib.base64UrlEncode(new Uint8Array(digest));
}

// Raw POST to the Microsoft token endpoint (NOT through req() — no PAT/Bearer and
// no ado-401 handling). Returns the parsed token response or throws.
async function oauthTokenRequest(tenant, body) {
  const url = `https://login.microsoftonline.com/${encodeURIComponent(tenant || "organizations")}/oauth2/v2.0/token`;
  const resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const text = await resp.text();
  let data = {}; try { data = JSON.parse(text); } catch (_) { /* keep */ }

  if (!resp.ok) {
    const e = new Error("OAuth: " + (data.error_description || data.error || text.slice(0, 300)));
    e.oauth = { error: data.error || "", codes: data.error_codes || [], description: data.error_description || "", status: resp.status };
    throw e;
  }
  return data;
}

// Background has no window.i18n — fall back to the English template there.
function authT(key, fallback, params) {
  const i18n = typeof window !== "undefined" && window.i18n;
  if (i18n && typeof i18n.t === "function") return i18n.t(key, fallback, params);
  return AdoLib.formatMessage(fallback, params || {});
}

function oauthErrorInfo(err) {
  const o = (err && err.oauth) || {};
  const text = String(o.description || (err && err.message) || "");
  let codes = Array.isArray(o.codes) ? o.codes.map(Number).filter(Number.isFinite) : [];
  if (!codes.length) codes = Array.from(text.matchAll(/AADSTS(\d+)/g), m => Number(m[1]));
  return { error: String(o.error || "").toLowerCase(), codes, text };
}

// A refresh failure only an interactive sign-in can fix. SPA refresh tokens hard-expire
// after 24 h (AADSTS700084), so this is the normal daily path, not an edge case.
const OAUTH_TERMINAL_ERRORS = new Set(["invalid_grant", "interaction_required", "login_required", "consent_required", "invalid_client", "unauthorized_client"]);
const OAUTH_TERMINAL_AADSTS = new Set([700084, 700082, 50173, 70043, 70008, 54005, 50076, 50078, 50079, 50132, 50133, 50055, 50057, 50034, 65001, 700003]);
function isTerminalRefreshError(err) {
  const { error, codes } = oauthErrorInfo(err);
  return OAUTH_TERMINAL_ERRORS.has(error) || codes.some(c => OAUTH_TERMINAL_AADSTS.has(c));
}

const OAUTH_SIGNIN_KINDS = [
  ["admin", [65001, 90094, 90095, 50105, 53003]],
  ["account", [50020, 500200]],
  ["config", [50011, 500113, 700016, 7000218, 9002326, 50194, 650057]],
  ["cancelled", [65004]],
];
// Classify a sign-in failure into the few cases a user can act on; null = show the raw reason.
function oauthSignInErrorKind(err) {
  const { error, codes, text } = oauthErrorInfo(err);
  for (const [kind, list] of OAUTH_SIGNIN_KINDS) if (codes.some(c => list.includes(c))) return kind;
  if (isOAuthExpiredError(err)) return "expired";
  if (/did not approve|cancel/i.test(text) || (error === "access_denied" && !codes.length)) return "cancelled";
  return null;
}
function oauthErrorMessage(err) {
  const kind = oauthSignInErrorKind(err);
  const { codes, text } = oauthErrorInfo(err);
  const code = codes.length ? "AADSTS" + codes[0] : "";
  switch (kind) {
    case "admin": return authT("setup.oauth.err.admin", "Your organization requires an administrator to approve this app. Ask your IT admin, or use a Personal Access Token (Token tab) instead.");
    case "account": return authT("setup.oauth.err.account", "This Microsoft account can't be used here. Sign in with your work or school account, or use a Personal Access Token.");
    case "config": return authT("setup.oauth.err.config", "Microsoft sign-in isn't configured correctly for this extension ({code}). Use a Personal Access Token for now. Developer: check the app registration's redirect URI and platform.", { code });
    case "cancelled": return authT("setup.oauth.err.cancelled", "Sign-in was cancelled.");
    case "expired": return err.message;
  }
  const short = text.replace(/^OAuth:\s*|^Sign-in:\s*/, "").split(/\r?\n|\s+Trace ID:/)[0].slice(0, 200);
  return authT("setup.oauth.signInFailed", "Sign-in failed: {error}", { error: short });
}

function oauthExpiredError() {
  const e = new Error(authT("auth.oauthExpired", "Your Microsoft sign-in expired — sign in again."));
  e.code = "oauth_expired";
  return e;
}
function isOAuthExpiredError(err) { return !!err && err.code === "oauth_expired"; }
async function storeTokens(tok) {
  const patch = { oauthAccess: tok.access_token || "", oauthExpiresAt: Date.now() + ((tok.expires_in || 3600) * 1000) };
  if (tok.refresh_token) patch.oauthRefresh = tok.refresh_token;   // refresh token rotates — keep the newest
  await setConfig(patch);
}

function getDefaultAdoClientId() {
  const root = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this);
  const App = root.App || {};
  return (App.OAUTH_CONFIG && App.OAUTH_CONFIG.ado && App.OAUTH_CONFIG.ado.clientId) || 'YOUR_ADO_CLIENT_ID';
}

function getDefaultAdoTenant() {
  const root = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this);
  const App = root.App || {};
  return (App.OAUTH_CONFIG && App.OAUTH_CONFIG.ado && App.OAUTH_CONFIG.ado.tenant) || 'organizations';
}

// Interactive sign-in: opens the Microsoft login, exchanges the code for tokens,
// persists authMode=oauth + the app config. Returns the signed-in display name.
async function oauthSignIn(clientId, tenant) {
  clientId = (clientId || "").trim() || getDefaultAdoClientId();
  tenant = (tenant || "").trim() || getDefaultAdoTenant();
  if (!clientId || clientId === 'YOUR_ADO_CLIENT_ID') throw new Error("Application (client) ID is required.");
  const redirectUri = oauthRedirectUri();
  const verifier = randB64Url(32);
  const challenge = await pkceChallenge(verifier);
  const state = randB64Url(16);
  const url = AdoLib.oauthAuthorizeUrl({ tenant, clientId, redirectUri, scope: OAUTH_SCOPE, challenge, state });
  const redirect = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url, interactive: true }, r => {
      const err = chrome.runtime.lastError;
      if (err || !r) return reject(new Error(err && err.message ? err.message : "Sign-in was cancelled"));
      resolve(r);
    });
  });
  const p = AdoLib.parseRedirectParams(redirect);
  if (p.error) {
    const e = new Error("Sign-in: " + (p.error_description || p.error));
    e.oauth = { error: p.error, codes: [], description: p.error_description || "" };
    throw e;
  }
  if (!p.code || p.state !== state) throw new Error("Sign-in failed (state mismatch)");
  const tok = await oauthTokenRequest(tenant, AdoLib.oauthTokenBody({
    client_id: clientId, grant_type: "authorization_code", code: p.code,
    redirect_uri: redirectUri, code_verifier: verifier, scope: OAUTH_SCOPE,
  }));
  await setConfig({ authMode: "oauth", oauthClientId: clientId, oauthTenant: tenant });
  await storeTokens(tok);
  return await me();
}

let inFlightRefreshPromise = null;

// Silent refresh using the stored refresh token (no UI).
function oauthRefresh() {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }
  inFlightRefreshPromise = (async () => {
    try {
      const { oauthClientId, oauthTenant, oauthRefresh } = await getConfig();
      if (!oauthRefresh) throw oauthExpiredError();
      let tok;
      try {
        tok = await oauthTokenRequest(oauthTenant, AdoLib.oauthTokenBody({
          client_id: oauthClientId, grant_type: "refresh_token", refresh_token: oauthRefresh, scope: OAUTH_SCOPE,
        }));
      } catch (e) {
        if (!isTerminalRefreshError(e)) throw e;
        // Only drop the dead token: the page and the worker refresh independently, and the
        // other one may have stored a fresh sign-in meanwhile.
        if ((await getConfig()).oauthRefresh === oauthRefresh) {
          await setConfig({ oauthAccess: "", oauthRefresh: "", oauthExpiresAt: 0 });
        }
        throw oauthExpiredError();
      }
      await storeTokens(tok);
    } finally {
      inFlightRefreshPromise = null;
    }
  })();
  return inFlightRefreshPromise;
}

// A valid access token, refreshed if it's missing or within 2 min of expiry.
// An expired session never opens a sign-in window by itself: the page shows a prompt
// (ado-oauth-expired) and the background worker just skips its poll.
async function getAccessToken() {
  try {
    let cfg = await getConfig();
    if (!cfg.oauthAccess && !cfg.oauthRefresh) throw oauthExpiredError();
    if (!cfg.oauthAccess || !cfg.oauthExpiresAt || Date.now() > cfg.oauthExpiresAt - 120000) {
      await oauthRefresh();
      cfg = await getConfig();
    }
    return cfg.oauthAccess;
  } catch (e) {
    if (isOAuthExpiredError(e) && typeof window !== "undefined") {
      try { window.dispatchEvent(new CustomEvent("ado-oauth-expired")); } catch (_) { /* no window */ }
    }
    throw e;
  }
}

async function signOut() {
  await setConfig({ authMode: "pat", oauthAccess: "", oauthRefresh: "", oauthExpiresAt: 0 });
}

async function authHeader() {
  const cfg = await getConfig();
  if (cfg.authMode === "oauth") return "Bearer " + (await getAccessToken());
  if (!cfg.pat) throw new Error("No PAT configured");
  return "Basic " + btoa(":" + cfg.pat);
}

async function projUrl() {
  const { org, project } = await getConfig();
  return `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}`;
}

async function orgUrl() {
  const { org } = await getConfig();
  return `https://dev.azure.com/${encodeURIComponent(org)}`;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function errorFrom(resp) {
  let detail = await resp.text();
  try { detail = JSON.parse(detail).message || detail; } catch (_) { /* keep raw */ }
  const e = new Error(`HTTP ${resp.status}: ${String(detail).slice(0, 500)}`);
  e.status = resp.status;
  return e;
}
function retryDelay(resp, attempt) {
  const ra = resp.headers && resp.headers.get && resp.headers.get("Retry-After");
  if (ra) { const s = parseFloat(ra); if (Number.isFinite(s)) return Math.min(s * 1000, 30000); }
  return Math.min(500 * Math.pow(2, attempt), 8000) + Math.floor(Math.random() * 250);   // exp backoff + jitter
}

// Binary bodies (ArrayBuffer / Blob / typed arrays) bypass the JSON encoder so
// req() can also POST raw bytes (attachment uploads).
function isBinaryBody(b) {
  return b instanceof ArrayBuffer || b instanceof Blob || (typeof b === "object" && b && ArrayBuffer.isView(b));
}

// These POSTs only read (query bodies too big for a URL), so replaying them is safe.
const READ_ONLY_POST = /\/_apis\/(wit\/wiql|wit\/workitemsbatch|IdentityPicker\/Identities)\b/i;

function isRetryableRequest(method, body, url) {
  const m = (method || "").toUpperCase();
  if (m === "GET" || m === "PUT" || m === "DELETE" || m === "HEAD") {
    return true;
  }
  if (m === "POST" && url && READ_ONLY_POST.test(url)) {
    return true;
  }
  if (m === "PATCH") {
    if (Array.isArray(body)) {
      return body.some(op => op && op.op === "test" && op.path === "/rev");
    }
    if (typeof body === "string") {
      try {
        const parsed = JSON.parse(body);
        if (Array.isArray(parsed)) {
          return parsed.some(op => op && op.op === "test" && op.path === "/rev");
        }
      } catch (_) {
        return body.includes('"op":"test"') && body.includes('"path":"/rev"');
      }
    }
  }
  return false;
}

function capsApi() {
  const g = typeof globalThis !== "undefined" ? globalThis : self;
  return g.AdoCaps || null;
}

// One cheap call that any valid token passes, whatever its scopes. true = token fine,
// false = token rejected, null = couldn't tell (offline). Shared by the requests that fail together.
let tokenCheck = null;
function tokenStillValid() {
  if (tokenCheck && Date.now() - tokenCheck.at < 30000) return tokenCheck.p;
  const p = (async () => {
    try {
      await req("GET", `${await orgUrl()}/_apis/connectionData?api-version=7.1-preview`, undefined, undefined, { suppress401Event: true });
      return true;
    } catch (e) {
      return e && e.status === 401 ? false : null;
    }
  })();
  tokenCheck = { at: Date.now(), p };
  return p;
}

function writeDeniedMessage(status) {
  const scope = "Work Items · Read & write";   // ADO's English scope name, never translated
  return status === 401
    ? authT("caps.write.denied401", "Your token can't change work items (HTTP 401). Add the “{scope}” scope to the token, then reconnect.", { scope })
    : authT("caps.write.denied403", "Azure DevOps refused the change (HTTP 403). Your token may lack “{scope}”, or your account isn't allowed to make this change.", { scope });
}

// Decide what a 401/403 means. Returns true only when the token itself is bad (reconnect).
// A token that merely lacks the scope for this one endpoint gets err.capability, the denial
// is recorded, and the session carries on.
async function classifyAuthFailure(method, url, status, err, options) {
  const caps = capsApi();
  // An explicit header is a token setup hasn't saved yet; its probes judge it themselves.
  if (!caps || (options && (options.auth || options.capsProbe))) return status === 401;
  const cap = caps.capabilityFor(method, url);
  if (cap) err.capability = cap;
  if (status === 401 && caps.needsRecheck(cap)) {
    const valid = await tokenStillValid();
    if (valid === null) return false;   // don't log the user out on a guess
    if (valid === false) return true;
    err.code = "capability_denied";
  }
  const denied = status === 401 ? err.code === "capability_denied" : caps.deniedBy(cap, 403);
  if (denied) await caps.store.record(cap, "denied").catch(() => {});   // callers may read the state right after the throw
  if (cap === "workItemsWrite" && (err.code === "capability_denied" || status === 403)) {
    err.detail = err.message;
    err.message = writeDeniedMessage(status);
  }
  return status === 401 && err.code !== "capability_denied";
}

async function req(method, url, body, ctype, options) {
  // options.auth: setup checks a token that isn't saved yet.
  const headers = { Authorization: (options && options.auth) || await authHeader() };
  // Make ADO return a plain 401 instead of redirecting to its sign-in page —
  // the redirect is what makes the browser pop its native login dialog.
  headers["X-TFS-FedAuthRedirect"] = "Suppress";
  const binary = isBinaryBody(body);
  if (body !== undefined) headers["Content-Type"] = ctype || (binary ? "application/octet-stream" : "application/json");
  const payload = body === undefined ? undefined : (binary ? body : JSON.stringify(body));
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let resp;
    try {
      resp = await fetch(url, { method, headers, body: payload, signal: options && options.signal });
    } catch (err) {
      if (err.name === 'AbortError') throw err; // Don't retry user aborts
      if (attempt < MAX_RETRIES && isRetryableRequest(method, body, url)) {
        await sleep(Math.min(500 * Math.pow(2, attempt), 8000) + Math.floor(Math.random() * 250));
        continue;
      }
      throw err;
    }

    if (resp.ok) {
      const caps = capsApi();
      if (caps && !(options && (options.auth || options.capsProbe))) {
        const cap = caps.capabilityFor(method, url);
        if (cap) caps.store.record(cap, "ok").catch(() => {});
      }
      const text = await resp.text();
      if (!text) return {};
      // ADO sometimes prefixes responses with a UTF-8 BOM; strip it before JSON.parse.
      return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    }
    // 401 mid-session = PAT expired/revoked: let the UI react, don't retry — unless the
    // token is fine and only lacks this endpoint's scope (classifyAuthFailure).
    if (resp.status === 401 || resp.status === 403) {
      const err = await errorFrom(resp);
      const tokenBad = await classifyAuthFailure(method, url, resp.status, err, options);
      if (tokenBad && !(options && options.suppress401Event)) {
        if (typeof window !== "undefined") { try { window.dispatchEvent(new CustomEvent("ado-401")); } catch (_) { /* no window */ } }
      }
      throw err;
    }
    // Retry throttling (429) and transient server errors (5xx) with backoff.
    const retryable = resp.status === 429 || (resp.status >= 500 && resp.status < 600);
    if (retryable && attempt < MAX_RETRIES && isRetryableRequest(method, body, url)) {
      await sleep(retryDelay(resp, attempt));
      continue;
    }
    throw await errorFrom(resp);
  }
}

function personName(v) {
  if (v && typeof v === "object") return v.displayName || v.uniqueName || "?";
  return v || "";
}

// Project-side work item entity adapter.
// NOTE: descField is optional and used for overriding the default description field.
// For batch queries (e.g. inside list() and batchFetch()), descField is not passed,
// meaning standard System.Description is always used, and type-specific description overrides 
// (like Microsoft.VSTS.TCM.ReproSteps) are not supported. This is an intentional design choice
// to match the original system behavior and avoid per-item database overhead.
function mapWorkItem(rawItem, descField) {
  if (!rawItem) return null;
  const f = rawItem.fields || {};
  
  let targetField = FIELD_REGISTRY.target.ref;
  if (FIELD_REGISTRY.finish.ref in f) {
    targetField = FIELD_REGISTRY.finish.ref;
  } else if (FIELD_REGISTRY.target.ref in f) {
    targetField = FIELD_REGISTRY.target.ref;
  } else {
    const wtype = f[FIELD_REGISTRY.type.ref];
    if (wtype === "Product Backlog Item") {
      targetField = FIELD_REGISTRY.finish.ref;
    }
  }

  const mapped = {
    id: AdoLib.gidMake('ado', rawItem.id),
    rev: rawItem.rev ?? (f["System.Rev"] ?? ""),
    targetField: targetField
  };

  // Map fields dynamically based on FIELD_REGISTRY
  for (const [key, val] of Object.entries(FIELD_REGISTRY)) {
    if (!val || !val.ref) continue;
    if (key === 'id') continue;
    const refName = val.ref;
    
    // Default fallback value check
    let v = f[refName];
    if (key === 'desc' && descField && f[descField] !== undefined) {
      v = f[descField];
    } else if (v === undefined && val.fallbackRefs) {
      for (const fallback of val.fallbackRefs) {
        if (f[fallback] !== undefined) {
          v = f[fallback];
          break;
        }
      }
    }
    
    // Type specific processing
    if (key === 'assigned') {
      mapped[key] = personName(v);
    } else if (key === 'estimate') {
      mapped.est = v;
      mapped.estimate = v;
    } else if (key === 'target') {
      mapped.target = f[targetField] || v || f[FIELD_REGISTRY.due.ref] || "";
    } else if (key === 'steps') {
      mapped.steps = v || "";                          // XML, parsed by AdoLib.parseTestSteps — markdown would flatten it
    } else if (key === 'desc' || key === 'ac' || val.type === 'html' || val.type === 'plaintext') {
      mapped[key] = htmlToMarkdown(v || "");
    } else {
      mapped[key] = v !== undefined ? v : (val.type === 'string' || val.type === 'html' || val.type === 'tags' ? "" : null);
    }
  }

  // Relations and extra properties
  const wtype = mapped.type;
  mapped.has_ac = AC_TYPES.has(wtype) || FIELD_REGISTRY.ac.ref in f;
  
  if (rawItem.relations) {
    mapped.relations = rawItem.relations;
    mapped.deps = depsFromRelations(rawItem.relations);
    mapped.attachments = attachmentsFromRelations(rawItem.relations);
  }
  if (mapped.state) {
    const cats = (typeof window !== 'undefined' && window.stateCategories) || (typeof globalThis !== 'undefined' && globalThis.stateCategories) || {};
    const cat = cats[String(mapped.state).toLowerCase()];
    if (cat) mapped.stateCategory = String(cat).toLowerCase();
  }
  mapped.fields = f;

  if (mapped.parent) {
    const parentId = Number(mapped.parent);
    if (Number.isInteger(parentId) && parentId > 0) {
      mapped.parent = AdoLib.gidMake('ado', parentId);
    } else if (typeof mapped.parent === 'string' && mapped.parent.includes(':')) {
      mapped.parent = mapped.parent;
    } else {
      mapped.parent = null;
    }
  } else {
    mapped.parent = null;
  }
  return mapped;
}
