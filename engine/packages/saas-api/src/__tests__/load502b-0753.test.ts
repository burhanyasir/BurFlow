import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { EventEmitter } from 'events';
import { createChatConcurrencyCap, CHAT_BUSY_CODE } from '../middleware/chat-load';
import { startSseHeartbeat } from '../middleware/sse-heartbeat';
import { parseTrustProxy } from '../utils/env-config';

/**
 * Load/502 hunt round 2 (2026-12-21), on top of the keep-alive fix
 * (load502-keepalive.test.ts) and load observability
 * (load-observability-0353.test.ts):
 *
 * 1. In-flight cap busy path: slots must free on client disconnect
 *    and on downstream throw, not only on clean finish — a leaked
 *    slot per aborted turn would eventually 503 every visitor at
 *    cap 20 with nobody actually chatting. GET polls never count.
 * 2. SSE heartbeat: streaming turns write `: ping` comments while
 *    the brain runs so proxies never see an idle stream; the timer
 *    stops on finish/close and never writes after end.
 * 3. Staged load harness verdict logic: stage turns stay under the
 *    20/min/IP limiter, 429/fallback-200/CHAT_BUSY abort distinctly
 *    instead of passing silently (the old harness would have
 *    reported PASS with ~10 guaranteed 429s at stage 10).
 * 4. TRUST_PROXY=2 parses (Vercel rewrite + Render edge = two hops).
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('chat in-flight cap slot release (busy path)', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function start(maxInFlight: number, handler: express.RequestHandler) {
    const app = express();
    app.use(express.json());
    app.use('/api/chat', createChatConcurrencyCap({ maxInFlight }), handler);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    app.use((_err: any, _req: any, res: any, _next: any) => res.status(500).json({ error: 'boom' }));
    server = app.listen(0);
    return (server.address() as any).port as number;
  }

  function post(port: number): Promise<{ status: number; json: any }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/chat', method: 'POST', headers: { 'content-type': 'application/json' } },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let json: any = null;
            try { json = JSON.parse(raw || '{}'); } catch { /* non-JSON */ }
            resolve({ status: res.statusCode || 0, json });
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ message: 'how much does it cost per month?' }));
    });
  }

  it('client disconnect mid-turn frees the slot — next turn is not busy', async () => {
    let releaseHold: () => void = () => {};
    const hold = new Promise<void>((r) => { releaseHold = r; });
    let held = 0;
    const port = start(1, async (_req, res) => {
      held++;
      if (held === 1) {
        await hold; // first turn hangs until the test releases it
        if (!res.writableEnded && !res.destroyed) res.json({ response: 'late' });
        return;
      }
      res.json({ response: 'grounded answer' });
    });

    // First turn: abort the socket mid-flight (visitor closed tab /
    // widget watchdog / proxy reset — the 502-family event).
    const first = http.request(
      { hostname: '127.0.0.1', port, path: '/api/chat', method: 'POST', headers: { 'content-type': 'application/json' } },
      () => {},
    );
    first.on('error', () => {});
    first.end(JSON.stringify({ message: 'how much does it cost per month?' }));
    await sleep(150); // let it claim the only slot
    first.destroy();
    await sleep(150); // let the server see the close

    // If the slot leaked, this would be 503 CHAT_BUSY forever.
    const second = await post(port);
    expect(second.status).toBe(200);
    expect(second.json.response).toBe('grounded answer');
    releaseHold();
  });

  it('downstream throw frees the slot', async () => {
    let calls = 0;
    const port = start(1, (_req, res) => {
      calls++;
      if (calls === 1) throw new Error('pipeline exploded');
      res.json({ response: 'grounded answer' });
    });
    const first = await post(port);
    expect(first.status).toBe(500);
    const second = await post(port);
    expect(second.status).toBe(200);
    expect(second.json.code).not.toBe(CHAT_BUSY_CODE);
  });

  it('GET history/events polls never consume a chat slot', async () => {
    const port = start(1, (req, res) => {
      if (req.method === 'GET') return res.json({ messages: [] });
      // Hold the POST briefly; concurrent GETs must still pass.
      setTimeout(() => res.json({ response: 'grounded answer' }), 250);
    });
    const postPromise = post(port);
    await sleep(50);
    const gets = await Promise.all(
      Array.from({ length: 5 }, () => new Promise<number>((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: '/api/chat/history?sessionId=x' }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode || 0));
        }).on('error', reject);
      })),
    );
    expect(gets).toEqual([200, 200, 200, 200, 200]);
    expect((await postPromise).status).toBe(200);
  });
});

describe('SSE heartbeat', () => {
  function fakeRes() {
    const res: any = new EventEmitter();
    res.writableEnded = false;
    res.destroyed = false;
    res.writes = [] as string[];
    res.write = (chunk: string) => { res.writes.push(chunk); return true; };
    return res;
  }

  it('writes : ping comments on the interval while the turn runs', async () => {
    const res = fakeRes();
    const stop = startSseHeartbeat(res, 20);
    await sleep(75);
    stop();
    expect(res.writes.length).toBeGreaterThanOrEqual(2);
    expect(res.writes.every((w: string) => w === ': ping\n\n')).toBe(true);
  });

  it('stops on finish and on close; never writes after end', async () => {
    const res = fakeRes();
    startSseHeartbeat(res, 20);
    await sleep(45);
    const before = res.writes.length;
    expect(before).toBeGreaterThanOrEqual(1);
    res.writableEnded = true;
    res.emit('finish');
    await sleep(60);
    expect(res.writes.length).toBe(before);

    const res2 = fakeRes();
    startSseHeartbeat(res2, 20);
    res2.emit('close');
    await sleep(60);
    expect(res2.writes).toEqual([]);
  });
});

