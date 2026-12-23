/**
 * Team 8 — P0 Phase 1 read/compute bounds, next slice (2026-12-23 14:32
 * PKT supervisor allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF, dark).
 *
 * Two remaining unbounded-work spots in the same class as the SQL
 * read-bounds stack:
 *  1. classifyTurn wrong-price cross-check was mentioned x verified x
 *     qty(10) with a fresh [1..10] array per pair. Inputs are capped
 *     (response scan 20k chars => ~3.3k mentioned prices, verified list
 *     1,000) but the PRODUCT is ~33M iterations on the chat hot path
 *     (flag ON = every recorded turn) for one pathological reply.
 *  2. UnansweredQuestionRepository.getStats ran three separate
 *     aggregate scans of the tenant's unanswered_questions (total /
 *     resolved / avg confidence) plus top-topic plus trend — five
 *     queries, three full tenant scans, per dashboard stats load. And
 *     its trend query was ORDER BY date ASC LIMIT 30: the LIMIT bound
 *     the OLDEST 30 days, so once a tenant had >30 days of gaps the
 *     "trend" froze on its first month forever.
 * Fix: sorted verified multiples + binary search (exact <0.01
 * tolerance semantics preserved), one combined aggregate query, trend
 * = newest 30 days returned ascending. No storage or flag change.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  UnansweredQuestionRepository,
} from '@conversation-engine/saas-core';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';

const TENANT_A = 'tenant-a';
const NOW = '2026-12-23T14:32:00.000Z';
let db: any;

function seedTenant(id: string) {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, NOW, NOW);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, NOW, NOW);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
});

describe('classifyTurn price cross-check is not quadratic', () => {
  it('worst-case capped inputs classify fast (mentioned x verified)', () => {
    // 20k-char scan cap full of prices (~3.3k mentioned) against the
    // full 1,000-entry verified set, none matching: the old nested
    // loop did ~33M pair checks with an array alloc per pair.
    const verifiedPrices = Array.from({ length: 1_000 }, (_, i) => 10_000 + i);
    const started = Date.now();
    const s = classifyTurn({
      question: 'price?',
      responseText: '$9999 '.repeat(4_000),
      verifiedPrices,
    });
    const elapsed = Date.now() - started;
    expect(s.flags.wrongPrice).toBe(true);
    expect(s.unverifiedPrices.length).toBeGreaterThan(3_000);
    expect(elapsed).toBeLessThan(200);
  });

  it('exact multiples and <0.01 tolerance semantics unchanged', () => {
    const s = classifyTurn({
      question: 'price?',
      // 119.90 = 2 x 59.95 (verified total), 59.96 within 0.01 of the
      // 59.954 verified price, 59.94 is 0.014 away (unverified),
      // 79.95 matches nothing; duplicate unverified kept, order kept.
      responseText: 'Total A$119.90, single A$59.96, other A$59.94, deal A$79.95, again A$79.95.',
      verifiedPrices: [59.95, 59.954],
    });
    expect(s.unverifiedPrices).toEqual([59.94, 79.95, 79.95]);
    expect(s.flags.wrongPrice).toBe(true);
  });

  it('all-verified reply stays unflagged', () => {
    const s = classifyTurn({
      question: 'price?',
      responseText: 'Vest A$59.95, two for A$119.90, ten for A$599.50.',
      verifiedPrices: [59.95],
    });
    expect(s.unverifiedPrices).toEqual([]);
    expect(s.flags.wrongPrice).toBe(false);
  });
});

describe('getStats aggregates in one scan; trend is the newest 30 days', () => {
  function seedQuestion(id: string, createdAt: string, resolvedAt: string | null, confidence = 0.2) {
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at, resolved_at)
       VALUES (?, ?, 'conv-1', 'q?', ?, 'unanswered', 'none', NULL, ?, ?)`,
    ).run(id, TENANT_A, confidence, createdAt, resolvedAt);
  }

  it('total/resolved/avg come from a single aggregate query, values unchanged', () => {
    seedQuestion('uq-1', '2026-12-20T00:00:00.000Z', null, 0.2);
    seedQuestion('uq-2', '2026-12-21T00:00:00.000Z', '2026-12-22T00:00:00.000Z', 0.4);
    seedQuestion('uq-3', '2026-12-22T00:00:00.000Z', null, 0.6);
    const sqls: string[] = [];
    const orig = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      sqls.push(sql);
      return orig(sql);
    };
    const stats = new UnansweredQuestionRepository(db).getStats(TENANT_A);
    expect(stats.totalUnanswered).toBe(3);
    expect(stats.unresolvedCount).toBe(2);
    expect(stats.resolvedCount).toBe(1);
    expect(stats.avgConfidence).toBeCloseTo(0.4);
    expect(stats.resolutionRate).toBeCloseTo(100 / 3);
    const aggregates = sqls.filter(
      (s) => /FROM unanswered_questions/.test(s) && /AVG\(confidence\)/.test(s),
    );
    expect(aggregates).toHaveLength(1);
    // The one aggregate also computes total + resolved (no extra scans).
    expect(aggregates[0]).toMatch(/COUNT\(\*\)/);
    expect(aggregates[0]).toMatch(/resolved_at IS NOT NULL/);
    const questionScans = sqls.filter((s) => /FROM unanswered_questions/.test(s));
    expect(questionScans.length).toBeLessThanOrEqual(2); // aggregate + trend
  });

  it('trend returns the newest 30 days ascending, not the oldest 30', () => {
    // 40 consecutive days of gaps: 2026-11-01 .. 2026-12-10.
    for (let i = 0; i < 40; i++) {
      const day = new Date(Date.UTC(2026, 10, 1 + i)).toISOString();
      seedQuestion(`uq-day-${i}`, day, null);
    }
    const stats = new UnansweredQuestionRepository(db).getStats(TENANT_A);
    expect(stats.trend).toHaveLength(30);
    expect(stats.trend[0].date).toBe('2026-11-11');
    expect(stats.trend[29].date).toBe('2026-12-10');
    const dates = stats.trend.map((t: any) => t.date);
    expect(dates).toEqual([...dates].sort());
    expect(stats.trend.every((t: any) => t.count === 1)).toBe(true);
  });

  it('trend under 30 days unchanged (all days ascending)', () => {
    seedQuestion('uq-a', '2026-12-20T00:00:00.000Z', null);
    seedQuestion('uq-b', '2026-12-20T01:00:00.000Z', null);
    seedQuestion('uq-c', '2026-12-22T00:00:00.000Z', null);
    const stats = new UnansweredQuestionRepository(db).getStats(TENANT_A);
    expect(stats.trend).toEqual([
      { date: '2026-12-20', count: 2 },
      { date: '2026-12-22', count: 1 },
    ]);
  });
});
