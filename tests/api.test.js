// Unit tests for API mapping logic. Run with: node tests/api.test.js
const assert = require("node:assert");
const lib = require("../src/core/lib.js");

// Set up globals required by http-auth.js
global.AdoLib = lib;
global.FIELD_REGISTRY = {
  id:          { ref: "System.Id", type: "integer", name: "ID" },
  type:        { ref: "System.WorkItemType", type: "string", name: "Type" },
  title:       { ref: "System.Title", type: "string", name: "Title" },
  state:       { ref: "System.State", type: "string", name: "State" },
  assigned:    { ref: "System.AssignedTo", type: "identity", name: "Assigned" },
  parent:      { ref: "System.Parent", type: "integer", name: "Parent ID" },
  finish:      { ref: "System.FinishDate", type: "dateTime" },
  target:      { ref: "System.TargetDate", type: "dateTime" },
  due:         { ref: "System.DueDate", type: "dateTime" },
  ac:          { ref: "Microsoft.VSTS.Common.AcceptanceCriteria", type: "html", name: "Acceptance Criteria" },
  desc:        { ref: "System.Description", type: "html", name: "Description", fallbackRefs: ["Microsoft.VSTS.TCM.ReproSteps", "System.Description"] },
  estimate:    { ref: "Microsoft.VSTS.Scheduling.OriginalEstimate", type: "double", name: "Original Estimate" },
  priority:    { ref: "Microsoft.VSTS.Common.Priority", type: "integer", name: "Priority" },
  iteration:   { ref: "System.IterationPath", type: "string", name: "Sprint" },
  tags:        { ref: "System.Tags", type: "string", name: "Tags" }
};
global.AC_TYPES = new Set(["User Story", "Bug"]);
global.htmlToMarkdown = (x) => x || "";
global.depsFromRelations = () => [];
global.attachmentsFromRelations = () => [];

// Mock Chrome APIs
global.chrome = {
  identity: {
    getRedirectURL: () => "https://mock-redirect"
  },
  storage: {
    local: {
      get: async () => ({}),
      set: async () => {}
    }
  }
};

// Mock fetch globally
global.fetch = async () => ({
  ok: true,
  text: async () => "{}"
});

// Load http-auth.js in the global context (simulating browser script tag behavior)
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const code = fs.readFileSync(path.resolve(__dirname, "../src/core/api/http-auth.js"), "utf8");
vm.runInThisContext(code);
const realReq = global.req;   // later tests stub global.req; capability tests need the real one

let pass = 0, fail = 0;

// Queued and awaited sequentially at the bottom — see tests/ai.test.js for why calling
// fn() synchronously makes every async test report a false pass.
const queued = [];
function test(name, fn) { queued.push({ name, fn }); }

process.on("unhandledRejection", (e) => {
  console.error("UNHANDLED REJECTION\n       " + (e && e.stack || e));
  process.exit(1);
});

console.log("Running API tests...");

test("mapWorkItem: normalizes numeric parent to composite string ID", () => {
  const raw = {
    id: 100,
    fields: {
      "System.Id": 100,
      "System.WorkItemType": "Task",
      "System.Title": "Task Title",
      "System.State": "New",
      "System.Parent": 200
    }
  };
  const mapped = global.mapWorkItem(raw);
  assert.strictEqual(mapped.id, "ado:100");
  assert.strictEqual(mapped.parent, "ado:200");
});

test("mapWorkItem: normalizes string numeric parent to composite string ID", () => {
  const raw = {
    id: 100,
    fields: {
      "System.Id": 100,
      "System.WorkItemType": "Task",
      "System.Title": "Task Title",
      "System.State": "New",
      "System.Parent": "200"
    }
  };
  const mapped = global.mapWorkItem(raw);
  assert.strictEqual(mapped.parent, "ado:200");
});

test("mapWorkItem: preserves already-composite parent ID", () => {
  const raw = {
    id: 100,
    fields: {
      "System.Id": 100,
      "System.WorkItemType": "Task",
      "System.Title": "Task Title",
      "System.State": "New",
      "System.Parent": "ado:200"
    }
  };
  const mapped = global.mapWorkItem(raw);
  assert.strictEqual(mapped.parent, "ado:200");
});

