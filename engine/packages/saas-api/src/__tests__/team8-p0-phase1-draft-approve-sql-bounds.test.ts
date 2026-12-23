/**
 * Team 8 — P0 Phase 1 draft/approve SQL-level bounds (2026-12-23 02:32 PKT,
 * wired-dark, flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * rankedKnowledgeGaps already caps at SQL level (substr topic/question,
 * candidate LIMIT). The draft/approve paths did not: cluster/suggestion
 * rows came back SELECT * and example questions came back whole, with the
 * JS caps (topic 100 / title 200 / description 2000 / example 500) applied
 * only AFTER the full text crossed into process memory. Rows can be ~10MB
 * each (admin /unanswered/record stores question uncapped; legacy/manual
 * rows likewise for topic/title/description), so one owner draft/approve
 * click pulled megabytes to use a few hundred chars. Async draft
 * convergence additionally fetched EVERY active suggestion row (SELECT *,
 * no LIMIT) just to read actives[0].
 *
 * Fix: explicit columns + substr(...,1,CAP) in SQL on every draft/approve
 * read (sync + async twins), examples substr like GAP_EXAMPLES_SQL, and
 * convergence LIMIT 1 (winner is the earliest row; LIMIT 1 is the same
 * winner). Behaviour/output caps unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  draftKbSuggestion,
  draftKbSuggestionAsync,
  approveKbSuggestion,
  approveKbSuggestionAsync,
  knowledgeQualityEnabled,
} from '../services/knowledge-quality/knowledge-quality-store';

const TENANT_A = 'tenant-a';
const NOW = new Date('2026-12-23T02:32:00.000Z');
const HUGE = 'x'.repeat(50_000);
let db: any;
let asyncDb: any;
let sqlSeen: string[] = [];

function seedTenant(id: string) {
  const now = NOW.toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

/** Cluster with huge topic + huge open question; optionally huge active suggestion. */
function seedHuge(withSuggestion: boolean) {
  const now = NOW.toISOString();
  db.prepare(
    `INSERT INTO unanswered_question_clusters
       (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
     VALUES ('cluster-huge', ?, ?, 'q', 3, 0.1, ?, ?)`,
  ).run(TENANT_A, HUGE, now, now);
  db.prepare(
    `INSERT INTO unanswered_questions
       (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
     VALUES ('uq-1', ?, 'conv-1', ?, 0.1, 'unanswered', 'none', 'cluster-huge', ?)`,
  ).run(TENANT_A, HUGE, now);
  if (withSuggestion) {
    db.prepare(
      `INSERT INTO knowledge_suggestions
         (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, status, occurrence_count, created_at)
       VALUES ('sug-huge', ?, 'cluster-huge', 'update_faq', ?, ?, 3, 'active', 3, ?)`,
    ).run(TENANT_A, HUGE, HUGE, now);
  }
}

/** Sync db wrapper recording every SQL string handed to prepare(). */
function capturingSync() {
  return {
    prepare(sql: string) {
      sqlSeen.push(sql);
      return db.prepare(sql);
    },
    exec(sql: string) {
      sqlSeen.push(sql);
      return db.exec(sql);
    },
  };
}

/** Async wrapper recording every SQL string. */
function capturingAsync() {
  const inner = new AsyncSqliteDatabase(db);
  return {
    async query(sql: string, params?: unknown[]) {
      sqlSeen.push(sql);
      return inner.query(sql, params as any);
    },
    async get(sql: string, params?: unknown[]) {
      sqlSeen.push(sql);
      return inner.get(sql, params as any);
    },
    async run(sql: string, params?: unknown[]) {
      sqlSeen.push(sql);
      return inner.run(sql, params as any);
    },
    async exec(sql: string) {
      sqlSeen.push(sql);
      return inner.exec(sql);
    },
  };
}

function expectSqlBounded() {
  const selects = sqlSeen.filter((s) => /^\s*SELECT/i.test(s));
  expect(selects.length).toBeGreaterThan(0);
  for (const sql of selects) {
    // No whole-row reads: explicit columns only.
    expect(sql).not.toMatch(/SELECT\s+\*/i);
    // Any read of the big text columns is substr-capped in SQL, so the
    // full ~10MB value never crosses into process memory.
    if (/\bquestion\b/i.test(sql) && /unanswered_questions/i.test(sql)) {
      expect(sql).toMatch(/substr\(\s*question\s*,\s*1\s*,\s*500\s*\)/i);
    }
    if (/\btopic\b/i.test(sql)) {
      expect(sql).toMatch(/substr\(\s*topic\s*,\s*1\s*,\s*100\s*\)/i);
    }
    if (/\btitle\b/i.test(sql)) {
      expect(sql).toMatch(/substr\(\s*title\s*,\s*1\s*,\s*200\s*\)/i);
    }
    if (/\bdescription\b/i.test(sql)) {
      expect(sql).toMatch(/substr\(\s*description\s*,\s*1\s*,\s*2000\s*\)/i);
    }
  }
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
  sqlSeen = [];
  delete process.env.BURFLOW_KNOWLEDGE_QUALITY;
});

