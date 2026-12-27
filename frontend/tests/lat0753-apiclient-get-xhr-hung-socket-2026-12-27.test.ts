// Team LATENCY 2026-12-27 07:53 PKT — same hung-socket class as
// lat0653, other client. lat0653 bounded one-shot GET loads through
// fetchWithAuth, but apiClient.get one-shots still carried no bound
// unless the caller passed timeoutMs (only the agent polls do):
// onboarding progress/dashboard/checklist, Analytics revenue,
// Billing x6, Conversations, DataSources, LeadInbox bookings +
// reminders, onboarding tenants, Settings tenant/team/api-keys/
// webhooks/billing/audit, Widget owner-config/tenants/config.
// One hung cold-wake socket leaves those pages loading forever.
// Fix at the choke point (ApiClient.request): GET/HEAD bound at the
// shared 30s one-shot ladder by default, explicit timeoutMs wins
// (linked with a caller signal, as before), timeoutMs:null opts
// out (bulk/long reads, owner-export/calendar precedent), a caller
// signal alone keeps its own ladder (onboarding crawl/sources
// polls), mutations stay unbounded (lat0453 double-apply rule).
// XHR uploads: ontimeout handlers existed but xhr.timeout was never
// set, so they were dead code and a hung upload never settled.
// Bound uploads generously (10 min — whole transfer + server
// processing; the XHR paths currently have no live callers, the
// knowledge upload goes through fetch) with the same explicit
// opt-out. Mid-body: a timeout/caller abort during res.json() was
// swallowed by the empty-body fallback and returned {} as success;
// an abort must propagate so the outer bound maps it to
// REQUEST_TIMEOUT and an unmount abort stays an AbortError.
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

test('core: upload bound is generous, explicit opt-out/in honoured', () => {
  assert.ok(core?.uploadTimeoutMs, 'poll-guard-core must export uploadTimeoutMs');
  assert.equal(core.UPLOAD_TIMEOUT_MS, 600_000,
    'upload bound must not undercut legit slow transfers (10 min)');
  assert.equal(core.uploadTimeoutMs(undefined), 600_000);
  assert.equal(core.uploadTimeoutMs(null), 0, 'explicit opt-out = XHR no-timeout');
  assert.equal(core.uploadTimeoutMs(0), 0);
  assert.equal(core.uploadTimeoutMs(45_000), 45_000, 'explicit bound wins');
});

test('wiring: ApiClient.request bounds one-shot reads by default, mutations/opt-out/signal preserved', () => {
  const client = read('src/lib/api-client.ts');
  assert.match(client, /timeoutMs\?: number \| null/,
    'RequestOptions needs explicit opt-out (timeoutMs: null)');
  const start = client.indexOf('private async request<');
  const end = client.indexOf('private async requestInner');
  assert.ok(start >= 0 && end > start, 'request() must exist');
  const fn = client.slice(start, end);
  assert.match(fn, /oneShotReadTimeoutMs\(method/,
    'default bound decision must come from the shared core, keyed on method');
  assert.match(fn, /REQUEST_TIMEOUT/, 'bound expiry surfaces as REQUEST_TIMEOUT');
  // Explicit timeoutMs still links with a caller signal (pre-existing
  // agent-poll semantics must not regress to caller-signal-only).
  assert.match(fn, /timeoutSignal\(boundMs, options\.signal\)/,
    'explicit bound must stay linked with caller signal');
  // getText is a GET read: same default, opt-out available.
  assert.match(client, /getText\(path: string, options\?: RequestOptions\)/,
    'getText must accept options so long text reads can opt out');
});

test('wiring: mid-body abort propagates instead of returning {} success', () => {
  const client = read('src/lib/api-client.ts');
  const start = client.indexOf('private async requestInner');
  const end = client.indexOf('get<T = ApiResponse>');
  assert.ok(start >= 0 && end > start, 'requestInner must exist');
  const fn = client.slice(start, end);
  assert.match(fn, /AbortError|signal\?\.aborted/,
    'json body-read abort must be detected');
  assert.match(fn, /throw (err|e|abortErr)/,
    'abort must rethrow, not fall into the empty-body {} fallback');
  // Genuine empty 200 still succeeds.
  assert.match(fn, /res\.ok && !text\) return \{\}/,
    'genuine empty-body success preserved');
});

test('wiring: XHR uploads actually arm xhr.timeout, opt-out available, timeout mapped', () => {
  const client = read('src/lib/api-client.ts');
  const xhrCount = (client.match(/new XMLHttpRequest\(\)/g) || []).length;
  assert.equal(xhrCount, 2, 'both XHR upload paths audited');
  const armed = (client.match(/xhr\.timeout = uploadTimeoutMs\(/g) || []).length;
  assert.equal(armed, 2, 'every XHR must set xhr.timeout (ontimeout was dead code)');
  assert.match(client, /uploadFile\(path: string, file: File, onProgress\?: \(pct: number\) => void, options\?: \{ timeoutMs\?: number \| null \}\)/,
    'uploadFile needs explicit opt-out for legit long uploads');
  assert.match(client, /uploadFiles\(path: string, files: File\[\], onProgress\?: \(pct: number\) => void, options\?: \{ timeoutMs\?: number \| null \}\)/,
    'uploadFiles needs explicit opt-out for legit long uploads');
  assert.match(client, /ontimeout[\s\S]{0,200}REQUEST_TIMEOUT/,
    'XHR timeout must surface as REQUEST_TIMEOUT like the fetch paths');
  // Knowledge upload stays a fetch POST mutation (unbounded, server
  // extraction/indexing is legitimately long) — not forced onto XHR.
  assert.match(client, /path === '\/knowledge\/upload'/,
    'knowledge upload fetch path preserved');
});

test('wiring: one-shot apiClient.get callers inherit; polled callers keep their ladder', () => {
  const billing = read('src/pages/admin/billing/BillingDashboard.tsx');
  assert.match(billing, /apiClient\.get<CurrentSubscription>\('\/billing\/current'\)/,
    'billing one-shots inherit the default bound with no per-caller wiring');
  const agent = read('src/services/agent-api.ts');
  assert.match(agent, /timeoutMs: AGENT_POLL_TIMEOUT_MS/,
    'agent polls keep their tighter explicit bound');
  const onboarding = read('src/pages/admin/onboarding/onboarding-context.ts');
  assert.match(onboarding, /'\/knowledge\/crawl\/progress', \{ signal \}/,
    'onboarding crawl poll keeps its caller-signal ladder');
});
