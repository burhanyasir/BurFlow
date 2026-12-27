// Team3 2026-12-27 04:32 PKT — KnowledgeDashboard scan poll + Autopilot
// presence beat hung-socket pile-up (named next candidate in lat0353).
// Both are bare fixed-interval timers whose fetch had no timeout and no
// single-flight: KnowledgeDashboard re-fires GET /knowledge/scan/status
// every 5s while a scan is active (12 hung sockets/min on a cold-wake
// host that never answers — the per-host pool starves the page's own
// delete/retry/schedule actions, and out-of-order slow answers can
// overwrite fresher scan state); AutopilotHubPage POSTs presence every
// 30s unbounded (2 hung/min, same pool, and a hung beat never settles
// so nothing distinguishes dead socket from slow server). Presence is
// an idempotent heartbeat (same 'available' state, 90s server TTL), so
// bounding it cannot double-apply anything — the next beat is the
// retry, well inside the TTL. Same class as lat0232 (Agent Inbox) and
// lat0353 (backoff poller); these two timers were the remaining ones.
// Fix: single-flight join + withTimeout bound (signal reaches the
// socket, headers+body inside the bound) on both timers only — other
// mutations on both pages stay unbounded.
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

test('guarded timer: hung ticks join one attempt, bound settles it, next tick retries fresh', async () => {
  assert.ok(core?.SingleFlight && core?.withTimeout, 'poll-guard-core must export SingleFlight + withTimeout');
  const guard = new core.SingleFlight();
  let calls = 0;
  const tick = () => guard.run('poll', () => core.withTimeout(40, undefined, () => {
    calls += 1;
    return calls < 2 ? new Promise(() => {}) : Promise.resolve('fresh');
  })).catch(() => 'timeout');
  // 12 ticks inside one hung attempt (5s scan interval over a minute):
  const joined = Array.from({ length: 12 }, () => tick());
  assert.deepEqual(await Promise.all(joined), Array(12).fill('timeout'));
  assert.equal(calls, 1, 'concurrent ticks must not stack hung fetches');
  assert.equal(await tick(), 'fresh', 'after the bound settles, the next tick retries');
  assert.equal(calls, 2);
});

test('wiring: KnowledgeDashboard scan-status poll is single-flighted and time-bounded', () => {
  const page = read('src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.match(page, /from '[^']*lib\/poll-guard-core'/, 'page must import the poll guard core');
  assert.match(page, /SCAN_STATUS_POLL_TIMEOUT_MS = 15_000/, 'scan bound must be named (3 ticks join, then retry)');
  const loader = page.slice(page.indexOf('const loadScanStatus'), page.indexOf('const loadGaps'));
  assert.match(loader, /\.run\('scan-status'/, 'initial load + 5s ticks must join one attempt');
  assert.match(loader, /withTimeout\(SCAN_STATUS_POLL_TIMEOUT_MS/, 'scan attempt must be bounded');
  assert.match(loader, /fetchWithAuth\('\/api\/knowledge\/scan\/status', \{ signal \}\)/, 'abort signal must reach the socket');
  assert.match(page, /setInterval\(\(\) => \{ loadScanStatus\(\); \}, 5000\)/, '5s cadence unchanged');
  // Mutations on the same page stay unbounded (client abort does not
  // cancel the server; a retry could double-apply).
  const mutations = page.slice(page.indexOf('const handleScheduleChange'));
  assert.doesNotMatch(mutations, /withTimeout|SCAN_STATUS_POLL_TIMEOUT_MS/, 'schedule/delete/retry must not gain a client timeout');
});

test('wiring: Autopilot presence beat is single-flighted and time-bounded, other actions are not', () => {
  const page = read('src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.match(page, /from '[^']*lib\/poll-guard-core'/, 'page must import the poll guard core');
  assert.match(page, /PRESENCE_BEAT_TIMEOUT_MS = 20_000/, 'beat bound must be named (retry at 30s, inside 90s TTL)');
  const beat = page.slice(page.indexOf('Availability check-in'), page.indexOf('const act ='));
  assert.match(beat, /\.run\('presence'/, '30s beats must join one in-flight attempt');
  assert.match(beat, /withTimeout\(PRESENCE_BEAT_TIMEOUT_MS/, 'beat attempt must be bounded');
  assert.match(beat, /api\('\/api\/autopilot\/presence', \{[\s\S]*?signal \}\)/, 'abort signal must reach the socket');
  assert.match(beat, /setInterval\(beat, 30_000\)/, '30s cadence unchanged');
  // The shared api() helper also carries config/copilot mutations —
  // the bound must live on the beat, not inside api().
  const helper = page.slice(page.indexOf('async function api'), page.indexOf('const statusTone'));
  assert.doesNotMatch(helper, /withTimeout|PRESENCE_BEAT_TIMEOUT_MS/, 'api() helper must stay unbounded for mutations');
  const actions = page.slice(page.indexOf('const act ='));
  assert.doesNotMatch(actions, /withTimeout|PRESENCE_BEAT_TIMEOUT_MS/, 'config/copilot actions must not gain a client timeout');
});
