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

  const ok = (ms = 100) => ({ status: 200, ms, body: { response: 'Starter is $29/month.' } });
  const health = { uptime: 1000, commit: 'abc1234', rssMb: 200, eventLoopLagP95Ms: 10 };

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
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected' };
    expect(h.abortReason(clean, good, good)).toBeNull();
    // /api/health stays 200 with database disconnected (health.ts).
    expect(h.abortReason(clean, good, { ...good, database: 'disconnected' })).toMatch(/database=disconnected/);
    expect(h.abortReason(clean, good, { ...good, detailedStatus: 503 })).toMatch(/detailed returned 503/);
    // 200 {} from the wrong service/old build: null fields skipped all checks.
    const empty = { status: 200, detailedStatus: 200, commit: null, uptime: null, rssMb: null, database: null };
    expect(h.abortReason(clean, good, empty)).toMatch(/incomplete sample/);
  });

  it('cold wake refuses at warmup; restart/deploy during settle is caught (team3 1632)', async () => {
    const h = await loadHarness();
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 400 };
    expect(h.warmupReason(good)).toBeNull();
    // 2026-12-21 15:53 live: first health 30.04s, uptime 18s.
    expect(h.warmupReason({ ...good, uptime: 18, healthMs: 30_040 })).toMatch(/cold wake/);
    expect(h.warmupReason({ ...good, uptime: 18 })).toMatch(/just cold-woke/);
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
    const good = { ...health, status: 200, detailedStatus: 200, database: 'connected', healthMs: 300 };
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
