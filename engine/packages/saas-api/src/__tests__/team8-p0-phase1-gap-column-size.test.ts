/**
 * Team 8 — P0 Phase 1 remaining gap-column read-size audit (2026-12-23,
 * wired-dark, flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Question/topic/title/description/questionPattern are capped in SQL
 * (236dbfe + d07ae34), but the OTHER text columns on the same
 * owner-facing gap reads were still bare:
 *  1. conversation_id: live admin POST /unanswered/record passes
 *     req.body.conversationId uncapped into capture/create (JSON limit
 *     10mb, no CHECK/FK on the column), and listByTenant (500 rows) +
 *     findById + capture echo returned it verbatim — response itself,
 *     not just transient memory, could be gigabytes.
 *  2. cluster_id on unanswered/suggestion reads: caller-supplied via
 *     create(), no FK on unanswered_questions.cluster_id.
 *  3. created_at/resolved_at/last_occurrence_at: writer-set ISO, but
 *     pre-existing/direct rows unbounded on 500-row lists; ranked-gaps
 *     last_seen_at = MAX(created_at) bare, and GROUP BY c.id, c.topic
 *     hashes the full (possibly ~10MB) topic per group.
 *  4. qualitySummary worstConversations conversation_id bare (LIMIT 50).
 * Status/type columns are CHECK-bounded in schema, ids are PK/FK —
 * those stay bare. Fix: substr in SQL + mapRow/JS caps as defense in
 * depth, id-like columns at 128 (RECORD_ID_MAX precedent), timestamps
 * at 64 (ISO is 24). Storage untouched, normal values unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  UnansweredQuestionRepository,
  UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository,
} from '@conversation-engine/saas-core';
import {
  rankedKnowledgeGapsPage,
  qualitySummary,
  ensureKnowledgeQualitySchema,
} from '../services/knowledge-quality/knowledge-quality-store';

const TENANT_A = 'tenant-a';
const NOW = '2026-12-23T12:32:00.000Z';
const ID_MAX = 128;
const TS_MAX = 64;
const HUGE = 'x'.repeat(20_000);
let db: any;

function seedTenant(id: string) {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, NOW, NOW);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, NOW, NOW);
}

function captureSql(): string[] {
  const sqls: string[] = [];
  const orig = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    sqls.push(sql);
    return orig(sql);
  };
  return sqls;
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
});

describe('remaining gap text columns are read-capped', () => {
  it('unanswered list/findById cap conversation_id/cluster_id/timestamps, normal unchanged, storage untouched', () => {
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at, resolved_at)
       VALUES ('uq-huge', ?, ?, 'q?', 0.1, 'unanswered', 'resolved', ?, ?, ?)`,
    ).run(TENANT_A, HUGE, HUGE, HUGE, HUGE);
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
       VALUES ('uq-normal', ?, 'conv-1', 'How long does shipping take?', 0.1, 'unanswered', 'none', 'cl-1', ?)`,
    ).run(TENANT_A, NOW);
    const sqls = captureSql();
    const repo = new UnansweredQuestionRepository(db);
    const huge = repo.listByTenant(TENANT_A).find((q: any) => q.id === 'uq-huge')!;
    expect(huge.conversationId).toHaveLength(ID_MAX);
    expect(huge.clusterId).toHaveLength(ID_MAX);
    expect(huge.createdAt).toHaveLength(TS_MAX);
    expect(huge.resolvedAt).toHaveLength(TS_MAX);
    const normal = repo.findById('uq-normal')!;
    expect(normal.conversationId).toBe('conv-1');
    expect(normal.clusterId).toBe('cl-1');
    expect(normal.createdAt).toBe(NOW);
    expect(repo.findById('uq-huge')!.conversationId).toBe(huge.conversationId);
    for (const sql of sqls.filter((s) => /FROM unanswered_questions/.test(s))) {
      expect(sql).toMatch(/substr\((q\.)?conversation_id, 1, 128\)/);
      expect(sql).toMatch(/substr\((q\.)?created_at, 1, 64\)/);
    }
    const stored = db.prepare('SELECT length(conversation_id) AS n FROM unanswered_questions WHERE id = ?')
      .get('uq-huge') as any;
    expect(stored.n).toBe(HUGE.length); // read cap only
  });

  it('capture echo caps a huge caller conversationId (admin record path)', () => {
    const repo = new UnansweredQuestionRepository(db);
    const captured = repo.capture({
      tenantId: TENANT_A, conversationId: HUGE, question: 'q?', confidence: 0.1,
    });
    expect(captured.conversationId).toHaveLength(ID_MAX);
  });

  it('cluster/suggestion lists cap timestamps and suggestion cluster_id', () => {
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cl-huge', ?, 'shipping', 'q', 5, 0.1, ?, ?)`,
    ).run(TENANT_A, HUGE, HUGE);
    db.prepare(
      `INSERT INTO knowledge_suggestions
         (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, created_at)
       VALUES ('sg-huge', ?, 'cl-huge', 'add_document', 't', 'd', 1, 'active', ?)`,
    ).run(TENANT_A, HUGE);
    const cluster = new UnansweredQuestionClusterRepository(db).listByTenant(TENANT_A)[0];
    expect(cluster.lastOccurrenceAt).toHaveLength(TS_MAX);
    expect(cluster.createdAt).toHaveLength(TS_MAX);
    const suggestion = new KnowledgeSuggestionRepository(db).listByTenant(TENANT_A)[0];
    expect(suggestion.createdAt).toHaveLength(TS_MAX);
    expect(suggestion.clusterId).toBe('cl-huge');
  });

  it('ranked gaps: last_seen capped in SQL, GROUP BY does not hash full topic', () => {
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cl-1', ?, ?, 'q', 5, 0.1, ?, ?)`,
    ).run(TENANT_A, 't'.repeat(5_000), NOW, NOW);
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
       VALUES ('uq-1', ?, 'conv-1', 'q?', 0.1, 'unanswered', 'none', 'cl-1', ?)`,
    ).run(TENANT_A, HUGE);
    const sqls = captureSql();
    const page = rankedKnowledgeGapsPage(db, TENANT_A, {});
    expect(page.gaps).toHaveLength(1);
    expect(page.gaps[0].topic).toHaveLength(100);
    expect(page.gaps[0].lastSeenAt).toHaveLength(TS_MAX);
    const ranked = sqls.find((s) => /GROUP BY/.test(s) && /unanswered_question_clusters/.test(s))!;
    expect(ranked).toBeTruthy();
    expect(ranked).not.toMatch(/GROUP BY c\.id, c\.topic/);
    expect(ranked).toMatch(/substr\(MAX\(q\.created_at\), 1, 64\)/);
  });

  it('qualitySummary worstConversations conversation_id capped at 128', () => {
    ensureKnowledgeQualitySchema(db);
    db.prepare(
      `INSERT INTO conversation_quality_turns
         (id, tenant_id, conversation_id, question, topic, score, created_at)
       VALUES ('qt-1', ?, ?, 'q?', 'general', 10, ?)`,
    ).run(TENANT_A, HUGE, new Date().toISOString());
    const sqls = captureSql();
    const summary = qualitySummary(db, TENANT_A, {});
    expect(summary.worstConversations).toHaveLength(1);
    expect(summary.worstConversations[0].conversationId).toHaveLength(ID_MAX);
    const worst = sqls.find((s) => /GROUP BY conversation_id/.test(s))!;
    expect(worst).toMatch(/substr\(conversation_id, 1, 128\)/);
  });
});
