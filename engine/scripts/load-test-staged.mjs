#!/usr/bin/env node
/**
 * Staged load test for BurFlow saas-api — PREP ONLY, approval-gated.
 *
 * History: 2026-12-20 staged run aborted at stage 5 (2/15 HTTP 502).
 * Root cause was Node's 5s keep-alive vs proxy socket pooling; fixed
 * by proxy-safe keep-alive (65s) in saas-api http-server.ts. This
 * script is the retest harness for stages 5 -> 10. It must NOT be run
 * against production without Burhan's explicit approval for that run.
 *
 * Safety rails (enforced in code, not just documented):
 *  - Default base is http://127.0.0.1:3000 (local).
 *  - Any non-localhost base requires BOTH --i-have-approval AND
 *    BURFLOW_LOAD_APPROVED=1 in the environment.
 *  - --dry-run prints the plan and exits without any request.
 *  - Hard abort between stages on: any HTTP 502, error rate > 5%,
 *    p95 latency > 20s, health uptime reset / commit change (restart
 *    or deploy mid-run), RSS > 450MB, event-loop lag p95 > 1000ms.
 *  - 401/403 from chat = setup error (bad/missing widget token),
 *    abort immediately; that is not a load result.
 *
 * Usage (local):
 *   node scripts/load-test-staged.mjs --dry-run
 *   BURFLOW_LOAD_TENANT=<tenant> BURFLOW_LOAD_TOKEN=<widget-token> \
 *     node scripts/load-test-staged.mjs --stages 5,10
 *
 * Usage (production, ONLY with Burhan approval for that run):
 *   BURFLOW_LOAD_APPROVED=1 BURFLOW_LOAD_TENANT=... BURFLOW_LOAD_TOKEN=... \
 *     node scripts/load-test-staged.mjs --base https://bur-flow.vercel.app \
 *       --stages 5,10 --i-have-approval
 *
 * A "stage" = that many concurrent in-flight chat turns. Each stage
 * sends stage*3 turns (stage 5 = 15, matching the 2026-12-20 run;
 * stage 10 = 30), workers paced so a finished turn waits ~1s before
 * the next (visitor-like, not a socket flood). Health is sampled
 * before/after every stage: commit, uptime, RSS, event-loop lag,
 * async pool occupancy — the signals that separate a proxy 502 from
 * a restart, an OOM climb, or an event-loop freeze.
 */

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const base = valueOf('--base', 'http://127.0.0.1:3000').replace(/\/$/, '');
const stages = valueOf('--stages', '5,10').split(',').map((n) => Number(n.trim())).filter((n) => n > 0);
const question = valueOf('--question', 'What is the price of the cooling vest?');
const tenant = process.env.BURFLOW_LOAD_TENANT || '';
const token = process.env.BURFLOW_LOAD_TOKEN || '';

const ABORT = {
  maxErrorRate: 0.05,
  maxP95Ms: 20_000,
  maxRssMb: 450,
  maxEventLoopLagP95Ms: 1_000,
};

function isLocalhost(url) {
  try {
    const { hostname } = new URL(url);
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
  } catch {
    return false;
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function fetchJson(path, init = {}) {
  const started = performance.now();
  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* non-JSON (proxy error page) */ }
    return { status: res.status, body, ms: Math.round(performance.now() - started) };
  } catch (err) {
    return { status: 0, body: null, ms: Math.round(performance.now() - started), error: err.message };
  }
}

async function sampleHealth(label) {
  const [health, detailed] = await Promise.all([
    fetchJson('/api/health'),
    fetchJson('/api/health/detailed'),
  ]);
  const h = health.body || {};
  const sample = {
    label,
    status: health.status,
    commit: h.commit ?? null,
    uptime: h.uptime ?? null,
    rssMb: h.rssMb ?? null,
    eventLoopLagP95Ms: h.eventLoopLagP95Ms ?? null,
    eventLoopLagMaxMs: h.eventLoopLagMaxMs ?? null,
    database: h.database ?? null,
    asyncPool: detailed.body?.checks?.database?.asyncPool ?? null,
  };
  console.log(`[health:${label}]`, JSON.stringify(sample));
  return sample;
}

