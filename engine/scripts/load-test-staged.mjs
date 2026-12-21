#!/usr/bin/env node
/**
 * Staged load test for BurFlow saas-api — PREP ONLY, approval-gated.
 *
 * History: 2026-12-20 staged run aborted at stage 5 (2/15 HTTP 502 on
 * the homepage-tenant pricing question). Root cause was Node's 5s
 * keep-alive vs proxy socket pooling; fixed by proxy-safe keep-alive
 * (65s) in saas-api http-server.ts. This script is the retest harness
 * for stages 5 -> 10. It must NOT be run against production without
 * Burhan's explicit approval for that run.
 *
 * Harness defects fixed 2026-12-21 (load502b) — the previous version
 * could not produce a valid verdict:
 *  - Auth shape was wrong: it sent `Authorization: Bearer <widget
 *    token>` + body tenantId, but publicChatAuth only accepts a
 *    dashboard JWT as Bearer and the widget token via `x-widget-token`
 *    (+ `x-tenant-id`, Origin-bound). Every turn would have 401'd.
 *    Now it mints a public widget token exactly like the widget
 *    (GET /api/widget/public-token?tenantId=... with Origin) unless
 *    BURFLOW_LOAD_TOKEN is supplied, and sends widget-shaped headers.
 *  - Stage 10 sent 30 turns from one IP, but the chat mount limiter
 *    is 20/min/IP (middleware/chat-load.ts) — ~10 turns were
 *    guaranteed 429, and 429 was not counted as an error, so the run
 *    would have printed PASS on a third of its turns being rejected.
 *    Turns per stage are now capped at 18 (margin under 20/min),
 *    settle between stages is 65s (limiter window), and any 429
 *    aborts with a distinct "rate-limit window" reason.
 *  - A 200 `isFallback` answer (honest unavailable bubble) counted as
 *    success. It is now a failure: the gate is grounded answers.
 *  - Workers kept sending after a 502/auth failure. The first
 *    502/401/403/429 now stops new turns in that stage.
 *  - Non-200s recorded no proxy evidence. Each failure now logs the
 *    attribution headers (server, x-vercel-id, x-request-id,
 *    retry-after, content-type) + a body snippet, which is what
 *    separates a Vercel-edge 502 from a Render-edge 502 from an
 *    origin JSON error. See docs/load-test-runbook.md.
 *
 * Safety rails (enforced in code, not just documented):
 *  - Default base is http://127.0.0.1:3000 (local).
 *  - Any non-localhost base requires BOTH --i-have-approval AND
 *    BURFLOW_LOAD_APPROVED=1 in the environment.
 *  - --dry-run prints the plan and exits without any request.
 *  - Hard abort between stages on: any HTTP 502, any 429, any
 *    503 CHAT_BUSY (cap is 20, stages are <=10 — busy means external
 *    load or a slot leak, either way the run is invalid), any
 *    fallback/empty 200, error rate > 5%, p95 latency > 20s, health
 *    uptime reset / commit change (restart or deploy mid-run),
 *    RSS > 450MB, event-loop lag p95 > 1000ms.
 *  - 401/403 from chat = setup error (bad tenant/token/origin),
 *    abort immediately; that is not a load result.
 *
 * Usage (local):
 *   node scripts/load-test-staged.mjs --dry-run
 *   BURFLOW_LOAD_TENANT=<tenant> node scripts/load-test-staged.mjs --stages 5,10
 *
 * Usage (production, ONLY with Burhan approval for that run):
 *   BURFLOW_LOAD_APPROVED=1 BURFLOW_LOAD_TENANT=burflow-1e3aad \
 *     node scripts/load-test-staged.mjs --base https://bur-flow.vercel.app \
 *       --stages 5,10 --i-have-approval
 *
 * A "stage" = that many concurrent in-flight chat turns. Each stage
 * sends min(stage*3, 18) turns (stage 5 = 15, matching the
 * 2026-12-20 run; stage 10 = 18, capped under the 20/min/IP chat
 * limiter), workers paced ~1s between turns (visitor-like, not a
 * socket flood), 65s settle between stages so the limiter window
 * resets. Health is sampled before/after every stage: commit,
 * uptime, RSS, event-loop lag, async pool occupancy — the signals
 * that separate a proxy 502 from a restart, an OOM climb, or an
 * event-loop freeze.
 */

