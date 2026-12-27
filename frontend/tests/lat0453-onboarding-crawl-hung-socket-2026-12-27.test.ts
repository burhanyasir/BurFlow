// Team3 2026-12-27 04:53 PKT — onboarding polling hung-socket pile-up.
// crawlWebsites ran TWO overlapping unguarded intervals against the
// same endpoint: a 1.5s progress poll (started before the crawl POST)
// and a 2s completion poll (after it), both
// apiClient.get('/knowledge/crawl/progress') with no timeoutMs/signal
// and no single-flight. One cold-wake socket that never answers
// stacked ~70 hung GETs/min on the browser per-host pool during
// onboarding crawl, starving the crawl POST and every other action
// on that host; slow answers landing out of order could also move
// the progress bar backwards. Step4Processing's 3s sources poll was
// checking-flag guarded against pile-up, but its underlying
// checkProcessingStatus GET was unbounded: one hung socket froze
// checking=true forever (Refresh disabled, pollCount never moved,
// the 10-minute timedOut state unreachable).
// Fix: both crawl intervals join one SingleFlight attempt bounded by
// withTimeout (abort signal reaches the socket via apiClient
// options.signal); the sources check is single-flighted + bounded
// the same way, and Step4 counts failed attempts toward its cap so
// the terminal state stays reachable. Mutations (crawl POST, upload,
// FAQ submit, token/config) stay unbounded — client abort does not
// cancel the server and a retry could double-apply.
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

test('core: overlapping ticks join one attempt; hung attempt settles at the bound and frees the key', async () => {
  assert.ok(core?.SingleFlight && core?.withTimeout, 'poll-guard-core must export SingleFlight + withTimeout');
  const flight = new core.SingleFlight();
  let calls = 0;
  const attempt = () => flight.run('crawl-progress', () =>
    core.withTimeout(40, undefined, () => {
      calls += 1;
      return new Promise(() => {}); // hung socket, ignores the signal
    }));
  // 1.5s progress tick + 2s completion tick overlap on one attempt.
  const a = attempt();
  const b = attempt();
  assert.equal(a, b, 'overlapping interval ticks must join, not stack');
  await assert.rejects(a, (err: any) => err?.code === 'REQUEST_TIMEOUT');
  assert.equal(calls, 1, 'one socket for both intervals');
  assert.equal(flight.inFlight('crawl-progress'), false, 'timeout must free the key for the next tick');
});

test('wiring: both crawl intervals share one bounded single-flight progress fetch', () => {
  const ctx = read('src/pages/admin/onboarding/onboarding-context.ts');
  assert.match(ctx, /from '.*lib\/poll-guard-core'/, 'onboarding context must import the poll guard core');
  assert.match(ctx, /CRAWL_PROGRESS_POLL_TIMEOUT_MS = 15_000/, 'crawl progress bound must be named');
  const crawl = ctx.slice(ctx.indexOf('const crawlWebsites'), ctx.indexOf('const checkProcessingStatus'));
  assert.match(crawl, /new SingleFlight\(\)/, 'crawl must create a single-flight guard');
  assert.match(crawl, /\.run\('crawl-progress'/, 'progress fetch must be single-flighted');
  assert.match(crawl, /withTimeout\(\s*CRAWL_PROGRESS_POLL_TIMEOUT_MS/, 'progress fetch must be bounded via withTimeout');
  assert.match(crawl, /apiClient\.get<[^>]*>\('\/knowledge\/crawl\/progress', \{ signal \}\)/, 'abort signal must reach the socket');
  // No unguarded direct progress GET left in either interval.
  const direct = crawl.match(/apiClient\.get<[^>]*>\('\/knowledge\/crawl\/progress'\)/g) || [];
  assert.equal(direct.length, 0, 'no interval may fetch crawl progress unguarded');
  // Cadences unchanged.
  assert.match(crawl, /\}, 1500\)/, 'progress cadence stays 1.5s');
  assert.match(crawl, /\}, 2000\)/, 'completion cadence stays 2s');
  // The crawl POST mutation stays unbounded.
  assert.match(crawl, /apiClient\.post<[^>]*>\('\/knowledge\/crawl', \{ url, maxDepth: 3, maxPages: 50 \}\)/, 'crawl POST must not gain a client timeout');
});

test('wiring: Step4 sources check is bounded + single-flighted and failed attempts count toward the cap', () => {
  const ctx = read('src/pages/admin/onboarding/onboarding-context.ts');
  assert.match(ctx, /PROCESSING_STATUS_POLL_TIMEOUT_MS = 15_000/, 'sources bound must be named');
  const check = ctx.slice(ctx.indexOf('const checkProcessingStatus'), ctx.indexOf('const getBusinessProfile'));
  assert.match(check, /\.run\('processing-status'/, 'sources check must be single-flighted');
  assert.match(check, /withTimeout\(\s*PROCESSING_STATUS_POLL_TIMEOUT_MS/, 'sources check must be bounded via withTimeout');
  assert.match(check, /apiClient\.get<.*>\('\/knowledge\/sources', \{ signal \}\)/, 'abort signal must reach the socket');
  const step4 = read('src/pages/admin/onboarding/steps/Step4Processing.tsx');
  const poll = step4.slice(step4.indexOf('const poll = useCallback'), step4.indexOf('// Auto-check on mount'));
  // pollCount must advance on failure too, or a dead socket retries
  // forever and timedOut is unreachable.
  assert.doesNotMatch(poll, /await onCheckStatus\(\);\s*pollCountRef\.current\+\+;/, 'attempt count must not be success-only');
  assert.match(poll, /pollCountRef\.current\+\+;/, 'attempts must still be counted');
});
