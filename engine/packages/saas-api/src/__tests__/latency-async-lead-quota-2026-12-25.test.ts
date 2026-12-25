import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, LeadRepository, SubscriptionRepository, UsageRepository,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createChatRoutes } from '../routes/chat';
import { createQuotaGuard } from '../middleware/quota-guard';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Latency Team 3, 2026-12-25 02:32 PKT. Next slow-path class after
 * 00:32 (topic rows + starter options): two sync-bridge reads still
 * ran on EVERY chat POST even with the async pool wired, and a sync
 * bridge op (Atomics.wait, 3.5s watchdog + worker respawn ~6s)
 * freezes the event loop and every timer on it (live lag max
 * 11283ms noted, cold wake 17.36s at 01:53):
 *  1. Booking-draft restore: chat.ts called the sync
 *     leadRepo.findBySession whenever no in-memory draft existed —
 *     i.e. nearly every ordinary turn (pricing chip included),
 *     before the brain. LeadRepository had no async variant (the
 *     createChatRoutes comment said so explicitly).
 *  2. Quota guard: getSubscription (subRepo.findByTenant) was read
 *     fresh sync on every POST by design (plan changes apply
 *     immediately) and the monthly count sync on cache miss /
 *     at-limit revalidation. Freshness must stay; the bridge
 *     freeze must not. Async variants keep both semantics.
 */

const TENANT = 'tenant-lat0232';

function asyncOver(db: any): AsyncSqlDatabase {
  const self: AsyncSqlDatabase = {
    dialect: 'sqlite',
    query: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as any[])),
    get: async (sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as any[])),
    run: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...(params as any[])),
    exec: async (sql: string) => { db.exec(sql); },
    withTransaction: async (fn) => fn(self),
    close: async () => undefined,
  };
  return self;
}

function seedDb() {
  const db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-lat0232', 'owner@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-lat0232', 'Store', 'lat0232-store', '2026-01-01', '2026-01-01')`,
  ).run(TENANT);
  return db;
}

const poisonDb = { prepare: () => { throw new Error('sync bridge must not be touched'); } };

describe('async repo variants — same SQL/mapRow, no sync bridge', () => {
  it('LeadRepository.findBySessionAsync returns the session lead via the pool', async () => {
    const db = seedDb();
    db.prepare(
      `INSERT INTO leads (id, tenant_id, session_id, email, qualification_status, lead_score, buying_intent, source, metadata, created_at, updated_at)
       VALUES ('lead1', ?, 'sess1', 'a@example.com', 'sales_qualified', 75, 'high', 'chat', ?, '2026-01-01', '2026-01-01')`,
    ).run(TENANT, JSON.stringify({ booking: { status: 'collecting' } }));
    const repo = new LeadRepository(poisonDb as any);
    const lead = await (repo as any).findBySessionAsync(asyncOver(db), TENANT, 'sess1');
    expect(lead?.id).toBe('lead1');
    expect((lead?.metadata as any)?.booking?.status).toBe('collecting');
    const missing = await (repo as any).findBySessionAsync(asyncOver(db), TENANT, 'nope');
    expect(missing).toBeNull();
    db.close();
  });

  it('SubscriptionRepository.findByTenantAsync + UsageRepository count async', async () => {
    const db = seedDb();
    db.prepare(
      `INSERT INTO subscriptions (id, tenant_id, plan, status, current_period_start, current_period_end, created_at, updated_at)
       VALUES ('sub1', ?, 'pro', 'active', '2026-01-01', '2099-01-01', '2026-01-01', '2026-01-01')`,
    ).run(TENANT);
    const month = new Date().toISOString().slice(0, 7);
    db.prepare(
      `INSERT INTO conversations (id, tenant_id, session_id, started_at)
       VALUES ('conv1', ?, 'sess1', ?)`,
    ).run(TENANT, `${month}-15T00:00:00.000Z`);
    const subRepo = new SubscriptionRepository(poisonDb as any);
    const sub = await (subRepo as any).findByTenantAsync(asyncOver(db), TENANT);
    expect(sub?.plan).toBe('pro');
    const usageRepo = new UsageRepository(poisonDb as any);
    const used = await (usageRepo as any).getCurrentMonthConversationsAsync(asyncOver(db), TENANT);
    expect(used).toBe(1);
    db.close();
  });
});

