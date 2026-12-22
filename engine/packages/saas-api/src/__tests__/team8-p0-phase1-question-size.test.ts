/**
 * Team 8 — P0 Phase 1 question read-size audit (2026-12-22, wired-dark,
 * flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Count caps (cef028d) bound row COUNT, but the question STRING in each
 * row was returned verbatim on every owner-facing read. Not every writer
 * bounds it: live admin POST /unanswered/record stores req.body.question
 * uncapped (JSON limit 10mb), so one row can be ~10MB and:
 *  1. GET /unanswered = 500 rows x ~10MB (listByTenant mapRow verbatim).
 *  2. POST /unanswered/record echoes the ~10MB question back
 *     (capture/create return via findById/mapRow), and the convert flow
 *     (POST /knowledge/unanswered/:id/convert) builds the FAQ from
 *     findById's question verbatim when no override is sent — while an
 *     override IS capped at 500 there. A list-only cap would also break
 *     convert's duplicate matching (list capped vs findById full), so
 *     the cap belongs in mapRow, uniform for list + findById + returns.
 *  3. GET /unanswered/clusters returns cluster questionPattern verbatim
 *     (writers slice 200, pre-existing/direct rows unbounded) and
 *     findOrCreate stores a caller-supplied pattern uncapped.
 *  4. GET /unanswered/stats mostRequestedTopic verbatim (topic is capped
 *     in cluster mapRow, but getStats reads the raw column).
 *  5. Action inbox detail = question verbatim, LIMIT 50 rows.
 *  6. Onboarding firstUnansweredQuestion verbatim.
 * Fix: read-cap question at 500 everywhere (EXAMPLE_QUESTION_MAX /
 * quality-store gap-write / convert-override precedent — the dark P0
 * writer already stores gap questions capped at 500), questionPattern
 * at 200 (existing writer slice), stats topic at CLUSTER_TOPIC_MAX.
 * Storage is NOT rewritten and the live record write path is untouched
 * (write cap there is a separate Burhan decision); normal questions
 * pass through unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  UnansweredQuestionRepository,
  UnansweredQuestionClusterRepository,
  OnboardingProgressRepository,
} from '@conversation-engine/saas-core';
import { getActionInbox } from '../services/action-inbox';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const NOW = '2026-12-22T12:32:00.000Z';
const QUESTION_MAX = 500;
const PATTERN_MAX = 200;
const TOPIC_MAX = 100;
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

function seedQuestion(id: string, question: string, tenantId = TENANT_A) {
  db.prepare(
    `INSERT INTO unanswered_questions
       (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
     VALUES (?, ?, 'conv-1', ?, 0.1, 'unanswered', 'none', NULL, ?)`,
  ).run(id, tenantId, question, NOW);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
});

describe('unanswered question string is read-capped', () => {
  it('listByTenant and findById cap a huge stored question at 500, identically', () => {
    seedQuestion('uq-huge', HUGE);
    seedQuestion('uq-normal', 'How long does shipping to Sydney take?');
    seedQuestion('uq-other', HUGE, TENANT_B);
    const repo = new UnansweredQuestionRepository(db);

    const list = repo.listByTenant(TENANT_A, { resolved: false });
    const huge = list.find((q: any) => q.id === 'uq-huge')!;
    expect(huge.question).toHaveLength(QUESTION_MAX);
    expect(list.find((q: any) => q.id === 'uq-normal')!.question)
      .toBe('How long does shipping to Sydney take?');
    expect(list.every((q: any) => q.tenantId === TENANT_A)).toBe(true);

    // Convert flow reads findById and matches duplicates against the
    // list: both must see the same capped string or duplicates of a
    // huge question stay open.
    expect(repo.findById('uq-huge')!.question).toBe(huge.question);
  });

  it('capture/create return value (record echo) is capped, storage untouched', () => {
    const repo = new UnansweredQuestionRepository(db);
    const captured = repo.capture({
      tenantId: TENANT_A, conversationId: 'conv-1', question: HUGE, confidence: 0.1,
    });
    expect(captured.question).toHaveLength(QUESTION_MAX);
    const stored = db.prepare('SELECT question FROM unanswered_questions WHERE id = ?')
      .get(captured.id) as any;
    expect(stored.question).toHaveLength(HUGE.length); // read cap only
  });

  it('cluster questionPattern capped at 200 on read and on findOrCreate write', () => {
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cl-huge', ?, 'shipping', ?, 5, 0.1, ?, ?)`,
    ).run(TENANT_A, HUGE, NOW, NOW);
    const repo = new UnansweredQuestionClusterRepository(db);
    expect(repo.listByTenant(TENANT_A)[0].questionPattern).toHaveLength(PATTERN_MAX);
    expect(repo.findById('cl-huge')!.questionPattern).toHaveLength(PATTERN_MAX);

    const created = repo.findOrCreate(TENANT_A, 'pricing', HUGE, 0.1);
    expect(created.questionPattern).toHaveLength(PATTERN_MAX);
    const stored = db.prepare('SELECT question_pattern FROM unanswered_question_clusters WHERE id = ?')
      .get(created.id) as any;
    expect(stored.question_pattern).toHaveLength(PATTERN_MAX);
  });

  it('getStats mostRequestedTopic capped at 100', () => {
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cl-topic', ?, ?, 'q', 9, 0.1, ?, ?)`,
    ).run(TENANT_A, 't'.repeat(5_000), NOW, NOW);
    const stats = new UnansweredQuestionRepository(db).getStats(TENANT_A);
    expect(stats.mostRequestedTopic).toHaveLength(TOPIC_MAX);
    expect(stats.mostRequestedTopicCount).toBe(9);
  });

  it('action inbox unanswered detail capped at 500', () => {
    seedQuestion('uq-huge', HUGE);
    const inbox = getActionInbox(db, TENANT_A, {});
    const item = inbox.items.find((i: any) => i.kind === 'unanswered')!;
    expect(item.detail).toHaveLength(QUESTION_MAX);
    expect(inbox.counts.unanswered).toBe(1);
  });

  it('onboarding firstUnansweredQuestion capped at 500', () => {
    seedQuestion('uq-huge', HUGE);
    const dash = new OnboardingProgressRepository(db).getFirstSuccessDashboard(TENANT_A);
    expect(dash.firstUnansweredQuestion).toHaveLength(QUESTION_MAX);
  });
});
