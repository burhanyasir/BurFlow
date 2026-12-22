/**
 * Team 8 — P0 Phase 1 recordTurnQuality write-path audit (2026-12-22,
 * wired-dark). Previous rounds bounded every READ back; the WRITE path
 * itself was never audited:
 *  - tenantId / conversationId were only truthiness-checked: a 100k-char
 *    (or numeric / whitespace) id was stored verbatim in
 *    conversation_quality_turns (+ unanswered_questions on gap turns),
 *    indexed, and echoed uncapped by worstConversations. Ids must be
 *    REJECTED over the route path-id cap (128; real ids are UUIDs /
 *    tenant slugs), never truncated — truncation would merge distinct
 *    conversations/tenants into one bucket.
 *  - classifyTurn assumed well-typed, bounded input: non-string
 *    question/responseText/businessType, non-array verifiedPrices /
 *    foreignBusinessNames, or numeric foreign names threw TypeError;
 *    an unbounded responseText was regex-scanned ~20x, price-extracted
 *    without limit, and lower-cased once per foreign name
 *    (O(names x response)); verifiedPrices x mentioned x 10 was
 *    unbounded. Classification work is now capped (question scan =
 *    MESSAGE_MAX, response scan = OWNER_ANSWER_MAX precedent) and
 *    malformed fields degrade to empty instead of throwing into the
 *    fire-and-forget recorder.
 * Pinned already-correct: stored question <= 500 on both rows, cluster
 * question_pattern <= 200, topic is a per-vertical enum (never derived
 * from raw question text), score/flags bounded.
 * Fix stays local, flag OFF, no migration.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  recordTurnQuality,
  recordTurnQualityAsync,
  ensureKnowledgeQualitySchema,
} from '../services/knowledge-quality/knowledge-quality-store';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';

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

const DECLINE = 'That is not listed here, so I will not guess.';
const gapInput = {
  tenantId: TENANT_A,
  conversationId: 'conv-1',
  question: 'Do you ship to Perth and how long does delivery take?',
  responseText: DECLINE,
  businessType: 'ecommerce store',
};

function rowCounts() {
  ensureKnowledgeQualitySchema(db);
  const q = db.prepare('SELECT COUNT(*) AS n FROM conversation_quality_turns').get();
  const gaps = db.prepare('SELECT COUNT(*) AS n FROM unanswered_questions').get();
  const clusters = db.prepare('SELECT COUNT(*) AS n FROM unanswered_question_clusters').get();
  return { quality: Number(q.n), gaps: Number(gaps.n), clusters: Number(clusters.n) };
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('record write audit — id bounds (reject, never truncate)', () => {
  it('sync: over-long conversationId throws before any row is written', () => {
    expect(() =>
      recordTurnQuality(db, { ...gapInput, conversationId: 'c'.repeat(100_000) }),
    ).toThrow(/conversationId/);
    expect(rowCounts()).toEqual({ quality: 0, gaps: 0, clusters: 0 });
  });

  it('async: over-long tenantId throws before any row is written', async () => {
    await expect(
      recordTurnQualityAsync(asyncDb, { ...gapInput, tenantId: 't'.repeat(129) }),
    ).rejects.toThrow(/tenantId/);
    expect(rowCounts()).toEqual({ quality: 0, gaps: 0, clusters: 0 });
  });

  it('non-string and whitespace-only ids are rejected, not stored/coerced', async () => {
    expect(() => recordTurnQuality(db, { ...gapInput, conversationId: 42 as any })).toThrow(
      /conversationId is required/,
    );
    expect(() => recordTurnQuality(db, { ...gapInput, tenantId: '   ' })).toThrow(
      /tenantId is required/,
    );
    await expect(
      recordTurnQualityAsync(asyncDb, { ...gapInput, conversationId: { id: 1 } as any }),
    ).rejects.toThrow(/conversationId is required/);
    expect(rowCounts()).toEqual({ quality: 0, gaps: 0, clusters: 0 });
  });

  it('boundary: exactly-128-char ids still record (sync + async parity)', async () => {
    const conv128 = 'c'.repeat(128);
    const sync = recordTurnQuality(db, { ...gapInput, conversationId: conv128 });
    expect(sync.gapQuestionId).toBeTruthy();
    const asyncR = await recordTurnQualityAsync(asyncDb, {
      ...gapInput,
      conversationId: 'd'.repeat(128),
    });
    expect(asyncR.gapQuestionId).toBeTruthy();
    expect(rowCounts()).toEqual({ quality: 2, gaps: 2, clusters: 1 });
  });
});

describe('record write audit — classification input hardening', () => {
  it('classifyTurn degrades malformed fields to empty instead of throwing', () => {
    const s = classifyTurn({
      question: 42 as any,
      responseText: null as any,
      businessType: { type: 'clinic' } as any,
      verifiedPrices: 'not-an-array' as any,
      foreignBusinessNames: [42, null, 'Other Shop'] as any,
    });
    expect(s.topic).toBe('general');
    expect(s.isKnowledgeGap).toBe(false);
    expect(s.flags.leak).toBe(false);
    expect(s.unverifiedPrices).toEqual([]);
  });

  it('response scan is bounded: prices beyond the scan cap are not extracted', () => {
    // ~100k chars of unverified prices; only the bounded head is scanned,
    // so the returned list (and the verified-set cross-check) stays small.
    const s = classifyTurn({
      question: 'price?',
      responseText: '$9999 '.repeat(20_000),
      verifiedPrices: [10],
    });
    expect(s.flags.wrongPrice).toBe(true);
    expect(s.unverifiedPrices.length).toBeLessThanOrEqual(4_000);
  });

  it('foreign-name scan is bounded: names past the cap are not checked', () => {
    const names = Array.from({ length: 5_000 }, (_, i) => `Zqx${i}Wobble`);
    const s = classifyTurn({
      question: 'hello',
      responseText: 'Try Zqx4999Wobble instead.',
      foreignBusinessNames: names,
    });
    expect(s.flags.leak).toBe(false);
    const within = classifyTurn({
      question: 'hello',
      responseText: 'Try Zqx3Wobble instead.',
      foreignBusinessNames: names,
    });
    expect(within.flags.leak).toBe(true);
  });
});

describe('record write audit — stored sizes already bounded (pinned)', () => {
  it('huge gap question stores <=500 question / <=200 pattern / enum topic', () => {
    const r = recordTurnQuality(db, {
      ...gapInput,
      question: `shipping ${'x'.repeat(100_000)}`,
    });
    expect(r.signals.topic).toBe('shipping');
    const turn = db.prepare('SELECT * FROM conversation_quality_turns').get();
    expect(turn.question.length).toBeLessThanOrEqual(500);
    expect(turn.topic).toBe('shipping');
    const gap = db.prepare('SELECT * FROM unanswered_questions').get();
    expect(gap.question.length).toBeLessThanOrEqual(500);
    const cluster = db.prepare('SELECT * FROM unanswered_question_clusters').get();
    expect(cluster.question_pattern.length).toBeLessThanOrEqual(200);
    expect(cluster.topic.length).toBeLessThanOrEqual(100);
  });
});
