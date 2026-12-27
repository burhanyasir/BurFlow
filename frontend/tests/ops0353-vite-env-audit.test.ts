// Team7 ops 2026-12-27 03:53 PKT — frontend VITE_* env audit.
// Silent no-op class (same family as WEBSITE_SCANNER_DB_PATH 0232):
//  - frontend/.env.example documented six VITE_WHOP_CHECKOUT_* purchase
//    URLs ("leave empty until created — UI then shows checkout not
//    configured"), but src/lib/whop.ts deliberately NEVER reads them:
//    static links are unbound and can credit no workspace, only the
//    server-issued tenant-bound URL may open. An operator following the
//    example sets all six, believes checkout is configured, and nothing
//    changes. render.yaml repeated the same instruction for Vercel.
//  - VITE_POSTHOG_API_KEY / VITE_POSTHOG_REGION are read by
//    src/lib/analytics.ts (setting the key turns analytics forwarding
//    ON) but were absent from .env.example — undocumented switch.
//  - Both Dockerfiles declared dead VITE_PADDLE_ENV /
//    VITE_PADDLE_CLIENT_TOKEN build args (Paddle era; no frontend code
//    reads them) while VITE_WHOP_PORTAL_URL, which IS read, had no ARG
//    in either Dockerfile, so a Docker build could never set it.
//  - engine/docker-compose.yml passed three VITE_WHOP_CHECKOUT_* build
//    args that Dockerfile.frontend never declares — silently dropped.
// Fix is docs/build parity only: checkout stays server-issued, no
// static-link fallback is wired, no env value is echoed anywhere.
// This suite is a parity audit so the class cannot silently return:
// documented set == read set == Dockerfile ARG set, compose args all
// declared. Source-wiring evidence only; no live/build claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

// Vars the frontend bundle actually reads via import.meta.env.
const readVars = new Set<string>();
for (const file of walk(join(root, 'frontend/src'))) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/import\.meta\.env\??\.(VITE_[A-Z0-9_]+)/g)) {
    readVars.add(m[1]);
  }
}

const example = read('frontend/.env.example');
const documented = new Set(
  [...example.matchAll(/^(VITE_[A-Z0-9_]+)=/gm)].map((m) => m[1]),
);

const dockerArgs = (p: string) =>
  new Set([...read(p).matchAll(/^ARG (VITE_[A-Z0-9_]+)/gm)].map((m) => m[1]));

const sorted = (s: Set<string>) => [...s].sort();

test('every documented VITE_* var is read by the bundle (no silent no-op)', () => {
  assert.deepEqual(sorted(documented), sorted(readVars),
    `documented=${sorted(documented)} read=${sorted(readVars)}`);
});

test('checkout links are warned as never-read, not offered as config', () => {
  assert.match(example, /VITE_WHOP_CHECKOUT_\*/,
    'example keeps an explicit warning naming the dead vars');
  assert.match(example, /never read|NEVER read/i);
  assert.doesNotMatch(example, /^VITE_WHOP_CHECKOUT_[A-Z_]+=/m,
    'no assignable checkout-link lines remain');
});

test('analytics switch is documented with its privacy effect', () => {
  assert.ok(documented.has('VITE_POSTHOG_API_KEY'));
  assert.ok(documented.has('VITE_POSTHOG_REGION'));
  assert.match(example, /analytics/i);
});

test('root Dockerfile ARG set matches the read set (no dead/missing)', () => {
  assert.deepEqual(sorted(dockerArgs('Dockerfile')), sorted(readVars));
});

test('engine/Dockerfile.frontend ARG set matches the read set', () => {
  assert.deepEqual(sorted(dockerArgs('engine/Dockerfile.frontend')), sorted(readVars));
});

test('compose frontend build args are all declared and live', () => {
  const compose = read('engine/docker-compose.yml');
  const args = new Set(
    [...compose.matchAll(/^\s+(VITE_[A-Z0-9_]+):/gm)].map((m) => m[1]),
  );
  const declared = dockerArgs('engine/Dockerfile.frontend');
  for (const a of args) {
    assert.ok(declared.has(a), `compose arg ${a} has no ARG in Dockerfile.frontend (silently dropped)`);
    assert.ok(readVars.has(a), `compose arg ${a} is never read by the bundle`);
  }
  assert.deepEqual(sorted(args), sorted(readVars),
    'compose can set every var the bundle reads');
});

test('render.yaml does not instruct setting dead checkout vars', () => {
  assert.doesNotMatch(read('render.yaml'), /add VITE_WHOP_CHECKOUT/);
});
