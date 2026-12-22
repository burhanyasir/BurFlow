/**
 * Team 8 — P0 Phase 1 qualitySummary window consistency + draft example
 * size (2026-12-22, wired-dark, flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Audit finding 1 (window mismatch): qualitySummary{,Async} aggregates and
 * worst-conversation SELECTION are window-filtered (created_at >= since),
 * but each worst entry was then re-aggregated ALL-TIME via
 * conversationQuality{,Async}. A conversation that was terrible last
 * month and perfect this week showed up in the 7-day summary with its
 * all-time score/turnCount/flags — contradicting the summary totals
 * above it, inflating flags with out-of-window turns, and making the
 * "worst first" list look unsorted (ordered by window AVG, displayed
 * all-time AVG). Fix: worst entries aggregate over the SAME window, in
 * the same GROUP BY query (also drops the ≤50-query N+1). Standalone
 * conversationQuality{,Async} (per-chat badge) stays all-time.
 *
 * Audit finding 2 (draft example size): visitor capture paths cap the
 * question at 500 chars, but rows can also arrive uncapped (admin-only
 * POST /unanswered/record passes req.body.question straight to
 * UnansweredQuestionRepository.capture, JSON body limit 10mb). Draft
 * embedded 3 examples verbatim into the stored suggestion description
 * and the response — up to ~30MB from one draft click. Fix: examples
 * are capped at 500 chars at read time in draftKbSuggestion{,Async},
 * regardless of which writer stored the row.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  ensureKnowledgeQualitySchema,
  conversationQuality,
  conversationQualityAsync,
  qualitySummary,
  qualitySummaryAsync,
  draftKbSuggestion,
  draftKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';

const TENANT_A = 'tenant-a';
const NOW = new Date('2026-12-22T04:32:00.000Z');
let db: any;
let asyncDb: any;
let seq = 0;

function seedTenant(id: string) {
  const now = NOW.toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

function seedTurn(
  conversationId: string,
  daysAgo: number,
  score: number,
  flags: { leak?: number; gap?: number } = {},
) {
  const createdAt = new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();
  db.prepare(
    `INSERT INTO conversation_quality_turns
       (id, tenant_id, conversation_id, question, topic, score,
        flag_unavailable, flag_decline_in_scope, flag_wrong_price, flag_leak,
        is_knowledge_gap, created_at)
     VALUES (?, ?, ?, 'q', 'general', ?, 0, 0, 0, ?, ?, ?)`,
  ).run(`turn-${seq++}`, TENANT_A, conversationId, score, flags.leak ?? 0, flags.gap ?? 0, createdAt);
}

/** conv-recovered: awful 30d ago (10 turns, score 0, leak+gap each),
 *  perfect this week (1 turn, score 100). conv-bad-now: 2 turns this
 *  week, score 10. In a 7-day window only 3 turns exist. */
function seedWindowScenario() {
  ensureKnowledgeQualitySchema(db);
  for (let i = 0; i < 10; i++) seedTurn('conv-recovered', 30, 0, { leak: 1, gap: 1 });
  seedTurn('conv-recovered', 1, 100);
  seedTurn('conv-bad-now', 1, 10);
  seedTurn('conv-bad-now', 2, 10);
}

function expectWindowConsistent(summary: any) {
  expect(summary.days).toBe(7);
  expect(summary.turnCount).toBe(3);
  expect(summary.flags.leak).toBe(0);
  expect(summary.knowledgeGapTurns).toBe(0);
  // Worst first by WINDOW score, and displayed numbers are window numbers.
  expect(summary.worstConversations.map((c: any) => c.conversationId)).toEqual([
    'conv-bad-now',
    'conv-recovered',
  ]);
  const recovered = summary.worstConversations[1];
  expect(recovered.turnCount).toBe(1);
  expect(recovered.score).toBe(100);
  expect(recovered.flags.leak).toBe(0);
  expect(recovered.knowledgeGapTurns).toBe(0);
  const badNow = summary.worstConversations[0];
  expect(badNow.turnCount).toBe(2);
  expect(badNow.score).toBe(10);
  // Displayed order matches displayed scores (no phantom unsorted list).
  const scores = summary.worstConversations.map((c: any) => c.score);
  expect(scores).toEqual([...scores].sort((a, b) => a - b));
  // Worst entries never exceed the summary totals they sit under.
  const worstTurns = summary.worstConversations.reduce((n: number, c: any) => n + c.turnCount, 0);
  expect(worstTurns).toBeLessThanOrEqual(summary.turnCount);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
  seq = 0;
});

