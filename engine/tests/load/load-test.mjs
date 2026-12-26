// ─── Load Test: Pipeline Orchestrator (LOCAL ONLY) ───────────────
// Usage: node tests/load/load-test.mjs [options]
//
// This script is for a locally running pipeline only. It refuses any
// non-localhost target before making a network request. Production load
// goes through the staged gate harness (engine/scripts/load-test-staged.mjs)
// with its approval rails — never through this script.
//
// Options:
//   --target     Pipeline URL (default: http://localhost:3456)
//                Host must be localhost, 127.0.0.1, or ::1.
//   --concurrent Concurrency level (default: 10, allowed 1-20)
//   --duration   Test duration in seconds (default: 30, allowed 1-120)
//   --api-key    API key for auth (or set BURFLOW_LOAD_API_KEY).
//                No default: the run refuses to start without one.
//   --tenant     Tenant ID (default: e2e-tenant-b)
//   --sessions   Number of sessions to use (default: concurrent, allowed 1-100)
//   --dry-run    Validate options and print the plan; send nothing.
//   --help       Print this usage and exit.
//
// Returns exit code 0 if all checks pass, 1 if any threshold exceeded,
// 2 for invalid/refused options.

const MAX_CONCURRENT = 20;
const MAX_DURATION_SECONDS = 120;
const MAX_SESSIONS = 100;
const MAX_REQUESTS = 10000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function fail(message) {
  console.error(`load-test: ${message}`);
  process.exit(2);
}

function argValue(name) {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg === undefined ? undefined : arg.slice(prefix.length);
}

function intOption(name, fallback, min, max) {
  const raw = argValue(name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) fail(`--${name} must be a whole number between ${min} and ${max} (got "${raw}")`);
  const value = parseInt(raw, 10);
  if (value < min || value > max) fail(`--${name} must be between ${min} and ${max} (got ${value})`);
  return value;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node tests/load/load-test.mjs [--target=http://localhost:3456]');
  console.log('  [--concurrent=10] [--duration=30] [--sessions=N] [--tenant=e2e-tenant-b]');
  console.log('  [--api-key=KEY | BURFLOW_LOAD_API_KEY=KEY] [--dry-run]');
  console.log('Localhost only (localhost / 127.0.0.1 / ::1). Bounds: concurrent 1-20,');
  console.log('duration 1-120s, sessions 1-100. No default API key.');
  console.log('Production load: use engine/scripts/load-test-staged.mjs with approval.');
  process.exit(0);
}

const TARGET = (argValue('target') || 'http://localhost:3456').replace(/\/+$/, '');
let targetUrl;
try {
  targetUrl = new URL(TARGET);
} catch {
  fail(`--target is not a valid URL: "${TARGET}"`);
}
if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
  fail(`--target must use http or https (got "${targetUrl.protocol}")`);
}
if (targetUrl.username || targetUrl.password) {
  fail('--target must not embed credentials');
}
if (!LOCAL_HOSTS.has(targetUrl.hostname.toLowerCase())) {
  fail(
    `refusing non-localhost target "${targetUrl.hostname}". This script is local-only; ` +
    'production load must use engine/scripts/load-test-staged.mjs with approval.',
  );
}

const CONCURRENT = intOption('concurrent', 10, 1, MAX_CONCURRENT);
const DURATION = intOption('duration', 30, 1, MAX_DURATION_SECONDS);
const SESSION_COUNT = intOption('sessions', CONCURRENT, 1, MAX_SESSIONS);
const API_KEY = argValue('api-key') || process.env.BURFLOW_LOAD_API_KEY || '';
const TENANT = argValue('tenant') || 'e2e-tenant-b';
const DRY_RUN = process.argv.includes('--dry-run');

if (!TENANT.trim()) fail('--tenant must not be empty');
if (!API_KEY && !DRY_RUN) {
  fail('no API key: pass --api-key=<local key> or set BURFLOW_LOAD_API_KEY (there is no default key)');
}

const TARGETS = {
  p50Ms: 1000,
  p95Ms: 3000,
  p99Ms: 5000,
  errorRatePct: 5,
  minThroughputRps: 1,
};

const CHAT_URL = `${TARGET}/api/chat`;

function makeHeaders(sessionIdx) {
  return {
    'Content-Type': 'application/json',
    'x-api-key': API_KEY,
    'x-tenant-id': TENANT,
    'x-session-id': `load-test-session-${sessionIdx}`,
  };
}

function makeBody() {
  const messages = [
    'What are your hours of operation?',
    'I need help with my account',
    'Tell me about your services',
    'How do I reset my password?',
    'Can I speak to a representative?',
    'What is the refund policy?',
    'How long does shipping take?',
    'Do you have a mobile app?',
  ];
  return JSON.stringify({ message: messages[Math.floor(Math.random() * messages.length)] });
}

async function sendRequest(sessionIdx) {
  const start = Date.now();
  try {
    const res = await fetch(CHAT_URL, {
      method: 'POST',
      headers: makeHeaders(sessionIdx),
      body: makeBody(),
    });
    const elapsed = Date.now() - start;
    const ok = res.ok || res.status === 409;
    let body = null;
    try { body = await res.json(); } catch {}
    return { ok, status: res.status, elapsed, body };
  } catch (err) {
    return { ok: false, status: 0, elapsed: Date.now() - start, error: err.message };
  }
}

