/**
 * Team 8 — P0 Phase 1 wiring batch (LOCAL, flag default OFF).
 *
 * The kbWriter adapter + async routes factory shipped dark in PR #207
 * (unwired). This suite pins the wiring contract BEFORE index.ts/chat.ts
 * rely on it:
 *  - Flag OFF (default): routes are NOT mounted (404, exactly as today)
 *    and a chat turn is byte-for-byte the pre-wiring behaviour — the
 *    quality recorder executes zero SQL.
 *  - Flag ON + async pool: routes mount behind auth + tenantGuard +
 *    adminOrOwner (401 unauthenticated, 403 viewer, 200 owner), and
 *    chat recording is fire-and-forget — a recording failure never
 *    changes or delays the visitor's answer.
 *  - Flag ON without the async pool: still nothing mounts (the async
 *    factory is the only production path; no sync-bridge fallback).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase } from '@conversation-engine/saas-core';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';
import { adminOrOwner } from '../middleware/roles';
import { enforceTenantAccess } from '../middleware/tenant';
import {
  mountKnowledgeQualityRoutes,
  recordTurnQualityFireAndForget,
} from '../services/knowledge-quality/wiring';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

const DECLINE =
  'Shipping time is not listed here, so I will not guess. Message the team and they will confirm.';
const QUESTION = 'How long does shipping take?';

let server: http.Server | undefined;
let port = 0;
const savedFlag = process.env.BURFLOW_KNOWLEDGE_QUALITY;

afterEach(async () => {
  vi.mocked(executePipeline).mockReset();
  if (savedFlag === undefined) delete process.env.BURFLOW_KNOWLEDGE_QUALITY;
  else process.env.BURFLOW_KNOWLEDGE_QUALITY = savedFlag;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

function listen(app: express.Express) {
  server = app.listen(0);
  port = (server.address() as any).port;
}

function request(
  method: string,
  path: string,
  body?: any,
  headers: Record<string, string> = {},
) {
  return new Promise<{ status: number; json: any }>((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json: any = null;
          try { json = JSON.parse(raw || '{}'); } catch { /* 404 html etc */ }
          resolve({ status: res.statusCode || 0, json });
        });
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** QualityAsyncDb over an in-memory SQLite DB, recording every SQL string. */
function asyncAdapter(db: any, sqlLog: string[], opts: { failQuality?: boolean } = {}) {
  const guard = (sql: string) => {
    sqlLog.push(sql);
    if (opts.failQuality && /conversation_quality_turns|unanswered_/.test(sql)) {
      throw new Error('quality db down');
    }
  };
  return {
    dialect: 'sqlite',
    query: async (sql: string, params: unknown[] = []) => {
      guard(sql);
      return db.prepare(sql).all(...params);
    },
    get: async (sql: string, params: unknown[] = []) => {
      guard(sql);
      return db.prepare(sql).get(...params);
    },
    run: async (sql: string, params: unknown[] = []) => {
      guard(sql);
      return db.prepare(sql).run(...params);
    },
    exec: async (sql: string) => {
      guard(sql);
      return db.exec(sql);
    },
  } as any;
}