test("mapWorkItem: maps empty/falsy parent to null", () => {
  const cases = [null, undefined, "", 0, "0"];
  for (const p of cases) {
    const raw = {
      id: 100,
      fields: {
        "System.Id": 100,
        "System.WorkItemType": "Task",
        "System.Title": "Task Title",
        "System.State": "New",
        "System.Parent": p
      }
    };
    const mapped = global.mapWorkItem(raw);
    assert.strictEqual(mapped.parent, null, `Expected null parent for: ${p}`);
  }
});

test("isRetryableRequest: retry is allowed for GET, PUT, DELETE, and HEAD", () => {
  assert.strictEqual(global.isRetryableRequest("GET"), true);
  assert.strictEqual(global.isRetryableRequest("PUT"), true);
  assert.strictEqual(global.isRetryableRequest("DELETE"), true);
  assert.strictEqual(global.isRetryableRequest("HEAD"), true);
});

test("isRetryableRequest: retry is NOT allowed for POST", () => {
  assert.strictEqual(global.isRetryableRequest("POST"), false);
  assert.strictEqual(global.isRetryableRequest("POST", { text: "hi" }, "https://dev.azure.com/o/p/_apis/wit/workItems/5/comments?api-version=7.1-preview.3"), false);
});

test("isRetryableRequest: read-only POST queries are retried", () => {
  assert.strictEqual(global.isRetryableRequest("POST", { query: "select" }, "https://dev.azure.com/o/p/_apis/wit/wiql?api-version=7.1"), true);
  assert.strictEqual(global.isRetryableRequest("POST", { ids: [1] }, "https://dev.azure.com/o/p/_apis/wit/workitemsbatch?api-version=7.1"), true);
});

test("isRetryableRequest: PATCH with test /rev is retryable", () => {
  const body = [{ op: "test", path: "/rev", value: 3 }, { op: "add", path: "/fields/System.Title", value: "New" }];
  assert.strictEqual(global.isRetryableRequest("PATCH", body), true);
});

test("isRetryableRequest: PATCH without test /rev is NOT retryable", () => {
  const body = [{ op: "add", path: "/fields/System.Title", value: "New" }];
  assert.strictEqual(global.isRetryableRequest("PATCH", body), false);
});

test("oauthRefresh: concurrent calls reuse the same promise", async () => {
  let callCount = 0;
  // Mock oauthTokenRequest to simulate delay
  global.oauthTokenRequest = async () => {
    callCount++;
    return new Promise(resolve => setTimeout(() => resolve({ access_token: "tok1", expires_in: 3600 }), 50));
  };
  global.getConfig = async () => ({ oauthClientId: "cid", oauthTenant: "ten", oauthRefresh: "ref" });
  global.setConfig = async () => {};
  global.OAUTH_SCOPE = "scope";

  // Trigger concurrent refreshes
  const p1 = global.oauthRefresh();
  const p2 = global.oauthRefresh();
  
  assert.strictEqual(p1, p2, "Promises must be the exact same instance");
  await Promise.all([p1, p2]);
  assert.strictEqual(callCount, 1, "Should only have called token endpoint once");
});

test("export: exports all items if bulk selection is empty", () => {
  const exportJs = fs.readFileSync(path.join(__dirname, "../src/app/export.js"), "utf8");
  
  let lastDownloadedText = null;
  global.Blob = class Blob {
    constructor(parts) {
      lastDownloadedText = parts[0];
    }
  };
  global.URL = {
    createObjectURL: () => "blob-url",
    revokeObjectURL: () => {}
  };
  global.document = {
    createElement: () => ({
      click: () => {},
      remove: () => {}
    }),
    body: {
      appendChild: () => {}
    }
  };
  
  let lastStatus = null;
  global.setStatus = (msg) => { lastStatus = msg; };
  
  global.App = {
    state: {
      store: {
        roots: ["ado:1", "ado:2"],
        nodes: {
          "ado:1": { id: "ado:1", title: "Item 1", type: "Task" },
          "ado:2": { id: "ado:2", title: "Item 2", type: "Bug" }
        }
      },
      bulkSel: new Set()
    }
  };
  global.window = { App: global.App };
  
  eval(exportJs);
  
  global.App.export.exportView("json");
  
  assert.ok(lastDownloadedText.includes("Item 1"));
  assert.ok(lastDownloadedText.includes("Item 2"));
  assert.ok(lastStatus.includes("exported 2"));
});

