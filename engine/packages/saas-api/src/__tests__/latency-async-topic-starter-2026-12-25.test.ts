import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Latency Team 3, 2026-12-25 00:32 PKT. Two per-turn sync-bridge
 * reads survived the async-pool conversion, and a sync bridge op
 * (Atomics.wait, 3.5s watchdog + worker respawn) freezes the event
 * loop and every timer on it (live 23:53: deterministic answers at
 * 17.03s/19.73s past the 10s brain ceiling, lagRecentMax 8498ms):
 *  1. DbKnowledgeBaseProvider.topicRows() called the sync
 *     TopicResponseTemplateRepository.findByTenant on cache
 *     miss/expiry even when asyncDb was present — hasOwnKnowledge /
 *     getBusinessKnowledge were made cache-only, topic rows were
 *     not. ensureWarm must load them via the pool.
 *  2. Chat starter-chip analytics called the sync
 *     getStarterOptions callback (widgetConfigRepo.get in prod
 *     wiring) on EVERY turn, bypassing the 60s widget-config cache
 *     in the same file. Cache the options 60s per tenant.
 */

const TENANT = 'tenant-lat25';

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

describe('DbKnowledgeBaseProvider topic rows — async pool, never sync repo', () => {
  it('ensureWarm loads topic rows via asyncDb; sync getters hit cache only', async () => {
    const db = createDatabase(':memory:');
    db.prepare(
      `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
       VALUES ('user-lat25', 'owner@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
    ).run();
    db.prepare(
      `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
       VALUES (?, 'user-lat25', 'Store', 'lat25-store', '2026-01-01', '2026-01-01')`,
    ).run(TENANT);
    db.prepare(
      `INSERT INTO topic_response_templates (id, tenant_id, topic, depth, answer, sources, created_at, updated_at)
       VALUES ('tr1', ?, 'pricing', 0, 'Plans start free.', '[]', '2026-01-01', '2026-01-01')`,
    ).run(TENANT);
    const syncRepo = {
      findByTenant: vi.fn(() => { throw new Error('sync bridge must not be touched'); }),
    };
    const poisonDb = { prepare: () => { throw new Error('sync prepare must not be called'); } };
    const provider = new DbKnowledgeBaseProvider(
      syncRepo as any, poisonDb as any, undefined, poisonDb as any, asyncOver(db),
    );

    await provider.ensureWarm(TENANT);

    expect(syncRepo.findByTenant).not.toHaveBeenCalled();
    expect(provider.getAvailableTopics(TENANT)).toContain('pricing');
    expect(provider.getTopicResponse('pricing' as any, TENANT, 0)?.answer).toBe('Plans start free.');
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    expect(syncRepo.findByTenant).not.toHaveBeenCalled();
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

describe('chat starter options — cached, not a sync read per turn', () => {
  it('getStarterOptions called once across two turns; chip analytics still recorded', async () => {
    vi.mocked(executePipeline).mockResolvedValue({
      response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50,
      buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
      isFallback: false, latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
      cta: null, suggestedOptions: [], productCards: [], citations: [],
    } as any);
    const getStarterOptions = vi.fn(() => ['What are your pricing plans?']);
    const recordAsync = vi.fn(async () => undefined);
    const asyncDb = { dialect: 'postgres' } as any;
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-starter-lat25'; next(); });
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
      { analyticsRepo: { recordAsync } as any, getStarterOptions },
      undefined, undefined,
      { getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' })) } as any,
      undefined, asyncDb,
    ));
    server = app.listen(0);
    const port = (server.address() as any).port;

    const r1 = await requestJson(port, { message: 'What are your pricing plans?', sessionId: 'session_lat25a' });
    const r2 = await requestJson(port, { message: 'What are your pricing plans?', sessionId: 'session_lat25b' });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(recordAsync).toHaveBeenCalledTimes(2);
    expect(getStarterOptions).toHaveBeenCalledTimes(1);
  });
});
