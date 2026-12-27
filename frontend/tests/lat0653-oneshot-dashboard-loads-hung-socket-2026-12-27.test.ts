// Team3 2026-12-27 06:53 PKT — one-shot dashboard loads via
// fetchWithAuth unbounded. Audit (one-shot vs polled): the polled
// paths are already bounded (action-inbox 30s lat0353, scan-status
// 15s + presence 20s lat0432, agent polls 10s, auth getMe 15s
// lat0553/0632), but every one-shot GET load through fetchWithAuth
// carried no signal and no bound: shell billing (refetched on every
// navigation, so hung sockets stack per route change), Dashboard /
// Executive loadJson, Citations x3, Insights x4, Unanswered x4,
// Knowledge docs/monitoring/gaps, KnowledgeQuality summary/gaps,
// Autopilot overview. One hung cold-wake socket left those pages on
// their loading skeleton forever — Promise.allSettled never settles,
// so even the per-section error states never render. Fix at the
// choke point: fetchWithAuth bounds idempotent reads (GET/HEAD) at
// 30s by default — the same bound as the dashboard poll
// (DASHBOARD_POLL_TIMEOUT_MS), so the ladder never makes a one-shot
// tighter than its polled equivalent. Mutations stay unbounded
// (lat0453: aborting the client does not cancel the server, a retry
// could double-apply), a caller-supplied signal keeps its own ladder
// (scan-status/presence polls are not double-bound), and bulk
// downloads (owner export, calendar .ics — legitimately slow, body
// read after headers) opt out explicitly. No streaming path uses
// fetchWithAuth (landing stream is raw fetch), so no stream ceiling
// is undercut.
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

test('core: one-shot reads bound at 30s; mutations, caller-signal and opt-out stay unbounded', () => {
  assert.ok(core?.oneShotReadTimeoutMs, 'poll-guard-core must export oneShotReadTimeoutMs');
  assert.equal(core.ONE_SHOT_READ_TIMEOUT_MS, 30_000,
    'bound must match the dashboard poll ladder (30s), not undercut it');
  const decide = core.oneShotReadTimeoutMs;
  // One-shot dashboard loads: plain GET (explicit, implicit, lowercase).
  assert.equal(decide('GET', false, undefined), 30_000);
  assert.equal(decide(undefined, false, undefined), 30_000, 'fetch default method is GET');
  assert.equal(decide('get', false, undefined), 30_000);
  assert.equal(decide('HEAD', false, undefined), 30_000);
  // Mutations stay unbounded by default (lat0453 double-apply rule).
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(decide(method, false, undefined), null, `${method} must stay unbounded`);
  }
  // Caller signal = caller ladder (scan-status 15s, presence 20s polls):
  // never double-bound, whatever the method or explicit option.
  assert.equal(decide('GET', true, undefined), null);
  assert.equal(decide('GET', true, 5_000), null);
  // Explicit opt-out for bulk downloads; explicit bound opts in
  // (idempotent POSTs like a presence beat may ask for one).
  assert.equal(decide('GET', false, null), null, 'bulk download opt-out');
  assert.equal(decide('GET', false, 0), null, 'zero is not a bound');
  assert.equal(decide('GET', false, 5_000), 5_000);
  assert.equal(decide('POST', false, 20_000), 20_000, 'explicit opt-in for idempotent mutation');
});

test('core: the decided bound actually tears down a hung read', async () => {
  assert.ok(core?.oneShotReadTimeoutMs && core?.timeoutSignal, 'core primitives must exist');
  const boundMs = core.oneShotReadTimeoutMs('GET', false, 40);
  const bound = core.timeoutSignal(boundMs);
  const hung = new Promise((_resolve, reject) => {
    bound.signal.addEventListener('abort', () => reject(new Error('AbortError')), { once: true });
  });
  await assert.rejects(hung, /AbortError/, 'hung socket must settle at the bound');
  assert.equal(bound.timedOut(), true, 'expiry must be attributable to our bound');
  bound.cleanup();
});

test('wiring: fetchWithAuth applies the decision, maps timeout, keeps auth/base behaviour', () => {
  const client = read('src/lib/api-client.ts');
  const start = client.indexOf('export async function fetchWithAuth');
  assert.ok(start >= 0, 'fetchWithAuth must exist');
  const fn = client.slice(start);
  assert.match(fn, /options\?: \{ timeoutMs\?: number \| null \}/,
    'callers need an explicit opt-out/opt-in');
  assert.match(fn, /oneShotReadTimeoutMs\(/, 'bound decision must come from the shared core');
  assert.match(fn, /init\?\.method/, 'method must come from init');
  assert.match(fn, /instanceof Request/, 'method must come from a Request input too');
  assert.match(fn, /timeoutSignal\(boundMs\)/, 'bound must arm an abort signal');
  assert.match(fn, /signal: bound\.signal/, 'abort signal must reach the socket');
  assert.match(fn, /REQUEST_TIMEOUT/, 'a bound expiry must surface as REQUEST_TIMEOUT like apiClient');
  assert.match(fn, /headers\.set\('Authorization'/, 'auth header behaviour preserved');
  assert.match(fn, /API_BASE/, 'cross-origin API base behaviour preserved');
  // Body reads after headers stay inside the bound: no cleanup on
  // header arrival that would disarm before res.json() runs.
  assert.doesNotMatch(fn, /finally \{\s*bound\.cleanup/,
    'bound must not disarm at headers while the body is still unread');
});

test('wiring: bulk downloads opt out; polled paths keep their own signal; one-shots inherit', () => {
  const exporter = read('src/lib/owner-export.ts');
  assert.match(exporter, /fetchWithAuth\(path, undefined, \{ timeoutMs: null \}\)/,
    'bulk export download must opt out of the read bound');
  const leads = read('src/pages/admin/leads/LeadInboxPage.tsx');
  assert.match(leads, /fetchWithAuth\(`\/api\$\{path\}`, undefined, \{ timeoutMs: null \}\)/,
    'bulk calendar .ics download must opt out of the read bound');
  // Polled paths unchanged: their own withTimeout signal rides through.
  const knowledge = read('src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.match(knowledge, /fetchWithAuth\('\/api\/knowledge\/scan\/status', \{ signal \}\)/,
    'scan-status poll keeps its 15s caller ladder');
  const autopilot = read('src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.match(autopilot, /PRESENCE_BEAT_TIMEOUT_MS = 20_000/, 'presence beat keeps its 20s ladder');
  // One-shot loads inherit the default bound with no per-caller wiring.
  const shell = read('src/components/dash/shell.tsx');
  assert.match(shell, /fetchWithAuth\('\/api\/billing\/current'\)/,
    'shell billing one-shot inherits the bound (stacked per navigation before)');
  const citations = read('src/pages/admin/citations/CitationDashboard.tsx');
  assert.match(citations, /Promise\.allSettled\(\[\s*fetchWithAuth\('\/api\/admin\/citations\/overview'\)/,
    'citations one-shots inherit the bound so allSettled can settle');
  const insights = read('src/pages/admin/insights/InsightsDashboard.tsx');
  assert.match(insights, /fetchWithAuth\('\/api\/admin\/insights\/overview'\)/,
    'insights one-shots inherit the bound');
  const unanswered = read('src/pages/admin/unanswered/UnansweredDashboard.tsx');
  assert.match(unanswered, /fetchWithAuth\('\/api\/admin\/knowledge\/suggestions'\)/,
    'unanswered one-shots inherit the bound');
});