test("export: exports only selected items if bulk selection is not empty", () => {
  const exportJs = fs.readFileSync(path.join(__dirname, "../src/app/export.js"), "utf8");
  
  let lastDownloadedText = null;
  global.Blob = class Blob {
    constructor(parts) {
      lastDownloadedText = parts[0];
    }
  };
  global.URL = {
    createObjectURL: () => "blob-url",
    revokeObjectURL: () => {}
  };
  global.document = {
    createElement: () => ({
      click: () => {},
      remove: () => {}
    }),
    body: {
      appendChild: () => {}
    }
  };
  
  let lastStatus = null;
  global.setStatus = (msg) => { lastStatus = msg; };
  
  global.App = {
    state: {
      store: {
        roots: ["ado:1", "ado:2"],
        nodes: {
          "ado:1": { id: "ado:1", title: "Item 1", type: "Task" },
          "ado:2": { id: "ado:2", title: "Item 2", type: "Bug" }
        }
      },
      bulkSel: new Set(["ado:2"])
    }
  };
  global.window = { App: global.App };
  
  eval(exportJs);
  
  global.App.export.exportView("json");
  
  assert.ok(!lastDownloadedText.includes("Item 1"));
  assert.ok(lastDownloadedText.includes("Item 2"));
  assert.ok(lastStatus.includes("exported 1"));
});


function loadItemsWithStubbedReq(startRev) {
  global.API_VERSION = global.API_VERSION || "api-version=7.1";
  global.resolveField = global.resolveField || ((k) => (global.FIELD_REGISTRY[k] || {}).ref || k);
  if (typeof global.updateItem !== "function") {
    vm.runInThisContext(fs.readFileSync(path.resolve(__dirname, "../src/core/api/items.js"), "utf8"));
  }
  const sent = [];
  let serverRev = startRev;
  global.projUrl = async () => "https://dev.azure.com/o/p";
  global.req = async (method, url, body) => {
    if (method !== "PATCH") throw new Error("unexpected " + method + " " + url);
    const t = body.find(op => op.op === "test" && op.path === "/rev");
    sent.push(t ? t.value : undefined);
    if (t && t.value !== serverRev) throw new Error("409 rev mismatch");
    await new Promise(r => setTimeout(r, 5));
    serverRev++;
    return { id: 5, rev: serverRev };
  };
  global.App = { state: { store: { nodes: { "ado:5": { id: "ado:5", type: "Task", rev: startRev } } } } };
  return sent;
}

test("updateItem: second write to the same item sends the rev returned by the first", async () => {
  const sent = loadItemsWithStubbedReq(3);
  const r1 = await global.updateItem(5, { state: "Active" });
  const r2 = await global.updateItem(5, { state: "Closed" });
  assert.deepStrictEqual(sent, [3, 4]);
  assert.strictEqual(r1.rev, 4);
  assert.strictEqual(r2.rev, 5);
  assert.strictEqual(global.App.state.store.nodes["ado:5"].rev, 5);
});

test("updateItem: overlapping writes to the same item are serialized", async () => {
  const sent = loadItemsWithStubbedReq(7);
  await Promise.all([global.updateItem(5, { state: "Active" }), global.updateItem(5, { title: "x" })]);
  assert.deepStrictEqual(sent, [7, 8]);
  assert.strictEqual(global.App.state.store.nodes["ado:5"].rev, 9);
});

