import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Latency hunt 1553, 2026-12-30. Cache stampede on the chat
 * pre-brain path: the widget-config and starter-options reads are
 * 60s per-tenant caches, but a cold/expired miss had no in-flight
 * dedupe. On a Render cold wake (cache empty) or at each 60s
 * expiry, every concurrent turn for the tenant dispatched its own
 * identical pool query. The pool is the scarce resource (queue wait
 * + query timeout per op), and the pre-brain race only abandons the
 * wait — the duplicate queries keep occupying pool slots after the
 * turns that spawned them already degraded, feeding the intermittent
 * "temporarily unavailable" under load.
 *
 * Fix contract: concurrent cold misses for one tenant share a single
 * in-flight read (widget config + starter options); different
 * tenants never share; a failed read still degrades to stale/null
 * for every waiter and is retried by the next turn (failure is not
 * cached, in-flight entry is cleared).
 */

let server: http.Server | undefined;
afterEach(async () => {
  if (server) {
    (server as any).closeAllConnections?.();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = undefined;
  vi.mocked(executePipeline).mockReset();
});

function pipelineOk() {
  vi.mocked(executePipeline).mockResolvedValue({
    response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50,
    buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
    isFallback: false, latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
    cta: null, suggestedOptions: [], productCards: [], citations: [],
  } as any);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function request(port: number, body: any, timeoutMs = 6000) {
  return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/chat/', method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw }));
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error(`no response within ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

const POOL = { dialect: 'postgres' } as any;
const CONV = { id: 'conv1', messageCount: 0, sessionState: 'ai_managed' };

function mount(tenantId: string | ((req: any) => string), opts: {
  leadOptions?: any;
  widgetConfigRepo?: any;
  pool?: any;
}) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.tenantId = typeof tenantId === 'function' ? tenantId(req) : tenantId;
    next();
  });
  app.use('/api/chat', createChatRoutes(
    {
      findBySessionAsync: vi.fn(async () => CONV),
      findBySession: vi.fn(() => CONV),
      createAsync: vi.fn(async () => CONV),
      create: vi.fn(() => CONV),
      incrementMessageCountAsync: vi.fn(async () => undefined),
      incrementMessageCount: vi.fn(() => undefined),
    } as any,
    {
      createAsync: vi.fn(async (d: any) => ({ id: 'msg', ...d })),
      create: vi.fn((d: any) => ({ id: 'msg', ...d })),
      findTurnByIdempotencyKeyAsync: vi.fn(async () => null),
      findTurnByIdempotencyKey: vi.fn(() => null),
    } as any,
    {
      getOrCreateAsync: vi.fn(async () => ({ costUsd: 0 })),
      getOrCreate: vi.fn(() => ({ costUsd: 0 })),
      incrementMessagesAsync: vi.fn(async () => undefined),
      incrementUsageAsync: vi.fn(async () => undefined),
    } as any,
    undefined,
    opts.leadOptions,
    undefined,
    undefined,
    opts.widgetConfigRepo ?? { getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' })) },
    undefined,
    'pool' in opts ? opts.pool : POOL,
    undefined,
  ) as any);
  server = app.listen(0);
  return (server.address() as any).port as number;
}

describe('chat cache stampede — concurrent cold misses share one pool read', () => {
  it('widget config: 5 concurrent cold turns dispatch one getAsync', async () => {
    pipelineOk();
    const getAsync = vi.fn(async () => {
      await sleep(250);
      return { businessProfile: {}, companyName: 'Co' };
    });
    const port = mount('tenant-lat1553-wc', { widgetConfigRepo: { getAsync } });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        request(port, { message: 'hello there', sessionId: `session_lat1553wc${i}` })),
    );
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      expect(JSON.parse(r.body).response).toBe('ok');
    }
    expect(getAsync).toHaveBeenCalledTimes(1);
  });

  it('starter options: 5 concurrent cold turns dispatch one async read', async () => {
    pipelineOk();
    const getStarterOptionsAsync = vi.fn(async () => {
      await sleep(250);
      return ['Pricing', 'Book a demo'];
    });
    const port = mount('tenant-lat1553-starter', {
      leadOptions: {
        analyticsRepo: { recordAsync: vi.fn(async () => undefined), record: vi.fn() },
        getStarterOptionsAsync,
      },
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        request(port, { message: 'hello there', sessionId: `session_lat1553st${i}` })),
    );
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      expect(JSON.parse(r.body).response).toBe('ok');
    }
    expect(getStarterOptionsAsync).toHaveBeenCalledTimes(1);
  });

  it('different tenants never share an in-flight read', async () => {
    pipelineOk();
    const getAsync = vi.fn(async (_db: any, tenantId: string) => {
      await sleep(200);
      return { businessProfile: {}, companyName: tenantId };
    });
    let n = 0;
    const port = mount(() => `tenant-lat1553-iso-${n++ % 2}`, {
      widgetConfigRepo: { getAsync },
    });
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        request(port, { message: 'hello there', sessionId: `session_lat1553iso${i}` })),
    );
    for (const r of results) expect(r.statusCode).toBe(200);
    // Two tenants, two reads — dedupe is per tenant, never global.
    expect(getAsync).toHaveBeenCalledTimes(2);
  });

  it('failed widget-config read degrades every waiter and retries next turn', async () => {
    pipelineOk();
    let calls = 0;
    const getAsync = vi.fn(async () => {
      calls += 1;
      await sleep(150);
      if (calls === 1) throw new Error('pool wedged');
      return { businessProfile: {}, companyName: 'Co' };
    });
    const port = mount('tenant-lat1553-fail', { widgetConfigRepo: { getAsync } });
    const results = await Promise.all(
      Array.from({ length: 3 }, (_, i) =>
        request(port, { message: 'hello there', sessionId: `session_lat1553fail${i}` })),
    );
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      expect(JSON.parse(r.body).response).toBe('ok');
    }
    // One shared failed read at the first read site, then the
    // turn's second widget-config read retries once (shared by the
    // waiters) and succeeds — failure was not cached and the
    // in-flight entry cleared, or this count would stay at 1 with
    // a poisoned entry / climb per waiter without dedupe.
    expect(getAsync).toHaveBeenCalledTimes(2);
    const next = await request(port, { message: 'hello again', sessionId: 'session_lat1553fail-next' });
    expect(next.statusCode).toBe(200);
    // Successful retry populated the 60s cache.
    expect(getAsync).toHaveBeenCalledTimes(2);
  });

  it('sync (no-pool) widget-config read still works and caches', async () => {
    pipelineOk();
    const get = vi.fn(() => ({ businessProfile: {}, companyName: 'Co' }));
    const port = mount('tenant-lat1553-sync', {
      widgetConfigRepo: { get },
      pool: undefined,
    });
    const first = await request(port, { message: 'hello there', sessionId: 'session_lat1553sync1' });
    const second = await request(port, { message: 'hello again', sessionId: 'session_lat1553sync2' });
    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body).response).toBe('ok');
    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body).response).toBe('ok');
    // One sync read, then the 60s cache serves the second turn; a
    // settled in-flight entry must not shadow the cache either way.
    expect(get).toHaveBeenCalledTimes(1);
  });
});