let server: http.Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

function requestJson(port: number, body: any) {
  return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { hostname: '127.0.0.1', port, path: '/api/chat/', method: 'POST', headers: { 'content-type': 'application/json' } },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw }));
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

describe('chat booking-draft restore — async pool, never sync lead read', () => {
  it('ordinary turn with asyncDb uses findBySessionAsync; sync findBySession untouched', async () => {
    vi.mocked(executePipeline).mockResolvedValue({
      response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50,
      buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
      isFallback: false, latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
      cta: null, suggestedOptions: [], productCards: [], citations: [],
    } as any);
    const syncFind = vi.fn(() => { throw new Error('sync bridge must not be touched'); });
    const asyncFind = vi.fn(async () => null);
    const asyncDb = { dialect: 'postgres' } as any;
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = TENANT; next(); });
    app.use('/api/chat', createChatRoutes(
      {
        findBySessionAsync: vi.fn(async () => null),
        createAsync: vi.fn(async () => ({ id: 'conv1', messageCount: 0 })),
        incrementMessageCountAsync: vi.fn(async () => undefined),
      } as any,
      { createAsync: vi.fn(async (d: any) => ({ id: 'msg', ...d })) } as any,
      {
        getOrCreateAsync: vi.fn(async () => ({ costUsd: 0 })),
        incrementMessagesAsync: vi.fn(async () => undefined),
        incrementUsageAsync: vi.fn(async () => undefined),
      } as any,
      undefined,
      { leadRepo: { findBySession: syncFind, findBySessionAsync: asyncFind } as any },
      undefined, undefined,
      { getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' })) } as any,
      undefined, asyncDb,
    ));
    server = app.listen(0);
    const port = (server.address() as any).port;

    const r = await requestJson(port, { message: 'What are your pricing plans?', sessionId: 'session_lat0232a' });
    expect(r.statusCode).toBe(200);
    expect(asyncFind).toHaveBeenCalledWith(asyncDb, TENANT, 'session_lat0232a');
    expect(syncFind).not.toHaveBeenCalled();
  });
});

function mockRes() {
  const res: any = { statusCode: 200, body: null };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: any) => { res.body = b; return res; };
  return res;
}

describe('quota guard — async subscription/count, freshness + fail-closed kept', () => {
  it('under limit passes, at limit 429, async error 503', async () => {
    const guard = createQuotaGuard({
      getSubscription: (async () => null) as any,
      getCurrentMonthConversations: (async () => 3) as any,
      getConversationLimit: () => 10,
      countCacheTtlMs: 0,
    });
    const next = vi.fn();
    await (guard as any)({ method: 'POST', tenantId: 't-under' }, mockRes(), next);
    expect(next).toHaveBeenCalledTimes(1);

    const guardAtLimit = createQuotaGuard({
      getSubscription: (async () => null) as any,
      getCurrentMonthConversations: (async () => 10) as any,
      getConversationLimit: () => 10,
      countCacheTtlMs: 0,
    });
    const res = mockRes();
    const next2 = vi.fn();
    await (guardAtLimit as any)({ method: 'POST', tenantId: 't-at' }, res, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);

    const guardErr = createQuotaGuard({
      getSubscription: (async () => { throw new Error('pool down'); }) as any,
      getCurrentMonthConversations: (async () => 0) as any,
      getConversationLimit: () => 10,
      countCacheTtlMs: 0,
    });
    const res3 = mockRes();
    const next3 = vi.fn();
    await (guardErr as any)({ method: 'POST', tenantId: 't-err' }, res3, next3);
    expect(next3).not.toHaveBeenCalled();
    expect(res3.statusCode).toBe(503);
  });

  it('sync wiring still works unchanged (no asyncDb deploys)', async () => {
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: () => 10,
      getConversationLimit: () => 10,
      countCacheTtlMs: 0,
    });
    const res = mockRes();
    const next = vi.fn();
    await (guard as any)({ method: 'POST', tenantId: 't-sync' }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
  });
});
