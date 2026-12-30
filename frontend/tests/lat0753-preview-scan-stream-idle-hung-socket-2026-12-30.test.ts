// Team LATENCY 2026-12-30 07:53 PKT — homepage preview-scan SSE
// stream had no idle bound. startScan (LandingPageV3) raw-fetches
// POST /public/preview-scan and awaits reader.read() in a loop with
// no signal at all: one hung cold-wake socket (no headers) or a
// stalled stream (headers + a stage event, then silence) never
// settles, so the JSON fallback in the catch never runs, scan.status
// stays 'scanning' forever and the scan input/button stay disabled
// for the whole page view — the homepage's main demo dead-ends with
// no error and no retry. lat0953 left preview-scan unbounded as a
// "mutation", but the scan is read-only (the lead POST is separate)
// and the code already retries once via JSON on any stream failure,
// so bounding silence cannot double-apply anything. Server stage
// gaps are small (homepage fetch 6s, sub-pages 5s parallel, catalogue
// 5s), so a generous idle bound only fires on a truly hung socket;
// each received chunk resets it, so a slow-but-progressing scan is
// never cut. The JSON fallback gets an explicit total bound too —
// otherwise the retry itself can hang the same way.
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('core: idle bound aborts a silent stream and reports timedOut', async () => {
  assert.ok(core?.idleTimeoutSignal, 'poll-guard-core must export idleTimeoutSignal');
  const idle = core.idleTimeoutSignal(30);
  assert.equal(idle.signal.aborted, false);
  await sleep(60);
  assert.equal(idle.signal.aborted, true, 'silence past the idle bound must abort');
  assert.equal(idle.timedOut(), true);
  idle.cleanup();
});

test('core: touch() resets the idle window — progressing stream never cut', async () => {
  assert.ok(core?.idleTimeoutSignal);
  const idle = core.idleTimeoutSignal(50);
  // Chunks arriving every 25ms keep the stream alive past 50ms total.
  for (let i = 0; i < 4; i++) {
    await sleep(25);
    idle.touch();
    assert.equal(idle.signal.aborted, false, `chunk ${i} must reset the idle window`);
  }
  await sleep(80);
  assert.equal(idle.signal.aborted, true, 'silence after last chunk still aborts');
  idle.cleanup();
});

test('core: cleanup() disarms — settled stream never aborts late', async () => {
  assert.ok(core?.idleTimeoutSignal);
  const idle = core.idleTimeoutSignal(30);
  idle.cleanup();
  await sleep(60);
  assert.equal(idle.signal.aborted, false);
  assert.equal(idle.timedOut(), false);
  // touch after cleanup must not re-arm.
  idle.touch();
  await sleep(60);
  assert.equal(idle.signal.aborted, false);
});

test('wiring: preview-scan stream carries the idle signal, touched per chunk', () => {
  const src = read('src/pages/landing/LandingPageV3.tsx');
  assert.match(src, /idleTimeoutSignal\(PREVIEW_SCAN_IDLE_TIMEOUT_MS\)/,
    'startScan must arm the shared idle bound');
  const fetchAt = src.indexOf('/public/preview-scan');
  assert.ok(fetchAt >= 0);
  const fetchBlock = src.slice(fetchAt, fetchAt + 400);
  assert.match(fetchBlock, /signal: idle\.signal/,
    'stream fetch must carry the idle abort signal (hung headers settle too)');
  const readAt = src.indexOf('reader.read()');
  assert.ok(readAt >= 0);
  assert.match(src.slice(readAt, readAt + 300), /idle\.touch\(\)/,
    'every received chunk must reset the idle window');
  assert.match(src, /idle\.cleanup\(\)/, 'idle timer cleaned up on settle');
  // Generous bound: cold wake before first byte + server stage gaps
  // (<=6s) must never trip it; only true silence does.
  const m = src.match(/PREVIEW_SCAN_IDLE_TIMEOUT_MS = ([\d_]+)/);
  assert.ok(m, 'idle bound constant must be named');
  assert.ok(Number(m[1].replace(/_/g, '')) >= 30_000,
    'idle bound must stay generous for cold wake');
});

test('wiring: JSON fallback is explicitly bounded, scan semantics preserved', () => {
  const src = read('src/pages/landing/LandingPageV3.tsx');
  assert.match(src, /apiClient\.post<ScanData>\('\/public\/preview-scan', \{ url \}, \{ timeoutMs: [\d_]+ \}\)/,
    'fallback retry must carry an explicit total bound');
  const client = read('src/lib/api-client.ts');
  assert.match(client, /post<T = ApiResponse>\(path: string, body\?: unknown, options\?: RequestOptions\)/,
    'apiClient.post must accept the existing RequestOptions (timeoutMs)');
  // Existing honest-failure + stage handling untouched.
  assert.match(src, /Scan stream ended without a result/);
  assert.match(src, /The scan service could not be reached\. Please try again in a moment\./);
  assert.match(src, /event === 'stage'/);
  assert.match(src, /event === 'result'/);
});
