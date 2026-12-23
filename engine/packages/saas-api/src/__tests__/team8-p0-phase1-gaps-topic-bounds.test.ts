/**
 * Team 8 — P0 Phase 1 unbounded-work bounds, next slice (2026-12-23
 * 16:32 PKT supervisor allotment, flag BURFLOW_KNOWLEDGE_QUALITY OFF,
 * dark; no push/PR/deploy/env/login/checkout/Whop).
 *
 * Two remaining unbounded-work spots in the same class as the SQL
 * read-bounds stack (design-decision items — docRepo countByStatus,
 * cluster race, record idempotency, live admin write-cap — untouched):
 *  1. rankedKnowledgeGapsPage{,Async} fetched examples with one query
 *     PER GAP on the returned page: limit clamps to 100, so one
 *     dashboard load ran up to 100 examples queries (awaited serially
 *     on the async pool path) after the ranked aggregate.
 *  2. deriveUnansweredTopic scanned the WHOLE question: topic regexes
 *     over the full string, then toLowerCase + replace + split +
 *     filter over every word. capture/captureAsync pass the question
 *     uncapped (admin POST /unanswered/record, JSON limit 10mb), so
 *     one record paid multi-megabyte string work (several full copies
 *     + a million-entry word array) to derive a <=100-char topic.
 * Fix: one batched examples query per page (ROW_NUMBER partition,
 * newest 3 per cluster, tenant-scoped — SQLite/Postgres identical),
 * and a 4,000-char topic scan cap (QUESTION_SCAN_MAX precedent in
 * turn-signals; legitimate questions are <=500 stored / 4,000
 * MESSAGE_MAX, so normal topics are unchanged). No storage, flag or
 * response-shape change.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  AsyncSqliteDatabase,
  deriveUnansweredTopic,
} from '@conversation-engine/saas-core';
import {
  rankedKnowledgeGapsPage,
  rankedKnowledgeGapsPageAsync,
} from '../services/knowledge-quality/knowledge-quality-store';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const NOW = '2026-12-23T16:32:00.000Z';
let db: any;
let asyncDb: any;

function seedTenant(id: string) {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, NOW, NOW);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, NOW, NOW);
}

/** Cluster with `open` unresolved questions, newest last (q index). */
function seedCluster(tenantId: string, topic: string, open: number): string {
  const clusterId = `cluster-${tenantId}-${topic}`;
  db.prepare(
    'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, 0.1, ?, ?)',
  ).run(clusterId, tenantId, topic, `${topic}?`, open, NOW, NOW);
  for (let i = 0; i < open; i++) {
    const created = `2026-12-2${i}T00:00:00.000Z`;
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?)',
    ).run(`q-${clusterId}-${i}`, tenantId, 'conv-x', `${topic} question ${i}?`, 'unanswered', 'none', clusterId, created);
  }
  return clusterId;
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('ranked gaps examples: one batched query per page, not one per gap', () => {
  it('sync page of 20 gaps runs a single examples query, values unchanged', () => {
    for (let i = 0; i < 20; i++) seedCluster(TENANT_A, `topic${i}`, 5);
    // Cross-tenant row pointing at tenant A's cluster id must never
    // appear in A's examples (tenant filter in the batched query).
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?)',
    ).run('q-foreign', TENANT_B, 'conv-b', 'foreign leak question?', 'unanswered', 'none', `cluster-${TENANT_A}-topic0`, '2026-12-29T00:00:00.000Z');

    const sqls: string[] = [];
    const orig = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      sqls.push(sql);
      return orig(sql);
    };
    const page = rankedKnowledgeGapsPage(db, TENANT_A, { limit: 20 });
    db.prepare = orig;

    expect(page.gaps).toHaveLength(20);
    const exampleQueries = sqls.filter(
      (s) => /FROM unanswered_questions/.test(s) && /substr\(question/.test(s),
    );
    expect(exampleQueries).toHaveLength(1);
    for (const gap of page.gaps) {
      // Newest 3 open questions, newest first — same as the per-gap
      // ORDER BY created_at DESC LIMIT 3 it replaces.
      expect(gap.exampleQuestions).toEqual([
        `${gap.topic} question 4?`,
        `${gap.topic} question 3?`,
        `${gap.topic} question 2?`,
      ]);
      expect(gap.exampleQuestionsTruncated).toBe(true); // 5 open > 3 shown
      expect(gap.exampleQuestions.join(' ')).not.toContain('foreign');
    }
  });

  it('async page of 20 gaps runs a single examples query', async () => {
    for (let i = 0; i < 20; i++) seedCluster(TENANT_A, `topic${i}`, 4);
    const sqls: string[] = [];
    const origQuery = asyncDb.query.bind(asyncDb);
    asyncDb.query = async (sql: string, params?: unknown[]) => {
      sqls.push(sql);
      return origQuery(sql, params);
    };
    const page = await rankedKnowledgeGapsPageAsync(asyncDb, TENANT_A, { limit: 20 });
    expect(page.gaps).toHaveLength(20);
    const exampleQueries = sqls.filter(
      (s) => /FROM unanswered_questions/.test(s) && /substr\(question/.test(s),
    );
    expect(exampleQueries).toHaveLength(1);
    expect(page.gaps[0].exampleQuestions).toHaveLength(3);
  });

  it('resolved excluded, over-cap question still flags truncation, empty page = no examples query', () => {
    const clusterId = seedCluster(TENANT_A, 'shipping', 1);
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at, resolved_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?, ?)',
    ).run('q-resolved', TENANT_A, 'conv-x', 'resolved newest?', 'unanswered', 'resolved', clusterId, '2026-12-29T00:00:00.000Z', NOW);
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, 0.1, ?, ?, ?, ?)',
    ).run('q-huge', TENANT_A, 'conv-x', 'h'.repeat(5_000), 'unanswered', 'none', clusterId, '2026-12-28T00:00:00.000Z');

    const [gap] = rankedKnowledgeGapsPage(db, TENANT_A, { limit: 5 }).gaps;
    expect(gap.exampleQuestions).toHaveLength(2);
    expect(gap.exampleQuestions[0]).toHaveLength(500);
    expect(gap.exampleQuestions[1]).toBe('shipping question 0?');
    expect(gap.exampleQuestionsTruncated).toBe(true);

    const sqls: string[] = [];
    const orig = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      sqls.push(sql);
      return orig(sql);
    };
    const empty = rankedKnowledgeGapsPage(db, TENANT_B, { limit: 5 });
    db.prepare = orig;
    expect(empty.gaps).toEqual([]);
    expect(sqls.filter((s) => /substr\(question/.test(s))).toHaveLength(0);
  });
});