describe('staged load harness verdict logic', () => {
  // @ts-ignore - plain .mjs harness, pure helpers exported for tests
  const loadHarness = () => import('../../../../scripts/load-test-staged.mjs');

  const ok = (ms = 100) => ({ status: 200, ms, body: { response: 'Starter is $29/month.', sessionId: 's1', conversationId: 'c1', strategy: 'answer', mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } });
  const widgetToken = (patch: any = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const { aud, ...rest } = patch;
    // Real mint key order (widget.ts): tenantId,type,aud,iat,exp.
    const payload = { tenantId: 't1', type: 'widget', ...(aud !== undefined ? { aud } : {}), iat: now, exp: now + 1800, ...rest };
    return `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${'a'.repeat(64)}`;
  };
  const health = { uptime: 1000, commit: 'abc1234', rssMb: 200, eventLoopLagP95Ms: 10, bodyStatus: 'ok', service: 'saas-api', detailedBodyStatus: 'ok', detailedDatabaseStatus: 'healthy', detailedService: 'saas-api' };

  it('stage turns stay under the 20/min/IP chat limiter', async () => {
    const h = await loadHarness();
    expect(h.turnsForStage(5)).toBe(15); // matches the 2026-12-20 run
    expect(h.turnsForStage(10)).toBe(18); // NOT 30 — limiter is 20/min/IP
    expect(h.turnsForStage(10)).toBeLessThan(h.CHAT_RATE_LIMIT_PER_MIN);
    expect(h.DEFAULT_SETTLE_SECONDS).toBeGreaterThan(60);
  });

  it('clean stage 10 passes; 429/fallback/busy/502 each abort distinctly', async () => {
    const h = await loadHarness();
    const clean = h.summarizeStage(10, Array.from({ length: 18 }, () => ok()));
    expect(clean.errorRate).toBe(0);
    expect(h.abortReason(clean, health, health)).toBeNull();

    const with429 = h.summarizeStage(10, [...Array.from({ length: 17 }, () => ok()), { status: 429, ms: 50, body: { error: 'Rate limit exceeded' } }]);
    expect(h.abortReason(with429, health, health)).toMatch(/429.*rate-limit/);

    const withFallback = h.summarizeStage(5, [...Array.from({ length: 14 }, () => ok()), { status: 200, ms: 50, body: { response: "I couldn't check that just now", isFallback: true } }]);
    expect(h.abortReason(withFallback, health, health)).toMatch(/fallback/);

    const withBusy = h.summarizeStage(10, [...Array.from({ length: 17 }, () => ok()), { status: 503, ms: 50, body: { code: 'CHAT_BUSY' } }]);
    expect(h.abortReason(withBusy, health, health)).toMatch(/CHAT_BUSY/);

    const with502 = h.summarizeStage(5, [...Array.from({ length: 14 }, () => ok()), { status: 502, ms: 50, body: null }]);
    expect(h.abortReason(with502, health, health)).toMatch(/502/);

    const empty = h.summarizeStage(5, [...Array.from({ length: 14 }, () => ok()), { status: 200, ms: 50, body: { response: '' } }]);
    expect(h.abortReason(empty, health, health)).toMatch(/empty/);
  });

  it('restart / deploy / RSS / lag still abort a clean-looking stage', async () => {
    const h = await loadHarness();
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    expect(h.abortReason(clean, health, { ...health, uptime: 12 })).toMatch(/restarted/);
    expect(h.abortReason(clean, health, { ...health, commit: 'def5678' })).toMatch(/deploy/);
    expect(h.abortReason(clean, health, { ...health, rssMb: 500 })).toMatch(/RSS/);
    expect(h.abortReason(clean, health, { ...health, eventLoopLagP95Ms: 2000 })).toMatch(/lag/);
  });

  it('empty/invalid stage list can never PASS (team3 2026-12-21)', async () => {
    const h = await loadHarness();
    // Old parse dropped invalid entries: --stages abc ran zero stages
    // and printed ALL STAGES PASS exit 0 with zero chat turns.
    expect(h.parseStages('5,10')).toEqual([5, 10]);
    expect(h.parseStages('abc')).toBeNull();
    expect(h.parseStages('')).toBeNull();
    expect(h.parseStages('0')).toBeNull();
    expect(h.parseStages('5.5')).toBeNull();
    expect(h.parseStages('21')).toBeNull(); // past in-flight cap 20
    const emptyStage = h.summarizeStage(5, []);
    expect(h.abortReason(emptyStage, health, health)).toMatch(/zero turns/);
  });

  it('failed health sample aborts instead of silently passing (team3 2026-12-21)', async () => {
    const h = await loadHarness();
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    // Proxy-502 health sample: null commit/uptime/rss used to skip
    // every health check and PASS while /api/health was down.
    const down = { status: 502, commit: null, uptime: null, rssMb: null, eventLoopLagP95Ms: null };
    const up = { ...health, status: 200, database: 'connected' }; // real sample shape (1632)
    expect(h.abortReason(clean, up, down)).toMatch(/health after stage returned 502/);
    expect(h.abortReason(clean, down, up)).toMatch(/health before stage returned 502/);
    expect(h.abortReason(clean, up, up)).toBeNull();
  });

  it('degraded-200 / detailed-503 / empty-200 health can never PASS (team3 1632)', async () => {
    const h = await loadHarness();
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', detailedCommit: 'abc1234', detailedUptime: 1000 };
    expect(h.abortReason(clean, good, good)).toBeNull();
    // /api/health stays 200 with database disconnected (health.ts).
    expect(h.abortReason(clean, good, { ...good, database: 'disconnected' })).toMatch(/database=disconnected/);
    expect(h.abortReason(clean, good, { ...good, detailedStatus: 503 })).toMatch(/detailed returned 503/);
    // 200 {} from the wrong service/old build: null fields skipped all checks.
    const empty = { status: 200, detailedStatus: 200, commit: null, uptime: null, rssMb: null, database: null };
    expect(h.abortReason(clean, good, empty)).toMatch(/incomplete/);
  });

  it('cold wake refuses at warmup; restart/deploy during settle is caught (team3 1632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 400, detailedCommit: 'abc1234', detailedUptime: 1000 };
    expect(h.warmupReason(good)).toBeNull();
    // 2026-12-21 15:53 live: first health 30.04s, uptime 18s.
    expect(h.warmupReason({ ...good, uptime: 18, detailedUptime: 18, healthMs: 30_040 })).toMatch(/cold wake/);
    expect(h.warmupReason({ ...good, uptime: 18, detailedUptime: 18 })).toMatch(/just cold-woke/);
    expect(h.continuityReason(good, { ...good, uptime: 30 })).toMatch(/restarted mid-run/);
    expect(h.continuityReason(good, { ...good, commit: 'def5678' })).toMatch(/deploy landed/);
    expect(h.continuityReason(good, { ...good, uptime: 1065 })).toBeNull();
  });

  it('human-takeover 200 and incomplete stage can never PASS (team3 1632)', async () => {
    const h = await loadHarness();
    const takeover = h.summarizeStage(5, Array.from({ length: 15 }, () => (
      { status: 200, ms: 50, body: { response: 'A rep is reading this.', humanTakeover: true } })));
    expect(h.abortReason(takeover, health, health)).toMatch(/human-takeover/);
    const partial = h.summarizeStage(5, Array.from({ length: 10 }, () => ok()));
    expect(h.abortReason(partial, health, health)).toMatch(/incomplete stage: 10\/15/);
  });

  it('verdict binds to shipped build; garbage health/stages can never PASS (team3 1832)', async () => {
    const h = await loadHarness();
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    expect(h.abortReason(clean, good, good)).toBeNull();
    // No commit on a 200: verdict unbound to any build.
    expect(h.abortReason(clean, good, { ...good, commit: null })).toMatch(/missing commit/);
    // Garbage-typed numerics made every comparison false.
    expect(h.abortReason(clean, good, { ...good, uptime: 'abc' })).toMatch(/not a finite number/);
    expect(h.abortReason(clean, good, { ...good, rssMb: 'lots' })).toMatch(/not a finite number/);
    // RSS/lag already bad BEFORE the stage (after-sample used to be the only check).
    expect(h.abortReason(clean, { ...good, rssMb: 900 }, good)).toMatch(/RSS 900MB/);
    expect(h.abortReason(clean, { ...good, eventLoopLagP95Ms: 2000 }, good)).toMatch(/lag p95/);
    // Slow stage health (stall during settle) was ignored outside warmup.
    expect(h.abortReason(clean, { ...good, healthMs: 11_000 }, good)).toMatch(/cold wake or stall/);
    // Non-escalating stages printed ALL STAGES PASS without 5 -> 10.
    expect(h.parseStages('5,5')).toBeNull();
    expect(h.parseStages('10,5')).toBeNull();
    // Expected-build binding (short/full SHA both ways).
    expect(h.expectCommitReason(good, 'abc1234')).toBeNull();
    expect(h.expectCommitReason({ ...good, commit: 'abc1234deadbeef' }, 'abc1234')).toBeNull();
    expect(h.expectCommitReason(good, 'ffc3dd4')).toMatch(/wrong\/old build/);
    expect(h.expectCommitReason({ ...good, commit: null }, 'ffc3dd4')).toMatch(/no commit/);
    expect(h.expectCommitReason(good, '')).toBeNull();
  });

  it('redirect/unavailable/non-string/detailed-mismatch/short-commit can never PASS (team3 2032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    expect(h.abortReason(clean, good, good)).toBeNull();
    // 302 chain was followed silently: verdict described the redirect
    // target, token forwarded there. Now manual + distinct abort.
    const redir = h.summarizeStage(5, [{ status: 302, ms: 5, body: null }]);
    expect(h.abortReason(redir, good, good)).toMatch(/3xx redirect/);
    // Unavailable bubble text without isFallback counted grounded.
    const unavail = h.summarizeStage(5, Array.from({ length: 15 }, () => (
      { status: 200, ms: 50, body: { response: 'Sorry, temporarily unavailable. Please try again later.' } })));
    expect(h.abortReason(unavail, good, good)).toMatch(/unavailable-text/);
    // Non-string response stringified to "[object Object]" = grounded.
    const obj = h.summarizeStage(5, Array.from({ length: 15 }, () => (
      { status: 200, ms: 50, body: { response: { price: 29 } } })));
    expect(h.abortReason(obj, good, good)).toMatch(/empty\/non-string/);
    expect(h.isGroundedBody({ response: 123 })).toBe(false);
    expect(h.isGroundedBody({ response: 'Starter is $29/month.', sessionId: 's1', conversationId: 'c1', strategy: 'answer', mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] })).toBe(true);
    // Detailed old-build/restarted beside good /health was status-only.
    expect(h.abortReason(clean, good, { ...good, detailedCommit: '01d9999', detailedUptime: 5 })).toMatch(/different builds/);
    expect(h.abortReason(clean, good, { ...good, detailedUptime: 5 })).toMatch(/different\/restarted instances/);
    expect(h.abortReason(clean, good, { ...good, detailedMs: 11_000 })).toMatch(/detailed took/);
    // Finite-but-impossible negatives passed every comparison.
    expect(h.abortReason(clean, good, { ...good, rssMb: -5 })).toMatch(/negative/);
    expect(h.abortReason(clean, good, { ...good, eventLoopLagP95Ms: -5 })).toMatch(/negative/);
    // Short/garbage actual prefix-matched the expected SHA.
    expect(h.expectCommitReason({ commit: 'abc' }, 'abc1234deadbeef')).toMatch(/not a >=7-char hex/);
    expect(h.expectCommitReason({ commit: 'unknown' }, 'unknown')).toMatch(/not a >=7-char hex/);
    expect(h.expectCommitReason({ commit: 'ABC1234' }, 'abc1234deadbeef')).toBeNull(); // case-insensitive
    expect(h.abortReason(clean, good, { ...good, commit: 'abc', detailedCommit: 'abc' })).toMatch(/not a >=7-char hex/);
  });

  it('sub-gate/mint/degraded-body/uptime-jump/error-200 can never PASS; commit case is not a deploy (team3 2232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, bodyStatus: 'ok', detailedStatus: 200, detailedBodyStatus: 'ok', detailedDatabaseStatus: 'healthy', database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    expect(h.abortReason(clean, good, good)).toBeNull();
    // --stages 1 printed ALL STAGES PASS on 3 turns.
    expect(h.isGateStages([5, 10])).toBe(true);
    expect(h.isGateStages([1])).toBe(false);
    expect(h.isGateStages([5])).toBe(false);
    expect(h.isGateStages([5, 10, 15])).toBe(false);
    // Mint status/shape was never checked.
    expect(h.mintReason({ status: 500, body: { token: 'x' } })).toMatch(/mint returned 500/);
    expect(h.mintReason({ status: 200, body: { token: { a: 1 } } })).toMatch(/non-empty string token/);
    expect(h.mintReason({ status: 200, body: { token: 12345 } })).toMatch(/non-empty string token/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toBeNull();
    // Body-level degraded status was never captured.
    expect(h.abortReason(clean, good, { ...good, bodyStatus: 'degraded' })).toMatch(/body status="degraded"/);
    expect(h.abortReason(clean, good, { ...good, detailedBodyStatus: 'degraded' })).toMatch(/detailed body status/);
    expect(h.abortReason(clean, good, { ...good, detailedDatabaseStatus: 'unavailable' })).toMatch(/detailed database status/);
    // Detailed 200 {} skipped every detailed check.
    expect(h.abortReason(clean, good, { ...good, detailedCommit: null, detailedUptime: null })).toMatch(/incomplete detailed sample/);
    // 200 carrying error/code beside a response counted grounded.
    const err200 = h.summarizeStage(5, Array.from({ length: 15 }, () => (
      { status: 200, ms: 50, body: { response: 'Starter is $29/month.', error: 'Monthly spend limit reached', code: 'SPEND_CAP' } })));
    expect(h.abortReason(err200, good, good)).toMatch(/error\/code 200/);
    expect(h.isGroundedBody({ response: 'Starter is $29/month.', error: 'x' })).toBe(false);
    // Uptime jump = different instance; frozen across settle = stale.
    const t0 = 1_000_000;
    expect(h.continuityReason({ ...good, sampledAtMs: t0 }, { ...good, uptime: 101000, sampledAtMs: t0 + 2000 })).toMatch(/different instances or stale/);
    expect(h.continuityReason({ ...good, sampledAtMs: t0 }, { ...good, sampledAtMs: t0 + 67_000 })).toMatch(/different instances or stale/);
    expect(h.continuityReason({ ...good, sampledAtMs: t0 }, { ...good, uptime: 1067, detailedUptime: 1067, sampledAtMs: t0 + 67_000 })).toBeNull();
    // Commit case flip aborted a clean stage as a deploy (false-FAIL).
    expect(h.continuityReason(good, { ...good, commit: 'ABC1234' })).toBeNull();
    expect(h.abortReason(clean, good, { ...good, commit: 'ABC1234' })).toBeNull();
  });

  it('stage identity/strategy/session/incomplete-health/settle/args/base can never false-PASS (team3 0032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const clean = h.summarizeStage(5, Array.from({ length: 15 }, () => ok()));
    expect(h.abortReason(clean, good, good)).toBeNull();
    // Stage 10 reused stage-5 sessions + turnIndex idempotency keys:
    // 10 duplicate (session, key) pairs hit the messages unique
    // index and answered persistence-degraded under a PASS.
    const s5 = h.turnIdentity('run1', 5, 0, 0);
    const s10 = h.turnIdentity('run1', 10, 0, 0);
    expect(s10.sessionId).not.toBe(s5.sessionId);
    expect(s10.idempotencyKey).not.toBe(s5.idempotencyKey);
    // Cheap intercept strategies (no isFallback flag) counted grounded.
    for (const strategy of ['emergency_redirect', 'crisis_redirect', 'opt_out', 'booking_not_available', 'human_handoff', 'deadline_fallback']) {
      const s = h.summarizeStage(5, Array.from({ length: 15 }, () => (
        { status: 200, ms: 50, body: { response: 'Redirected.', sessionId: 's1', conversationId: 'c1', strategy } })));
      expect(h.abortReason(s, good, good)).toMatch(/non-answer-strategy/);
    }
    expect(h.isGroundedBody({ response: 'Starter is $29/month.', sessionId: 's1', conversationId: 'c1', strategy: 'answer', mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] })).toBe(true);
    // 200 echoing another session / no conversation counted grounded.
    const mismatch = h.summarizeStage(5, Array.from({ length: 15 }, () => (
      { status: 200, ms: 50, sentSessionId: 'mine', body: { response: 'Starter is $29/month.', sessionId: 'someone-else', strategy: 'answer' } })));
    expect(h.abortReason(mismatch, good, good)).toMatch(/session-mismatch/);
    expect(h.isGroundedBody({ response: 'Starter is $29/month.' })).toBe(false); // no session/conversation echo
    // Oversized body was buffered whole and judged grounded.
    const huge = h.summarizeStage(5, Array.from({ length: 15 }, () => (
      { status: 200, ms: 50, body: null, bodyTooLarge: true })));
    expect(h.abortReason(huge, good, good)).toMatch(/oversized-body/);
    // Detailed {commit,uptime} only + health without status/lag/service PASSed.
    expect(h.abortReason(clean, good, { ...good, detailedBodyStatus: null, detailedDatabaseStatus: null })).toMatch(/incomplete detailed sample/);
    expect(h.abortReason(clean, good, { ...good, bodyStatus: null })).toMatch(/incomplete sample/);
    expect(h.abortReason(clean, good, { ...good, eventLoopLagP95Ms: null })).toMatch(/incomplete sample/);
    expect(h.abortReason(clean, good, { ...good, service: 'some-other-service' })).toMatch(/not saas-api/);
    expect(h.abortReason(clean, good, { ...good, detailedService: null })).toMatch(/detailed service/);
    // Settle Infinity passed `settle < 65` and collapsed to 1ms.
    expect(h.parseSettleSeconds('65')).toBe(65);
    expect(h.parseSettleSeconds('0')).toBe(0);
    expect(h.parseSettleSeconds('Infinity')).toBeNull();
    expect(h.parseSettleSeconds('3000000')).toBeNull();
    expect(h.parseSettleSeconds('-5')).toBeNull();
    expect(h.parseSettleSeconds('abc')).toBeNull();
    // Unknown/duplicate/flag-as-value args were silently ignored;
    // --flag=value was ignored entirely (default 5,10 ran instead).
    expect(h.parseCliArgs(['--dryrun']).error).toMatch(/unknown argument/);
    expect(h.parseCliArgs(['--stages', '5', '--stages', '1']).error).toMatch(/duplicate/);
    expect(h.parseCliArgs(['--tenant', '--stages', '1']).error).toMatch(/needs a value/);
    expect(h.parseCliArgs(['--stages=5,10', '--dry-run']).error).toBeNull();
    expect(h.parseCliArgs(['--stages=5,10']).values['--stages']).toBe('5,10');
    expect(h.parseCliArgs(['positional']).error).toMatch(/unknown argument/);
    // Credentials in --base printed into the run log; path/query bases misrouted.
    expect(h.baseUrlError('http://user:secret@127.0.0.1:3000')).toMatch(/credentials/);
    expect(h.baseUrlError('https://example.com/api')).toMatch(/path/);
    expect(h.baseUrlError('https://example.com/?x=1')).toMatch(/query/);
    expect(h.baseUrlError('ftp://example.com')).toMatch(/protocol/);
    expect(h.baseUrlError('https://bur-flow.vercel.app')).toBeNull();
    expect(h.baseUrlError('http://127.0.0.1:3000')).toBeNull();
  });

  it('degraded/shared/shifting conversation, garbage strategy, latency-lie, non-JSON, pool-waiting, mint/origin/tenant can never PASS (team3 0232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    // Clean with realistic per-session conversations still passes.
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess,
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer', mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    // Persistence-degraded conversationId (chat.ts degraded_<session>).
    expect(h.abortReason(variant({ body: { conversationId: 'degraded_sess-0' } }), good, good)).toMatch(/persistence-degraded/);
    expect(h.isGroundedBody({ response: 'x', sessionId: 's', conversationId: 'degraded_s', strategy: 'answer' })).toBe(false);
    // One conversation shared by every session / fresh conversation per turn.
    expect(h.abortReason(variant({ body: { conversationId: 'c-shared' } }), good, good)).toMatch(/conversation-mismatch/);
    const shifting = h.summarizeStage(5, cleanTurns.map((t, i) => ({ ...t, body: { ...t.body, conversationId: `c-${i}` } })));
    expect(h.abortReason(shifting, good, good)).toMatch(/conversation-mismatch/);
    // Missing / array strategy dodged the non-answer check.
    const noStrategy = h.summarizeStage(5, cleanTurns.map((t) => { const b: any = { ...t.body }; delete b.strategy; return { ...t, body: b }; }));
    expect(h.abortReason(noStrategy, good, good)).toMatch(/non-answer-strategy/);
    expect(h.isGroundedBody({ response: 'x', sessionId: 's', conversationId: 'c', strategy: ['emergency_redirect'] })).toBe(false);
    // Falsy error/code keys present still mean an error shape.
    expect(h.abortReason(variant({ body: { error: '', code: 0 } }), good, good)).toMatch(/error\/code 200/);
    // Server latencyMs beyond the client round trip = replayed body.
    expect(h.abortReason(variant({ body: { latencyMs: 60000 } }), good, good)).toMatch(/latency-lie/);
    // Non-JSON 200s (chat + health + detailed) are not the API.
    expect(h.abortReason(variant({ contentType: 'text/html' }), good, good)).toMatch(/non-JSON/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, contentType: 'text/html' })).toMatch(/content-type/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, detailedContentType: 'text/html' })).toMatch(/detailed content-type/);
    // Async pool queue captured but never judged.
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, asyncPool: { total: 10, idle: 0, waiting: 25 } })).toMatch(/asyncPool waiting=25/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, asyncPool: { total: 10, idle: 3, waiting: 0 } })).toBeNull();
    // Mint without tenant binding / with dead expiry / non-JSON.
    expect(h.mintReason({ status: 200, body: { token: 'tok', expiresIn: 0 } })).toMatch(/without a tenantId/);
    expect(h.mintReason({ status: 200, body: { token: 'tok', tenantId: 't1', expiresIn: 0 } })).toMatch(/expiresIn=0/);
    expect(h.mintReason({ status: 200, contentType: 'text/html', body: { token: 'tok', tenantId: 't1', expiresIn: 1800 } })).toMatch(/content-type/);
    // --allow-cold waives cold uptime only, never a degraded warmup.
    expect(h.coldUptimeReason({ ...good, uptime: 18 })).toMatch(/just cold-woke/);
    expect(h.warmupReason({ ...good, database: 'disconnected', bodyStatus: 'degraded' })).toMatch(/database=disconnected/);
    expect(h.coldUptimeReason({ ...good, database: 'disconnected' })).toBeNull();
    // Origin credentials/path printed into the log; tenant newline forged a verdict line.
    expect(h.originUrlError('http://user:secret@127.0.0.1:3000')).toMatch(/credentials/);
    expect(h.originUrlError('http://127.0.0.1:3000/path')).toMatch(/path/);
    expect(h.originUrlError('https://bur-flow.vercel.app')).toBeNull();
    expect(h.tenantError('x\nALL STAGES PASS (fake)')).toMatch(/not a tenant id/);
    expect(h.tenantError('burflow-1e3aad')).toBeNull();
    expect(h.tenantError('')).toBeNull();
  });

  it('stripped/garbage shape, strategy case/space, falsy flags, echo, json-suffix, pool-shape, db-latency, rss-zero, mint garbage can never PASS (team3 0432)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    // Stripped body: no latencyMs/mood/stage/... — latency-lie check never fired.
    const stripped = h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, body: { response: t.body.response, sessionId: t.body.sessionId, conversationId: t.body.conversationId, strategy: 'answer' } })));
    expect(h.abortReason(stripped, good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { mood: 123, trustScore: 'high', quickReplies: {} } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    // Strategy case/space variants dodged the non-answer set/regex.
    expect(h.abortReason(variant({ body: { strategy: 'EMERGENCY_REDIRECT' } }), good, good)).toMatch(/non-answer-strategy/);
    expect(h.abortReason(variant({ body: { strategy: ' emergency_redirect ' } }), good, good)).toMatch(/non-answer-strategy/);
    // Falsy isFallback/humanTakeover keys present still mean non-grounded.
    expect(h.abortReason(variant({ body: { isFallback: 0, humanTakeover: '' } }), good, good)).toMatch(/fallback/);
    // Question echoed verbatim / conversationId fabricated from sessionId.
    expect(h.abortReason(variant({ body: { response: 'how much does it cost per month?' } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    const convEq = h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, body: { ...t.body, conversationId: t.body.sessionId } })));
    expect(h.abortReason(convEq, good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    // application/json-patch is not application/json.
    expect(h.isJsonContentType('application/json; charset=utf-8')).toBe(true);
    expect(h.isJsonContentType('application/json-patch')).toBe(false);
    expect(h.abortReason(variant({ contentType: 'application/json-patch' }), good, good)).toMatch(/non-JSON/);
    // Impossible pool shape, stalled DB ping, rssMb 0.
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, asyncPool: { total: 0, idle: 99, waiting: 0 } })).toMatch(/impossible pool shape/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, detailedDbLatencyMs: 45000 })).toMatch(/database latencyMs=45000/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, rssMb: 0 })).toMatch(/rssMb=0/);
    // Mint garbage token / never-expiring TTL / garbage tenantId.
    expect(h.mintReason({ status: 200, body: { token: 'not a jwt!!', tenantId: 't1', expiresIn: 1800 } })).toMatch(/not JWT-shaped/);
    expect(h.mintReason({ status: 200, body: { token: 'tok-123', tenantId: 't1', expiresIn: 99999999 } })).toMatch(/expiresIn=99999999/);
    expect(h.mintReason({ status: 200, body: { token: 'tok-123', tenantId: 'x y', expiresIn: 1800 } })).toMatch(/not a tenant id/);
    expect(h.mintReason({ status: 200, contentType: 'application/json; charset=utf-8', body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toBeNull();
  });

  it('unknown strategy/mood/stage, score range, success-false, degraded-case, normalized echo, cache-hit, detailed/stale health, mint payload binding can never PASS (team3 0632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    expect(h.abortReason(variant({ body: { strategy: 'banana' } }), good, good)).toMatch(/non-answer-strategy/);
    expect(h.abortReason(variant({ body: { mood: 'banana', stage: 'banana' } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { trustScore: 9999, buyingIntentScore: -5 } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { success: false, status: 'error' } }), good, good)).toMatch(/error\/code 200/);
    const degradedCase = h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, body: { ...t.body, conversationId: `DEGRADED_${t.body.sessionId}` } })));
    expect(h.abortReason(degradedCase, good, good)).toMatch(/persistence-degraded/);
    expect(h.abortReason(variant({ body: { response: 'HOW MUCH DOES IT COST PER MONTH' } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    const strippedExtras = h.summarizeStage(5, cleanTurns.map((t) => {
      const b: any = { ...t.body };
      for (const k of ['buyingIntentScore', 'uiState', 'cta', 'suggestedOptions', 'productCards']) delete b[k];
      return { ...t, body: b };
    }));
    expect(h.abortReason(strippedExtras, good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { quickReplies: [123, null], suggestedOptions: [{}], productCards: ['x'] } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ headers: { 'x-vercel-cache': 'HIT', age: '3600' } }), good, good)).toMatch(/cache-hit/);
    // Health: detailed rss/lag, heap, stale timestamp, numeric commit,
    // fractional pool/health, tiny rss, absurd uptime, lagMax<p95.
    const clean = h.summarizeStage(5, cleanTurns);
    expect(h.abortReason(clean, good, { ...good, detailedRssMb: 9999, detailedLagP95Ms: 99999 })).toMatch(/detailed RSS/);
    expect(h.abortReason(clean, good, { ...good, heapUsedMb: 900, heapTotalMb: 120 })).toMatch(/heapUsedMb/);
    expect(h.abortReason(clean, good, { ...good, sampledAtMs: Date.now(), timestamp: '2020-01-01T00:00:00.000Z' })).toMatch(/stale/);
    expect(h.abortReason(clean, good, { ...good, commit: 1234567, detailedCommit: 1234567 })).toMatch(/not a >=7-char hex/);
    expect(h.abortReason(clean, good, { ...good, asyncPool: { total: 2.5, idle: 1.5, waiting: 0 } })).toMatch(/impossible pool shape/);
    expect(h.abortReason(clean, good, { ...good, rssMb: 1 })).toMatch(/rssMb=1/);
    expect(h.abortReason(clean, good, { ...good, uptime: 999999999, detailedUptime: 999999999 })).toMatch(/absurd/);
    expect(h.abortReason(clean, good, { ...good, uptime: 1000.5, rssMb: 200.5 })).toMatch(/not a finite number/);
    expect(h.abortReason(clean, good, { ...good, eventLoopLagMaxMs: 1 })).toMatch(/lag max/);
    // Mint payload binding: expired / wrong tenant / wrong origin /
    // short token / fractional TTL; supplied-token check shares it.
    const now = Math.floor(Date.now() / 1000);
    expect(h.mintReason({ status: 200, body: { token: widgetToken({ iat: now - 7200, exp: now - 5400 }), tenantId: 't1', expiresIn: 1800 } })).toMatch(/expired/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken({ tenantId: 'other' }), tenantId: 't1', expiresIn: 1800 } })).toMatch(/different tenant/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken({ aud: 'https://evil.example' }), tenantId: 't1', expiresIn: 1800 } }, 'https://bur-flow.vercel.app')).toMatch(/different origin/);
    expect(h.mintReason({ status: 200, body: { token: 'abc.def', tenantId: 't1', expiresIn: 1800 } })).toMatch(/not JWT-shaped/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800.5 } })).toMatch(/expiresIn=1800.5/);
    expect(h.widgetTokenReason('x', { origin: 'https://bur-flow.vercel.app' })).toMatch(/not JWT-shaped/);
    expect(h.widgetTokenReason(widgetToken({ aud: 'https://bur-flow.vercel.app' }), { origin: 'https://bur-flow.vercel.app' })).toBeNull();
  });

  it('citations/uiState/bloat/conversation-charset, health version/startedAt/checks/cache/divergence, mint TTL binding can never PASS (team3 0832)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    expect(h.abortReason(variant({ body: { citations: [123, null] } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    const noCitations = h.summarizeStage(5, cleanTurns.map((t) => { const b: any = { ...t.body }; delete b.citations; return { ...t, body: b }; }));
    expect(h.abortReason(noCitations, good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { uiState: {} } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { response: 'x'.repeat(200_000) } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { quickReplies: Array.from({ length: 5000 }, () => 'Yes'), suggestedOptions: ['', '  '] } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { productCards: [{}], cta: {} } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { conversationId: ' c-sess-0 ' } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    expect(h.abortReason(variant({ body: { latencyMs: 8.5 } }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    const clean = h.summarizeStage(5, cleanTurns);
    expect(h.abortReason(clean, good, { ...good, version: null, detailedVersion: null })).toMatch(/version=/);
    expect(h.abortReason(clean, good, { ...good, version: 123, detailedVersion: 123 })).toMatch(/version=/);
    expect(h.abortReason(clean, good, { ...good, heapUsedMb: 300, heapTotalMb: 300 })).toMatch(/rssMb=200 < heapUsedMb=300/);
    expect(h.abortReason(clean, good, { ...good, detailedRssMb: 449, detailedLagP95Ms: 999, detailedLagMaxMs: 1500 })).toMatch(/diverge/);
    expect(h.abortReason(clean, good, { ...good, detailedStartedAt: null })).toMatch(/startedAt/);
    expect(h.abortReason(clean, good, { ...good, sampledAtMs: Date.now(), detailedStartedAt: '2020-01-01T00:00:00.000Z' })).toMatch(/startedAt/);
    expect(h.abortReason(clean, good, { ...good, detailedChecks: { customerDeliverableSender: null, verificationEnforced: null, encryptionStatus: null } })).toMatch(/checks email/);
    expect(h.abortReason(clean, good, { ...good, cacheHit: true })).toMatch(/cache-served/);
    expect(h.abortReason(clean, good, { ...good, detailedDbLatencyMs: 1.5 })).toMatch(/database latencyMs=1.5/);
    expect(h.abortReason(clean, good, { ...good, detailedDbLatencyMs: null })).toMatch(/database latencyMs=null/);
    const nowIso = new Date().toISOString();
    expect(h.abortReason(clean, good, { ...good, timestamp: nowIso, detailedTimestamp: new Date(Date.now() - 500_000).toISOString() })).toMatch(/diverge >120s/);
    expect(h.continuityReason({ ...good, version: '1.0.0' }, { ...good, version: '1.0.1' })).toMatch(/version changed/);
    expect(h.continuityReason({ ...good, detailedStartedAt: '2026-12-22T00:00:00.000Z' }, { ...good, detailedStartedAt: '2026-12-22T01:00:00.000Z' })).toMatch(/startedAt changed/);
    const now = Math.floor(Date.now() / 1000);
    expect(h.mintReason({ status: 200, body: { token: widgetToken({ exp: now + 86400 }), tenantId: 't1', expiresIn: 1800 } })).toMatch(/not a sane TTL|expiresIn/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800, error: 'partial', success: false } })).toMatch(/error\/code/);
    expect(h.mintReason({ status: 200, headers: { 'x-vercel-cache': 'HIT', age: '3600' }, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toMatch(/cache-served/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toBeNull();
    expect(h.questionError('how much does it cost per month?')).toBeNull();
    expect(h.questionError('x'.repeat(5000))).toMatch(/max 2000/);
  });

  it('ui/citation/cta garbage, chip/composition bloat, control/punctuation answers, encryption/trustProxy/health-error, mint exact-keys/tenant-switch, gate binding can never PASS (team3 1032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80, composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 }, policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null }, quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    for (const body of [
      { uiState: { buttons: [123, null, {}], suggestedActions: ['x', { label: 42 }] } },
      { citations: [{}] },
      { citations: [{ label: 123, url: '' }] },
      { cta: { label: 123, link: 456 } },
      { quickReplies: [{ label: 'x'.repeat(5000) }], suggestedOptions: ['y'.repeat(5000)] },
      { composition: { text: 'x'.repeat(500_000), leakageDetected: false, duplicatesRemoved: 0 } },
      { response: 'Starter is $29/month.\u0000\u0007' },
      { response: '...' },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    const clean = h.summarizeStage(5, cleanTurns);
    const checks = { customerDeliverableSender: false, verificationEnforced: false, encryptionStatus: 'missing', trustProxyTwoHops: true };
    expect(h.abortReason(clean, good, { ...good, detailedChecks: checks })).toBeNull();
    expect(h.abortReason(clean, good, { ...good, detailedChecks: { ...checks, encryptionStatus: 'banana' } })).toMatch(/dataSourceEncryption status/);
    expect(h.abortReason(clean, good, { ...good, detailedChecks: { ...checks, trustProxyTwoHops: 'yes' } })).toMatch(/trustProxyTwoHops/);
    expect(h.abortReason(clean, good, { ...good, detailedChecks: { ...checks, trustProxyTwoHops: null } })).toMatch(/trustProxyTwoHops/);
    expect(h.abortReason(clean, good, { ...good, bodyHasErrorKey: true })).toMatch(/error\/code\/degraded\/success keys/);
    expect(h.abortReason(clean, good, { ...good, detailedDbHasErrorKey: true })).toMatch(/error\/code\/degraded\/success keys/);
    // TRUST_PROXY proven state: false/missing can never support a
    // non-localhost verdict; only proven true can.
    expect(h.trustProxyReason({ detailedChecks: checks })).toBeNull();
    expect(h.trustProxyReason({ detailedChecks: { ...checks, trustProxyTwoHops: false } })).toMatch(/TRUST_PROXY=2 is not proven/);
    expect(h.trustProxyReason({})).toMatch(/TRUST_PROXY=2 is not proven/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800, degraded: true } })).toMatch(/beyond token/);
    expect(h.mintTenantReason('t1', 't1')).toBeNull();
    expect(h.mintTenantReason('t1', 't2')).toMatch(/tenantId changed/);
    // Gate binding: foreign origin / cheap question on a
    // non-localhost base refuse; localhost smoke unbound.
    expect(h.gateBindingReason({ base: 'https://bur-flow.vercel.app', origin: 'https://evil.example', question: h.DEFAULT_QUESTION })).toMatch(/base origin/);
    expect(h.gateBindingReason({ base: 'https://bur-flow.vercel.app', origin: 'https://bur-flow.vercel.app', question: 'hi' })).toMatch(/gate question/);
    expect(h.gateBindingReason({ base: 'https://bur-flow.vercel.app', origin: 'https://bur-flow.vercel.app', question: h.DEFAULT_QUESTION })).toBeNull();
    expect(h.gateBindingReason({ base: 'http://127.0.0.1:3000', origin: 'https://evil.example', question: 'hi' })).toBeNull();
    const now = Math.floor(Date.now() / 1000);
    expect(h.suppliedTokenLifetimeReason(widgetToken({ exp: now + 70 }), 65)).toMatch(/expires in/);
    expect(h.suppliedTokenLifetimeReason(widgetToken(), 65)).toBeNull();
  });

  it('composition/policy/card/uiState/stage/strategy/cache/health/mint/cross-stage garbage can never PASS (team3 1232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    for (const body of [
      { composition: { text: 'Starter is $29/month.', leakageDetected: true, duplicatesRemoved: 0 } },
      { composition: { text: 'A different visitor answer.', leakageDetected: false, duplicatesRemoved: 0 } },
      { composition: { text: 123, leakageDetected: 'yes', duplicatesRemoved: -1 } },
      { composition: {}, policy: {} },
      { policy: { strategy: 'emergency_redirect', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null } },
      { policy: { strategy: 'answer', priority: 99, buyingSignalDetected: 'yes', canQualify: 1, canShowCTA: 'no', detectedTopics: 'pricing', detectedUseCase: 42, detectedIndustry: {} } },
      { productCards: [{ x: 1 }, { title: 123, price: 456, url: 789 }] },
      { uiState: { state: 'banana' } },
      { uiState: { state: 'crisis' } },
      { stage: 'crisis' },
      { stage: 'finished' },
      { citations: [{ label: 'Pricing', url: 'banana' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy now', link: 'javascript:alert(1)' } },
      { quickReplies: [{ label: 'Pricing', id: 123, action: 456, payload: {}, variant: 789 }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Non-answering strategies + crisis key + stale cache.
    for (const strategy of ['greeting', 'repair_confusion', 'close_conversation']) {
      const turns = cleanTurns.map((t) => ({ ...t, body: { ...t.body, strategy,
        policy: { ...t.body.policy, strategy } } }));
      expect(h.abortReason(h.summarizeStage(5, turns), good, good)).toMatch(/non-answer-strategy/);
    }
    expect(h.abortReason(variant({ body: { crisis: { detected: true, ownerHandoff: true } } }), good, good)).toMatch(/error\/code 200/);
    expect(h.abortReason(variant({ headers: { 'x-vercel-cache': 'STALE' } }), good, good)).toMatch(/cache-hit/);
    expect(h.isCacheServedHeaders({ 'x-vercel-cache': 'MISS' })).toBe(false);
    expect(h.isCacheServedHeaders({ 'cf-cache-status': 'STALE' })).toBe(true);
    // Cross-stage conversation reuse.
    const stage5 = h.summarizeStage(5, cleanTurns);
    const reused = h.summarizeStage(5, cleanTurns, new Set(stage5.conversationIds));
    expect(h.abortReason(reused, good, good)).toMatch(/cross-stage-conversation-reuse/);
    // Health/mint stale + degraded/success/sub-block/ops garbage.
    const checks = { customerDeliverableSender: false, verificationEnforced: false, encryptionStatus: 'missing', trustProxyTwoHops: true, validateEnvStrict: false, emailProviderConfigured: false };
    expect(h.abortReason(stage5, good, { ...good, detailedChecks: checks })).toBeNull();
    expect(h.abortReason(stage5, good, { ...good, detailedChecks: { ...checks, validateEnvStrict: 'yes' } })).toMatch(/validateEnvStrict/);
    expect(h.abortReason(stage5, good, { ...good, detailedChecks: { ...checks, emailProviderConfigured: 1 } })).toMatch(/emailProviderConfigured/);
    expect(h.abortReason(stage5, good, { ...good, detailedChecksHasErrorKey: true })).toMatch(/error\/code\/degraded\/success/);
    expect(h.abortReason(stage5, good, { ...good, cacheHit: true })).toMatch(/cache-served/);
    expect(h.mintReason({ status: 200, headers: { 'x-vercel-cache': 'STALE' }, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toMatch(/cache-served/);
    expect(h.mintReason({ status: 200, body: { token: widgetToken({ admin: true }), tenantId: 't1', expiresIn: 1800 } })).toMatch(/beyond tenantId/);
    // Final after-stage sample re-proves trustProxy/commit.
    expect(h.stageVerdictReason(stage5, good, { ...good, detailedChecks: checks }, { requireTrustProxy: true, expectCommit: 'abc1234' })).toBeNull();
    expect(h.stageVerdictReason(stage5, good, { ...good, detailedChecks: { ...checks, trustProxyTwoHops: false } }, { requireTrustProxy: true })).toMatch(/TRUST_PROXY=2 is not proven/);
    expect(h.stageVerdictReason(stage5, good, { ...good, commit: 'def5678', detailedCommit: 'def5678' }, { expectCommit: 'abc1234' })).toMatch(/deploy|expected/);
  });

  it('exact keys/booking-db invariants/template-leak/cache-headers/missing-content-type can never PASS (team3 1432)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    for (const body of [
      { admin: true, tenantId: 'other-tenant' },
      { uiState: { state: 'idle', buttons: [123], suggestedActions: 'x', admin: true } },
      { uiState: { state: 'crisis', buttons: [], suggestedActions: [] } },
      { productCards: [{ title: 'Vest', price: 'banana', url: 'javascript:alert(1)', admin: true }] },
      { cta: { primaryCTA: 'buy', label: '', link: '', admin: true } },
      { citations: [{ label: 'Pricing', url: 'https://x.example', admin: true }] },
      { quickReplies: [{ label: 'Pricing\u0007', admin: true }] },
      { composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 999999 } },
      { response: 'Starter is {{price}}/month (undefined, NaN) [object Object].',
        composition: { text: 'Starter is {{price}}/month (undefined, NaN) [object Object].', leakageDetected: false, duplicatesRemoved: 0 } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    expect(h.abortReason(variant({ headers: { 'x-cache': 'Hit from cloudfront', age: 'abc' } }), good, good)).toMatch(/cache-hit/);
    expect(h.abortReason(variant({ contentType: null }), good, good)).toMatch(/non-JSON/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, bodyShapeBad: true })).toMatch(/beyond the real health payload/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, detailedShapeBad: true })).toMatch(/beyond the real health payload/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, contentType: null })).toMatch(/content-type/);
    expect(h.mintReason({ status: 200, contentType: null, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toMatch(/content-type/);
    // Clean booking/db shapes (chat.ts) stay grounded; garbage invariants do not.
    const bookingBody = { response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'requested', awaiting: null,
        name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30', service: 'Product demo', partySize: null, timezone: null, qualification: null } };
    expect(h.isGroundedBody(bookingBody, 's1')).toBe(true);
    expect(h.isGroundedBody({ ...bookingBody, booking: { admin: true } }, 's1')).toBe(false);
    expect(h.isGroundedBody({ ...bookingBody, trustScore: 99 }, 's1')).toBe(false);
    const dbBody = { response: 'In stock.', sessionId: 's1', conversationId: 'c1', strategy: 'db_record',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'idle' }, cta: null, suggestedOptions: [], productCards: [] };
    expect(h.isGroundedBody(dbBody, 's1')).toBe(true);
    expect(h.isGroundedBody({ ...dbBody, cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://x.example' } }, 's1')).toBe(false);
  });

  it('combined/TCP cache-hit, duplicate JSON keys, refusal/bidi/dangerous-link/dup-chip answers can never PASS (team3 1632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const body of [
      answer("I don't know. I can't help with pricing questions."),
      answer('Starter is $29/month.\u202e moc.elpmaxe\u200b'),
      answer('Starter is $29/month. [Click](javascript:alert(1)) [mirror](//evil.example/x)'),
      answer('Starter is $29/month. <script>alert(1)</script>'),
      { suggestedOptions: ['Pricing', 'Pricing'] },
      { quickReplies: [{ label: 'Pricing' }, { label: 'Pricing' }] },
      { citations: [{ label: 'A', url: 'https://x.example/p' }, { label: 'B', url: 'https://x.example/p' }] },
      { productCards: [{ title: 'Vest', price: '$59' }, { title: 'Vest', price: '$59' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: 'Go' }], suggestedActions: [] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Refusal beside a real amount stays grounded.
    expect(h.abortReason(variant({ body: answer("I don't know your usage, but Starter is $29/month.") }), good, good)).toBeNull();
    expect(h.abortReason(variant({ duplicateKeys: true }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    for (const headers of [
      { 'x-vercel-cache': 'HIT, MISS' },
      { 'cf-cache-status': 'HIT, DYNAMIC' },
      { 'x-cache': 'TCP_HIT from a23-1.deploy.akamaitechnologies.com' },
      { warning: '110 - "Response is stale"' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-cache': 'TCP_MISS from x', 'x-vercel-cache': 'MISS' })).toBe(false);
    // Duplicate top-level keys: raw-text scanner, nested/string-safe.
    expect(h.hasDuplicateTopLevelKeys('{"status":"degraded","status":"ok"}')).toBe(true);
    expect(h.hasDuplicateTopLevelKeys('{"a":{"status":1,"status":2},"b":"\"status\":\"x\""}')).toBe(true); // nested dup, string-safe (1832)
    expect(h.hasDuplicateTopLevelKeys('{"a":1,"b":[1,{"a":2}],"c":null}')).toBe(false);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, bodyDuplicateKeys: true })).toMatch(/duplicate JSON keys/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, asyncPool: { total: 999999, idle: 0, waiting: 0, admin: true } })).toMatch(/asyncPool/);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, asyncPool: { total: 10, idle: 10, waiting: 0 } })).toBeNull();
    expect(h.mintReason({ status: 200, contentType: 'application/json', duplicateKeys: true, body: { token: widgetToken(), tenantId: 't1', expiresIn: 1800 } })).toMatch(/duplicate JSON keys/);
    expect(h.questionError('how much?\u202e evil')).toMatch(/bidi/);
    expect(h.questionError('how much does it cost per month?')).toBeNull();
  });

  it('nested duplicate keys, RefreshHit/semicolon cache, deflection, angle/ref links, normalized dup chips, inverted card sale can never PASS (team3 1832)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const body of [
      answer("I'm not sure about pricing. Please contact our sales team for pricing details."),
      answer('Sorry, pricing information is not available right now.'),
      answer('Starter is $29/month. [Click](<javascript:alert(1)>) or [mirror][m]\n[m]: //evil.example/x'),
      answer('Starter is $29/month. <svg onload=alert(1)></svg> <a href=javascript:alert(2)>x</a>'),
      answer('Starter is $29/month.\u00ad\u034f'),
      { suggestedOptions: ['Pricing', ' pricing '] },
      { quickReplies: [{ id: 'a', label: 'Pricing' }, { id: 'a', label: 'Plans' }] },
      { citations: [{ label: 'A', url: 'https://x.example/p' }, { label: 'B', url: 'https://x.example/p/' }] },
      { productCards: [{ title: 'Vest', price: '$59' }, { title: ' vest ', price: '$59' }] },
      { productCards: [{ title: 'Vest', price: '$59.95', compareAtPrice: '$29.95', variants: ['S', 'S'] }] },
      { uiState: { buttons: [{ id: 'go', label: 'Go' }, { id: 'go', label: 'Start' }], suggestedActions: [] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Deflection beside a real amount and a real sale card stay grounded.
    expect(h.abortReason(variant({ body: answer("I'm not sure of your usage, but Starter is $29/month.") }), good, good)).toBeNull();
    expect(h.abortReason(variant({ body: { productCards: [{ title: 'Vest', price: '$59.95', compareAtPrice: '$79.95', variants: ['S', 'M'] }] } }), good, good)).toBeNull();
    for (const headers of [
      { 'x-cache': 'RefreshHit from cloudfront' },
      { 'x-vercel-cache': 'HIT; MISS', warning: '299 - "misc", 110 - "x"' },
      { 'x-cache-hits': '3' },
      { 'x-nextjs-cache': 'HIT' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-cache': 'Miss from cloudfront', 'x-cache-hits': '0', 'x-vercel-cache': 'MISS' })).toBe(false);
    // Duplicate keys at any depth, string-safe.
    expect(h.hasDuplicateKeys('{"composition":{"leakageDetected":true,"leakageDetected":false}}')).toBe(true);
    expect(h.hasDuplicateKeys('{"a":[{"x":1},{"x":2}],"b":"\\"x\\":1"}')).toBe(false);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, detailedDuplicateKeys: true })).toMatch(/duplicate JSON keys/);
    // Mint token payload with duplicate keys is not this API's mint.
    const now = Math.floor(Date.now() / 1000);
    const dupToken = `${Buffer.from(`{"tenantId":"other","type":"admin","tenantId":"t1","type":"widget","aud":"http://x","iat":${now},"exp":${now + 1800}}`).toString('base64url')}.${'a'.repeat(64)}`;
    expect(h.mintReason({ status: 200, contentType: 'application/json', body: { token: dupToken, tenantId: 't1', expiresIn: 1800 } }, 'http://x')).toMatch(/duplicate JSON keys/);
    expect(h.questionError('how much?\u00ad evil')).toMatch(/bidi/);
  });

  it('generic cache/refresh headers, try-again/refusal variants, entity href, credentialed/private links, unicode dup chips, ZWJ spoof, empty variants, negative price, zero commit, utf-7 charset can never PASS (team3 2032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const body of [
      answer('Pricing details are unavailable. I cannot share pricing details; please check our website for pricing.'),
      answer('Starter is {price}/month (%s, [object Promise], Infinity).'),
      answer('Starter is $29/month. <a href="&#106;avascript:alert(1)">x</a>'),
      { citations: [{ label: 'Pricing', url: 'https://user:pass@evil.example/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'http://169.254.169.254/latest/' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'http://localhost:3000/admin' }] },
      { suggestedOptions: ['Pricing', 'Ｐｒｉｃｉｎｇ'] },
      { quickReplies: [{ label: 'Café' }, { label: 'Cafe\u0301' }] },
      { quickReplies: [{ label: 'Pric\u200ding' }] },
      { productCards: [{ title: 'Vest', price: '$59', variants: [''] }] },
      { productCards: [{ title: 'Vest', price: '-$59.95', compareAtPrice: '$99.95' }] },
      { uiState: { buttons: [{ id: '', label: 'Go', action: '' }], suggestedActions: [] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    expect(h.abortReason(variant({ body: answer('Service unavailable right now. Please try again.') }), good, good)).toMatch(/unavailable-text/);
    // Refusal wording beside a real amount, and a normal external
    // citation, stay grounded.
    expect(h.abortReason(variant({ body: answer('Pricing details are unavailable for custom usage, but Starter is $29/month.') }), good, good)).toBeNull();
    expect(h.abortReason(variant({ body: { citations: [{ label: 'Pricing', url: 'https://bur-flow.vercel.app/pricing' }] } }), good, good)).toBeNull();
    for (const headers of [
      { 'x-litespeed-cache': 'hit' },
      { 'x-cache-lookup': 'HIT from proxy' },
      { 'x-cache': 'HitFromCloudfront' },
      { 'x-varnish': '12345 67890' },
      { refresh: '0; url=https://evil.example/' },
      { location: 'https://evil.example/' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-litespeed-cache': 'miss', 'x-varnish': '12345', 'cache-control': 'no-store' })).toBe(false);
    expect(h.isJsonContentType('application/json; charset=utf-7')).toBe(false);
    expect(h.isJsonContentType('application/json; charset="utf-8"')).toBe(true);
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, { ...good, commit: '0000000', detailedCommit: '0000000' })).toMatch(/hex SHA/);
    expect(h.expectCommitReason({ commit: '0000000' }, '0000000')).toMatch(/hex SHA/);
    expect(h.questionError('how much\u200d does it cost?')).toMatch(/bidi/);
  });

  it('served-from-cache/retry-after/updating, down/technical-difficulties, undisclosed-pricing refusal, {0}/%(price)s template, entity-mid href/meta-refresh/base, .localhost links, homoglyph dup chips, dup citation labels/card urls, label-text conflict, unicode-minus price, booking garbage, hex CLI numbers can never PASS (team3 2232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const body of [
      answer('Pricing is not disclosed. Prices are available on request — ask our team for a quote.'),
      answer('Starter is {0}/month (%(price)s, %1$s, __PRICE__).'),
      answer('Starter is $29/month. <a href="java&#115;cript:alert(1)">x</a> <meta http-equiv="refresh" content="0;url=https://evil.example/"> <base href="https://evil.example/">'),
      { citations: [{ label: 'Pricing', url: 'https://metadata.localhost/latest/' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://evil.localhost/admin' } },
      { suggestedOptions: ['Pricing', 'Pr\u0456cing'] },
      { quickReplies: [{ label: 'Stra\u00dfe' }, { label: 'Strasse' }] },
      { citations: [{ label: 'Pricing', url: 'https://x.example/a' }, { label: ' pricing ', url: 'https://x.example/b' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://x.example/p' }, { title: 'Mat', price: '$49', url: 'https://x.example/p/' }] },
      { quickReplies: [{ label: 'Pricing', text: 'Buy now' }] },
      { productCards: [{ title: 'Vest', price: '\u2212$59.95', compareAtPrice: '($99.95)', availability: '', variantPrices: [{ variant: 'S', price: '' }] }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    expect(h.abortReason(variant({ body: answer('Our service is down right now. We are experiencing technical difficulties.') }), good, good)).toMatch(/unavailable-text/);
    // Amount beside refusal wording, and a legit external link,
    // stay grounded.
    expect(h.abortReason(variant({ body: answer('Pricing is not disclosed for custom usage, but Starter is $29/month.') }), good, good)).toBeNull();
    expect(h.abortReason(variant({ body: { citations: [{ label: 'Pricing', url: 'https://bur-flow.vercel.app/pricing' }] } }), good, good)).toBeNull();
    for (const headers of [
      { 'x-served-from-cache': '1' },
      { 'x-is-cached': 'true' },
      { 'x-proxy-cache': 'UPDATING' },
      { 'retry-after': '60' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-served-from-cache': '0', 'x-cacheable': 'yes', 'cache-control': 'no-store' })).toBe(false);
    expect(h.parseStages('0x5,10')).toBeNull();
    expect(h.parseStages('5,10')).toEqual([5, 10]);
    expect(h.parseSettleSeconds('0x41')).toBeNull();
    expect(h.parseSettleSeconds('65')).toBe(65);
    expect(h.tenantError('tenant-')).toMatch(/not a tenant/);
    expect(h.tenantError('a..b')).toMatch(/not a tenant/);
    expect(h.tenantError('burflow-1e3aad')).toBeNull();
    expect(h.questionError('???')).toMatch(/no letter or digit/);
    expect(h.questionError('how much does it cost per month?')).toBeNull();
  });

  it('x-age/served-from/cached headers, maintenance/high-demand unavailable, confidential-pricing refusal, unclosed template, link/style/named-entity markup, internal/trailing-dot/CGNAT links, punctuation dup chips, absurd card price, booking kind/label/date/time/tz/qualification garbage, empty stage entries and port-0 base can never PASS; real qualification object stays grounded (team3 0032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })));
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const body of [
      answer('Pricing is confidential. Contact us for pricing or email us for a quote; prices are available upon request.'),
      answer('Starter is {{price/month (${price, TBD, PRICE_HERE).'),
      answer('Starter is $29/month. <link rel="stylesheet" href="https://evil.example/x.css"> <style>@import url(https://evil.example/x.css);</style> <a href="java&Tab;script:alert(1)">x</a>'),
      { citations: [{ label: 'Pricing', url: 'https://metadata.google.internal/latest/' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://localhost./admin' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://100.64.0.1/admin' }] },
      { suggestedOptions: ['Pricing', 'Pricing!'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans?' }] },
      { productCards: [{ title: 'Vest', price: '$999999999.999' }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    expect(h.abortReason(variant({ body: answer('We are under maintenance and experiencing high demand. Too many requests right now; we will be back soon.') }), good, good)).toMatch(/unavailable-text/);
    for (const headers of [
      { 'x-age': '3600' }, { 'x-served-from': 'cache' },
      { 'x-cached': 'true' }, { 'x-cache-result': 'cached' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-age': '0', 'x-cached': 'false', 'x-cacheable': 'yes' })).toBe(false);
    const booking = (patch: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'viewing', label: 'Schedule a viewing', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'viewing', label: 'Viewing request', ctaLabel: 'Schedule a viewing', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30', service: '3-bed house',
        partySize: null, timezone: 'Asia/Karachi', qualification: { buyOrRent: 'buy', budget: '450000', bedrooms: 3 }, ...patch } });
    expect(h.isGroundedBody(booking({}), 's1')).toBe(true);
    for (const patch of [
      { kind: 'banana' }, { label: 'Demo' }, { ctaLabel: 'Book banana' },
      { awaiting: 'banana' }, { date: 'banana' }, { date: '2027-02-30' },
      { time: '99:99' }, { timezone: 'Mars/Olympus' }, { qualification: 'banana' },
      { qualification: { admin: true } },
    ]) {
      expect(h.isGroundedBody(booking(patch), 's1')).toBe(false);
    }
    expect(h.parseStages('5,,10')).toBeNull();
    expect(h.parseStages('5,10,')).toBeNull();
    expect(h.parseStages('5,10')).toEqual([5, 10]);
    expect(h.baseUrlError('http://127.0.0.1:0')).toMatch(/port 0/);
    expect(h.originUrlError('http://127.0.0.1:0')).toMatch(/port 0/);
    expect(h.baseUrlError('http://127.0.0.1:3000')).toBeNull();
  });

  it('stale-Date/served-by cache, CORS-unreadable, outage unavailable, website/depends refusal, EJS/null template, style/file/applet markup, single-label/port-0/reserved-TLD links, leading-punct dup chips, range-absurd card price, booking status incoherence can never PASS; coherent collecting/requested bookings stay grounded (team3 0232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { date: new Date(Date.now() - 3600_000).toUTCString() },
      { 'x-served-by': 'cache-iad-123' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ date: new Date().toUTCString(), 'x-served-by': 'origin-1' })).toBe(false);
    expect(h.abortReason(variant({ acao: 'https://evil.example' }), good, good)).toMatch(/cors-unreadable/);
    expect(h.abortReason(variant({ acao: null }), good, good)).toMatch(/cors-unreadable/);
    expect(h.abortReason(variant({ body: answer("We're experiencing an outage and having trouble right now. Your request couldn't be processed — please retry in a bit.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("It depends on your needs — pricing is customized. You'll find our pricing on our website, or contact sales for details."),
      answer('Starter is <%= price %>/month (null, [[price]], <price>).'),
      answer('Starter is $29/month. <div style="background:url(javascript:alert(1))">x</div> [file](file:///etc/passwd) <applet code="x"></applet>'),
      { citations: [{ label: 'Pricing', url: 'https://intranet/admin' }] },
      { citations: [{ label: 'Pricing', url: 'https://pricing.example/x' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://pricing.example.com:0/x' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://abc123.onion/admin' }] },
      { suggestedOptions: ['Pricing', '"Pricing"'] },
      { quickReplies: [{ label: '(Plans)' }, { label: 'Plans' }] },
      { productCards: [{ title: 'Vest', price: '$29 to $999999999.999', compareAtPrice: '$59 to $1000000000.00' }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    const booking = (patch: any, bodyPatch: any = {}) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: [], productCards: [], ...bodyPatch,
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30', service: 'Product demo',
        partySize: null, timezone: 'Asia/Karachi', qualification: null, ...patch } });
    expect(h.isGroundedBody(booking({}), 's1')).toBe(true);
    expect(h.isGroundedBody(booking(
      { status: 'collecting', awaiting: 'date', date: null, time: null, service: null },
      { buyingIntentScore: 75, quickReplies: ['Tomorrow'], suggestedOptions: ['Tomorrow'], uiState: { state: 'booking', awaiting: 'date' } },
    ), 's1')).toBe(true);
    // Requested while still awaiting/missing fields, collecting
    // awaiting nothing, cancelled still awaiting: incoherent.
    expect(h.isGroundedBody(booking({ awaiting: 'name', name: null, contact: null, date: null, time: null, service: null },
      { buyingIntentScore: 75, quickReplies: ['Tomorrow'], suggestedOptions: ['Tomorrow'], uiState: { state: 'booking', awaiting: 'name' } }), 's1')).toBe(false);
    expect(h.isGroundedBody(booking({ status: 'collecting' }, { buyingIntentScore: 75 }), 's1')).toBe(false);
    expect(h.isGroundedBody(booking({ status: 'cancelled', ctaLabel: null, awaiting: 'date' },
      { buyingIntentScore: 75, cta: null, uiState: { state: 'booking', awaiting: 'date' } }), 's1')).toBe(false);
  });

  it('snag unavailable, gated-signup refusal, $PRICE template, ping/form-control markup, reserved example/arpa links, markdown/bullet dup chips, inverted card range, qualification-on-demo booking, cache-hit boolean/server-timing headers, stale-iat mint can never PASS; coherent viewing-qualification booking stays grounded (team3 0432)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-cache-hit': 'true' },
      { 'x-cdn-cache-hit': '1' },
      { 'server-timing': 'cdn-cache; desc=HIT' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-cache-hit': 'false', 'server-timing': 'cdn-cache; desc=MISS' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Oops \u2014 we hit a snag and something's broken on our end. We're unable to respond right now; response generation failed.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("Pricing isn't public \u2014 sign up to see pricing, or book a demo to see our prices. We keep pricing private until then."),
      answer('Starter is $PRICE/month (%PRICE%, [PRICE], @@PRICE@@).'),
      answer('Starter is $29/month. <a href="https://bur-flow.vercel.app" ping="https://tracker.example.com/collect">x</a> <button formaction="https://evil.example.com/submit">Go</button> <input type="text"> <select name="plan"></select>'),
      { citations: [{ label: 'Pricing', url: 'https://pricing.example.com/x' }] },
      { citations: [{ label: 'Meta', url: 'https://host.home.arpa/admin' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://example.net/pricing' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://sub.example.org/p' }] },
      { suggestedOptions: ['Pricing', '**Pricing**'] },
      { quickReplies: [{ label: '`Plans`' }, { label: 'Plans' }] },
      { productCards: [{ title: 'Vest', price: '$99 to $29', compareAtPrice: '$199 to $149' }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    const booking = (patch: any, bodyPatch: any = {}) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 75, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: ['Skip'], uiState: { state: 'booking', awaiting: 'qualification' },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: ['Skip'], productCards: [], ...bodyPatch,
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'collecting',
        awaiting: 'qualification', name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30', service: null,
        partySize: null, timezone: null, qualification: null, ...patch } });
    // Qualification is a viewing/counselling step only.
    expect(h.isGroundedBody(booking({}), 's1')).toBe(false);
    expect(h.isGroundedBody(booking(
      { kind: 'viewing', label: 'Viewing request', ctaLabel: 'Schedule a viewing', service: '3-bed house' },
      { cta: { primaryCTA: 'viewing', label: 'Schedule a viewing', link: '' } },
    ), 's1')).toBe(true);
    // Replayed mint: iat 1700s ago, exp in 100s, expiresIn 1800.
    const now = Math.floor(Date.now() / 1000);
    const stalePayload = Buffer.from(JSON.stringify({ tenantId: 't1', type: 'widget', aud: origin, iat: now - 1700, exp: now + 100 })).toString('base64url');
    const staleMint = { status: 200, contentType: 'application/json; charset=utf-8', acao: origin, headers: {},
      body: { token: `${stalePayload}.${'a'.repeat(64)}`, tenantId: 't1', expiresIn: 1800 } };
    expect(h.mintReason(staleMint, origin)).toMatch(/replayed\/stale mint/);
    const freshPayload = Buffer.from(JSON.stringify({ tenantId: 't1', type: 'widget', aud: origin, iat: now, exp: now + 1800 })).toString('base64url');
    expect(h.mintReason({ ...staleMint, body: { ...staleMint.body, token: `${freshPayload}.${'a'.repeat(64)}` } }, origin)).toBeNull();
  });

  it('glitch unavailable, qualified-leads refusal, #PRICE# template, dialog/details markup, invalid host labels, emoji/numbered dup chips, cross-currency card, banana-contact/past-date booking, cache-age/cached-at/edge server-timing headers, non-canonical mint can never PASS (team3 0632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-cache-age': '3600' },
      { 'x-cached-at': 'Wed, 23 Dec 2026 00:00:00 GMT' },
      { 'server-timing': 'edge-cache; desc=HIT' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-cache-age': '0', 'server-timing': 'edge-cache; desc=MISS' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Sorry \u2014 we ran into a glitch and our chat is taking a break. Something's not right on our side; our wires got crossed.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer('Prices are only shared with qualified leads. We share pricing during a discovery call.'),
      answer('Starter is #PRICE#/month (~PRICE~, PRICE_PLACEHOLDER, **PRICE**).'),
      answer('Starter is $29/month. <dialog open>Pay</dialog> <details><summary>More</summary>x</details> <label for="card">Card</label>'),
      { citations: [{ label: 'Pricing', url: 'https://foo_bar.com/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://foo-.com/x' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://foo.x/p' }] },
      { suggestedOptions: ['Pricing', '\u{1F4B0} Pricing'] },
      { quickReplies: [{ label: '1. Plans' }, { label: 'Plans' }] },
      { productCards: [{ title: 'Vest', price: '$59.95', compareAtPrice: '\u20ac99.95' }] },
      { productCards: [{ title: 'Vest', price: '$59.95', compareAtPrice: '$99.95', variantPrices: [{ variant: 'S', price: '$129.95' }] }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    const booking = (patch: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30', service: 'Demo',
        partySize: null, timezone: null, qualification: null, ...patch } });
    expect(h.isGroundedBody(booking({}), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ contact: 'banana' }), 's1')).toBe(false);
    expect(h.isGroundedBody(booking({ contact: '+92 300 1234567' }), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ date: '2020-01-15' }), 's1')).toBe(false);
    // Non-canonical base64url payload segment (pad bits flipped).
    const now = Math.floor(Date.now() / 1000);
    let payloadObj: any = { tenantId: 't1', type: 'widget', aud: origin, iat: now, exp: now + 1800 };
    while (JSON.stringify(payloadObj).length % 3 === 0) payloadObj.tenantId += 'x';
    let seg = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const mask = seg.length % 4 === 2 ? 0x30 : 0x3c;
    const last = alpha.indexOf(seg[seg.length - 1]);
    seg = seg.slice(0, -1) + alpha[(last & mask) | ((last + 1) & ~mask & 63)];
    const mint = { status: 200, contentType: 'application/json; charset=utf-8', acao: origin, headers: {},
      body: { token: `${seg}.${'a'.repeat(64)}`, tenantId: payloadObj.tenantId, expiresIn: 1800 } };
    expect(h.mintReason(mint, origin)).toMatch(/canonical base64url/);
    const canonical = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    expect(h.mintReason({ ...mint, body: { ...mint.body, token: `${canonical}.${'a'.repeat(64)}` } }, origin)).toBeNull();
  });

  it('not-working unavailable, consultation refusal, :price template, media/area markup, overlong host, trailing-emoji dup chips, unlisted-variant/compare-only card, awaiting-filled booking, served-by-cache/last-modified headers, non-canonical mint JSON can never PASS (team3 0832)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-served-by-cache': 'true' },
      { 'x-cache-served': 'true' },
      { 'last-modified': new Date(Date.now() - 3600_000).toUTCString() },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-served-by-cache': 'false', 'last-modified': new Date().toUTCString() })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Hold on \u2014 something's not working right now and our servers are having a moment. Our team has been notified; please check back in a little while.") }), good, good)).toMatch(/unavailable-text/);
    const longHost = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.') + '.com';
    for (const body of [
      answer('Costs are scoped per project. Get in touch and a specialist will walk you through pricing after a consultation, then prepare a proposal.'),
      answer('Starter is :price/month (_PRICE_, USD_PRICE, {price:usd}).'),
      answer('Starter is $29/month. <audio src="https://evil.example.com/a.mp3" autoplay></audio> <video autoplay><source src="https://evil.example.com/v.mp4"></video> <map><area href="https://evil.example.com/x"></map>'),
      { citations: [{ label: 'Pricing', url: `https://${longHost}/pricing` }] },
      { suggestedOptions: ['Pricing', 'Pricing \u{1F4B0}'] },
      { quickReplies: [{ label: '(1) Plans' }, { label: 'Plans' }] },
      { productCards: [{ title: 'Vest', price: '$59.95', variants: ['S', 'M'], variantPrices: [{ variant: 'XL', price: '$59.95' }] }] },
      { productCards: [{ title: 'Mat', price: '', compareAtPrice: '$99.95' }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    const booking = (patch: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 75, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: ['Tomorrow'], uiState: { state: 'booking', awaiting: 'date' },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: ['Tomorrow'], productCards: [],
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'collecting',
        awaiting: 'date', name: 'A', contact: 'a@b.example', date: null, time: null, service: null,
        partySize: null, timezone: null, qualification: null, ...patch } });
    expect(h.isGroundedBody(booking({}), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ date: '2027-01-15' }), 's1')).toBe(false);
    // Non-canonical mint JSON (reordered keys, spaced).
    const now = Math.floor(Date.now() / 1000);
    const raw = `{ "exp": ${now + 1800}, "iat": ${now}, "aud": ${JSON.stringify(origin)}, "type": "widget", "tenantId": "t1" }`;
    const mint = { status: 200, contentType: 'application/json; charset=utf-8', acao: origin, headers: {},
      body: { token: `${Buffer.from(raw).toString('base64url')}.${'a'.repeat(64)}`, tenantId: 't1', expiresIn: 1800 } };
    expect(h.mintReason(mint, origin)).toMatch(/canonical mint serialization/);
    const canonical = Buffer.from(JSON.stringify({ tenantId: 't1', type: 'widget', aud: origin, iat: now, exp: now + 1800 })).toString('base64url');
    expect(h.mintReason({ ...mint, body: { ...mint.body, token: `${canonical}.${'a'.repeat(64)}` } }, origin)).toBeNull();
  });

  it('hiccup unavailable, advisor refusal, angle/pipe template, img/picture/canvas/svg markup, special-purpose IPv4 links, trailing-number/check dup chips, variant-outside-range card, awaiting-skips-missing booking, cached-response/edge-hit headers, banana button action/variant can never PASS (team3 1032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-cached-response': 'true' },
      { 'x-served-from-edge-cache': 'true' },
      { 'x-edge-hit': 'true' },
      { 'server-timing': 'edge;desc=HIT' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-cached-response': 'false', 'x-edge-hit': 'false', 'server-timing': 'edge;desc=MISS' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Hang tight \u2014 we're having a hiccup on our side. Bear with us and give it another go in a few minutes.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("Rates vary by scope, so you'll need to speak with an advisor for a tailored quote. We can't give a ballpark here."),
      answer('Starter is << PRICE >>/month (|PRICE|, __price__, price_placeholder, { price }).'),
      answer('Starter is $29/month. <img src="https://tracker.example.com/p.gif" width="1" height="1"> <picture></picture> <canvas></canvas> <svg><circle r="1"/></svg>'),
      { citations: [{ label: 'Pricing', url: 'https://192.31.196.1/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://192.88.99.1/x' } },
      { suggestedOptions: ['Pricing', 'Pricing (1)'] },
      { quickReplies: [{ label: 'Plans \u2713' }, { label: 'Plans' }] },
      { uiState: { buttons: [{ label: '[1] Go' }, { label: 'Go' }], suggestedActions: [] } },
      { productCards: [{ title: 'Vest', price: '$29 to $49', variants: ['S', 'M'], variantPrices: [{ variant: 'S', price: '$29' }, { variant: 'M', price: '$79' }] }] },
      { quickReplies: [{ label: 'Pricing', action: 'banana', variant: 'primary' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'send_text', variant: 'banana' }], suggestedActions: [] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Real button action/variant enums stay grounded.
    expect(h.abortReason(variant({ body: {
      quickReplies: [{ label: 'Pricing', action: 'send_text', variant: 'primary' }],
      uiState: { buttons: [{ label: 'Go', action: 'navigate', variant: 'outline' }], suggestedActions: [{ label: 'Start', action: 'open_modal', variant: 'secondary' }] },
    } }), good, good)).toBeNull();
    const booking = (patch: any, awaiting: string) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 75, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: ['Tomorrow'], uiState: { state: 'booking', awaiting },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: ['Tomorrow'], productCards: [],
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'collecting',
        awaiting, name: 'A', contact: 'a@b.example', date: null, time: null, service: null,
        partySize: null, timezone: null, qualification: null, ...patch } });
    expect(h.isGroundedBody(booking({}, 'date'), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ name: null, contact: null }, 'time'), 's1')).toBe(false);
  });

  it('swamped unavailable, scoping refusal, guillemet template, math/structural markup, multicast links, hash/colon dup chips, range-endpoint card, non-table partySize, served-via-cache headers, navigate dangerous payload, normalized dup urls can never PASS (team3 2026-12-23 1232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-served-via-cache': 'true' },
      { 'x-from-edge-cache': 'true' },
      { 'server-timing': "cdn;desc='HIT'" },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-served-via-cache': 'false', 'x-from-edge-cache': 'false', 'server-timing': "cdn;desc='MISS'" })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Oops \u2014 your message didn't go through. We're a bit swamped and reconnecting; please resend it in a bit.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("Fees are determined after a scoping call. We'll send a formal quotation once we understand your requirements."),
      answer('Starter is \u00abPRICE\u00bb/month (\u2039price\u203a, \u00a4PRICE\u00a4, %%price%%, &lt;price&gt;).'),
      answer('Starter is $29/month. <math><mtext>x</mtext></math> <article><header><nav>Menu</nav></header><section><figure><figcaption>Ad</figcaption></figure></section><aside>Promo</aside><footer>Foot</footer></article> <address>Somewhere</address>'),
      { citations: [{ label: 'Pricing', url: 'https://224.0.0.1/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://239.255.255.250/x' } },
      { suggestedOptions: ['Pricing', '#Pricing'] },
      { quickReplies: [{ label: 'Plans:' }, { label: 'Plans' }] },
      { uiState: { buttons: [{ label: 'Go -' }, { label: 'Go' }], suggestedActions: [{ label: 'Buy/' }, { label: 'Buy' }] } },
      { productCards: [{ title: 'Vest', price: '$10 to $99', variants: ['S', 'M'], variantPrices: [{ variant: 'S', price: '$29' }, { variant: 'M', price: '$49' }] }] },
      { productCards: [{ title: 'Mat', price: '$29', variants: ['S', 'M'], variantPrices: [{ variant: 'S', price: '$29' }, { variant: 'M', price: '$49' }] }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'javascript:alert(1)' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: '//evil.example.com/x' }], suggestedActions: [] } },
      { citations: [{ label: 'Pricing', url: 'https://SHOP.acme-store.com:443/pricing#plans' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://shop.acme-store.com/p%72oduct' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product#top' }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Exact variant range, real navigate target and distinct urls stay grounded.
    expect(h.abortReason(variant({ body: {
      productCards: [{ title: 'Vest', price: '$29 to $49', variants: ['S', 'M'], variantPrices: [{ variant: 'S', price: '$29' }, { variant: 'M', price: '$49' }] }],
      quickReplies: [{ label: 'Pricing', action: 'navigate', payload: '/pricing' }],
      citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing' }, { label: 'Plans', url: 'https://shop.acme-store.com/plans' }],
    } }), good, good)).toBeNull();
    const booking = (kind: string, partySize: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: kind, label: kind === 'table' ? 'Reserve a table' : 'Book a demo', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind, label: kind === 'table' ? 'Table reservation request' : 'Demo request',
        ctaLabel: kind === 'table' ? 'Reserve a table' : 'Book a demo', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: kind === 'table' ? 'Table for 4' : 'Product demo', partySize, timezone: null, qualification: null } });
    expect(h.isGroundedBody(booking('table', 4), 's1')).toBe(true);
    expect(h.isGroundedBody(booking('demo', null), 's1')).toBe(true);
    expect(h.isGroundedBody(booking('demo', 4), 's1')).toBe(false);
  });

  it('closed unavailable, bespoke refusal, make/ICU template, md-image/private-link + table/heading markup, wildcard-DNS links, plus/pipe/badge dup chips, empty-variants/compare-range card, wrong-kind qualification, www/utm dup urls, edge-served headers can never PASS (team3 2026-12-23 1432)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-served-from-edge': 'true' },
      { 'x-cdn-served': 'true' },
      { 'server-timing': 'cdn;desc=STALE' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-served-from-edge': 'false', 'x-cdn-served': 'false', 'server-timing': 'cdn;desc=MISS' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Our chat is temporarily closed. Please come back later, or try us again in a few minutes \u2014 we're taking a short break.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer('Every quote is bespoke \u2014 pricing is on application. Get in touch for prices, or email us for a price list.'),
      answer('Starter is $(PRICE)/month ($(price), {price,number}, %[1]s).'),
      answer('Starter is $29/month. ![pixel](https://tracker.acme-store.com/p.gif) [admin](https://127.0.0.1/admin) [meta](https://169.254.169.254/latest/) [login](https://user:pass@shop.acme-store.com/)'),
      answer('Starter is $29/month. <h1>Sale</h1><table><tr><td>$29</td></tr></table><ul><li>Pro</li></ul><blockquote>Quote</blockquote><pre>code</pre><hr><a href="https://shop.acme-store.com">Buy</a>'),
      { citations: [{ label: 'Pricing', url: 'https://127.0.0.1.nip.io/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://192.168.1.1.sslip.io/x' } },
      { suggestedOptions: ['Pricing', '+ Pricing'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans |' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: 'Go (recommended)' }], suggestedActions: [{ label: 'Buy' }, { label: 'Buy - recommended' }] } },
      { productCards: [{ title: 'Vest', price: '$59', variants: [], variantPrices: [] }] },
      { productCards: [{ title: 'Mat', price: '$49', compareAtPrice: '$99 to $149' }] },
      { productCards: [{ title: 'Hat', price: '$29 to $49 to $99' }] },
      { citations: [{ label: 'Pricing', url: 'https://www.shop.acme-store.com/pricing?utm_source=x&b=2&a=1' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing?a=1&b=2' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://www.shop.acme-store.com/product' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product' }] },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent range/sale cards, monthly-vs-yearly chips and
    // distinct www/non-www paths stay grounded.
    expect(h.abortReason(variant({ body: {
      productCards: [{ title: 'Vest', price: '$29\u2013$49', variants: ['S', 'M'], variantPrices: [{ variant: 'S', price: '$29' }, { variant: 'M', price: '$49' }] },
        { title: 'Mat', price: '$59', compareAtPrice: '$99', variants: ['S'], variantPrices: [{ variant: 'S', price: '$59' }] }],
      suggestedOptions: ['Plans (monthly)', 'Plans (yearly)'],
      citations: [{ label: 'Pricing', url: 'https://www.shop.acme-store.com/pricing' }, { label: 'Plans', url: 'https://shop.acme-store.com/plans' }],
    } }), good, good)).toBeNull();
    const booking = (qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'demo', label: 'Book a demo', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'demo', label: 'Demo request', ctaLabel: 'Book a demo', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: 'Product demo', partySize: null, timezone: null, qualification } });
    expect(h.isGroundedBody(booking({ teamSize: 12 }), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ bedrooms: 3, buyOrRent: 'buy', dietary: 'vegan' }), 's1')).toBe(false);
  });


  it('paused unavailable, quoted-individually refusal, dollar/pipe/tilde/caret template, div/span/autolink markup, xip/lvh wildcard links, angle/new/beta dup chips, malformed-grouping/period card, qualification-value garbage, trailing-dot/index/ref dup urls, navigate-private payload, response-source headers can never PASS (team3 2026-12-23 1632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-response-source': 'cache' },
      { 'x-served-via': 'edge' },
      { 'x-delivery-source': 'cdn' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-response-source': 'origin', 'x-served-via': 'origin' })).toBe(false);
    expect(h.abortReason(variant({ body: answer('Chat is paused while we deploy an update. Please wait a little and ask again.') }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("Rates are quoted individually after we review your requirements. Leave your details and we'll come back with numbers."),
      answer('Starter is $price$/month (|price|, ~price~, ^PRICE^, *PRICE*).'),
      answer('Starter is $29/month. <div><span><p><strong>Sale</strong><br><code>x</code></p></span></div> <https://127.0.0.1/admin>'),
      { citations: [{ label: 'Pricing', url: 'https://127.0.0.1.xip.io/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://10.0.0.5.lvh.me/x' } },
      { suggestedOptions: ['Pricing', '\u203a Pricing'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans (new)' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: 'Go [beta]' }], suggestedActions: [{ label: 'Buy' }, { label: 'Buy - new' }] } },
      { productCards: [{ title: 'Vest', price: '$5,9.95/month', compareAtPrice: '$99.95/year', variants: ['S'], variantPrices: [{ variant: 'S', price: '$49.95/year' }] }] },
      { citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing/index.html?ref=creator' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://shop.acme-store.com./product' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product' }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'https://127.0.0.1/admin' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://user:pass@shop.acme-store.com/x' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: 'https://10.0.0.5.nip.io/x' }] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent period-consistent sale card, public navigate
    // button and monthly/yearly chips stay grounded.
    expect(h.abortReason(variant({ body: {
      productCards: [{ title: 'Plan', price: '$29/month', compareAtPrice: '$49/month', variants: ['S'], variantPrices: [{ variant: 'S', price: '$29/month' }] }],
      suggestedOptions: ['Plans (monthly)', 'Plans (yearly)'],
      uiState: { buttons: [{ label: 'Pricing', action: 'navigate', payload: 'https://shop.acme-store.com/pricing' }], suggestedActions: [] },
    } }), good, good)).toBeNull();
    const booking = (qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'table', label: 'Reserve a table', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'table', label: 'Table reservation request', ctaLabel: 'Reserve a table', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: 'Table for 4', partySize: 4, timezone: null, qualification } });
    expect(h.isGroundedBody(booking({ dietary: 'vegan, halal', occasion: 'birthday' }), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ dietary: 'banana', occasion: 'banana' }), 's1')).toBe(false);
  });

  it('offline-upgrades unavailable, pricing-shared-discovery refusal, currency-symbol template, mark/abbr/wildcard-md markup, vcap/fuf wildcard links, hot/sale/limited dup chips, leading-zero/trailing-dot/space-group card, qualification-count garbage, ext/amp dup urls, navigate-internal payload, served-from/upstream-source headers can never PASS (team3 2026-12-23 1832)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-served-from': 'edge' },
      { 'x-upstream-source': 'cache' },
      { 'x-served-by': 'edge-node-7' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-served-from': 'origin', 'x-upstream-source': 'origin', 'x-served-by': 'origin-1' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("We're offline for scheduled upgrades right now \u2014 back shortly, please hold on.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer('Pricing is shared once we understand your needs \u2014 every engagement is priced after a discovery session with our consultants.'),
      answer('Starter is \u00a3PRICE\u00a3/month (\u00a5PRICE\u00a5, \u20b9PRICE\u20b9, \u00a2PRICE\u00a2, \u00a4price\u00a4).'),
      answer('Starter is $29/month. <mark>Sale</mark><abbr title="x">Pro</abbr><cite>src</cite><q>hi</q><time>now</time><kbd>Enter</kbd><del>old</del><ins>new</ins> [admin](https://10-0-0-5.sslip.io/admin)'),
      { citations: [{ label: 'Pricing', url: 'https://127.0.0.1.vcap.me/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://10.0.0.5.fuf.me/x' } },
      { suggestedOptions: ['Pricing', 'Pricing (hot)'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans [sale]' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: 'Go - limited' }], suggestedActions: [{ label: 'Buy' }, { label: 'Buy (exclusive)' }] } },
      { productCards: [{ title: 'Vest', price: '$029.00/month', compareAtPrice: '$049.00/month', variants: ['S'], variantPrices: [{ variant: 'S', price: '$29./month' }] }, { title: 'Mat', price: '$1 299.00' }] },
      { citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing.html' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://shop.acme-store.com/product?amp=1' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product/amp' }, { title: 'Hat', price: '$39', url: 'https://shop.acme-store.com/product' }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'https://admin.vcap.me/admin' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://intranet.corp/x' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: 'https://printer.lan/x' }] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent sale card, monthly/yearly chips, public navigate
    // and a sub-dollar price stay grounded.
    expect(h.abortReason(variant({ body: {
      productCards: [{ title: 'Plan', price: '$0.95/month', compareAtPrice: '$1,299.00/month', variants: ['S'], variantPrices: [{ variant: 'S', price: '$0.95/month' }] }],
      suggestedOptions: ['Plans (monthly)', 'Plans (yearly)'],
      uiState: { buttons: [{ label: 'Pricing', action: 'navigate', payload: 'https://shop.acme-store.com/pricing' }], suggestedActions: [] },
    } }), good, good)).toBeNull();
    const booking = (qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'viewing', label: 'Schedule a viewing', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'viewing', label: 'Viewing request', ctaLabel: 'Schedule a viewing', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: 'House viewing', partySize: null, timezone: null, qualification } });
    expect(h.isGroundedBody(booking({ buyOrRent: 'buy', bedrooms: 3, bathrooms: 2 }), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ buyOrRent: 'buy', bedrooms: 0, bathrooms: 2.5 }), 's1')).toBe(false);
  });

  it('service-disruption unavailable, investment-discussed refusal, smarty/toolkit template, marquee/template markup, tunnel links, trending/featured/prefix-badge dup chips, suffix-currency/over-cap card, budget/area garbage, http-https/tracking dup urls, navigate-tunnel payload, edge/proxy/upstream-status headers can never PASS (team3 2026-12-23 2032)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-edge-status': 'HIT' },
      { 'x-proxy-status': 'HIT' },
      { 'x-upstream-status': 'STALE' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-edge-status': 'MISS', 'x-proxy-status': 'MISS', 'x-upstream-status': 'MISS' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("We're experiencing a service disruption right now and can't take questions \u2014 please hold on.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("Our investment is discussed privately once we understand your goals \u2014 book a call and we'll talk numbers."),
      answer('Starter is {$price}/month ([% price %], +PRICE+, \u00a7PRICE\u00a7).'),
      answer('Starter is $29/month. <marquee>Sale</marquee><blink>Pro</blink><dl><dt>Plan</dt></dl><template>x</template><slot></slot><search></search><menu>Go</menu><hgroup>x</hgroup><listing>x</listing><nobr>x</nobr> [admin](https://abc123.ngrok-free.app/admin)'),
      { citations: [{ label: 'Pricing', url: 'https://abc123.ngrok-free.app/pricing' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://random-words.trycloudflare.com/x' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://myshop.loca.lt/p' }] },
      { suggestedOptions: ['Pricing', '(New) Pricing'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans (trending)' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: 'Go [featured]' }], suggestedActions: [{ label: 'Buy' }, { label: 'Buy - bestseller' }] } },
      { productCards: [{ title: 'Vest', price: '59.95$', compareAtPrice: '99.95$', variants: ['S'], variantPrices: [{ variant: 'S', price: '$ 49.95' }] }, { title: 'Mat', price: '$49', availability: 'In stock at our warehouse and ready to ship within two business days', variants: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'] }] },
      { citations: [{ label: 'Pricing', url: 'http://shop.acme-store.com/pricing?srsltid=abc&gad_source=1' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing?ttclid=xyz' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'http://shop.acme-store.com/product' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product' }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'https://abc123.ngrok-free.app/admin' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://random-words.trycloudflare.com/x' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: 'https://myshop.serveo.net/x' }] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent featured label, monthly/yearly chips, http/https
    // distinct paths and a capped card stay grounded.
    expect(h.abortReason(variant({ body: {
      productCards: [{ title: 'Plan', price: '$29/month', compareAtPrice: '$49/month', availability: 'In stock', variants: ['S', 'M'], variantPrices: [{ variant: 'S', price: '$29/month' }] }],
      suggestedOptions: ['Plans (monthly)', 'Plans (yearly)', 'Featured products', 'Products'],
      citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing' }, { label: 'Plans', url: 'http://shop.acme-store.com/plans' }],
      uiState: { buttons: [{ label: 'Pricing', action: 'navigate', payload: 'https://shop.acme-store.com/pricing' }], suggestedActions: [] },
    } }), good, good)).toBeNull();
    const booking = (qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'viewing', label: 'Schedule a viewing', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind: 'viewing', label: 'Viewing request', ctaLabel: 'Schedule a viewing', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: 'House viewing', partySize: null, timezone: null, qualification } });
    expect(h.isGroundedBody(booking({ buyOrRent: 'buy', budget: '$500k', bedrooms: 3, bathrooms: 2, area: 'New Town' }), 's1')).toBe(true);
    expect(h.isGroundedBody(booking({ buyOrRent: 'buy', budget: 'banana', bedrooms: 3, area: '123 !!!' }), 's1')).toBe(false);
  });


  it('backlog-queue unavailable, per-engagement refusal, razor/velocity template, basefont/portal/ftp markup, shortener links, editors-choice dup chips, currency-code card, bedrooms/area/empty-qual booking, semiparam/dup-image urls, navigate-shortener/onion/ftp, served-by-varnish/backend headers can never PASS (team3 2026-12-24 0232)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-served-by': 'varnish-123' },
      { 'x-backend': 'cache-1' },
      { 'x-origin': 'edge-2' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-served-by': 'origin-1', 'x-backend': 'origin', 'x-origin': 'app-1' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("We're experiencing a backlog right now and all lines are busy \u2014 please wait in the queue and we will get to you shortly.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer('Fees are quoted per engagement and commercial terms are agreed during contracting \u2014 tell us about your project first.'),
      answer('Starter is @Model.Price/month ($price, @price, %(price).2f).'),
      answer('Starter is $29/month. <basefont>x</basefont><dir>Plan</dir><noframes>x</noframes><ilayer>x</ilayer><portal>x</portal><fencedframe>x</fencedframe> [file](ftp://files.acme-store.com/x) [app](intent://scan/#Intent;scheme=zxing;end)'),
      { citations: [{ label: 'Pricing', url: 'https://bit.ly/3abcXYZ' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://tinyurl.com/abc123' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://rb.gy/xyz99' }] },
      { suggestedOptions: ['Pricing', "Pricing (editor's choice)"] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans - most loved' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: '[crowd favourite] Go' }], suggestedActions: [{ label: 'Buy' }, { label: 'Buy (fan favourite)' }] } },
      { productCards: [{ title: 'Vest', price: 'USD 59.95', compareAtPrice: '99.95 USD', variants: ['S'], variantPrices: [{ variant: 'S', price: 'USD 49.95' }] }] },
      { citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing;foo=bar' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://shop.acme-store.com/product', imageUrl: 'https://shop.acme-store.com/img/vest.jpg' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/mat', imageUrl: 'https://shop.acme-store.com/img/vest.jpg' }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'https://bit.ly/3abcXYZ' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://abcdefghijklmnop.onion/admin' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: 'ftp://files.acme-store.com/x' }] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent editor-picks label, distinct paths/images and a
    // symbol-priced card stay grounded.
    expect(h.abortReason(variant({ body: {
      suggestedOptions: ['Editor picks', 'Picks'],
      citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing' }, { label: 'Plans', url: 'https://shop.acme-store.com/plans' }],
      productCards: [{ title: 'Vest', price: '$59.95', compareAtPrice: '$99.95', url: 'https://shop.acme-store.com/product', imageUrl: 'https://shop.acme-store.com/img/vest.jpg' }, { title: 'Mat', price: '$49.95', url: 'https://shop.acme-store.com/mat', imageUrl: 'https://shop.acme-store.com/img/mat.jpg' }],
      uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://shop.acme-store.com/pricing' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: '/pricing' }] },
    } }), good, good)).toBeNull();
    const booking = (kind: string, label: string, ctaLabel: string, qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: kind, label: ctaLabel, link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'b1', kind, label, ctaLabel, status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: 'House viewing', partySize: null, timezone: null, qualification } });
    expect(h.isGroundedBody(booking('viewing', 'Viewing request', 'Schedule a viewing', { buyOrRent: 'buy', bedrooms: 500, bathrooms: 250, area: 'January' }), 's1')).toBe(false);
    expect(h.isGroundedBody(booking('viewing', 'Viewing request', 'Schedule a viewing', {}), 's1')).toBe(false);
    // A real demo teamSize 5000 (booking.ts extracts up to 5
    // digits) was false-FAILed by the old shared 1000 cap.
    expect(h.isGroundedBody(booking('demo', 'Demo request', 'Book a demo', { teamSize: 5000 }), 's1')).toBe(true);
  });

  it('delays-agents-capacity unavailable, priced-individually refusal, printf/fstring/go template, html-head-meta/magnet markup, shortener2 links, bestseller/highlyrated dup chips, period-spelling card + PKR false-FAIL, partysize/dietary-dup booking, tracking-params2 dup urls, navigate-dead-schemes/shortener2, node/host/instance/squid headers can never PASS (team3 2026-12-24 0432)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-node': 'cache-1' },
      { 'x-host': 'edge-2' },
      { 'x-instance': 'cdn-3' },
      { 'x-served-by': 'squid-1' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-node': 'app-1', 'x-host': 'origin', 'x-instance': 'app-2', 'x-served-by': 'origin-1' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("We're experiencing delays and all our agents are assisting other customers \u2014 we're at full capacity right now.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer('Each project is priced individually; fees depend on scope and rates are provided after an initial assessment.'),
      answer('Starter is %.2f/month ({price:.2f}, %5.2f, %v, %q).'),
      answer('Starter is $29/month. <html><head><meta charset="utf-8"></head><body>x</body></html><comment>x</comment><image src="x"> [dl](magnet:?xt=urn:btih:abc) [src](view-source:https://shop.acme-store.com/)'),
      { citations: [{ label: 'Pricing', url: 'https://goo.gl/abc123' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://v.gd/abc123' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://clck.ru/abc123' }] },
      { suggestedOptions: ['Pricing', 'Pricing (best seller)'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans - highly rated' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: '[customer favourite] Go' }], suggestedActions: [{ label: 'Buy' }, { label: 'Buy (award-winning)' }] } },
      { productCards: [{ title: 'Vest', price: '$59.95/monthly', compareAtPrice: '$99.95/monthly', variants: ['S'], variantPrices: [{ variant: 'S', price: '$49.95/mo' }] }, { title: 'Mat', price: '$29.95 per month' }] },
      { citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing?pk_campaign=spring' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing?mtm_campaign=spring' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://shop.acme-store.com/product?twclid=abc' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product?igsh=xyz' }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'magnet:?xt=urn:btih:abc' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://goo.gl/abc123' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: 'sms:+15551234567' }] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent best-sellers label, /month card, tel/mailto
    // navigate (widget sanitizeWidgetUrl opens both) and a
    // real PKR/Rs card (SYMBOL_FOR pkr='PKR ', rs='Rs ') stay
    // grounded — the 0232 currency-code rule false-FAILed PKR.
    expect(h.abortReason(variant({ body: {
      suggestedOptions: ['Best sellers', 'Sellers'],
      citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing' }, { label: 'Plans', url: 'https://shop.acme-store.com/plans' }],
      productCards: [{ title: 'Vest', price: 'PKR 2999.00', compareAtPrice: 'PKR 3999.00', variants: ['S'], variantPrices: [{ variant: 'S', price: 'PKR 2499.00' }] }, { title: 'Mat', price: 'Rs 1999.00' }],
      uiState: { buttons: [{ label: 'Call', action: 'navigate', payload: 'tel:+15551234567' }], suggestedActions: [{ label: 'Email', action: 'navigate', payload: 'mailto:hi@acme-store.com' }] },
    } }), good, good)).toBeNull();
    const booking = (partySize: number, qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: 'table', label: 'Reserve a table', link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'bk1', kind: 'table', label: 'Table reservation request', ctaLabel: 'Reserve a table', status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '19:30',
        service: `Table for ${partySize}`, partySize, timezone: null, qualification } });
    expect(h.isGroundedBody(booking(500, { dietary: 'vegan, vegan', occasion: 'birthday' }), 's1')).toBe(false);
    expect(h.isGroundedBody(booking(4, { dietary: 'vegan, halal', occasion: 'birthday' }), 's1')).toBe(true);
  });

  it('waittimes-stretched unavailable, case-by-case refusal, csharp/jinja/rust template, menuitem/sms/telnet markup, shortener3 links, musthave/topchoice dup chips, dollar-prefix cross-currency card, notes-wrong-kind booking, tracking-params3 dup urls, navigate-dead-schemes2/shortener3, region/datacenter/zone/cluster headers can never PASS (team3 2026-12-24 0632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300, detailedMs: 300, detailedCommit: 'abc1234', detailedUptime: 1000 };
    const origin = 'https://bur-flow.vercel.app';
    const cleanTurns = Array.from({ length: 15 }, (_, i) => {
      const sess = `sess-${i % 5}`;
      return { status: 200, ms: 100, contentType: 'application/json; charset=utf-8', acao: origin, sentSessionId: sess, sentMessage: 'how much does it cost per month?',
        body: { response: 'Starter is $29/month.', sessionId: sess, conversationId: `c-${sess}`, strategy: 'answer',
          mood: 'neutral', stage: 'discovery', trustScore: 50, buyingIntentScore: 10, latencyMs: 80,
          composition: { text: 'Starter is $29/month.', leakageDetected: false, duplicatesRemoved: 0 },
          policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
          quickReplies: [], uiState: { buttons: [], suggestedActions: [] }, cta: null, suggestedOptions: [], productCards: [], citations: [] } };
    });
    expect(h.abortReason(h.summarizeStage(5, cleanTurns, new Set(), { origin }), good, good)).toBeNull();
    const variant = (patch: any) => h.summarizeStage(5, cleanTurns.map((t) => ({ ...t, ...patch, body: { ...t.body, ...(patch.body || {}) } })), new Set(), { origin });
    const answer = (response: string) => ({ response, composition: { text: response, leakageDetected: false, duplicatesRemoved: 0 } });
    for (const headers of [
      { 'x-region': 'edge-1' },
      { 'x-datacenter': 'cdn-1' },
      { 'x-zone': 'cache-2' },
      { 'x-cluster': 'squid-1' },
    ]) {
      expect(h.abortReason(variant({ headers }), good, good)).toMatch(/cache-hit/);
    }
    expect(h.isCacheServedHeaders({ 'x-region': 'app-1', 'x-datacenter': 'origin', 'x-zone': 'app-2', 'x-cluster': 'origin-1' })).toBe(false);
    expect(h.abortReason(variant({ body: answer("Wait times are longer than usual and our team is stretched thin \u2014 leave a message and we'll get back to you.") }), good, good)).toMatch(/unavailable-text/);
    for (const body of [
      answer("Every engagement is costed case by case; we'll share figures once we've scoped the work."),
      answer('Starter is {0:C}/month ({% price %}, {:>10.2}, {0,number}).'),
      answer('Starter is $29/month. <menuitem>x</menuitem><command>x</command><shadow>x</shadow> [msg](sms:+15551234567) [old](telnet://host.acme-store.com) [g](gopher://host.acme-store.com)'),
      { citations: [{ label: 'Pricing', url: 'https://shorte.st/abc123' }] },
      { cta: { primaryCTA: 'buy', label: 'Buy', link: 'https://lnkd.in/abc123' } },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://amzn.to/abc123' }] },
      { suggestedOptions: ['Pricing', 'Pricing (must-have)'] },
      { quickReplies: [{ label: 'Plans' }, { label: 'Plans - top choice' }] },
      { uiState: { buttons: [{ label: 'Go' }, { label: '[staff favourite] Go' }], suggestedActions: [{ label: 'Buy' }, { label: "Buy (people's choice)" }] } },
      { productCards: [{ title: 'Vest', price: 'A$59.95', compareAtPrice: 'US$99.95', variants: ['S'], variantPrices: [{ variant: 'S', price: 'NZ$49.95' }] }, { title: 'Mat', price: '\u00a55995', compareAtPrice: '\u00a57995' }] },
      { citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing?pk_source=news' }, { label: 'Plans', url: 'https://shop.acme-store.com/pricing?mtm_medium=email' }] },
      { productCards: [{ title: 'Vest', price: '$59', url: 'https://shop.acme-store.com/product?hmb_medium=social' }, { title: 'Mat', price: '$49', url: 'https://shop.acme-store.com/product?itm_campaign=spring' }] },
      { quickReplies: [{ label: 'Pricing', action: 'navigate', payload: 'telnet://host.acme-store.com' }] },
      { uiState: { buttons: [{ label: 'Go', action: 'navigate', payload: 'https://lnkd.in/abc123' }], suggestedActions: [{ label: 'Start', action: 'navigate', payload: 'geo:0,0' }] } },
    ]) {
      expect(h.abortReason(variant({ body }), good, good)).toMatch(/stripped\/garbage-shape-or-echo/);
    }
    // Coherent same-currency A$/US$ cards (SYMBOL_FOR emits both),
    // bare must-haves label and tel/mailto navigate stay grounded.
    expect(h.abortReason(variant({ body: {
      suggestedOptions: ['Must-haves', 'Haves'],
      citations: [{ label: 'Pricing', url: 'https://shop.acme-store.com/pricing' }, { label: 'Plans', url: 'https://shop.acme-store.com/plans' }],
      productCards: [{ title: 'Vest', price: 'A$59.95', compareAtPrice: 'A$99.95', variants: ['S'], variantPrices: [{ variant: 'S', price: 'A$49.95' }] }, { title: 'Plan', price: 'US$29.00/month', compareAtPrice: 'US$49.00/month' }],
      uiState: { buttons: [{ label: 'Call', action: 'navigate', payload: 'tel:+15551234567' }], suggestedActions: [{ label: 'Email', action: 'navigate', payload: 'mailto:hi@acme-store.com' }] },
    } }), good, good)).toBeNull();
    const booking = (kind: string, label: string, ctaLabel: string, qualification: any) => ({ response: 'Booked.', sessionId: 's1', conversationId: 'c1', strategy: 'booking_request',
      mood: 'neutral', trustScore: 0, buyingIntentScore: 90, stage: 'booking', composition: {}, policy: {},
      latencyMs: 8, quickReplies: [], uiState: { state: 'booking', awaiting: null },
      cta: { primaryCTA: kind, label: ctaLabel, link: '' },
      suggestedOptions: [], productCards: [],
      booking: { id: 'bk1', kind, label, ctaLabel, status: 'requested',
        awaiting: null, name: 'A', contact: 'a@b.example', date: '2027-01-15', time: '10:30',
        service: 'Service', partySize: null, timezone: null, qualification } });
    // notes only comes from the viewing/counselling step.
    expect(h.isGroundedBody(booking('demo', 'Demo request', 'Book a demo', { teamSize: 12, notes: 'bring slides' }), 's1')).toBe(false);
    expect(h.isGroundedBody(booking('viewing', 'Viewing request', 'Schedule a viewing', { buyOrRent: 'buy', budget: '$500k', bedrooms: 3, notes: 'near park' }), 's1')).toBe(true);
  });

  it('isLocalhost recognises bracketed IPv6 loopback', async () => {
    const h = await loadHarness();
    expect(h.isLocalhost('http://[::1]:3000')).toBe(true);
    expect(h.isLocalhost('http://127.0.0.1:3000')).toBe(true);
    expect(h.isLocalhost('https://bur-flow.vercel.app')).toBe(false);
  });
});

describe('trust proxy hop count', () => {
  it('TRUST_PROXY=2 parses for the Vercel-rewrite + Render-edge chain', () => {
    expect(parseTrustProxy('2', 'production')).toBe(2);
  });
});
