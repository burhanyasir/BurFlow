// Team 3 LATENCY 2026-12-27 08:32 PKT — remaining unbounded one-shot
// class after lat0653 (fetchWithAuth GETs) + lat0753 (apiClient
// GET/HEAD + XHR): the platform-owner surfaces bypass both clients
// because they carry the separate owner_token. Five duplicated
// ownerFetch choke points (OwnerAdminPanel, OwnerPowers, OwnerInbox,
// SignupDashboard, AdminManualBilling) plus AgentInboxPage's direct
// /owner/tenants fallback fetch issue one-shot GET loads — tenants,
// overview, platform-health, usage, unmatched billing, signups,
// tickets, payments, agent conversations, manual-billing tenants —
// with no signal at all. One hung cold-wake socket leaves the owner
// dashboard (visitor/bought proof surface) on its loading state
// forever; Promise.all loads never settle, so even the per-section
// error states never render. Mutations ride the same helpers
// (plan/status/extend/cancel/delete, ticket reply/close, payment
// approve/reject) and must stay unbounded (lat0453 double-apply:
// client abort does not cancel the server). Fix: one shared
// ownerFetchJson core applying the shared oneShotReadTimeoutMs
// decision (GET/HEAD 30s, caller signal keeps its ladder, explicit
// timeoutMs wins / null opts out, mutations unbounded), mid-body
// abort propagates instead of AdminManualBilling's catch-{} success,
// bound expiry maps to REQUEST_TIMEOUT like apiClient/fetchWithAuth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/owner-fetch-core.ts');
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

test('core: bounded GET on a hung socket settles as REQUEST_TIMEOUT', async () => {
  assert.ok(core?.ownerFetchJson, 'owner-fetch-core must export ownerFetchJson');
  mockFetch(hungFetch);
  try {
    await assert.rejects(
      core.ownerFetchJson('/api/owner/platform-health', undefined, { timeoutMs: 20 }),
      (err: any) => err.code === 'REQUEST_TIMEOUT',
    );
  } finally { restoreFetch(); }
});

test('core: mutation stays unbounded by default (lat0453 double-apply)', async () => {
  assert.ok(core?.ownerFetchJson);
  let seenSignal: any = 'unset';
  mockFetch(async (_url: string, init: any) => {
    seenSignal = init?.signal;
    await new Promise((r) => setTimeout(r, 40));
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  try {
    const data = await core.ownerFetchJson('/api/owner/tenants/x/plan',
      { method: 'POST', body: '{}' });
    assert.deepEqual(data, { ok: true });
    assert.equal(seenSignal, undefined, 'POST must not get a bound signal');
  } finally { restoreFetch(); }
});

test('core: caller signal keeps its ladder — abort stays AbortError, not timeout', async () => {
  assert.ok(core?.ownerFetchJson);
  mockFetch(hungFetch);
  try {
    const controller = new AbortController();
    const attempt = core.ownerFetchJson('/api/owner/tenants', { signal: controller.signal });
    controller.abort();
    await assert.rejects(attempt, (err: any) => err.name === 'AbortError' && err.code !== 'REQUEST_TIMEOUT');
  } finally { restoreFetch(); }
});

test('core: mid-body abort propagates, never {} success; empty 200 and error body preserved', async () => {
  assert.ok(core?.ownerFetchJson);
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
      core.ownerFetchJson('/api/owner/usage', undefined, { timeoutMs: 20 }),
      (err: any) => err.code === 'REQUEST_TIMEOUT',
    );
  } finally { restoreFetch(); }

  mockFetch(async () => ({
    ok: true, status: 200,
    json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
    text: async () => '',
  }));
  try {
    assert.deepEqual(await core.ownerFetchJson('/api/owner/overview'), {},
      'genuine empty-body 200 still succeeds as {}');
  } finally { restoreFetch(); }

  mockFetch(async () => ({
    ok: false, status: 403,
    json: async () => ({ error: 'Owner only' }),
    text: async () => '',
  }));
  try {
    await assert.rejects(core.ownerFetchJson('/api/owner/tenants'), /Owner only/);
  } finally { restoreFetch(); }
});

test('wiring: all five ownerFetch copies delegate to the shared bounded core', () => {
  const files: Array<[string, string]> = [
    ['src/pages/admin/owner/OwnerAdminPanel.tsx', '/owner'],
    ['src/pages/admin/owner/OwnerPowers.tsx', '/owner'],
    ['src/pages/admin/owner/OwnerInbox.tsx', '/support'],
    ['src/pages/admin/owner/SignupDashboard.tsx', '/owner'],
    ['src/pages/admin/billing/AdminManualBilling.tsx', '/owner'],
  ];
  for (const [file, base] of files) {
    const src = read(file);
    assert.match(src, /import \{ ownerFetchJson \} from '[^']*lib\/owner-fetch-core'/,
      `${file} must import the shared core`);
    const start = src.indexOf('function ownerFetch');
    assert.ok(start >= 0, `${file} keeps its ownerFetch choke point`);
    const fn = src.slice(start, start + 700);
    assert.match(fn, new RegExp(`ownerFetchJson.*\\$\\{API_BASE\\}${base.replace('/', '\\/')}\\$\\{path\\}`),
      `${file} ownerFetch must delegate with its ${base} base`);
    assert.doesNotMatch(fn, /await fetch\(|return fetch\(/,
      `${file} ownerFetch must not raw-fetch unbounded`);
    // Owner token header semantics preserved at the choke point.
    assert.match(fn, /owner_token/, `${file} keeps owner_token auth`);
  }
});

test('wiring: AgentInbox owner-tenants fallback uses the bounded core', () => {
  const src = read('src/pages/admin/agent/AgentInboxPage.tsx');
  assert.match(src, /import \{ ownerFetchJson \} from '[^']*lib\/owner-fetch-core'/);
  assert.doesNotMatch(src, /fetch\(`\$\{API_BASE\}\/owner\/tenants`/,
    'direct unbounded owner-tenants fetch must be gone');
  assert.match(src, /ownerFetchJson[^\n]*\/owner\/tenants/,
    'fallback load goes through the bounded core');
});

test('wiring: core decision comes from shared oneShotReadTimeoutMs (GET/HEAD 30s default)', () => {
  const src = read('src/lib/owner-fetch-core.ts');
  assert.match(src, /oneShotReadTimeoutMs\(init\?\.method/,
    'bound decision keyed on method via shared core');
  assert.match(src, /REQUEST_TIMEOUT/, 'bound expiry surfaces as REQUEST_TIMEOUT');
  assert.match(src, /timeoutSignal\(boundMs, init\?\.signal/,
    'explicit bound stays linked with caller signal');
});
