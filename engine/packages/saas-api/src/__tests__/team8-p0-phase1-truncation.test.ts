/**
 * Team 8 — P0 Phase 1 truncation honesty, server side (2026-12-22, wired-dark).
 *
 * The flag-dark owner reads silently truncated at three caps and said
 * nothing: GET /gaps returned a bare {gaps} page (limit clamp 1..100,
 * 500-candidate ranking pool) with no total/hasMore, each gap showed at
 * most 3 example questions capped at 500 chars with no marker, and the
 * quality summary's worstConversations list (default 10, max 50) carried
 * no truncated flag. An owner could read a partial list as complete.
 * Fix is additive server fields only (dashboard display stays Burhan's
 * call); flag OFF mounts nothing, so live behaviour is unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
  rankedKnowledgeGapsPage,
  rankedKnowledgeGapsPageAsync,
  qualitySummary,
  qualitySummaryAsync,
  recordTurnQuality,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKnowledgeQualityRoutesAsync } from '../services/knowledge-quality/routes';
import { mountKnowledgeQualityRoutes } from '../services/knowledge-quality/wiring';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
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

function seedCluster(tenant: string, topic: string, questions: string[], lastSeenIso?: string): string {
  const now = lastSeenIso ?? new Date().toISOString();
  const clusterId = `cluster-${tenant}-${topic}`;
  db.prepare(
    'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, 0.1, ?, ?)',
  ).run(clusterId, tenant, topic, `${topic}?`, questions.length, now, now);
  questions.forEach((question, i) => {
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?)',
    ).run(`q-${clusterId}-${i}`, tenant, 'conv-x', question, 'unanswered', 'none', clusterId, now);
  });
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

function asyncApp() {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.tenantId = TENANT_A; next(); });
  app.use('/api/knowledge-quality', createKnowledgeQualityRoutesAsync(asyncDb, {
    kbWriter: () => {},
    ownerGate: (_req: any, _res: any, next: any) => next(),
  }));
  return app;
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('truncation honesty — ranked gaps page metadata', () => {
  it('limit page reports exact total, returned, effective limit and hasMore (sync + async)', async () => {
    seedCluster(TENANT_A, 'shipping', ['a?', 'b?', 'c?']);
    seedCluster(TENANT_A, 'returns', ['d?', 'e?']);
    seedCluster(TENANT_A, 'sizing', ['f?']);
    seedCluster(TENANT_B, 'other-tenant', ['g?', 'h?', 'i?', 'j?']);

    const sync = rankedKnowledgeGapsPage(db, TENANT_A, { limit: 2 });
    expect(sync.gaps).toHaveLength(2);
    expect(sync.totalOpenClusters).toBe(3); // tenant B never counted
    expect(sync.returned).toBe(2);
    expect(sync.limit).toBe(2);
    expect(sync.hasMore).toBe(true);
    expect(sync.candidateLimit).toBe(500);
    expect(sync.candidatesTruncated).toBe(false);

    const asyncPage = await rankedKnowledgeGapsPageAsync(asyncDb, TENANT_A, { limit: 2 });
    expect(asyncPage).toEqual(sync);

    const all = rankedKnowledgeGapsPage(db, TENANT_A, { limit: 999999 });
    expect(all.limit).toBe(100); // effective clamp, not the asked value
    expect(all.returned).toBe(3);
    expect(all.hasMore).toBe(false);

    const zero = rankedKnowledgeGapsPage(db, TENANT_A, { limit: 0 });
    expect(zero.limit).toBe(1);
    expect(zero.hasMore).toBe(true);

    // Array API unchanged for existing callers.
    expect(rankedKnowledgeGaps(db, TENANT_A, { limit: 2 })).toEqual(sync.gaps);
    expect(await rankedKnowledgeGapsAsync(asyncDb, TENANT_A, { limit: 2 })).toEqual(sync.gaps);
  });

  it('beyond 500 open clusters the candidate pool truncation is reported with the exact total', async () => {
    const baseMs = Date.now();
    for (let i = 0; i < 501; i++) {
      seedCluster(TENANT_A, `topic-${i}`, [`q${i}?`], new Date(baseMs - i * 60_000).toISOString());
    }
    const page = await rankedKnowledgeGapsPageAsync(asyncDb, TENANT_A, { limit: 5 });
    expect(page.gaps.map((g) => g.topic)).toEqual(['topic-0', 'topic-1', 'topic-2', 'topic-3', 'topic-4']);
    expect(page.totalOpenClusters).toBe(501);
    expect(page.candidatesTruncated).toBe(true);
    expect(page.hasMore).toBe(true);
    expect(rankedKnowledgeGapsPage(db, TENANT_A, { limit: 5 }).totalOpenClusters).toBe(501);
  });

  it('exactly 500 open clusters is not candidate-truncated', async () => {
    const baseMs = Date.now();
    for (let i = 0; i < 500; i++) {
      seedCluster(TENANT_A, `topic-${i}`, [`q${i}?`], new Date(baseMs - i * 60_000).toISOString());
    }
    const page = rankedKnowledgeGapsPage(db, TENANT_A, { limit: 100 });
    expect(page.totalOpenClusters).toBe(500);
    expect(page.candidatesTruncated).toBe(false);
    expect(page.hasMore).toBe(true); // page still partial at limit 100
  });

  it('GET /gaps carries the page metadata next to gaps', async () => {
    seedCluster(TENANT_A, 'shipping', ['a?', 'b?']);
    seedCluster(TENANT_A, 'returns', ['c?']);
    await withApp(asyncApp(), async (base) => {
      const body: any = await (await fetch(`${base}/api/knowledge-quality/gaps?limit=1`)).json();
      expect(body.gaps).toHaveLength(1);
      expect(body.totalOpenClusters).toBe(2);
      expect(body.returned).toBe(1);
      expect(body.limit).toBe(1);
      expect(body.hasMore).toBe(true);
      expect(body.candidatesTruncated).toBe(false);
    });
  });
});

describe('truncation honesty — example questions per gap', () => {
  it('more open questions than the 3 shown, or a >500-char example, is marked truncated', async () => {
    seedCluster(TENANT_A, 'many', ['1?', '2?', '3?', '4?', '5?']);
    seedCluster(TENANT_A, 'long', ['x'.repeat(900)]);
    seedCluster(TENANT_A, 'exact', ['y'.repeat(500), 'short?']);

    const gaps = rankedKnowledgeGaps(db, TENANT_A);
    const byTopic = Object.fromEntries(gaps.map((g) => [g.topic, g]));
    expect(byTopic.many.exampleQuestions).toHaveLength(3);
    expect(byTopic.many.exampleQuestionsTruncated).toBe(true);
    expect(byTopic.long.exampleQuestions[0]).toHaveLength(500);
    expect(byTopic.long.exampleQuestionsTruncated).toBe(true);
    expect(byTopic.exact.exampleQuestionsTruncated).toBe(false);

    const asyncGaps = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    expect(asyncGaps.map((g) => [g.topic, g.exampleQuestionsTruncated]))
      .toEqual(gaps.map((g) => [g.topic, g.exampleQuestionsTruncated]));
  });
});

describe('truncation honesty — quality summary worst list', () => {
  it('worstConversations carries its effective limit and truncated flag (sync + async)', async () => {
    for (let i = 0; i < 3; i++) {
      recordTurnQuality(db, {
        tenantId: TENANT_A,
        conversationId: `conv-${i}`,
        question: 'Do you ship to Lahore?',
        responseText: 'Sorry, I cannot help with that.',
        isFallback: false,
        businessType: 'ecommerce',
      } as any);
    }
    const sync = qualitySummary(db, TENANT_A, { worstLimit: 2 });
    expect(sync.conversationCount).toBe(3);
    expect(sync.worstConversations).toHaveLength(2);
    expect(sync.worstLimit).toBe(2);
    expect(sync.worstConversationsTruncated).toBe(true);

    const asyncSummary = await qualitySummaryAsync(asyncDb, TENANT_A, { worstLimit: 2 });
    expect(asyncSummary.worstLimit).toBe(2);
    expect(asyncSummary.worstConversationsTruncated).toBe(true);

    const all = qualitySummary(db, TENANT_A, { worstLimit: 999 });
    expect(all.worstLimit).toBe(50);
    expect(all.worstConversationsTruncated).toBe(false);
  });
});

describe('flag OFF zero-asar (unchanged)', () => {
  it('mount returns false and /gaps + summary 404 with the flag unset', async () => {
    seedCluster(TENANT_A, 'shipping', ['a?']);
    const app = express();
    const pass = (_req: any, _res: any, next: any) => next();
    const mounted = mountKnowledgeQualityRoutes(app, {
      auth: pass, tenantGuard: pass, tenantAccessGuard: pass, ownerGate: pass,
      asyncDb, kbWriter: () => {}, env: {},
    });
    expect(mounted).toBe(false);
    await withApp(app, async (base) => {
      expect((await fetch(`${base}/api/knowledge-quality/gaps`)).status).toBe(404);
      expect((await fetch(`${base}/api/knowledge-quality/quality/summary`)).status).toBe(404);
    });
  });
});
