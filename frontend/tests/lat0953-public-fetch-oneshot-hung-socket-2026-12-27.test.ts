// Team LATENCY 2026-12-27 09:53 PKT — remaining unbounded public
// one-shot GET class after lat0653/lat0753 (authed clients) +
// lat0832 (owner surfaces): the unauthenticated public reads bypass
// every client. GET /public/billing-config is raw-fetched with no
// signal on Pricing, Signup and LandingV3 — one hung cold-wake
// socket leaves checkoutConfigured unknown forever, so paid CTAs
// stay activation-request wording (or the signup banner never
// resolves) for the whole page view with no settle, no error, no
// retry path. The landing widget bootstrap pair in LandingPageV2
// (GET /widget/public-token then GET /widget/config) likewise hangs
// in 'loading' forever. Neighbours already bounded and untouched:
// /widget/homepage-tenant and /auth/google/status carry
// AbortSignal.timeout(8000). Mutations (public leads, chat,
// preview-scan, checkout, billing request) stay unbounded by design
// (lat0453 double-apply: client abort does not cancel the server).
// Fix: one shared publicFetchJson core mirroring ownerFetchJson —
// shared oneShotReadTimeoutMs decision (GET/HEAD 30s, caller signal
// keeps its ladder, explicit timeoutMs wins / null opts out,
// mutations unbounded), mid-body abort propagates, bound expiry
// maps to REQUEST_TIMEOUT like apiClient/fetchWithAuth/owner core.
// Callers keep their honest-unknown catch semantics: a timeout is
// unknown, never a claim that checkout is unconfigured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/public-fetch-core.ts');
} catch { /* asserted per-test */ }

const realFetch = globalThis.fetch;
function mockFetch(fn: any) { (globalThis as any).fetch = fn; }
function restoreFetch() { (globalThis as any).fetch = realFetch; }