function stubCommentServer(startRev) {
  loadItemsWithStubbedReq(startRev);
  const server = { rev: startRev };
  const patch = global.req;
  global.getConfig = async () => ({ org: "o", project: "p" });
  global.AdoLib = Object.assign({}, global.AdoLib, { mdToHtml: (t) => t });
  global.req = async (method, url, body) => {
    if (method === "POST" && url.includes("/comments")) { server.rev++; return {}; }
    if (method === "GET" && url.includes("System.Rev")) return { id: 5, rev: server.rev };
    const t = body.find(op => op.op === "test" && op.path === "/rev");
    if (t && t.value !== server.rev) throw new Error("HTTP 412: VS403351");
    server.rev++;
    return { id: 5, rev: server.rev };
  };
  return { server, restore: () => { global.req = patch; } };
}

test("comment: the rev bump it causes is adopted, so the next save doesn't conflict", async () => {
  stubCommentServer(3);
  await global.comment(5, "hello");
  assert.strictEqual(global.App.state.store.nodes["ado:5"].rev, 4);
  const r = await global.updateItem(5, { state: "Active" });
  assert.strictEqual(r.rev, 5);
});

test("comment: an edit by someone else in between still surfaces as a conflict", async () => {
  const { server } = stubCommentServer(3);
  const realReq = global.req;
  global.req = async (method, url, body) => {
    const r = await realReq(method, url, body);
    if (method === "POST") server.rev++;
    return r;
  };
  await global.comment(5, "hello");
  assert.strictEqual(global.App.state.store.nodes["ado:5"].rev, 3);
  await assert.rejects(global.updateItem(5, { state: "Active" }), /412/);
});

function aadErr(error, codes, description) {
  const e = new Error("OAuth: " + (description || error));
  e.oauth = { error, codes, description: description || "" };
  return e;
}

test("isTerminalRefreshError: expired/revoked refresh tokens are terminal", () => {
  assert.strictEqual(global.isTerminalRefreshError(aadErr("invalid_grant", [700084], "AADSTS700084: The refresh token was issued to a single page app (SPA)")), true);
  assert.strictEqual(global.isTerminalRefreshError(aadErr("invalid_grant", [50173])), true);
  assert.strictEqual(global.isTerminalRefreshError(aadErr("invalid_grant", [700082])), true);
  assert.strictEqual(global.isTerminalRefreshError(aadErr("interaction_required", [50076])), true);
  assert.strictEqual(global.isTerminalRefreshError(new Error("OAuth: AADSTS700084: expired")), true, "code parsed from the message");
});

test("isTerminalRefreshError: transient failures are not terminal", () => {
  assert.strictEqual(global.isTerminalRefreshError(new TypeError("Failed to fetch")), false);
  assert.strictEqual(global.isTerminalRefreshError(aadErr("temporarily_unavailable", [])), false);
  assert.strictEqual(global.isTerminalRefreshError(aadErr("server_error", [500011])), false);
  assert.strictEqual(global.isTerminalRefreshError(null), false);
});

test("oauthSignInErrorKind: maps common AADSTS codes", () => {
  assert.strictEqual(global.oauthSignInErrorKind(aadErr("access_denied", [90094])), "admin");
  assert.strictEqual(global.oauthSignInErrorKind(new Error("Sign-in: AADSTS65001: The user or administrator has not consented")), "admin");
  assert.strictEqual(global.oauthSignInErrorKind(aadErr("invalid_request", [50011])), "config");
  assert.strictEqual(global.oauthSignInErrorKind(aadErr("invalid_request", [9002326])), "config");
  assert.strictEqual(global.oauthSignInErrorKind(aadErr("invalid_request", [50020])), "account");
  assert.strictEqual(global.oauthSignInErrorKind(new Error("The user did not approve access.")), "cancelled");
  assert.strictEqual(global.oauthSignInErrorKind(aadErr("access_denied", [65004])), "cancelled");
  assert.strictEqual(global.oauthSignInErrorKind(aadErr("invalid_request", [12345])), null);
});