function seedTenant(db: any, id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

// Fake auth/tenantGuard with the same contract index.ts passes for real:
// auth sets req.user (401 without a token header), tenantGuard sets
// req.tenantId. ownerGate is the REAL adminOrOwner middleware.
const fakeAuth = (req: any, res: any, next: any) => {
  const role = req.headers['x-role'];
  if (!role) return res.status(401).json({ error: 'Authentication required' });
  req.user = { sub: 'user-tenant-a', role, tenantId: 'tenant-a' };
  next();
};
const fakeTenantGuard = (req: any, _res: any, next: any) => {
  req.tenantId = 'tenant-a';
  next();
};

function routesApp(env: Record<string, string | undefined>, asyncDb: any) {
  const app = express();
  app.use(express.json());
  const mounted = mountKnowledgeQualityRoutes(app, {
    auth: fakeAuth,
    tenantGuard: fakeTenantGuard,
    tenantAccessGuard: enforceTenantAccess(),
    ownerGate: adminOrOwner(),
    asyncDb,
    kbWriter: async () => {},
    env,
  });
  listen(app);
  return mounted;
}

const okResult = (response: any) => ({
  response, strategy: 'answer', mood: 'neutral', trustScore: 0,
  buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
  latencyMs: 5, quickReplies: [], uiState: { state: 'idle' }, cta: null,
  suggestedOptions: [],
}) as any;

function chatApp(asyncDb: any) {
  const conversationRepo = {
    findBySession: () => null,
    create: (_t: string, s: string) => ({ id: `conv_${s}`, messageCount: 0 }),
    incrementMessageCount: () => {},
    findBySessionAsync: async () => null,
    createAsync: async (_db: any, _t: string, s: string) => ({ id: `conv_${s}`, messageCount: 0 }),
    incrementMessageCountAsync: async () => {},
  };
  const messageRepo = {
    create: () => {}, listOperatorAfter: () => [],
    createAsync: async () => {}, listOperatorAfterAsync: async () => [],
  };
  const usageRepo = {
    getOrCreate: () => ({ costUsd: 0 }),
    incrementMessages: () => {}, incrementTokens: () => {},
    incrementCost: () => {}, incrementUsage: () => {},
    getOrCreateAsync: async () => ({ costUsd: 0 }),
    incrementMessagesAsync: async () => {},
    incrementUsageAsync: async () => {},
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-a'; next(); });
  app.use(
    '/api/chat',
    createChatRoutes(
      conversationRepo as any, messageRepo as any, usageRepo as any,
      undefined, undefined, undefined, undefined, undefined, undefined,
      asyncDb,
    ),
  );
  listen(app);
}

const settle = () => new Promise((r) => setTimeout(r, 150));

describe('P0 Phase1 wiring — flag OFF is zero-asar', () => {
  it('flag OFF: routes not mounted — gaps/approve/summary all 404', async () => {
    const db = createDatabase(':memory:');
    seedTenant(db, 'tenant-a');
    const sqlLog: string[] = [];
    const mounted = routesApp({}, asyncAdapter(db, sqlLog));
    expect(mounted).toBe(false);

    for (const [method, path, body] of [
      ['GET', '/api/knowledge-quality/gaps', undefined],
      ['GET', '/api/knowledge-quality/quality/summary', undefined],
      ['POST', '/api/knowledge-quality/suggestions/x/approve', { answer: '3-5 days' }],
      ['POST', '/api/knowledge-quality/gaps/x/draft', {}],
    ] as const) {
      const res = await request(method, path, body, { 'x-role': 'owner' });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(sqlLog).toEqual([]);
  });

  it('flag ON but no async pool: still not mounted (no sync fallback)', async () => {
    const mounted = routesApp({ BURFLOW_KNOWLEDGE_QUALITY: '1' }, null);
    expect(mounted).toBe(false);
    const res = await request('GET', '/api/knowledge-quality/gaps', undefined, { 'x-role': 'owner' });
    expect(res.status).toBe(404);
  });

  it('flag OFF chat: identical answer, recorder executes zero quality SQL', async () => {
    delete process.env.BURFLOW_KNOWLEDGE_QUALITY;
    vi.mocked(executePipeline).mockResolvedValue(okResult(DECLINE));
    const db = createDatabase(':memory:');
    seedTenant(db, 'tenant-a');
    const sqlLog: string[] = [];
    chatApp(asyncAdapter(db, sqlLog));

    const res = await request('POST', '/api/chat', { message: QUESTION, sessionId: 'sess-off' });
    await settle();

    expect(res.status).toBe(200);
    expect(res.json.response).toBe(DECLINE);
    expect(res.json.conversationId).toBe('conv_sess-off');
    const qualitySql = sqlLog.filter((s) => /conversation_quality_turns|unanswered_/.test(s));
    expect(qualitySql).toEqual([]);
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='conversation_quality_turns'",
    ).all();
    expect(tables).toEqual([]);
  });

  it('recordTurnQualityFireAndForget flag OFF: returns false, touches no DB', () => {
    const sqlLog: string[] = [];
    const db = createDatabase(':memory:');
    const started = recordTurnQualityFireAndForget(
      { asyncDb: asyncAdapter(db, sqlLog), env: {} },
      { tenantId: 'tenant-a', conversationId: 'c1', question: QUESTION, responseText: DECLINE },
    );
    expect(started).toBe(false);
    expect(sqlLog).toEqual([]);
  });
});

describe('P0 Phase1 wiring — flag ON behind auth+tenantGuard+adminOrOwner', () => {
  it('mounted: 401 unauthenticated, 403 viewer, 200 owner with seeded gap', async () => {
    const db = createDatabase(':memory:');
    seedTenant(db, 'tenant-a');
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('cluster-1', 'tenant-a', 'shipping', QUESTION, 1, 0.2, now, now);
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('q1', 'tenant-a', 'conv-1', QUESTION, 0.2, 'unanswered', 'none', 'cluster-1', now);

    const mounted = routesApp(
      { BURFLOW_KNOWLEDGE_QUALITY: '1' },
      asyncAdapter(db, []),
    );
    expect(mounted).toBe(true);

    const anon = await request('GET', '/api/knowledge-quality/gaps');
    expect(anon.status).toBe(401);

    const viewer = await request('GET', '/api/knowledge-quality/gaps', undefined, { 'x-role': 'viewer' });
    expect(viewer.status).toBe(403);

    const owner = await request('GET', '/api/knowledge-quality/gaps', undefined, { 'x-role': 'owner' });
    expect(owner.status).toBe(200);
    expect(owner.json.gaps).toHaveLength(1);
    expect(owner.json.gaps[0].topic).toBe('shipping');
    expect(owner.json.gaps[0].exampleQuestions).toEqual([QUESTION]);
  });

  it('flag ON chat: decline turn recorded as quality row + gap, answer unchanged', async () => {
    process.env.BURFLOW_KNOWLEDGE_QUALITY = '1';
    vi.mocked(executePipeline).mockResolvedValue(okResult(DECLINE));
    const db = createDatabase(':memory:');
    seedTenant(db, 'tenant-a');
    chatApp(asyncAdapter(db, []));

    const res = await request('POST', '/api/chat', { message: QUESTION, sessionId: 'sess-on' });
    await settle();

    expect(res.status).toBe(200);
    expect(res.json.response).toBe(DECLINE);
    const turns = db.prepare('SELECT tenant_id, conversation_id, is_knowledge_gap FROM conversation_quality_turns').all();
    expect(turns).toHaveLength(1);
    expect(turns[0].tenant_id).toBe('tenant-a');
    expect(turns[0].is_knowledge_gap).toBe(1);
    const gaps = db.prepare('SELECT question FROM unanswered_questions WHERE tenant_id = ?').all('tenant-a');
    expect(gaps).toHaveLength(1);
    expect(gaps[0].question).toBe(QUESTION);
  });

  it('flag ON chat + quality DB down: still 200 with the same answer (fire-and-forget)', async () => {
    process.env.BURFLOW_KNOWLEDGE_QUALITY = '1';
    vi.mocked(executePipeline).mockResolvedValue(okResult(DECLINE));
    const db = createDatabase(':memory:');
    seedTenant(db, 'tenant-a');
    chatApp(asyncAdapter(db, [], { failQuality: true }));

    const res = await request('POST', '/api/chat', { message: QUESTION, sessionId: 'sess-fail' });
    await settle();

    expect(res.status).toBe(200);
    expect(res.json.response).toBe(DECLINE);
  });

  it('recordTurnQualityFireAndForget flag ON + rejecting DB: never throws, onError fires', async () => {
    const errors: unknown[] = [];
    const started = recordTurnQualityFireAndForget(
      {
        asyncDb: {
          query: async () => { throw new Error('down'); },
          get: async () => { throw new Error('down'); },
          run: async () => { throw new Error('down'); },
          exec: async () => { throw new Error('down'); },
        } as any,
        env: { BURFLOW_KNOWLEDGE_QUALITY: 'on' },
        onError: (e) => errors.push(e),
      },
      { tenantId: 'tenant-a', conversationId: 'c1', question: QUESTION, responseText: DECLINE },
    );
    expect(started).toBe(true);
    await settle();
    expect(errors).toHaveLength(1);
  });
});
