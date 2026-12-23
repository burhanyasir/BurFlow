// Run: node --test tests/security24-legacy-env.test.mjs
// Security24 (2026-12-22): the legacy demo server (root server.js) and its
// logger keyed production hardening off an exact
// `NODE_ENV === "production"` check — the last sites of the class
// security21/22 closed in the SaaS API and seed entrypoints. An unset or
// typo'd NODE_ENV on a deployed copy therefore reflected localhost CORS
// origins (server.js) and ran the logger at debug level with the dev
// transport (lib/logger.js). Hardening must fail closed: production
// unless NODE_ENV is explicitly development/test, and the local demo
// launchers pin development explicitly so the demo keeps working.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const require = createRequire(import.meta.url);

test('legacy env helper fails closed on unset/typo NODE_ENV', () => {
  const { isExplicitDevOrTestEnv, requiresProductionHardening } =
    require(path.join(root, 'lib', 'env.js'));
  for (const nodeEnv of [undefined, '', 'production', 'prodution', 'prod', 'staging', 'Production ']) {
    const env = nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv };
    assert.equal(isExplicitDevOrTestEnv(env), false, `NODE_ENV=${nodeEnv}`);
    assert.equal(requiresProductionHardening(env), true, `NODE_ENV=${nodeEnv}`);
  }
  for (const nodeEnv of ['development', 'test', ' Development ', 'TEST']) {
    const env = { NODE_ENV: nodeEnv };
    assert.equal(isExplicitDevOrTestEnv(env), true, `NODE_ENV=${nodeEnv}`);
    assert.equal(requiresProductionHardening(env), false, `NODE_ENV=${nodeEnv}`);
  }
});

test('server.js and lib/logger.js use the fail-closed helper, no exact check left', () => {
  for (const rel of ['server.js', path.join('lib', 'logger.js')]) {
    const src = read(rel);
    assert.ok(
      !/NODE_ENV\s*===?\s*["']production["']/.test(src),
      `${rel} still has an exact production check`,
    );
    assert.ok(src.includes('requiresProductionHardening'), `${rel} must use the helper`);
  }
});

test('local demo launchers pin development explicitly', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.start, /NODE_ENV=development/);
  assert.match(read('start-demo.ps1'), /\$env:NODE_ENV\s*=\s*"development"/);
});