test("oauthErrorMessage: friendly text, raw detail trimmed", () => {
  assert.match(global.oauthErrorMessage(aadErr("access_denied", [90094])), /administrator/);
  assert.match(global.oauthErrorMessage(aadErr("invalid_request", [50011])), /AADSTS50011/);
  const generic = global.oauthErrorMessage(new Error("OAuth: AADSTS12345: Something odd.\r\nTrace ID: abc\r\nCorrelation ID: def"));
  assert.strictEqual(generic, "Sign-in failed: AADSTS12345: Something odd.");
});

test("oauthRefresh: terminal failure clears tokens and throws an expired error", async () => {
  let store = { oauthClientId: "cid", oauthTenant: "organizations", oauthRefresh: "dead", oauthAccess: "old" };
  global.getConfig = async () => ({ ...store });
  global.setConfig = async (p) => { store = { ...store, ...p }; };
  global.oauthTokenRequest = async () => { throw aadErr("invalid_grant", [700084]); };
  await assert.rejects(global.oauthRefresh(), (e) => global.isOAuthExpiredError(e));
  assert.strictEqual(store.oauthRefresh, "");
  assert.strictEqual(store.oauthAccess, "");
});

test("oauthRefresh: keeps a token another context stored meanwhile", async () => {
  let store = { oauthClientId: "cid", oauthRefresh: "dead" };
  global.getConfig = async () => ({ ...store });
  global.setConfig = async (p) => { store = { ...store, ...p }; };
  global.oauthTokenRequest = async () => { store.oauthRefresh = "fresh"; throw aadErr("invalid_grant", [700084]); };
  await assert.rejects(global.oauthRefresh(), (e) => global.isOAuthExpiredError(e));
  assert.strictEqual(store.oauthRefresh, "fresh");
});

test("oauthRefresh: transient failure keeps tokens and rethrows as-is", async () => {
  let store = { oauthClientId: "cid", oauthRefresh: "ok" };
  global.getConfig = async () => ({ ...store });
  global.setConfig = async (p) => { store = { ...store, ...p }; };
  global.oauthTokenRequest = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(global.oauthRefresh(), (e) => !global.isOAuthExpiredError(e));
  assert.strictEqual(store.oauthRefresh, "ok");
});

test("getAccessToken: no tokens → expired error (no interactive flow)", async () => {
  global.getConfig = async () => ({ authMode: "oauth", oauthAccess: "", oauthRefresh: "" });
  global.chrome.identity.launchWebAuthFlow = () => { throw new Error("must not open a window"); };
  await assert.rejects(global.getAccessToken(), (e) => global.isOAuthExpiredError(e));
});

// ---------- token capabilities (capabilities.js) + 401/403 classification in req() ----------
const AdoCapsReal = require("../src/core/api/capabilities.js");

function memStore(fpRef, nowRef) {
  let saved = null;
  const store = AdoCapsReal.createStore({
    read: async () => saved,
    write: async (v) => { saved = JSON.parse(JSON.stringify(v)); },
    fingerprint: async () => (fpRef.fp ? { fp: fpRef.fp, org: "o" } : null),
    now: () => (nowRef ? nowRef.t : Date.now()),
  });
  return { store, saved: () => saved };
}

