/**
 * Team 8 — P0 Phase 1 unbounded-work bounds (2026-12-22, wired-dark).
 *
 * Audit finding: with the flag ON, single owner requests could do
 * unbounded work —
 *  - approve accepted an owner answer up to the 10mb JSON body limit,
 *    chunking/embedding megabytes into the KB from one click;
 *  - ranked gaps ran one examples query per cluster ever captured
 *    (N+1) before slicing to the requested limit;
 *  - approve resolved a cluster with SELECT-all + one UPDATE per open
 *    question;
 *  - NaN limit/days/worstLimit propagated through Math.min/max
 *    (days=NaN threw RangeError from toISOString, limit=NaN emptied
 *    the list, worstLimit=NaN reached SQL LIMIT).
 * Fix: OWNER_ANSWER_MAX reject (413, never truncate, suggestion stays
 * active for retry), examples only for the returned page, one bulk
 * resolve UPDATE, NaN-safe clamps. No migration, flag stays OFF.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  OWNER_ANSWER_MAX,
  recordTurnQualityAsync,
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
  qualitySummary,
  qualitySummaryAsync,
  draftKbSuggestionAsync,
  approveKbSuggestion,
  approveKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKnowledgeQualityRoutesAsync } from '../services/knowledge-quality/routes';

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

const gapInput = {
  tenantId: TENANT_A,
  conversationId: 'conv-bounds',
  question: 'How long does shipping to Sydney take?',
  responseText: "I don't have that in the details listed here, but I can help with our products.",
  businessType: 'ecommerce',
};

async function seedDraftAsync() {
  await recordTurnQualityAsync(asyncDb, gapInput);
  const [gap] = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
  return draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId);
}

function seedCluster(tenantId: string, topic: string, openQuestions: number): string {
  const now = new Date().toISOString();
  const clusterId = `cluster-${tenantId}-${topic}`;
  db.prepare(
    'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, 0.1, ?, ?)',
  ).run(clusterId, tenantId, topic, `${topic}?`, openQuestions, now, now);
  for (let i = 0; i < openQuestions; i++) {
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?)',
    ).run(`q-${clusterId}-${i}`, tenantId, 'conv-x', `${topic} question ${i}?`, 'unanswered', 'none', clusterId, now);
  }
  return clusterId;
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('bounds — owner answer cap', () => {
  it('over-cap approve (async) rejects before kbWriter, suggestion stays active, retry works', async () => {
    const draft = await seedDraftAsync();
    const writes: any[] = [];
    await expect(
      approveKbSuggestionAsync(asyncDb, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'x'.repeat(OWNER_ANSWER_MAX + 1),
        kbWriter: (e: any) => writes.push(e),
      }),
    ).rejects.toMatchObject({ code: 'OWNER_ANSWER_TOO_LARGE', status: 413 });
    expect(writes).toHaveLength(0);
    expect(
      db.prepare('SELECT status FROM knowledge_suggestions WHERE id = ?').get(draft.suggestionId).status,
    ).toBe('active');
    const ok = await approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter: (e: any) => writes.push(e),
    });
    expect(ok.resolvedQuestions).toBe(1);
    expect(writes).toHaveLength(1);
  });

  it('at-cap approve (sync) succeeds; over-cap sync rejects', async () => {
    const draft = await seedDraftAsync();
    await expect(
      approveKbSuggestion(db, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'y'.repeat(OWNER_ANSWER_MAX + 1),
        kbWriter: () => { throw new Error('must not be called'); },
      }),
    ).rejects.toMatchObject({ code: 'OWNER_ANSWER_TOO_LARGE' });
    const writes: any[] = [];
    await approveKbSuggestion(db, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'y'.repeat(OWNER_ANSWER_MAX),
      kbWriter: (e: any) => writes.push(e),
    });
    expect(writes[0].answer).toHaveLength(OWNER_ANSWER_MAX);
  });

  it('route maps over-cap to 413 with limit/current, KB untouched', async () => {
    const draft = await seedDraftAsync();
    const writes: any[] = [];
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((req: any, _res: any, next: any) => { req.tenantId = TENANT_A; next(); });
    app.use('/api/knowledge-quality', createKnowledgeQualityRoutesAsync(asyncDb, {
      kbWriter: (e: any) => writes.push(e),
      ownerGate: (_req: any, _res: any, next: any) => next(),
    }));
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const res = await fetch(
        `http://127.0.0.1:${port}/api/knowledge-quality/suggestions/${draft.suggestionId}/approve`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answer: 'z'.repeat(OWNER_ANSWER_MAX + 5) }),
        },
      );
      expect(res.status).toBe(413);
      const body: any = await res.json();
      expect(body.code).toBe('OWNER_ANSWER_TOO_LARGE');
      expect(body.limit).toBe(OWNER_ANSWER_MAX);
      expect(writes).toHaveLength(0);
    } finally {
      server.close();
    }
  });
});

describe('bounds — NaN-safe clamps', () => {
  it('NaN/Infinity limit and days fall back instead of throwing/emptying', async () => {
    seedCluster(TENANT_A, 'shipping', 2);
    expect(rankedKnowledgeGaps(db, TENANT_A, { limit: NaN })).toHaveLength(1);
    expect(await rankedKnowledgeGapsAsync(asyncDb, TENANT_A, { limit: Infinity })).toHaveLength(1);
    expect(qualitySummary(db, TENANT_A, { days: NaN, worstLimit: NaN }).days).toBe(7);
    expect((await qualitySummaryAsync(asyncDb, TENANT_A, { days: Infinity })).days).toBe(7);
    expect(qualitySummary(db, TENANT_A, { days: 2.9 }).days).toBe(2);
  });
});

describe('bounds — ranked gaps examples only for returned page', () => {
  it('examples queries bounded by limit, ranking/examples unchanged', async () => {
    for (let i = 0; i < 30; i++) seedCluster(TENANT_A, `topic-${i}`, i + 1);
    let exampleQueries = 0;
    const countingDb = {
      query: (sql: string, params?: unknown[]) => {
        if (sql.includes('substr(question')) exampleQueries++;
        return asyncDb.query(sql, params);
      },
      get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
      run: (sql: string, params?: unknown[]) => asyncDb.run(sql, params),
      exec: (sql: string) => asyncDb.exec(sql),
    };
    const page = await rankedKnowledgeGapsAsync(countingDb as any, TENANT_A, { limit: 5 });
    expect(page).toHaveLength(5);
    // One batched examples query for the whole page (2026-12-23 16:32
    // slice; was one query per returned gap, i.e. 5 here).
    expect(exampleQueries).toBe(1);
    expect(page[0].topic).toBe('topic-29');
    expect(page[0].exampleQuestions).toHaveLength(3);
    // Sync twin agrees on the page.
    expect(rankedKnowledgeGaps(db, TENANT_A, { limit: 5 }).map((g) => g.topic))
      .toEqual(page.map((g) => g.topic));
  });
});

describe('bounds — bulk resolve on approve', () => {
  it('resolves whole cluster in one statement, other tenant untouched, count exact', async () => {
    const clusterId = seedCluster(TENANT_A, 'returns', 250);
    seedCluster(TENANT_B, 'returns', 7);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO knowledge_suggestions (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at) VALUES ('sug-bulk', ?, ?, 'update_faq', 'Returns', '', 250, 'active', 250, ?)",
    ).run(TENANT_A, clusterId, now);
    let resolveUpdates = 0;
    const countingDb = {
      query: (sql: string, params?: unknown[]) => asyncDb.query(sql, params),
      get: (sql: string, params?: unknown[]) => asyncDb.get(sql, params),
      run: (sql: string, params?: unknown[]) => {
        if (sql.startsWith('UPDATE unanswered_questions')) resolveUpdates++;
        return asyncDb.run(sql, params);
      },
      exec: (sql: string) => asyncDb.exec(sql),
    };
    const result = await approveKbSuggestionAsync(countingDb as any, {
      tenantId: TENANT_A,
      suggestionId: 'sug-bulk',
      ownerAnswer: '30-day returns.',
      kbWriter: () => {},
    });
    expect(result.resolvedQuestions).toBe(250);
    expect(resolveUpdates).toBe(1);
    expect(db.prepare(
      'SELECT COUNT(*) AS c FROM unanswered_questions WHERE tenant_id = ? AND resolved_at IS NULL',
    ).get(TENANT_B).c).toBe(7);
    expect(db.prepare(
      'SELECT resolution_count FROM unanswered_question_clusters WHERE id = ?',
    ).get(clusterId).resolution_count).toBe(250);
  });
});
