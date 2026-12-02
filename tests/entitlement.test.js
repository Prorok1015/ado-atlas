// Unit tests for EntitlementManager. Billing is paused: the invariant that matters now is
// that NOTHING is gated and no guard can revert what a user chose (their theme). The isPro
// tests stay so the dormant subscription logic is still correct if billing ever returns.
const assert = require("node:assert");

// Minimal extension-API mocks; the manager only touches chrome.storage.local in init().
global.window = global;
let storage = {};
global.chrome = {
  storage: { local: {
    get: async keys => { const o = {}; for (const k of keys) if (k in storage) o[k] = storage[k]; return o; },
    set: async patch => { Object.assign(storage, patch); }
  } }
};
// The paywall module is gone; a stand-in records any attempt to open one anyway.
let paywallFor = null;
global.PremiumPaywall = { open: f => { paywallFor = f; } };

const catalog = require("../src/components/pro-catalog.js");
require("../src/components/entitlement-manager.js");
const EM = global.EntitlementManager;

const DAY = 24 * 60 * 60 * 1000;
// Put the manager in a known state without going through storage.
function setState(s, devForce = false) {
  EM._state = Object.assign({ tier: "free", status: "none", expires_at: 0, last_validated_at: 0 }, s);
  EM._devForcePro = devForce;
  paywallFor = null;
}

let pass = 0, fail = 0;
const queued = [];
function test(name, fn) { queued.push({ name, fn }); }
process.on("unhandledRejection", e => { console.error("UNHANDLED REJECTION\n  " + (e && e.stack || e)); process.exit(1); });

// ---- isPro -------------------------------------------------------------------------------
test("isPro: a free tier is not Pro", () => {
  setState({ tier: "free" });
  assert.strictEqual(EM.isPro(), false);
});

test("isPro: an active subscription is Pro", () => {
  setState({ tier: "pro", status: "active" });
  assert.strictEqual(EM.isPro(), true);
});

test("isPro: past_due inside the grace period stays Pro (a network blip must not lock a payer out)", () => {
  setState({ tier: "pro", status: "past_due", last_validated_at: Date.now() - 3 * DAY });
  assert.strictEqual(EM.isPro(), true);
});

test("isPro: past_due beyond the 7-day grace period is NOT Pro", () => {
  setState({ tier: "pro", status: "past_due", last_validated_at: Date.now() - 8 * DAY });
  assert.strictEqual(EM.isPro(), false);
});

test("isPro: never validated (last_validated_at = 0) is not Pro once past_due", () => {
  setState({ tier: "pro", status: "past_due", last_validated_at: 0 });
  assert.strictEqual(EM.isPro(), false);
});

test("isPro: the dev override forces Pro", () => {
  setState({ tier: "free" }, true);
  assert.strictEqual(EM.isPro(), true);
});

// ---- nothing is gated ----------------------------------------------------------------------
test("billing is paused: the catalog switch is off", () => {
  assert.strictEqual(catalog.MONETIZATION_ENABLED, false);
});

test("gate: a free user passes EVERY declared feature, and no paywall opens", () => {
  setState({ tier: "free" });
  for (const k of catalog.keys()) {
    assert.strictEqual(EM.gate(k), true, `feature "${k}" is gated`);
    assert.strictEqual(EM.isEntitled(k), true, `feature "${k}" is not entitled`);
  }
  assert.strictEqual(paywallFor, null);
});

test("gate: an undeclared feature also passes (no fail-closed paywall while billing is paused)", () => {
  setState({ tier: "free" });
  assert.strictEqual(EM.gate("not_a_feature"), true);
  assert.strictEqual(paywallFor, null);
});

test("gate: an expired subscriber is not locked out of anything", () => {
  setState({ tier: "pro", status: "past_due", last_validated_at: Date.now() - 30 * DAY });
  for (const k of catalog.keys()) assert.strictEqual(EM.gate(k), true, k);
});

test("roadmap: lists only features that are not shipped", () => {
  const items = catalog.roadmap().flatMap(g => g.items);
  assert.ok(items.length > 0);
  for (const it of items) assert.notStrictEqual(it.status, "live", it.key);
  for (const k of catalog.keys().filter(k => catalog.isLive(k))) {
    assert.ok(!items.some(it => it.key === k), `live feature "${k}" is on the roadmap`);
  }
});

test("theme guard: a free user on every extra theme keeps it at boot", () => {
  setState({ tier: "free" });
  EM._guards.clear();
  const prefs = { theme: "paper", themeDay: "paper", themeNight: "ultra", autoTheme: "off" };
  const writes = [];
  global.App = { prefs: { get: k => prefs[k], set: (k, v) => { writes.push(k); prefs[k] = v; } } };
  delete require.cache[require.resolve("../src/app/settings.js")];
  require("../src/app/settings.js");
  for (const id of ["ultra", "nocturne", "paper"]) {
    assert.strictEqual(global.App.settings.isThemeAllowed(id), true, id);
    prefs.theme = id;
    assert.deepStrictEqual(EM.enforceEntitlements(), [], `theme "${id}" was reverted`);
  }
  assert.deepStrictEqual(writes, [], "a guard wrote to prefs");
});

// ---- entitlement guards ------------------------------------------------------------------
test("guards: run and collect the labels of what they reverted", () => {
  EM._guards.clear();
  EM.registerGuard("theme", () => "Ultra Dark");
  EM.registerGuard("formatting", () => null);          // nothing to revert
  assert.deepStrictEqual(EM.enforceEntitlements(), ["Ultra Dark"]);
});

test("guards: a throwing guard does not take down the others (or the boot)", () => {
  EM._guards.clear();
  EM.registerGuard("broken", () => { throw new Error("boom"); });
  EM.registerGuard("theme", () => "Paper");
  assert.deepStrictEqual(EM.enforceEntitlements(), ["Paper"]);
});

test("guards: registering the same id twice replaces it (no double-revert)", () => {
  EM._guards.clear();
  EM.registerGuard("theme", () => "old");
  EM.registerGuard("theme", () => "new");
  assert.deepStrictEqual(EM.enforceEntitlements(), ["new"]);
});

test("guards: nothing registered means nothing reverted", () => {
  EM._guards.clear();
  assert.deepStrictEqual(EM.enforceEntitlements(), []);
});

(async () => {
  for (const { name, fn } of queued) {
    try { await fn(); pass++; console.log("  ok   " + name); }
    catch (e) { fail++; console.error("FAIL   " + name + "\n       " + (e && e.message)); }
  }
  console.log(`\nEntitlement tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
