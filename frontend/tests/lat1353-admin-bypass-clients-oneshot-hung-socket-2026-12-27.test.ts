// Team LATENCY 2026-12-27 13:53 PKT — admin-portal api-client reads
// re-audit. Overlap grep first: apiClient.get/getText already bound
// one-shot GET/HEAD at 30s (lat0753), fetchWithAuth likewise
// (lat0653), owner surfaces via ownerFetchJson (lat0832), public
// reads via publicFetchJson (lat0953), poll reads carry explicit
// bounds (lat0232/0353/0432/0453/0553/0632), bulk-download opt-outs
// are explicit timeoutMs:null (owner-export, lead CSV). The next
// real unbounded class is the two admin bypass choke points that
// never got the treatment:
//  1. authClient.request — GET /agency/workspaces (WorkspaceSwitcher)
//     carried no signal at all, so one hung cold-wake socket left
//     entries null and the switcher silently absent forever (its
//     catch -> entries [] never ran). GET /auth/me was bounded only
//     when a caller passed a signal (refresh/Google ladders); a
//     bare getMe() hung forever.
//  2. useConversationIntelligence fetchJson — bound was opt-in
//     timeoutMs only, so the one-shot admin reads (session detail,
//     dashboard Promise.all sessions+analytics, notes/tags/timeline,
//     leads, follow-ups, visitor funnel) hung on their loading
//     state forever; only the poll reads passed a bound.
// Fix at both choke points via the shared decision: GET/HEAD bound
// at the 30s one-shot ladder by default, a caller signal keeps its
// own ladder (auth refresh/Google, never double-bound), an explicit
// timeoutMs wins linked / null opts out, and mutations stay
// unbounded by design (lat0453: client abort does not cancel the
// server, a retry could double-apply). Bound expiry surfaces as
// REQUEST_TIMEOUT like every other client; existing error semantics
// (auth status/code, CI "API error <status>", hook error states)
// are preserved — a timeout rejects into the existing catch instead
// of loading forever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/poll-guard-core.ts');
} catch { /* asserted per-test */ }

// A fetch whose socket never answers; settles only via abort signal.
const hungFetch = (signal: AbortSignal | undefined) => new Promise((_resolve, reject) => {
  if (!signal) return; // hangs forever — the bug
  if (signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
  signal.addEventListener('abort', () =>
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
});

test('core: default one-shot GET bound settles a hung socket; timedOut distinguishes bound from caller', async () => {
  assert.ok(core?.boundedOneShotRead, 'poll-guard-core must export boundedOneShotRead');
  const bound = core.boundedOneShotRead('GET', undefined, 20);
  assert.ok(bound?.signal instanceof AbortSignal, 'explicit bound must produce a signal');
  await assert.rejects(hungFetch(bound.signal), (err: any) => err.name === 'AbortError');
  assert.equal(bound.timedOut(), true, 'expiry must be attributable to the bound (REQUEST_TIMEOUT mapping)');
  bound.cleanup();

  // Default GET/HEAD (no explicit, no caller signal) bound at 30s ladder.
  for (const method of ['GET', 'HEAD', undefined]) {
    const b = core.boundedOneShotRead(method, undefined, undefined);
    assert.ok(b?.signal instanceof AbortSignal, `${method ?? 'default'} read must get the one-shot bound`);
    assert.equal(b.signal.aborted, false);
    b.cleanup();
  }
});

test('core: mutations unbounded, caller-signal ladder untouched, null opts out', () => {
  assert.ok(core?.boundedOneShotRead);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(core.boundedOneShotRead(method, undefined, undefined), null,
      `${method} mutation must stay unbounded (lat0453 double-apply)`);
  }
  const controller = new AbortController();
  assert.equal(core.boundedOneShotRead('GET', controller.signal, undefined), null,
    'caller signal keeps its own ladder, never double-bound');
  assert.equal(core.boundedOneShotRead('GET', undefined, null), null,
    'explicit null opts out (bulk/long reads)');
  assert.equal(core.boundedOneShotRead('GET', undefined, 0), null,
    'explicit 0 opts out');
});

test('core: explicit bound stays linked with caller signal; caller abort is not a timeout', async () => {
  assert.ok(core?.boundedOneShotRead);
  const controller = new AbortController();
  const bound = core.boundedOneShotRead('GET', controller.signal, 60_000);
  assert.ok(bound?.signal instanceof AbortSignal, 'explicit timeoutMs wins even with a caller signal');
  const attempt = hungFetch(bound.signal);
  controller.abort();
  await assert.rejects(attempt, (err: any) => err.name === 'AbortError');
  assert.equal(bound.timedOut(), false, 'caller abort must stay an AbortError, not REQUEST_TIMEOUT');
  bound.cleanup();
});

test('wiring: authClient bounds reads at the choke point, mutations + caller ladders preserved', () => {
  const client = read('src/lib/auth-client.ts');
  assert.match(client, /boundedOneShotRead\(method, signal/,
    'authClient.request must decide the bound via the shared core');
  assert.match(client, /REQUEST_TIMEOUT/, 'bound expiry surfaces as REQUEST_TIMEOUT');
  assert.match(client, /getMe\(signal\?: AbortSignal\)/, 'getMe caller-signal ladder signature preserved');
  assert.match(client, /listAgencyWorkspaces\(\)/, 'workspaces read keeps its call shape, bound is internal');
  // Error semantics preserved: status + machine-readable code survive.
  assert.match(client, /\(err as any\)\.status = res\.status/, 'auth error status preserved');
  assert.match(client, /\(err as any\)\.code = data\.code/, 'auth error code preserved');
  // Mutations gain no timeout surface.
  assert.doesNotMatch(client, /login\([^)]*timeoutMs/, 'login stays unbounded');
  assert.doesNotMatch(client, /signup\([^)]*timeoutMs/, 'signup stays unbounded');
  assert.doesNotMatch(client, /switchWorkspace\([^)]*timeoutMs/, 'workspace switch stays unbounded');
});

test('wiring: conversation-intelligence fetchJson bounds one-shot reads by default, poll + mutations unchanged', () => {
  const hook = read('src/hooks/useConversationIntelligence.ts');
  assert.match(hook, /oneShotReadTimeoutMs\(init\.method/,
    'fetchJson bound decision keyed on method via shared core');
  assert.match(hook, /withTimeout\(boundMs/,
    'attempt (headers + body) bounded via withTimeout race like poll reads');
  assert.match(hook, /timeoutMs\?: number \| null/, 'explicit null opt-out available');
  // Poll reads keep their explicit bound; mutations carry none.
  assert.match(hook, /timeoutMs: DASHBOARD_POLL_TIMEOUT_MS/, 'poll reads keep explicit bound');
  const mutations = hook.slice(hook.indexOf('export async function updateSessionStatus'),
    hook.indexOf('// ─── Leads'));
  assert.doesNotMatch(mutations, /timeoutMs/, 'session mutations must not gain a client timeout');
  const leadMutation = hook.slice(hook.indexOf('export async function updateLeadCrm'),
    hook.indexOf('// ─── Follow-ups'));
  assert.doesNotMatch(leadMutation, /timeoutMs/, 'lead CRM mutation stays unbounded');
  // Existing error semantics preserved.
  assert.match(hook, /API error \$\{res\.status\}/, 'CI error shape preserved');
});