describe('qualitySummary worst list uses the summary window', () => {
  it('sync: out-of-window turns do not leak into worst entries', () => {
    seedWindowScenario();
    expectWindowConsistent(qualitySummary(db, TENANT_A, { days: 7, now: NOW }));
  });

  it('async: out-of-window turns do not leak into worst entries', async () => {
    seedWindowScenario();
    expectWindowConsistent(await qualitySummaryAsync(asyncDb, TENANT_A, { days: 7, now: NOW }));
  });

  it('standalone conversationQuality badge stays all-time (unchanged semantics)', async () => {
    seedWindowScenario();
    const badge = conversationQuality(db, TENANT_A, 'conv-recovered');
    expect(badge?.turnCount).toBe(11);
    expect(badge?.flags.leak).toBe(10);
    const badgeAsync = await conversationQualityAsync(asyncDb, TENANT_A, 'conv-recovered');
    expect(badgeAsync?.turnCount).toBe(11);
    expect(badgeAsync?.flags.leak).toBe(10);
  });

  it('a wider window includes the old turns in worst entries too', () => {
    seedWindowScenario();
    const summary = qualitySummary(db, TENANT_A, { days: 90, now: NOW });
    expect(summary.turnCount).toBe(13);
    const recovered = summary.worstConversations.find(
      (c: any) => c.conversationId === 'conv-recovered',
    );
    expect(recovered?.turnCount).toBe(11);
    expect(recovered?.flags.leak).toBe(10);
  });
});

describe('draft example size is bounded regardless of the row writer', () => {
  const HUGE = 'x'.repeat(50_000);

  function seedHugeCluster() {
    const now = NOW.toISOString();
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cluster-huge', ?, 'shipping', 'q', 3, 0.1, ?, ?)`,
    ).run(TENANT_A, now, now);
    for (let i = 0; i < 3; i++) {
      db.prepare(
        `INSERT INTO unanswered_questions
           (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
         VALUES (?, ?, 'conv-huge', ?, 0.1, 'unanswered', 'none', 'cluster-huge', ?)`,
      ).run(`uq-huge-${i}`, TENANT_A, HUGE, now);
    }
  }

  it('sync: description and examples capped at capture size (500/example)', () => {
    seedHugeCluster();
    const draft = draftKbSuggestion(db, TENANT_A, 'cluster-huge');
    expect(draft.exampleQuestions).toHaveLength(3);
    for (const q of draft.exampleQuestions) expect(q.length).toBeLessThanOrEqual(500);
    // 3 capped examples + topic + fixed copy — nowhere near 150k.
    expect(draft.description.length).toBeLessThan(2_500);
    const stored = db
      .prepare('SELECT description FROM knowledge_suggestions WHERE id = ?')
      .get(draft.suggestionId);
    expect(stored.description.length).toBeLessThan(2_500);
  });

  it('async: description and examples capped at capture size (500/example)', async () => {
    seedHugeCluster();
    const draft = await draftKbSuggestionAsync(asyncDb, TENANT_A, 'cluster-huge');
    expect(draft.exampleQuestions).toHaveLength(3);
    for (const q of draft.exampleQuestions) expect(q.length).toBeLessThanOrEqual(500);
    expect(draft.description.length).toBeLessThan(2_500);
  });
});
