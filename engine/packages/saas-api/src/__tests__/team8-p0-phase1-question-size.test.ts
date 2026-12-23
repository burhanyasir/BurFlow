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
  AsyncSqliteDatabase,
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

describe('question cap is applied in SQL, not after SELECT */q.*', () => {
  // Output caps (mapRow / slice) do not bound what crosses into process
  // memory: listByTenant returns up to 500 rows and the action inbox 50,
  // so SELECT */q.* (or a bare question column) on pre-existing ~10MB
  // rows loads gigabytes just to slice in JS. Suggestion/cluster repo
  // reads already substr in SQL (236dbfe); the question reads in the
  // same owner-facing flow must do the same. Pin the issued SQL.
  function captureSql(): string[] {
    const sqls: string[] = [];
    const orig = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      sqls.push(sql);
      return orig(sql);
    };
    return sqls;
  }
  const questionReads = (sqls: string[]) =>
    sqls.filter((s) => /FROM unanswered_questions/.test(s) && !/COUNT\(\*\)/.test(s));

  it('findById/listByTenant: substr question, no SELECT */q.*, normal + cluster topic unchanged', () => {
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cl-1', ?, 'shipping', 'q', 3, 0.1, ?, ?)`,
    ).run(TENANT_A, NOW, NOW);
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
       VALUES ('uq-huge', ?, 'conv-1', ?, 0.1, 'unanswered', 'none', 'cl-1', ?)`,
    ).run(TENANT_A, HUGE, NOW);
    seedQuestion('uq-normal', 'How long does shipping to Sydney take?');
    const sqls = captureSql();
    const repo = new UnansweredQuestionRepository(db);
    const found = repo.findById('uq-huge')!;
    const list = repo.listByTenant(TENANT_A, { resolved: false });
    expect(found.question).toHaveLength(QUESTION_MAX);
    const huge = list.find((q: any) => q.id === 'uq-huge')!;
    expect(huge.question).toBe(found.question);
    expect(huge.clusterTopic).toBe('shipping');
    expect(list.find((q: any) => q.id === 'uq-normal')!.question)
      .toBe('How long does shipping to Sydney take?');
    const reads = questionReads(sqls);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const sql of reads) {
      expect(sql).not.toMatch(/SELECT \*/);
      expect(sql).not.toMatch(/q\.\*/);
      expect(sql).toMatch(/substr\((q\.)?question, 1, 500\)/);
    }
  });

  it('captureAsync requery: substr question, no SELECT *, storage untouched', async () => {
    const sqls = captureSql();
    const repo = new UnansweredQuestionRepository(db);
    const captured = await repo.captureAsync(new AsyncSqliteDatabase(db), {
      tenantId: TENANT_A, conversationId: 'conv-1', question: HUGE, confidence: 0.1,
    });
    expect(captured.question).toHaveLength(QUESTION_MAX);
    const reads = questionReads(sqls).filter((s) => /^\s*SELECT/i.test(s));
    expect(reads.length).toBeGreaterThanOrEqual(1);
    for (const sql of reads) {
      expect(sql).not.toMatch(/SELECT \*/);
      expect(sql).toMatch(/substr\(question, 1, 500\)/);
    }
    const stored = db.prepare('SELECT length(question) AS n FROM unanswered_questions WHERE id = ?')
      .get(captured.id) as any;
    expect(stored.n).toBe(HUGE.length); // read cap only
  });

  it('action inbox + onboarding first question: substr in SQL', () => {
    seedQuestion('uq-huge', HUGE);
    const sqls = captureSql();
    const inbox = getActionInbox(db, TENANT_A, {});
    expect(inbox.items.find((i: any) => i.kind === 'unanswered')!.detail)
      .toHaveLength(QUESTION_MAX);
    const dash = new OnboardingProgressRepository(db).getFirstSuccessDashboard(TENANT_A);
    expect(dash.firstUnansweredQuestion).toHaveLength(QUESTION_MAX);
    const reads = questionReads(sqls);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const sql of reads) {
      expect(sql).toMatch(/substr\(question, 1, 500\)/);
    }
  });
});