describe('deriveUnansweredTopic scan is bounded', () => {
  it('multi-megabyte question derives fast, topic from the scanned head', () => {
    // ~10MB of words: the old derivation lower-cased, regex-replaced,
    // split and filtered all of it (~2M words) for a <=100-char topic.
    const huge = 'word '.repeat(2_000_000);
    const started = Date.now();
    const topic = deriveUnansweredTopic(huge);
    const elapsed = Date.now() - started;
    expect(topic).toBe('word word');
    expect(elapsed).toBeLessThan(200);
  });

  it('normal topics unchanged; keyword past the scan cap is not scanned', () => {
    expect(deriveUnansweredTopic('How much does shipping cost?')).toBe('shipping');
    expect(deriveUnansweredTopic('purple elephant dancing')).toBe('purple elephant');
    expect(deriveUnansweredTopic('z'.repeat(50_000)).length).toBeLessThanOrEqual(100);
    expect(deriveUnansweredTopic('')).toBe('general');
    // Keyword only after 4,000 chars of filler: outside the scan cap,
    // so the fallback head words win (documented bound, same shape as
    // classifyTurn QUESTION_SCAN_MAX).
    expect(deriveUnansweredTopic(`${'filler '.repeat(1_000)}shipping`)).toBe('filler filler');
  });
});