// A fetch whose socket never answers; settles only via abort signal.
const hungFetch = (_url: string, init: any) => new Promise((_resolve, reject) => {
  const signal = init?.signal;
  if (!signal) return; // hangs forever — the bug
  if (signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
  signal.addEventListener('abort', () =>
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
});

test('core: bounded public GET on a hung socket settles as REQUEST_TIMEOUT', async () => {
  assert.ok(core?.publicFetchJson, 'public-fetch-core must export publicFetchJson');
  mockFetch(hungFetch);
  try {
    await assert.rejects(
      core.publicFetchJson('/api/public/billing-config', undefined, { timeoutMs: 20 }),
      (err: any) => err.code === 'REQUEST_TIMEOUT',
    );
  } finally { restoreFetch(); }
});

test('core: default GET carries a bound signal; mutation stays unbounded (lat0453)', async () => {
  assert.ok(core?.publicFetchJson);
  let seenSignal: any = 'unset';
  mockFetch(async (_url: string, init: any) => {
    seenSignal = init?.signal;
    return { ok: true, status: 200, json: async () => ({ checkoutConfigured: true }) };
  });
  try {
    const data = await core.publicFetchJson('/api/public/billing-config');
    assert.deepEqual(data, { checkoutConfigured: true });
    assert.ok(seenSignal instanceof AbortSignal, 'default GET must get the one-shot bound signal');
  } finally { restoreFetch(); }

  seenSignal = 'unset';
  mockFetch(async (_url: string, init: any) => {
    seenSignal = init?.signal;
    await new Promise((r) => setTimeout(r, 40));
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  try {
    const data = await core.publicFetchJson('/api/public/leads',
      { method: 'POST', body: '{}' });
    assert.deepEqual(data, { ok: true });
    assert.equal(seenSignal, undefined, 'POST must not get a bound signal');
  } finally { restoreFetch(); }
});

test('core: caller signal keeps its ladder — abort stays AbortError, not timeout', async () => {
  assert.ok(core?.publicFetchJson);
  mockFetch(hungFetch);
  try {
    const controller = new AbortController();
    const attempt = core.publicFetchJson('/api/widget/config', { signal: controller.signal });
    controller.abort();
    await assert.rejects(attempt, (err: any) => err.name === 'AbortError' && err.code !== 'REQUEST_TIMEOUT');
  } finally { restoreFetch(); }
});

test('core: mid-body abort propagates, never {} success; empty 200 and error body preserved', async () => {
  assert.ok(core?.publicFetchJson);
  // Headers arrive, body hangs until the bound aborts it.
  mockFetch(async (_url: string, init: any) => ({
    ok: true, status: 200,
    json: () => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () =>
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }),
    text: async () => '',
  }));
  try {
    await assert.rejects(
      core.publicFetchJson('/api/widget/config', undefined, { timeoutMs: 20 }),
      (err: any) => err.code === 'REQUEST_TIMEOUT',
    );
  } finally { restoreFetch(); }

  mockFetch(async () => ({
    ok: true, status: 200,
    json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
    text: async () => '',
  }));
  try {
    assert.deepEqual(await core.publicFetchJson('/api/public/billing-config'), {},
      'genuine empty-body 200 still succeeds as {}');
  } finally { restoreFetch(); }

  // Non-OK (e.g. widget paused 403) must reject so callers keep
  // their unknown/fail wording instead of reading it as config.
  mockFetch(async () => ({
    ok: false, status: 403,
    json: async () => ({ error: 'Widget is paused' }),
    text: async () => '',
  }));
  try {
    await assert.rejects(core.publicFetchJson('/api/widget/public-token?tenantId=x'), /Widget is paused/);
  } finally { restoreFetch(); }
});

test('wiring: billing-config loads on Pricing/Signup/LandingV3 use the bounded core', () => {
  const files = [
    'src/pages/pricing/PricingPage.tsx',
    'src/pages/auth/SignupPage.tsx',
    'src/pages/landing/LandingPageV3.tsx',
  ];
  for (const file of files) {
    const src = read(file);
    assert.match(src, /import \{ publicFetchJson \} from '[^']*lib\/public-fetch-core'/,
      `${file} must import the shared core`);
    assert.doesNotMatch(src, /fetch\(`\$\{API_BASE\}\/public\/billing-config`\)/,
      `${file} must not raw-fetch billing-config unbounded`);
    assert.match(src, /publicFetchJson[^\n]*\/public\/billing-config/,
      `${file} billing-config load goes through the bounded core`);
    // Honest-unknown semantics preserved: failure keeps prior wording.
    assert.match(src, /\.catch\(\(\) => \{ \/\* unknown/,
      `${file} keeps unknown-on-failure catch`);
  }
});

test('wiring: landing widget bootstrap pair uses the bounded core, token header preserved', () => {
  const src = read('src/pages/landing/LandingPageV2.tsx');
  assert.match(src, /import \{ publicFetchJson \} from '[^']*lib\/public-fetch-core'/);
  assert.doesNotMatch(src, /fetch\(`\$\{API_BASE\}\/widget\/public-token/,
    'direct unbounded public-token fetch must be gone');
  assert.doesNotMatch(src, /fetch\(`\$\{API_BASE\}\/widget\/config`/,
    'direct unbounded widget/config fetch must be gone');
  assert.match(src, /publicFetchJson[^\n]*\/widget\/public-token/,
    'public-token load goes through the bounded core');
  assert.match(src, /publicFetchJson[^\n]*\/widget\/config/,
    'widget/config load goes through the bounded core');
  assert.match(src, /'x-widget-token': token/,
    'widget token header semantics preserved');
});

test('wiring: core decision comes from shared oneShotReadTimeoutMs (GET/HEAD 30s default)', () => {
  const src = read('src/lib/public-fetch-core.ts');
  assert.match(src, /oneShotReadTimeoutMs\(init\?\.method/,
    'bound decision keyed on method via shared core');
  assert.match(src, /REQUEST_TIMEOUT/, 'bound expiry surfaces as REQUEST_TIMEOUT');
  assert.match(src, /timeoutSignal\(boundMs, init\?\.signal/,
    'explicit bound stays linked with caller signal');
});