import { pathToFileURL } from 'node:url';

export const CHAT_RATE_LIMIT_PER_MIN = 20; // middleware/chat-load.ts CHAT_MAX_MESSAGES_PER_IP
export const MAX_TURNS_PER_STAGE = 18; // margin under the limiter for stray same-IP turns
export const DEFAULT_SETTLE_SECONDS = 65; // > 60s limiter window
export const DEFAULT_QUESTION = 'how much does it cost per month?'; // exact 2026-12-20 failing question
export const MIN_WARM_UPTIME_SECONDS = 120; // below this the instance just cold-woke / restarted
export const MAX_HEALTH_MS = 10_000; // a health sample slower than this is a cold wake or a stall, not a warm origin

export const ABORT = {
  maxErrorRate: 0.05,
  maxP95Ms: 20_000,
  maxRssMb: 450,
  maxEventLoopLagP95Ms: 1_000,
};

export function turnsForStage(concurrency) {
  return Math.min(concurrency * 3, MAX_TURNS_PER_STAGE);
}

export function isLocalhost(url) {
  try {
    const { hostname } = new URL(url);
    // URL keeps the brackets on IPv6 hostnames: '[::1]', not '::1'.
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Parse --stages. Returns null on anything invalid (empty, non-integer,
 * <1, or >20 — past the in-flight cap a stage can only produce
 * CHAT_BUSY, never a verdict). The old inline parse silently dropped
 * invalid entries, so `--stages abc` ran zero stages and still printed
 * ALL STAGES PASS with exit 0 (found 2026-12-21 team3 re-verify).
 */
export function parseStages(raw) {
  const parts = String(raw).split(',').map((n) => n.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const stages = parts.map(Number);
  if (stages.some((n) => !Number.isInteger(n) || n < 1 || n > 20)) return null;
  // A verdict is "stage 5 -> 10"; 5,5 or 10,5 would print ALL STAGES
  // PASS without ever running the escalating sequence (team3 1832).
  if (stages.some((n, i) => i > 0 && n <= stages[i - 1])) return null;
  return stages;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Pure stage summary — exported for unit tests. */
export function summarizeStage(concurrency, results) {
  const total = results.length;
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const byStatus = {};
  for (const r of results) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const isBusy = (r) => r.status === 503 && r.body?.code === 'CHAT_BUSY';
  const fallback200 = results.filter((r) => r.status === 200 && r.body?.isFallback).length;
  // Human-takeover ack is a non-empty 200 with no isFallback flag —
  // counting it as grounded would PASS a stage the AI never answered.
  const takeover200 = results.filter((r) => r.status === 200 && r.body?.humanTakeover).length;
  const empty200 = results.filter(
    (r) => r.status === 200 && !r.body?.isFallback && !String(r.body?.response || '').trim(),
  ).length;
  // Failures: anything that is not a grounded 200. CHAT_BUSY is
  // counted separately (cap working) but abortReason still rejects
  // it at these stages — see header.
  const failures = results.filter(
    (r) => !isBusy(r) && (r.status !== 200 || r.body?.isFallback || r.body?.humanTakeover || !String(r.body?.response || '').trim()),
  ).length;
  return {
    stage: concurrency,
    total,
    byStatus,
    failures,
    errorRate: total ? failures / total : 0,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: latencies[latencies.length - 1] ?? 0,
    chatBusy: results.filter(isBusy).length,
    badGateway: results.filter((r) => r.status === 502).length,
    rateLimited: results.filter((r) => r.status === 429).length,
    authFailures: results.filter((r) => r.status === 401 || r.status === 403).length,
    fallback200,
    takeover200,
    empty200,
  };
}

/**
 * Why a health sample cannot support a verdict, or null. /api/health
 * stays 200 while degraded (database disconnected — health.ts), and a
 * 200 with missing fields (wrong service / old build) used to skip
 * every check: both PASSed a clean-looking stage (team3 2026-12-21
 * 16:32 mock). Fields absent entirely (unit-test fixtures) are not
 * judged; a real sample always carries status/database/uptime/rss.
 */
export function healthSampleReason(sample, prefix = 'health') {
  if (!sample) return null;
  if (sample.status != null && sample.status !== 200) {
    return `${prefix} returned ${sample.status} — origin/proxy unhealthy, stage verdict invalid`;
  }
  if (sample.detailedStatus != null && sample.detailedStatus !== 200) {
    return `${prefix} detailed returned ${sample.detailedStatus} — dependency unhealthy, stage verdict invalid`;
  }
  if (sample.database != null && sample.database !== 'connected') {
    return `${prefix} database=${sample.database} — /api/health stays 200 while degraded, stage verdict invalid`;
  }
  if (sample.status === 200 && (sample.uptime == null || sample.rssMb == null || sample.database == null || !sample.commit)) {
    return `${prefix} returned 200 with missing commit/uptime/rss/database — incomplete sample, verdict cannot be bound to a build`;
  }
  // Garbage-typed fields ("abc" uptime, "lots" rssMb) made every
  // numeric comparison false and PASSed (team3 1832 mock).
  for (const field of ['uptime', 'rssMb', 'eventLoopLagP95Ms']) {
    if (sample[field] != null && !Number.isFinite(sample[field])) {
      return `${prefix} ${field}=${JSON.stringify(sample[field])} is not a finite number — sample cannot support a verdict`;
    }
  }
  if (sample.healthMs != null && sample.healthMs > MAX_HEALTH_MS) {
    return `${prefix} took ${sample.healthMs}ms — cold wake or stall, not a warm origin; wait, confirm health is fast, rerun`;
  }
  if (sample.rssMb != null && sample.rssMb > ABORT.maxRssMb) {
    return `${prefix} RSS ${sample.rssMb}MB > ${ABORT.maxRssMb}MB — OOM climb already present, stage verdict invalid`;
  }
  if (sample.eventLoopLagP95Ms != null && sample.eventLoopLagP95Ms > ABORT.maxEventLoopLagP95Ms) {
    return `${prefix} event-loop lag p95 ${sample.eventLoopLagP95Ms}ms > ${ABORT.maxEventLoopLagP95Ms}ms — loop freeze already present`;
  }
  return null;
}

/**
 * Cold-wake gate for the warmup sample. 2026-12-21 15:53 live probe:
 * first health 30.04s, uptime 18s — the harness recorded neither the
 * latency nor the fresh uptime and would have started stage 5 on a
 * just-woken instance, measuring wake-up as load (or masking it).
 */
export function warmupReason(sample) {
  const bad = healthSampleReason(sample, 'health warmup');
  if (bad) return bad;
  if (sample?.uptime != null && sample.uptime < MIN_WARM_UPTIME_SECONDS) {
    return `uptime ${sample.uptime}s < ${MIN_WARM_UPTIME_SECONDS}s — instance just cold-woke/restarted; wait for a warm instance and rerun, do not record a verdict`;
  }
  return null;
}

/**
 * Verdict must bind to the shipped build: a green run against an old
 * deploy (pre-keep-alive-fix) PASSed and could be recorded as the
 * gate result (team3 1832 mock). Expected may be short or full SHA.
 */
export function expectCommitReason(sample, expected) {
  if (!expected) return null;
  const actual = String(sample?.commit || '');
  const exp = String(expected).trim();
  if (exp.length < 7) return `expected commit ${JSON.stringify(exp)} too short to bind a verdict (need >= 7 chars)`;
  if (!actual) return `health sample has no commit — cannot verify expected build ${exp}`;
  if (actual.startsWith(exp) || exp.startsWith(actual)) return null;
  return `health commit ${actual} != expected ${exp} — wrong/old build, verdict would not describe the shipped code`;
}

/** Restart/deploy between two samples (e.g. during the 65s settle). */
export function continuityReason(prev, next) {
  if (prev?.commit && next?.commit && prev.commit !== next.commit) {
    return `commit changed ${prev.commit} -> ${next.commit} between health samples — deploy landed mid-run, results invalid`;
  }
  if (prev?.uptime != null && next?.uptime != null && next.uptime < prev.uptime) {
    return `uptime reset ${prev.uptime}s -> ${next.uptime}s between health samples — process restarted mid-run`;
  }
  return null;
}

/** Pure abort decision — exported for unit tests. Null = pass. */
export function abortReason(summary, before, after) {
  if (!summary.total) return 'stage sent zero turns — no verdict can be recorded from an empty stage';
  // A health sample that itself failed (proxy 502 / unreachable) has
  // null commit/uptime/rss, so every check below would silently skip
  // and a clean-looking stage would PASS while /api/health is down.
  for (const [label, sample] of [['before', before], ['after', after]]) {
    const bad = healthSampleReason(sample, `health ${label} stage`);
    if (bad) return bad;
  }
  if (summary.authFailures > 0) return 'auth failure — tenant/token/origin setup is wrong, not a load result';
  if (summary.badGateway > 0) return `${summary.badGateway} HTTP 502 — proxy/origin failure, the exact 2026-12-20 failure class (see per-turn attribution headers above)`;
  if (summary.rateLimited > 0) return `${summary.rateLimited} HTTP 429 — chat rate-limit window (20/min/IP) hit; run is invalid, wait 65s and rerun, do not record as load pass/fail`;
  if (summary.chatBusy > 0) return `${summary.chatBusy} HTTP 503 CHAT_BUSY at stage ${summary.stage} — cap is 20 in-flight, so external load or a slot leak invalidates this run`;
  if (summary.fallback200 > 0 || summary.empty200 > 0 || summary.takeover200 > 0) {
    return `${summary.fallback200} fallback + ${summary.empty200} empty + ${summary.takeover200 ?? 0} human-takeover 200 answers — visitors did not get a grounded AI answer`;
  }
  if (summary.total < turnsForStage(summary.stage)) {
    return `incomplete stage: ${summary.total}/${turnsForStage(summary.stage)} turns sent — a partial stage cannot PASS`;
  }
  if (summary.errorRate > ABORT.maxErrorRate) return `error rate ${(summary.errorRate * 100).toFixed(1)}% > ${ABORT.maxErrorRate * 100}%`;
  if (summary.p95Ms > ABORT.maxP95Ms) return `p95 ${summary.p95Ms}ms > ${ABORT.maxP95Ms}ms`;
  if (before?.uptime != null && after?.uptime != null && after.uptime < before.uptime) {
    return `uptime reset ${before.uptime}s -> ${after.uptime}s — process restarted mid-run`;
  }
  if (before?.commit && after?.commit && before.commit !== after.commit) {
    return `commit changed ${before.commit} -> ${after.commit} — deploy landed mid-run, results invalid`;
  }
  if (after?.rssMb != null && after.rssMb > ABORT.maxRssMb) return `RSS ${after.rssMb}MB > ${ABORT.maxRssMb}MB — OOM climb`;
  if (after?.eventLoopLagP95Ms != null && after.eventLoopLagP95Ms > ABORT.maxEventLoopLagP95Ms) {
    return `event-loop lag p95 ${after.eventLoopLagP95Ms}ms > ${ABORT.maxEventLoopLagP95Ms}ms — loop freeze (sync bridge?)`;
  }
  return null;
}

/** Headers that attribute a failure to Vercel edge / Render edge / origin. */
export const ATTRIBUTION_HEADERS = [
  'server', 'x-vercel-id', 'x-vercel-cache', 'x-render-origin-server',
  'cf-ray', 'x-request-id', 'retry-after', 'content-type',
];

async function main() {
  const args = process.argv.slice(2);
  const has = (flag) => args.includes(flag);
  const valueOf = (flag, fallback) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };

  const base = valueOf('--base', 'http://127.0.0.1:3000').replace(/\/$/, '');
  const stages = parseStages(valueOf('--stages', '5,10'));
  const question = valueOf('--question', DEFAULT_QUESTION);
  const tenant = valueOf('--tenant', process.env.BURFLOW_LOAD_TENANT || '');
  const suppliedToken = process.env.BURFLOW_LOAD_TOKEN || '';
  const origin = valueOf('--origin', (() => { try { return new URL(base).origin; } catch { return ''; } })());
  const settleSeconds = Math.max(0, Number(valueOf('--settle-seconds', String(DEFAULT_SETTLE_SECONDS))) || 0);
  const expectCommit = valueOf('--expect-commit', process.env.BURFLOW_LOAD_EXPECT_COMMIT || '');

  if (!stages) {
    console.error('REFUSED: --stages must be strictly increasing comma-separated integers 1-20 (e.g. 5,10); an empty/invalid/non-escalating stage list must never print PASS.');
    process.exit(2);
  }
  console.log(`staged load test: base=${base} stages=${stages.join(',')} tenant=${tenant || '(unset)'} origin=${origin} question=${JSON.stringify(question)}`);
  console.log(`abort criteria: ${JSON.stringify(ABORT)} + any 502 / 429 / CHAT_BUSY / fallback-200 / restart / commit change / auth failure`);

  if (!isLocalhost(base) && !(has('--i-have-approval') && process.env.BURFLOW_LOAD_APPROVED === '1')) {
    console.error('REFUSED: non-localhost base requires --i-have-approval AND BURFLOW_LOAD_APPROVED=1 (Burhan approval for this run).');
    process.exit(2);
  }
  if (has('--dry-run')) {
    console.log('dry-run: plan only, no requests sent.');
    for (const s of stages) {
      console.log(`  stage ${s}: ${s} concurrent, ${turnsForStage(s)} turns (cap ${MAX_TURNS_PER_STAGE} under ${CHAT_RATE_LIMIT_PER_MIN}/min/IP limiter), health sampled before/after`);
    }
    console.log(`  settle between stages: ${settleSeconds}s; auth: widget public-token mint + x-tenant-id/x-widget-token/Origin headers`);
    return;
  }
  if (!tenant) {
    console.error('REFUSED: set BURFLOW_LOAD_TENANT or --tenant (homepage tenant slug for the retest).');
    process.exit(2);
  }
  if (!isLocalhost(base) && !expectCommit) {
    console.error('REFUSED: non-localhost run requires --expect-commit <shipped SHA> (or BURFLOW_LOAD_EXPECT_COMMIT) so the verdict binds to the shipped build, not whatever is live.');
    process.exit(2);
  }
  if (!isLocalhost(base) && settleSeconds < DEFAULT_SETTLE_SECONDS) {
    console.error(`REFUSED: --settle-seconds ${settleSeconds} < ${DEFAULT_SETTLE_SECONDS} on a non-localhost base — the 20/min/IP limiter window would carry into the next stage and 429 it.`);
    process.exit(2);
  }

  async function fetchJson(path, init = {}) {
    const started = performance.now();
    try {
      const res = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(60_000) });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { /* non-JSON (proxy error page) */ }
      const headers = {};
      for (const h of ATTRIBUTION_HEADERS) {
        const v = res.headers.get(h);
        if (v) headers[h] = v;
      }
      return {
        status: res.status, body, headers,
        bodySnippet: body ? undefined : text.slice(0, 200),
        ms: Math.round(performance.now() - started),
      };
    } catch (err) {
      return { status: 0, body: null, headers: {}, ms: Math.round(performance.now() - started), error: err.message };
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
      healthMs: health.ms,
      detailedStatus: detailed.status,
      detailedMs: detailed.ms,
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

  // Warm-up: Render cold-wake is 24-30s; never measure it as load and
  // never let it hide inside a PASS. --allow-cold exists for a fresh
  // local dev server only; it can never bypass a non-localhost run.
  const warm = await sampleHealth('warmup');
  const commitBad = expectCommitReason(warm, expectCommit);
  if (commitBad) { // --allow-cold must never bypass a wrong-build verdict
    console.error(`REFUSED: ${commitBad}`);
    process.exit(1);
  }
  const warmBad = warmupReason(warm);
  if (warmBad) {
    if (isLocalhost(base) && has('--allow-cold')) {
      console.log(`WARNING (--allow-cold, localhost only): ${warmBad}`);
    } else {
      console.error(`REFUSED: ${warmBad}`);
      process.exit(1);
    }
  }

  // Widget-shaped auth: mint a public token bound to this origin,
  // exactly like stream-client.ts refreshToken(). A mint failure is a
  // setup error and burns zero chat turns.
  let token = suppliedToken;
  if (!token) {
    const mint = await fetchJson(`/api/widget/public-token?tenantId=${encodeURIComponent(tenant)}`, {
      headers: { origin },
    });
    token = mint.body?.token || '';
    if (!token) {
      console.error(`REFUSED: public-token mint returned ${mint.status} ${JSON.stringify(mint.body || mint.bodySnippet || '')} — tenant/origin setup is wrong, not a load result.`);
      process.exit(1);
    }
    console.log('[auth] public widget token minted for tenant (value not printed)');
  }

  const runId = Date.now().toString(36);
  async function runStage(concurrency) {
    const total = turnsForStage(concurrency);
    const results = [];
    let next = 0;
    let stopped = false;
    async function worker(id) {
      while (!stopped && next < total) {
        const turnIndex = next++;
        const r = await fetchJson('/api/chat', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            origin,
            'x-tenant-id': tenant,
            'x-widget-token': token,
          },
          body: JSON.stringify({
            message: question,
            sessionId: `loadtest-${runId}-${id}`,
            idempotencyKey: `loadtest-${runId}-${turnIndex}`,
          }),
        });
        results.push(r);
        const grounded = r.status === 200 && !r.body?.isFallback && !r.body?.humanTakeover && String(r.body?.response || '').trim();
        console.log(`  turn ${results.length}/${total} status=${r.status} ${r.ms}ms${grounded ? '' : ' NOT-GROUNDED'}${r.error ? ` error=${r.error}` : ''}`);
        if (!grounded) {
          console.log(`    attribution: ${JSON.stringify({ headers: r.headers, code: r.body?.code ?? null, bodySnippet: r.bodySnippet ?? null })}`);
        }
        // First hard failure stops new turns: do not keep hammering a
        // failing origin, and do not dilute the failure count.
        if (r.status === 502 || r.status === 401 || r.status === 403 || r.status === 429 || (r.status === 503 && r.body?.code === 'CHAT_BUSY')) stopped = true;
        if (!stopped && next < total) await new Promise((res) => setTimeout(res, 1_000));
      }
    }
    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    const summary = summarizeStage(concurrency, results);
    console.log(`[stage ${concurrency}]`, JSON.stringify(summary));
    return summary;
  }

  let prevSample = warm;
  for (let stageIndex = 0; stageIndex < stages.length; stageIndex++) {
    const stage = stages[stageIndex];
    const before = await sampleHealth(`stage-${stage}-before`);
    // Never send turns into an unhealthy/restarted origin and judge
    // afterwards: a restart or deploy during the settle used to be
    // invisible because only within-stage before/after was compared.
    const preflight = healthSampleReason(before, `health stage-${stage}-before`) || continuityReason(prevSample, before) || expectCommitReason(before, expectCommit);
    if (preflight) {
      console.error(`ABORT before stage ${stage}: ${preflight}`);
      process.exit(1);
    }
    const summary = await runStage(stage);
    const after = await sampleHealth(`stage-${stage}-after`);
    prevSample = after;
    const reason = abortReason(summary, before, after);
    if (reason) {
      console.error(`ABORT after stage ${stage}: ${reason}`);
      console.error('Do not proceed to the next stage. Record health samples + status counts + attribution headers in the run report.');
      process.exit(1);
    }
    console.log(`stage ${stage} PASS`);
    if (stageIndex !== stages.length - 1) { // index, not value: duplicate stages (5,5) still need the settle
      console.log(`waiting ${settleSeconds}s before next stage (rate-limit window + pool/keep-alive settle)`);
      await new Promise((r) => setTimeout(r, settleSeconds * 1000));
    }
  }
  console.log('ALL STAGES PASS');
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error('load test crashed:', err);
    process.exit(1);
  });
}
