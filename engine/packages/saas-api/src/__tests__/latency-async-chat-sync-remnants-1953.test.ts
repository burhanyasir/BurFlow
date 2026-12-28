import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase } from '@conversation-engine/saas-core';
import { createChatRoutes } from '../routes/chat';
import { DataSourceStore } from '../services/db-connector';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Latency hunt 1953, 2026-12-28. Three sync-bridge reads survived on
 * the chat path even with the async pool wired (Atomics.wait, 3.5s
 * watchdog + worker respawn on a dropped Neon connection freezes
 * every concurrent visitor — intermittent "temporarily
 * unavailable" class):
 *  1. handoff.isAiManaged() — EVERY turn, uncached sync
 *     findBySession, duplicating the row the route just loaded
 *     through the pool. Same for getSessionState() on every
 *     /events SSE subscribe.
 *  2. Starter-chip analytics: the 60s cache still cold/expired-miss
 *     on the sync getStarterOptions callback (widgetConfigRepo.get
 *     in prod wiring) once a minute per tenant.
 *  3. Synced-record answers: every price/stock/availability ask
 *     (core sales questions) ran listSyncedRecords LIMIT 500 on
 *     the sync bridge, uncached, even for tenants with no synced
 *     records at all.
 * With the pool present none of these may touch the sync bridge;
 * without a pool the exact sync behaviour stays.
 */

let server: http.Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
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

function request(port: number, method: string, path: string, body?: any) {
  return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method,
        headers: data ? { 'content-type': 'application/json' } : {},
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw }));
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** Read an SSE stream until `needle` appears or the deadline passes. */
function readSseUntil(port: number, path: string, needle: string, ms = 3000) {
  return new Promise<string>((resolve) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let raw = '';
      const done = () => { req.destroy(); resolve(raw); };
      const timer = setTimeout(done, ms);
      res.setEncoding('utf8');
      res.on('data', (c) => {
        raw += c;
        if (raw.includes(needle)) { clearTimeout(timer); done(); }
      });
      res.on('end', () => { clearTimeout(timer); resolve(raw); });
    });
    req.on('error', () => resolve(''));
    req.end();
  });
}

function mount(tenantId: string, opts: {
  leadOptions?: any;
  handoff?: any;
  asyncDb?: any;
  conversation?: any;
  widgetConfigRepo?: any;
}) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.tenantId = tenantId; next(); });
  const conv = opts.conversation ?? { id: 'conv1', messageCount: 0, sessionState: 'ai_managed' };
  app.use('/api/chat', createChatRoutes(
    {
      findBySessionAsync: vi.fn(async () => conv),
      findBySession: vi.fn(() => conv),
      createAsync: vi.fn(async () => conv),
      create: vi.fn(() => conv),
      incrementMessageCountAsync: vi.fn(async () => undefined),
      incrementMessageCount: vi.fn(() => undefined),
    } as any,
    {
      createAsync: vi.fn(async (d: any) => ({ id: 'msg', ...d })),
      create: vi.fn((d: any) => ({ id: 'msg', ...d })),
    } as any,
    {
      getOrCreateAsync: vi.fn(async () => ({ costUsd: 0 })),
      getOrCreate: vi.fn(() => ({ costUsd: 0 })),
      incrementMessagesAsync: vi.fn(async () => undefined),
      incrementUsageAsync: vi.fn(async () => undefined),
    } as any,
    undefined,
    opts.leadOptions,
    opts.handoff,
    undefined,
    opts.widgetConfigRepo ?? { getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' })) },
    undefined,
    opts.asyncDb,
  ));
  server = app.listen(0);
  return (server.address() as any).port as number;
}

const POOL = { dialect: 'postgres' } as any;

describe('chat handoff guard — pool read, never sync isAiManaged', () => {
  it('human_takeover via pool: acknowledgement, pipeline skipped, sync untouched', async () => {
    pipelineOk();
    const isAiManaged = vi.fn(() => { throw new Error('sync bridge must not be touched'); });
    const port = mount('tenant-lat1953-handoff', {
      asyncDb: POOL,
      handoff: { isAiManaged, getSessionState: vi.fn(() => 'ai_managed') },
      conversation: { id: 'conv1', messageCount: 2, sessionState: 'human_takeover', assignedAgentId: 'agent-1' },
    });
    const r = await request(port, 'POST', '/api/chat/', { message: 'hello there', sessionId: 'session_lat1953a' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).strategy).toBe('human_takeover');
    expect(isAiManaged).not.toHaveBeenCalled();
    expect(executePipeline).not.toHaveBeenCalled();
  });

  it('ai_managed via pool: pipeline runs, sync untouched', async () => {
    pipelineOk();
    const isAiManaged = vi.fn(() => { throw new Error('sync bridge must not be touched'); });
    const port = mount('tenant-lat1953-aimanaged', {
      asyncDb: POOL,
      handoff: { isAiManaged, getSessionState: vi.fn(() => 'ai_managed') },
    });
    const r = await request(port, 'POST', '/api/chat/', { message: 'hello there', sessionId: 'session_lat1953b' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).response).toBe('ok');
    expect(isAiManaged).not.toHaveBeenCalled();
    expect(executePipeline).toHaveBeenCalledTimes(1);
  });

  it('no pool: exact sync guard still decides', async () => {
    pipelineOk();
    const isAiManaged = vi.fn(() => false);
    const port = mount('tenant-lat1953-nopool', {
      handoff: { isAiManaged, getSessionState: vi.fn(() => 'human_takeover') },
    });
    const r = await request(port, 'POST', '/api/chat/', { message: 'hello there', sessionId: 'session_lat1953c' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).strategy).toBe('human_takeover');
    expect(isAiManaged).toHaveBeenCalledTimes(1);
    expect(executePipeline).not.toHaveBeenCalled();
  });

  it('/events subscribe: takeover state via pool, sync getSessionState untouched', async () => {
    const getSessionState = vi.fn(() => { throw new Error('sync bridge must not be touched'); });
    const port = mount('tenant-lat1953-events', {
      asyncDb: POOL,
      handoff: { isAiManaged: vi.fn(() => true), getSessionState },
      conversation: { id: 'conv1', messageCount: 2, sessionState: 'human_takeover', assignedAgentId: 'agent-9' },
    });
    const raw = await readSseUntil(port, '/api/chat/events?sessionId=session_lat1953d', 'TAKEOVER_STARTED');
    expect(raw).toContain('TAKEOVER_STARTED');
    expect(raw).toContain('agent-9');
    expect(getSessionState).not.toHaveBeenCalled();
  });
});

