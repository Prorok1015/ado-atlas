// Unit tests for AdoProvider wiring into the global api facade.
const assert = require('node:assert');
const path = require('node:path');

global.window = global;
global.self = global;
global.AdoLib = require(path.join(__dirname, '../src/core/lib.js'));
global.FilterCompiler = require(path.join(__dirname, '../src/core/filter-compiler.js'));

const realSignIn = async (clientId, tenant) => `signed in ${clientId} ${tenant}`;
global.oauthSignIn = realSignIn;
global.api = { oauthSignIn: realSignIn };

require(path.join(__dirname, '../src/core/api/ado-provider.js'));
require(path.join(__dirname, '../src/app/backend.js'));

(async () => {
  console.log('Running AdoProvider tests...');

  assert.strictEqual(global.api.oauthSignIn, realSignIn, 'backend.js must not replace api.oauthSignIn');
  assert.strictEqual(typeof global.api.compileFilter, 'function', 'provider-only methods are still added to api');
  console.log('  ok   backend.js adds provider methods without replacing existing api ones');

  assert.strictEqual(await global.api.oauthSignIn('cid', 'common'), 'signed in cid common');
  assert.strictEqual(await global.AdoProvider.oauthSignIn('cid', 'common'), 'signed in cid common');
  console.log('  ok   Microsoft sign-in reaches the real implementation (no self-recursion)');

  console.log('AdoProvider tests completed');
})().catch(e => { console.error(e); process.exit(1); });