describe('draft/approve reads are bounded in SQL, not just in JS', () => {
  it('sync draft (existing active): no SELECT *, substr caps, output caps same', () => {
    seedHuge(true);
    const draft = draftKbSuggestion(capturingSync() as any, TENANT_A, 'cluster-huge');
    expectSqlBounded();
    expect(draft.suggestionId).toBe('sug-huge');
    expect(draft.topic.length).toBeLessThanOrEqual(100);
    expect(draft.title.length).toBeLessThanOrEqual(200);
    expect(draft.description.length).toBeLessThanOrEqual(2000);
    expect(draft.exampleQuestions[0].length).toBeLessThanOrEqual(500);
  });

  it('async draft (new + convergence): bounded SQL and convergence LIMIT 1', async () => {
    seedHuge(false);
    const draft = await draftKbSuggestionAsync(capturingAsync() as any, TENANT_A, 'cluster-huge');
    expectSqlBounded();
    expect(draft.status).toBe('active');
    expect(draft.exampleQuestions[0].length).toBeLessThanOrEqual(500);
    // Convergence reads only the winner row, not every active row.
    const convergence = sqlSeen.filter(
      (s) => /knowledge_suggestions/i.test(s) && /status = 'active'/i.test(s) && /^\s*SELECT/i.test(s),
    );
    expect(convergence.length).toBeGreaterThan(0);
    for (const sql of convergence) expect(sql).toMatch(/LIMIT 1/i);
  });

  it('sync approve: bounded SQL, kbWriter gets capped title/topic/examples', async () => {
    seedHuge(true);
    let written: any;
    const res = await approveKbSuggestion(capturingSync() as any, {
      tenantId: TENANT_A,
      suggestionId: 'sug-huge',
      ownerAnswer: 'Shipping takes 3-5 business days.',
      kbWriter: (e) => {
        written = e;
      },
    });
    expectSqlBounded();
    expect(res.resolvedQuestions).toBe(1);
    expect(written.title.length).toBeLessThanOrEqual(200);
    expect(written.topic.length).toBeLessThanOrEqual(100);
    expect(written.exampleQuestions[0].length).toBeLessThanOrEqual(500);
  });

  it('async approve: bounded SQL, kbWriter gets capped title/topic/examples', async () => {
    seedHuge(true);
    let written: any;
    const res = await approveKbSuggestionAsync(capturingAsync() as any, {
      tenantId: TENANT_A,
      suggestionId: 'sug-huge',
      ownerAnswer: 'Shipping takes 3-5 business days.',
      kbWriter: (e) => {
        written = e;
      },
    });
    expectSqlBounded();
    expect(res.resolvedQuestions).toBe(1);
    expect(written.title.length).toBeLessThanOrEqual(200);
    expect(written.topic.length).toBeLessThanOrEqual(100);
    expect(written.exampleQuestions[0].length).toBeLessThanOrEqual(500);
  });

  it('normal-size rows pass through unchanged', async () => {
    const now = NOW.toISOString();
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cluster-ok', ?, 'shipping', 'q', 1, 0.1, ?, ?)`,
    ).run(TENANT_A, now, now);
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
       VALUES ('uq-ok', ?, 'conv-1', 'How long does shipping take?', 0.1, 'unanswered', 'none', 'cluster-ok', ?)`,
    ).run(TENANT_A, now);
    const draft = await draftKbSuggestionAsync(asyncDb, TENANT_A, 'cluster-ok');
    expect(draft.topic).toBe('shipping');
    expect(draft.exampleQuestions).toEqual(['How long does shipping take?']);
    // Second draft returns the same active suggestion (idempotent).
    const again = draftKbSuggestion(db, TENANT_A, 'cluster-ok');
    expect(again.suggestionId).toBe(draft.suggestionId);
    expect(again.title).toBe(draft.title);
  });

  it('flag OFF: feature stays dark by default', () => {
    expect(knowledgeQualityEnabled()).toBe(false);
  });
});