test("capabilityFor: maps each endpoint family to its scope", () => {
  const f = AdoCapsReal.capabilityFor;
  const O = "https://dev.azure.com/o", P = O + "/p";
  assert.strictEqual(f("GET", O + "/_apis/connectionData?api-version=7.1-preview"), null);
  assert.strictEqual(f("POST", O + "/_apis/IdentityPicker/Identities?api-version=7.1-preview.1"), "identitySearch");
  assert.strictEqual(f("GET", O + "/_apis/projects?stateFilter=wellFormed"), "projectTeam");
  assert.strictEqual(f("GET", O + "/_apis/projects/p/teams/t/members?api-version=7.1"), "projectTeam");
  assert.strictEqual(f("GET", O + "/_apis/projects/p?api-version=7.1"), "projectTeam");
  assert.strictEqual(f("POST", P + "/_apis/wit/wiql?api-version=7.1"), "workItems");
  assert.strictEqual(f("POST", P + "/_apis/wit/workitemsbatch?api-version=7.1"), "workItems");
  assert.strictEqual(f("GET", P + "/_apis/wit/workItems/5/updates?api-version=7.1"), "workItems");
  assert.strictEqual(f("PATCH", P + "/_apis/wit/workitems/5?api-version=7.1"), "workItemsWrite");
  assert.strictEqual(f("POST", P + "/_apis/wit/workItems/5/comments?api-version=7.1-preview.3"), "workItemsWrite");
  assert.strictEqual(f("POST", O + "/_apis/wit/$batch?api-version=7.1"), "workItemsWrite");
  assert.strictEqual(f("POST", O + "/p/team/_apis/work/teamsettings/iterations?api-version=7.1"), "workItemsWrite");
  assert.strictEqual(f("GET", "https://app.vssps.visualstudio.com/_apis/profile/profiles/me"), null);
});

test("capability store: record/get/deniedList, and a new token starts clean", async () => {
  const fp = { fp: "o|pat:aaa" };
  const { store } = memStore(fp);
  await store.load();
  assert.strictEqual(store.get("identitySearch"), "unknown");
  await store.record("identitySearch", "denied");
  await store.record("projectTeam", "ok");
  assert.deepStrictEqual(store.deniedList(), ["identitySearch"]);
  await store.dismiss("people.identity");
  assert.ok(store.isDismissed("people.identity"));
  fp.fp = "o|pat:bbb";
  store.invalidate();
  await store.load();
  assert.strictEqual(store.get("identitySearch"), "unknown");
  assert.ok(!store.isDismissed("people.identity"));
  await store.record("nonsense", "denied");
  assert.deepStrictEqual(store.deniedList(), []);
});

test("capability store: state survives a reload for the same token; ok clears denied", async () => {
  const fp = { fp: "o|pat:aaa" };
  const a = memStore(fp);
  await a.store.record("identitySearch", "denied");
  const b = AdoCapsReal.createStore({ read: async () => a.saved(), write: async () => {}, fingerprint: async () => ({ fp: fp.fp, org: "o" }) });
  await b.load();
  assert.strictEqual(b.get("identitySearch"), "denied");
  await a.store.record("identitySearch", "ok");
  assert.deepStrictEqual(a.store.deniedList(), []);
});

test("capability store: a denial is re-learned after the TTL (PAT scopes can be edited in place)", async () => {
  const clock = { t: 1000 };
  const { store } = memStore({ fp: "o|pat:aaa" }, clock);
  await store.record("projectTeam", "denied");
  clock.t += 13 * 60 * 60 * 1000;
  assert.strictEqual(store.get("projectTeam"), "unknown");
});

// Drives the real req(): `routes` maps a URL substring to an HTTP status.
async function withReq(routes, fn) {
  global.req = realReq;
  global.MAX_RETRIES = 0;
  vm.runInThisContext("tokenCheck = null");
  const events = [];
  const calls = [];
  global.window = { dispatchEvent: (e) => events.push(e.type) };
  global.getConfig = async () => ({ org: "o", project: "p", authMode: "pat", pat: "x" });
  const { store } = memStore({ fp: "o|pat:x" });
  global.AdoCaps = { ...AdoCapsReal, store };
  global.fetch = async (url, init) => {
    calls.push((init && init.method || "GET") + " " + url);
    const hit = Object.keys(routes).find(k => url.includes(k));
    const status = hit ? routes[hit] : 200;
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => (status < 300 ? "{}" : JSON.stringify({ message: "TF400813: not authorized" })) };
  };
  try { return await fn({ events, calls, store }); }
  finally { delete global.window; delete global.AdoCaps; }
}
const ORG = "https://dev.azure.com/o";

