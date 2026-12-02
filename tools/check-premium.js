// Guards the feature registry while billing is paused. ProCatalog (src/components/pro-catalog.js)
// is the single place a feature is declared; the Roadmap panel and the (dormant) entitlement
// code derive from it. Invariants checked here:
//
//   - every declaration is complete and well-formed (tier, status, en.json strings);
//   - MONETIZATION_ENABLED is off and every feature resolves to tier 'free' — nothing gated;
//   - no purchase / badge UI is wired back in (data-pro-feature, PremiumPaywall, pro-glow);
//   - every theme pointing at a feature points at a declared one.
//
// Chrome Web Store rejects listings that advertise features which do not work, so a stray
// PRO badge or paywall is a release blocker, not a cosmetic bug.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");

const catalog = require(path.join(root, "src/components/pro-catalog.js"));
const en = JSON.parse(read("src/locales/en.json"));
const errors = [];

function listJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir + "/" + e.name;
    if (e.isDirectory()) out.push(...listJs(rel));
    else if (e.name.endsWith(".js")) out.push(rel);
  }
  return out;
}

const TIERS = ["free", "preview", "pro"];
const STATUSES = ["planned", "stub", "partial", "live"];

// ---- 1. every declaration is complete and well-formed -------------------------------------
const seen = new Set();
for (const g of catalog.GROUPS) {
  if (!en[g.group]) errors.push(`group "${g.group}" has no en.json string`);
  for (const f of g.items) {
    if (seen.has(f.key)) errors.push(`feature "${f.key}" is declared twice`);
    seen.add(f.key);

    if (!TIERS.includes(f.tier)) {
      errors.push(`feature "${f.key}": tier "${f.tier}" is not one of ${TIERS.join(" / ")} — it would silently behave as 'pro'`);
    }
    if (!STATUSES.includes(f.status)) {
      errors.push(`feature "${f.key}": status "${f.status}" is not one of ${STATUSES.join(" / ")}`);
    }
    for (const k of ["titleKey", "descKey"]) {
      if (!f[k]) errors.push(`feature "${f.key}": ${k} is missing`);
      else if (!en[f[k]]) errors.push(`feature "${f.key}": ${k} "${f[k]}" is missing from en.json`);
    }
  }
}

// ---- 2. nothing is gated ------------------------------------------------------------------
if (catalog.MONETIZATION_ENABLED !== false) {
  errors.push("ProCatalog.MONETIZATION_ENABLED must be false — there is no billing, so nothing may be gated");
}
for (const k of [...catalog.keys(), "__undeclared__"]) {
  if (catalog.tier(k) !== "free") errors.push(`feature "${k}": effective tier is "${catalog.tier(k)}", expected "free"`);
}

// ---- 2b. no upsell copy in any locale --------------------------------------------------------
for (const lang of ["en", "de", "es", "ru"]) {
  const dict = JSON.parse(read(`src/locales/${lang}.json`));
  for (const [k, v] of Object.entries(dict)) {
    if (/\bPRO\b|\bPro\b|coming soon|\$\d/.test(v)) errors.push(`src/locales/${lang}.json: "${k}" still advertises a paid tier: ${JSON.stringify(v)}`);
  }
}

// ---- 3. no purchase / badge UI is wired back in --------------------------------------------
const uiFiles = ["index.html", ...listJs("src")];
for (const file of uiFiles) {
  const text = read(file);
  if (/data-pro-feature/.test(text) && !file.endsWith("pro-button-manager.js")) {
    errors.push(`${file}: data-pro-feature is back — features are not badged or gated`);
  }
  if (/PremiumPaywall\s*\.\s*open|BUY_URL|#pricing/.test(text)) {
    errors.push(`${file}: a paywall / purchase entry point is back`);
  }
  if (/class="[^"]*\bpro-(glow|preview)\b/.test(text)) {
    errors.push(`${file}: a pro-glow / pro-preview class is hardcoded in markup`);
  }
}
if (fs.existsSync(path.join(root, "src/components/premium-paywall.js"))) {
  errors.push("src/components/premium-paywall.js is back — the paywall was removed");
}

// ---- 4. themes refer to declared features -------------------------------------------------
for (const m of read("src/app/settings.js").matchAll(/feature:\s*'(\w+)'/g)) {
  if (!catalog.has(m[1])) errors.push(`settings.js (THEMES): "${m[1]}" is not declared in ProCatalog`);
}

// ---- 5. the old per-module registries are really gone --------------------------------------
if (/const\s+TIERS\s*=/.test(read("src/components/pro-button-manager.js"))) {
  errors.push("pro-button-manager.js: a local TIERS table is back — tiers belong in ProCatalog only");
}
if (/const\s+CATALOG\s*=\s*\[/.test(read("src/components/pro-features.js"))) {
  errors.push("pro-features.js: a local CATALOG is back — the feature list belongs in ProCatalog only");
}

if (errors.length) {
  console.error("Premium registry check FAILED:\n" + errors.map(e => "  - " + e).join("\n"));
  process.exit(1);
}

const planned = catalog.roadmap().reduce((n, g) => n + g.items.length, 0);
const live = catalog.keys().filter(k => catalog.isLive(k));
console.log(`Feature registry check OK (${catalog.keys().length} features, all free; ` +
  `live: ${live.length}, on the roadmap: ${planned})`);
