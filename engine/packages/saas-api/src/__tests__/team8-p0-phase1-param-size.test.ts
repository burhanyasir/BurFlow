/**
 * Team 8 — P0 Phase 1 route param/body size audit (2026-12-22, wired-dark).
 *
 * Audit of the six knowledge-quality endpoints (sync + async factories):
 *  - query limit/days were already NaN-safe clamped in the store, BUT the
 *    route parse `Number(req.query.limit) || undefined` turned an explicit
 *    limit=0 / days=0 into the default (20 gaps / 7 days) instead of the
 *    store clamp minimum (1 / 1) — the owner's explicit bound was ignored.
 *  - ranked gaps honoured `limit` only in the RESPONSE: the aggregate
 *    fetched every cluster the tenant ever captured (with full topic
 *    strings) into JS before slicing, so limit=5 still cost O(all topics).
 *  - path ids (clusterId / suggestionId / conversationId) reached the DB
 *    with no length bound; legitimate ids are UUIDs (36 chars).
 *  - the sync factory's GET handlers had no try/catch (async twin does):
 *    a store throw became Express's default HTML 500, not JSON.
 * Body audit (pinned, already correct): approve answer is type-checked,
 * min-length and OWNER_ANSWER_MAX-capped; draft/dismiss ignore the body.
 * Fix stays local, flag OFF, no migration.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import {
  createKnowledgeQualityRoutes,
  createKnowledgeQualityRoutesAsync,
} from '../services/knowledge-quality/routes';

const TENANT_A = 'tenant-a';
let db: any;
let asyncDb: any;

function seedTenant(id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

function seedCluster(topic: string, openQuestions: number, lastSeenIso?: string): string {
  const now = lastSeenIso ?? new Date().toISOString();
  const clusterId = `cluster-${topic}`;
  db.prepare(
    'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, 0.1, ?, ?)',
  ).run(clusterId, TENANT_A, topic, `${topic}?`, openQuestions, now, now);
  for (let i = 0; i < openQuestions; i++) {
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?)',
    ).run(`q-${clusterId}-${i}`, TENANT_A, 'conv-x', `${topic} question ${i}?`, 'unanswered', 'none', clusterId, now);
  }
  return clusterId;
}

async function withApp(app: express.Express, fn: (base: string) => Promise<void>) {
  const server = app.listen(0);
  try {
    await fn(`http://127.0.0.1:${(server.address() as any).port}`);
  } finally {
    server.close();
  }
}

function asyncApp(dbOverride?: any, writes: any[] = []) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use((req: any, _res: any, next: any) => { req.tenantId = TENANT_A; next(); });
  app.use('/api/knowledge-quality', createKnowledgeQualityRoutesAsync(dbOverride ?? asyncDb, {
    kbWriter: (e: any) => { writes.push(e); },
    ownerGate: (_req: any, _res: any, next: any) => next(),
  }));
  return app;
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('param audit — explicit zero limit/days reach the store clamp', () => {
  it('GET /gaps?limit=0 returns the clamp minimum (1), not the default page', async () => {
    seedCluster('shipping', 3);
    seedCluster('returns', 2);
    seedCluster('sizing', 1);
    await withApp(asyncApp(), async (base) => {
      const zero: any = await (await fetch(`${base}/api/knowledge-quality/gaps?limit=0`)).json();
      expect(zero.gaps).toHaveLength(1);
      const junk: any = await (await fetch(`${base}/api/knowledge-quality/gaps?limit=abc`)).json();
      expect(junk.gaps).toHaveLength(3); // non-numeric still defaults
      const huge: any = await (await fetch(`${base}/api/knowledge-quality/gaps?limit=999999`)).json();
      expect(huge.gaps).toHaveLength(3); // store cap 100 still applies
    });
  });

  it('GET /quality/summary?days=0 reports 1 day, not the 7-day default', async () => {
    await withApp(asyncApp(), async (base) => {
      const zero: any = await (await fetch(`${base}/api/knowledge-quality/quality/summary?days=0`)).json();
      expect(zero.days).toBe(1);
      const junk: any = await (await fetch(`${base}/api/knowledge-quality/quality/summary?days=abc`)).json();
      expect(junk.days).toBe(7);
    });
  });
});

describe('param audit — ranked gaps fetch is bounded, not just the response', () => {
  it('aggregate returns at most 500 candidate clusters; top page unchanged', async () => {
    const baseMs = Date.now();
    for (let i = 0; i < 600; i++) {
      // Freshest first: cluster topic-0 seen now, topic-599 ~10h ago.
      seedCluster(`topic-${i}`, 1, new Date(baseMs - i * 60_000).toISOString());
    }
    let aggregateRows = -1;
    const countingDb = {
      query: async (sql: string, params?: unknown[]) => {
        const rows = await asyncDb.query(sql, params);
        if (sql.includes('GROUP BY c.id')) aggregateRows = rows.length;
        return rows;
      },
      get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
      run: (sql: string, params?: unknown[]) => asyncDb.run(sql, params),
      exec: (sql: string) => asyncDb.exec(sql),
    };
    const page = await rankedKnowledgeGapsAsync(countingDb as any, TENANT_A, { limit: 5 });
    expect(aggregateRows).toBeGreaterThan(0);
    expect(aggregateRows).toBeLessThanOrEqual(500);
    expect(page.map((g) => g.topic)).toEqual(['topic-0', 'topic-1', 'topic-2', 'topic-3', 'topic-4']);
    // Sync twin agrees on the page.
    expect(rankedKnowledgeGaps(db, TENANT_A, { limit: 5 }).map((g) => g.topic))
      .toEqual(page.map((g) => g.topic));
  });
});

describe('param audit — over-long path ids 404 before any DB work', () => {
  it('draft/approve/dismiss/conversation reject a 200-char id with zero DB calls', async () => {
    let dbCalls = 0;
    const countingDb = {
      query: (sql: string, params?: unknown[]) => { dbCalls++; return asyncDb.query(sql, params); },
      get: (sql: string, params?: unknown[]) => { dbCalls++; return asyncDb.get(sql, params); },
      run: (sql: string, params?: unknown[]) => { dbCalls++; return asyncDb.run(sql, params); },
      exec: (sql: string) => asyncDb.exec(sql),
    };
    const longId = 'x'.repeat(200);
    await withApp(asyncApp(countingDb), async (base) => {
      const draft = await fetch(`${base}/api/knowledge-quality/gaps/${longId}/draft`, { method: 'POST' });
      expect(draft.status).toBe(404);
      const approve = await fetch(`${base}/api/knowledge-quality/suggestions/${longId}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answer: 'A real answer.' }),
      });
      expect(approve.status).toBe(404);
      const dismiss = await fetch(`${base}/api/knowledge-quality/suggestions/${longId}/dismiss`, { method: 'POST' });
      expect(dismiss.status).toBe(404);
      const conv = await fetch(`${base}/api/knowledge-quality/quality/conversations/${longId}`);
      expect(conv.status).toBe(404);
    });
    expect(dbCalls).toBe(0);
  });
});

describe('param audit — sync factory GETs fail as JSON, like the async twin', () => {
  it('store throw on /gaps, /quality/summary, conversation -> 500 JSON error', async () => {
    const throwingDb = { prepare: () => { throw new Error('db down'); } };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = TENANT_A; next(); });
    app.use('/api/knowledge-quality', createKnowledgeQualityRoutes(throwingDb as any, {
      kbWriter: () => {},
      ownerGate: (_req: any, _res: any, next: any) => next(),
    }));
    await withApp(app, async (base) => {
      for (const path of ['/gaps', '/quality/summary', '/quality/conversations/conv-1']) {
        const res = await fetch(`${base}/api/knowledge-quality${path}`);
        expect(res.status).toBe(500);
        const body: any = await res.json();
        expect(typeof body.error).toBe('string');
      }
    });
  });
});

describe('body audit — approve answer type pin (already correct)', () => {
  it('non-string answer -> 400, kbWriter untouched', async () => {
    const writes: any[] = [];
    await withApp(asyncApp(undefined, writes), async (base) => {
      for (const answer of [42, ['a'], { text: 'a' }, null]) {
        const res = await fetch(`${base}/api/knowledge-quality/suggestions/some-id/approve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answer }),
        });
        expect(res.status).toBe(400);
      }
    });
    expect(writes).toHaveLength(0);
  });
});