test("req: 401 on an optional endpoint with a working token → denied, no reconnect prompt", () => withReq(
  { IdentityPicker: 401 },
  async ({ events, calls, store }) => {
    await assert.rejects(global.req("POST", ORG + "/_apis/IdentityPicker/Identities?api-version=7.1-preview.1", {}),
      (e) => e.capability === "identitySearch" && e.code === "capability_denied" && e.status === 401);
    assert.deepStrictEqual(events, []);
    assert.ok(calls.some(c => c.includes("connectionData")), "token was re-checked");
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(store.get("identitySearch"), "denied");
  }));

test("req: 401 on an optional endpoint with a dead token → reconnect prompt, nothing recorded", () => withReq(
  { IdentityPicker: 401, connectionData: 401 },
  async ({ events, store }) => {
    await assert.rejects(global.req("POST", ORG + "/_apis/IdentityPicker/Identities?api-version=7.1-preview.1", {}), (e) => e.status === 401);
    assert.deepStrictEqual(events, ["ado-401"]);
    assert.strictEqual(store.get("identitySearch"), "unknown");
  }));

test("req: 401 on a core read fires ado-401 straight away (no extra request)", () => withReq(
  { wiql: 401 },
  async ({ events, calls }) => {
    await assert.rejects(global.req("POST", ORG + "/p/_apis/wit/wiql?api-version=7.1", { query: "x" }), (e) => e.status === 401);
    assert.deepStrictEqual(events, ["ado-401"]);
    assert.ok(!calls.some(c => c.includes("connectionData")));
  }));

test("req: suppress401Event still suppresses a dead-token prompt", () => withReq(
  { IdentityPicker: 401, connectionData: 401 },
  async ({ events }) => {
    await assert.rejects(global.req("POST", ORG + "/_apis/IdentityPicker/Identities", {}, undefined, { suppress401Event: true }));
    assert.deepStrictEqual(events, []);
  }));

test("req: 401 on a write with a working token → message names the scope, no prompt", () => withReq(
  { "workitems/5": 401 },
  async ({ events, store }) => {
    await assert.rejects(global.req("PATCH", ORG + "/p/_apis/wit/workitems/5?api-version=7.1", [{ op: "test", path: "/rev", value: 1 }]),
      (e) => e.capability === "workItemsWrite" && /Work Items · Read & write/.test(e.message) && /HTTP 401/.test(e.detail));
    assert.deepStrictEqual(events, []);
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(store.get("workItemsWrite"), "denied");
  }));

test("req: 403 on a write keeps 'HTTP 403' (denyOnForbidden) but isn't recorded as a scope denial", () => withReq(
  { "workitems/5": 403 },
  async ({ events, store }) => {
    await assert.rejects(global.req("PATCH", ORG + "/p/_apis/wit/workitems/5?api-version=7.1", []),
      (e) => /HTTP 403/.test(e.message) && /Work Items · Read & write/.test(e.message));
    assert.deepStrictEqual(events, []);
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(store.get("workItemsWrite"), "unknown");
  }));

test("req: 403 on an optional read is a denial without a token re-check", () => withReq(
  { "/teams": 403 },
  async ({ events, calls, store }) => {
    await assert.rejects(global.req("GET", ORG + "/_apis/projects/p/teams?api-version=7.1"), (e) => e.capability === "projectTeam");
    assert.deepStrictEqual(events, []);
    assert.ok(!calls.some(c => c.includes("connectionData")));
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(store.get("projectTeam"), "denied");
  }));

test("req: success records ok; an explicit setup header records nothing", () => withReq(
  {},
  async ({ store }) => {
    await global.req("GET", ORG + "/_apis/projects/p/teams?api-version=7.1", undefined, undefined, { auth: "Basic eA==" });
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(store.get("projectTeam"), "unknown");
    await global.req("GET", ORG + "/_apis/projects/p/teams?api-version=7.1");
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(store.get("projectTeam"), "ok");
  }));

(async () => {
  for (const { name, fn } of queued) {
    try { await fn(); pass++; console.log("  ok   " + name); }
    catch (e) { fail++; console.error("FAIL   " + name + "\n       " + (e && e.stack || e)); }
  }
  console.log(`API tests finished: ${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
})();