describe('starter-chip analytics — async seam, never sync callback with pool', () => {
  it('getStarterOptionsAsync feeds the cache; sync callback untouched; chip recorded', async () => {
    pipelineOk();
    const getStarterOptions = vi.fn(() => { throw new Error('sync bridge must not be touched'); });
    const getStarterOptionsAsync = vi.fn(async () => ['What are your pricing plans?']);
    const recordAsync = vi.fn(async () => undefined);
    const port = mount('tenant-lat1953-starter', {
      asyncDb: POOL,
      leadOptions: { analyticsRepo: { recordAsync }, getStarterOptions, getStarterOptionsAsync },
    });
    const r1 = await request(port, 'POST', '/api/chat/', { message: 'What are your pricing plans?', sessionId: 'session_lat1953e' });
    const r2 = await request(port, 'POST', '/api/chat/', { message: 'What are your pricing plans?', sessionId: 'session_lat1953f' });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(recordAsync).toHaveBeenCalledTimes(2);
    expect(getStarterOptions).not.toHaveBeenCalled();
    expect(getStarterOptionsAsync).toHaveBeenCalledTimes(1); // 60s cache
  });
});

describe('synced-record answers — async twin, never sync list with pool', () => {
  it('price ask answered from async records; sync list untouched', async () => {
    pipelineOk();
    const listSyncedRecords = vi.fn(() => { throw new Error('sync bridge must not be touched'); });
    const listSyncedRecordsAsync = vi.fn(async () => [{
      id: 'dsr_1', tenantId: 'tenant-lat1953-ds', dataSourceId: 'src1',
      tableName: 'products', recordKey: '1', title: 'Cooling Vest',
      fields: { id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 12 },
      chunkText: 'Cooling Vest', syncedAt: new Date().toISOString(),
    }]);
    const port = mount('tenant-lat1953-ds', {
      asyncDb: POOL,
      leadOptions: { dataSourceStore: { listSyncedRecords, listSyncedRecordsAsync } },
    });
    const r = await request(port, 'POST', '/api/chat/', { message: 'What is the price of the Cooling Vest?', sessionId: 'session_lat1953g' });
    expect(r.statusCode).toBe(200);
    const body = JSON.parse(r.body);
    expect(body.strategy).toBe('db_record');
    expect(body.response).toContain('59.95');
    expect(listSyncedRecords).not.toHaveBeenCalled();
    expect(listSyncedRecordsAsync).toHaveBeenCalledTimes(1);
  });

  it('DataSourceStore.listSyncedRecordsAsync: same rows/order, tenant-scoped', async () => {
    const db = createDatabase(':memory:');
    const store = new DataSourceStore(db as any);
    const cols = ['id', 'name', 'price', 'currency', 'stock'];
    store.upsertSyncedRecords('tenant-a', 'src-a', 'products',
      [{ id: 1, name: 'Cooling Vest', price: 59.95, currency: 'AUD', stock: 12 }], cols,
      { syncedAt: '2026-12-28T10:00:00.000Z' });
    store.upsertSyncedRecords('tenant-b', 'src-b', 'products',
      [{ id: 2, name: 'Other Vest', price: 10, currency: 'AUD', stock: 1 }], cols,
      { syncedAt: '2026-12-28T11:00:00.000Z' });
    const asyncDb: any = {
      dialect: 'sqlite',
      query: async (sql: string, params: unknown[] = []) => (db as any).prepare(sql).all(...params),
    };
    const viaAsync = await (store as any).listSyncedRecordsAsync(asyncDb, 'tenant-a', 500);
    const viaSync = store.listSyncedRecords('tenant-a', 500);
    expect(viaAsync).toEqual(viaSync);
    expect(viaAsync).toHaveLength(1);
    expect(viaAsync[0].tenantId).toBe('tenant-a');
    db.close();
  });
});