async function runStage(concurrency) {
  const total = concurrency * 3;
  const results = [];
  let next = 0;
  async function worker(id) {
    while (next < total) {
      next++;
      const r = await fetchJson('/api/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          tenantId: tenant,
          message: question,
          sessionId: `loadtest-${Date.now()}-${id}`,
        }),
      });
      results.push(r);
      console.log(`  turn ${results.length}/${total} status=${r.status} ${r.ms}ms${r.error ? ` error=${r.error}` : ''}`);
      if (next < total) await new Promise((res) => setTimeout(res, 1_000));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const byStatus = {};
  for (const r of results) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const errors = results.filter((r) => r.status === 0 || r.status >= 500).length;
  const summary = {
    stage: concurrency,
    total,
    byStatus,
    errorRate: total ? errors / total : 0,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: latencies[latencies.length - 1] ?? 0,
    // 503 CHAT_BUSY is the honest over-cap answer, counted separately
    // from failures: it means the cap works, not that load broke us.
    chatBusy: results.filter((r) => r.status === 503 && r.body?.code === 'CHAT_BUSY').length,
    badGateway: results.filter((r) => r.status === 502).length,
    authFailures: results.filter((r) => r.status === 401 || r.status === 403).length,
  };
  console.log(`[stage ${concurrency}]`, JSON.stringify(summary));
  return summary;
}

function abortReason(summary, before, after) {
  if (summary.authFailures > 0) return 'auth failure — widget token/tenant setup is wrong, not a load result';
  if (summary.badGateway > 0) return `${summary.badGateway} HTTP 502 — proxy/origin failure, the exact 2026-12-20 failure class`;
  if (summary.errorRate > ABORT.maxErrorRate) return `error rate ${(summary.errorRate * 100).toFixed(1)}% > ${ABORT.maxErrorRate * 100}%`;
  if (summary.p95Ms > ABORT.maxP95Ms) return `p95 ${summary.p95Ms}ms > ${ABORT.maxP95Ms}ms`;
  if (before.uptime !== null && after.uptime !== null && after.uptime < before.uptime) {
    return `uptime reset ${before.uptime}s -> ${after.uptime}s — process restarted mid-run`;
  }
  if (before.commit && after.commit && before.commit !== after.commit) {
    return `commit changed ${before.commit} -> ${after.commit} — deploy landed mid-run, results invalid`;
  }
  if (after.rssMb !== null && after.rssMb > ABORT.maxRssMb) return `RSS ${after.rssMb}MB > ${ABORT.maxRssMb}MB — OOM climb`;
  if (after.eventLoopLagP95Ms !== null && after.eventLoopLagP95Ms > ABORT.maxEventLoopLagP95Ms) {
    return `event-loop lag p95 ${after.eventLoopLagP95Ms}ms > ${ABORT.maxEventLoopLagP95Ms}ms — loop freeze (sync bridge?)`;
  }
  return null;
}

async function main() {
  console.log(`staged load test: base=${base} stages=${stages.join(',')} question=${JSON.stringify(question)}`);
  console.log(`abort criteria: ${JSON.stringify(ABORT)} + any 502 / restart / commit change / auth failure`);

  if (!isLocalhost(base) && !(has('--i-have-approval') && process.env.BURFLOW_LOAD_APPROVED === '1')) {
    console.error('REFUSED: non-localhost base requires --i-have-approval AND BURFLOW_LOAD_APPROVED=1 (Burhan approval for this run).');
    process.exit(2);
  }
  if (has('--dry-run')) {
    console.log('dry-run: plan only, no requests sent.');
    for (const s of stages) console.log(`  stage ${s}: ${s} concurrent, ${s * 3} turns, health sampled before/after`);
    return;
  }
  if (!tenant || !token) {
    console.error('REFUSED: set BURFLOW_LOAD_TENANT and BURFLOW_LOAD_TOKEN (widget public token for that tenant).');
    process.exit(2);
  }

  // Warm-up: Render cold-wake is 24-27s; never measure it as load.
  const warm = await sampleHealth('warmup');
  if (warm.status !== 200) {
    console.error(`REFUSED: /api/health returned ${warm.status} before starting — fix health first.`);
    process.exit(1);
  }

  for (const stage of stages) {
    const before = await sampleHealth(`stage-${stage}-before`);
    const summary = await runStage(stage);
    const after = await sampleHealth(`stage-${stage}-after`);
    const reason = abortReason(summary, before, after);
    if (reason) {
      console.error(`ABORT after stage ${stage}: ${reason}`);
      console.error('Do not proceed to the next stage. Record health samples + status counts in the run report.');
      process.exit(1);
    }
    console.log(`stage ${stage} PASS — waiting 30s before next stage (pool/keep-alive settle)`);
    if (stage !== stages[stages.length - 1]) await new Promise((r) => setTimeout(r, 30_000));
  }
  console.log('ALL STAGES PASS');
}

main().catch((err) => {
  console.error('load test crashed:', err);
  process.exit(1);
});