function printProgress(stats) {
  const pct = ((stats.completed / stats.total) * 100).toFixed(0);
  const errRate = stats.completed > 0 ? ((stats.errors / stats.completed) * 100).toFixed(1) : '0.0';
  const rps = stats.elapsed > 0 ? (stats.completed / (stats.elapsed / 1000)).toFixed(1) : '0.0';
  process.stdout.write(`\r  [${pct}%] ${stats.completed}/${stats.total} requests, ${stats.errors} errors, ${errRate}% err, ${rps} rps`);
}

async function run() {
  console.log('');
  console.log('═'.repeat(60));
  console.log('  LOAD TEST (local only)');
  console.log('═'.repeat(60));
  console.log('');
  console.log(`  Target:     ${TARGET}/api/chat`);
  console.log(`  Concurrency: ${CONCURRENT}`);
  console.log(`  Duration:    ${DURATION}s`);
  console.log(`  Sessions:    ${SESSION_COUNT}`);
  console.log(`  API Key:     ${API_KEY ? 'provided (not printed)' : 'not provided'}`);
  console.log(`  Tenant:      ${TENANT}`);
  console.log('');
  console.log('  Latency Targets (per request):');
  console.log(`    P50  < ${TARGETS.p50Ms}ms`);
  console.log(`    P95  < ${TARGETS.p95Ms}ms`);
  console.log(`    P99  < ${TARGETS.p99Ms}ms`);
  console.log(`    Error rate < ${TARGETS.errorRatePct}%`);
  console.log(`    Throughput > ${TARGETS.minThroughputRps} rps`);
  console.log('');

  if (DRY_RUN) {
    console.log('  Dry run: options valid, no requests sent.');
    return;
  }

  const latencies = [];
  const errors = [];
  let completed = 0;
  const total = CONCURRENT * DURATION;
  const startTime = Date.now();

  await Promise.allSettled(
    Array.from({ length: CONCURRENT }, (_, i) => i).map(async (workerIdx) => {
      const sessionIdx = workerIdx % SESSION_COUNT;
      while (Date.now() - startTime < DURATION * 1000 && completed < MAX_REQUESTS) {
        const result = await sendRequest(sessionIdx);
        completed++;
        if (result.ok) {
          latencies.push(result.elapsed);
        } else {
          errors.push(result);
        }
        if (completed % Math.max(1, Math.floor(total / 100)) === 0) {
          printProgress({ completed, total, errors: errors.length, elapsed: Date.now() - startTime });
        }
      }
    })
  );

  const elapsed = Date.now() - startTime;
  console.log('');
  console.log('');

  if (latencies.length === 0) {
    console.log('  ❌ ALL REQUESTS FAILED — no successful responses');
    process.exit(1);
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)];
  const p95 = latencies[Math.floor(latencies.length * 0.95)];
  const p99 = latencies[Math.floor(latencies.length * 0.99)];
  const errorRate = (errors.length / (latencies.length + errors.length)) * 100;
  const rps = (latencies.length + errors.length) / (elapsed / 1000);

  console.log('─'.repeat(60));
  console.log('  RESULTS');
  console.log('─'.repeat(60));
  console.log('');
  console.log(`  Duration:        ${(elapsed / 1000).toFixed(1)}s`);
  console.log(`  Successful:      ${latencies.length}`);
  console.log(`  Errors:          ${errors.length}`);
  console.log(`  Error Rate:      ${errorRate.toFixed(1)}%`);
  console.log(`  Throughput:      ${rps.toFixed(1)} rps`);
  console.log('');
  console.log('  Latency:');
  console.log(`    P50            ${p50}ms ${p50 <= TARGETS.p50Ms ? '✓' : '✗'} (target < ${TARGETS.p50Ms}ms)`);
  console.log(`    P95            ${p95}ms ${p95 <= TARGETS.p95Ms ? '✓' : '✗'} (target < ${TARGETS.p95Ms}ms)`);
  console.log(`    P99            ${p99}ms ${p99 <= TARGETS.p99Ms ? '✓' : '✗'} (target < ${TARGETS.p99Ms}ms)`);
  console.log(`    Min            ${latencies[0]}ms`);
  console.log(`    Max            ${latencies[latencies.length - 1]}ms`);
  console.log('');

  if (errors.length > 0) {
    console.log('  Error details (up to 10):');
    errors.slice(0, 10).forEach((e, i) => {
      console.log(`    ${i + 1}. status=${e.status} elapsed=${e.elapsed}ms ${e.error || e.body?.error || ''}`);
    });
    console.log('');
  }

  let failed = false;
  if (p50 > TARGETS.p50Ms) { console.log(`  ❌ P50 ${p50}ms exceeds target ${TARGETS.p50Ms}ms`); failed = true; }
  if (p95 > TARGETS.p95Ms) { console.log(`  ❌ P95 ${p95}ms exceeds target ${TARGETS.p95Ms}ms`); failed = true; }
  if (p99 > TARGETS.p99Ms) { console.log(`  ❌ P99 ${p99}ms exceeds target ${TARGETS.p99Ms}ms`); failed = true; }
  if (errorRate > TARGETS.errorRatePct) { console.log(`  ❌ Error rate ${errorRate.toFixed(1)}% exceeds target ${TARGETS.errorRatePct}%`); failed = true; }
  if (rps < TARGETS.minThroughputRps) { console.log(`  ❌ Throughput ${rps.toFixed(1)} rps below target ${TARGETS.minThroughputRps} rps`); failed = true; }

  if (failed) {
    console.log('\n  ❌ LOAD TEST FAILED');
    process.exit(1);
  }
  console.log('  ✓ LOAD TEST PASSED');
}

run().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
