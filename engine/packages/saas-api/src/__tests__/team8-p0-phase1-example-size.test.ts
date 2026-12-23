/**
 * Team 8 — P0 Phase 1 example-size remaining read paths (2026-12-22,
 * wired-dark, flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Previous run capped draftKbSuggestion{,Async} examples at 500/example
 * (db965c1): visitor capture slices to 500, but admin-only
 * POST /unanswered/record stores req.body.question uncapped (JSON limit
 * 10mb), so rows in unanswered_questions can be ~10MB each regardless of
 * writer. The same rows are read back verbatim on three remaining paths:
 *  1. rankedKnowledgeGaps{,Async} exampleQuestions — up to limit(100)
 *     clusters x 3 examples in ONE dashboard response (~3GB worst case
 *     from 300 admin-recorded rows, realistically a multi-MB response
 *     and a frozen owner dashboard).
 *  2. approveKbSuggestion{,Async} examples handed to kbWriter — 3 x
 *     ~10MB embedded into the KB document content.
 *  3. kbWriter itself sliced example COUNT to 3 but not per-example
 *     length, so even a capped store left the last gate before
 *     chunk/embed work unbounded (owner-answer cap precedent: defense
 *     in depth at the writer).
 * Fix: reuse capExampleQuestions (500/example) on every store read of
 * unanswered_questions.question, and cap per-example length in
 * kbWriter before content assembly. Live admin endpoint untouched.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  AsyncSqliteDatabase,
  KnowledgeBaseRepository,
  KbDocumentRepository,
  KbChunkRepository,
  SubscriptionRepository,
} from '@conversation-engine/saas-core';
import {
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
  draftKbSuggestion,
  approveKbSuggestion,
  approveKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKbWriter } from '../services/knowledge-quality/kb-writer';

const TENANT_A = 'tenant-a';
const NOW = new Date('2026-12-22T06:32:00.000Z');
const HUGE = 'x'.repeat(50_000);
let db: any;
let asyncDb: any;

function seedTenant(id: string) {
  const now = NOW.toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

/** One cluster whose 3 open questions are 50k each (admin-record shape). */
function seedHugeCluster(clusterId = 'cluster-huge', topic = 'shipping') {
  const now = NOW.toISOString();
  db.prepare(
    `INSERT INTO unanswered_question_clusters
       (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
     VALUES (?, ?, ?, 'q', 3, 0.1, ?, ?)`,
  ).run(clusterId, TENANT_A, topic, now, now);
  for (let i = 0; i < 3; i++) {
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
       VALUES (?, ?, 'conv-huge', ?, 0.1, 'unanswered', 'none', ?, ?)`,
    ).run(`uq-${clusterId}-${i}`, TENANT_A, HUGE, clusterId, now);
  }
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('ranked gaps exampleQuestions are size-bounded', () => {
  it('sync: examples capped at capture size (500/example)', () => {
    seedHugeCluster();
    const gaps = rankedKnowledgeGaps(db, TENANT_A);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].exampleQuestions).toHaveLength(3);
    for (const q of gaps[0].exampleQuestions) expect(q.length).toBeLessThanOrEqual(500);
  });

  it('async: examples capped at capture size (500/example)', async () => {
    seedHugeCluster();
    const gaps = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].exampleQuestions).toHaveLength(3);
    for (const q of gaps[0].exampleQuestions) expect(q.length).toBeLessThanOrEqual(500);
  });

  it('whole page bounded: 5 huge clusters at limit 100 stay small', () => {
    for (let i = 0; i < 5; i++) seedHugeCluster(`cluster-${i}`, `topic-${i}`);
    const gaps = rankedKnowledgeGaps(db, TENANT_A, { limit: 100 });
    expect(gaps).toHaveLength(5);
    const total = gaps.reduce(
      (n, g) => n + g.exampleQuestions.reduce((m, q) => m + q.length, 0),
      0,
    );
    // 5 clusters x 3 examples x 500 — not 5 x 3 x 50k.
    expect(total).toBeLessThanOrEqual(5 * 3 * 500);
  });

  it('normal examples pass through unchanged', () => {
    const now = NOW.toISOString();
    db.prepare(
      `INSERT INTO unanswered_question_clusters
         (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at)
       VALUES ('cluster-ok', ?, 'shipping', 'q', 1, 0.1, ?, ?)`,
    ).run(TENANT_A, now, now);
    db.prepare(
      `INSERT INTO unanswered_questions
         (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at)
       VALUES ('uq-ok', ?, 'conv-1', 'How long does shipping to Sydney take?', 0.1, 'unanswered', 'none', 'cluster-ok', ?)`,
    ).run(TENANT_A, now);
    const gaps = rankedKnowledgeGaps(db, TENANT_A);
    expect(gaps[0].exampleQuestions).toEqual(['How long does shipping to Sydney take?']);
  });
});

describe('approve hands kbWriter size-bounded examples', () => {
  it('sync: kbWriter receives examples capped at 500', async () => {
    seedHugeCluster();
    const draft = draftKbSuggestion(db, TENANT_A, 'cluster-huge');
    let received: string[] = [];
    const result = await approveKbSuggestion(db, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Shipping takes 3-5 business days Australia-wide, free.',
      kbWriter: async (entry) => {
        received = entry.exampleQuestions;
      },
    });
    expect(result.resolvedQuestions).toBe(3);
    expect(received).toHaveLength(3);
    for (const q of received) expect(q.length).toBeLessThanOrEqual(500);
  });

  it('async: kbWriter receives examples capped at 500', async () => {
    seedHugeCluster();
    const draft = draftKbSuggestion(db, TENANT_A, 'cluster-huge');
    let received: string[] = [];
    const result = await approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Shipping takes 3-5 business days Australia-wide, free.',
      kbWriter: async (entry) => {
        received = entry.exampleQuestions;
      },
    });
    expect(result.resolvedQuestions).toBe(3);
    expect(received).toHaveLength(3);
    for (const q of received) expect(q.length).toBeLessThanOrEqual(500);
  });
});

describe('kbWriter caps per-example length at the last gate', () => {
  it('huge examples direct to kbWriter: bounded chunks and embed input', async () => {
    const kbRepo = new KnowledgeBaseRepository(db);
    const docRepo = new KbDocumentRepository(db);
    const chunkRepo = new KbChunkRepository(db);
    const subRepo = new SubscriptionRepository(db);
    const embedInputs: string[] = [];
    const writer = createKbWriter({
      db,
      kbRepo,
      docRepo,
      chunkRepo,
      subRepo,
      embedTexts: async (texts: string[]) => {
        embedInputs.push(...texts);
        return texts.map(() => [0.1, 0.2, 0.3]);
      },
    });
    await writer({
      tenantId: TENANT_A,
      suggestionId: 'sugg-huge',
      title: 'Shipping times',
      answer: 'Shipping takes 3-5 business days Australia-wide and is free.',
      topic: 'shipping',
      exampleQuestions: [HUGE, HUGE, HUGE],
    });
    const chunks = db
      .prepare('SELECT content FROM kb_chunks WHERE tenant_id = ?')
      .all(TENANT_A) as any[];
    expect(chunks.length).toBeGreaterThan(0);
    // Title + 3 capped examples + answer, chunked at 1200/100: a couple
    // of chunks, nowhere near 150k chars of chunk/embed work.
    const totalContent = chunks.reduce((n, c) => n + c.content.length, 0);
    expect(totalContent).toBeLessThan(4_000);
    expect(chunks.length).toBeLessThanOrEqual(3);
    for (const t of embedInputs) expect(t.length).toBeLessThanOrEqual(1_300);
    expect(embedInputs.join('').length).toBeLessThan(4_000);
    // The owner's actual answer still lands.
    expect(chunks.map((c) => c.content).join('\n')).toContain('3-5 business days');
  });

  it('count cap applies BEFORE per-example work: scan stops at 3 valid', async () => {
    // Supervisor 2026-12-23 06:32 PKT re-audit of this class: ranked gaps
    // (GAP_EXAMPLES_SQL substr+LIMIT 3) and approve/draft (EXAMPLES_SQL
    // substr+LIMIT 3, capExampleQuestions) were already capped, but
    // kbWriter applied its count cap LAST — filter/map(trim+slice) over
    // the WHOLE array, then slice(0, 3). An unbounded exampleQuestions
    // array (any future/direct caller, not the SQL-bounded store) paid
    // trim+copy work for every element before the cap discarded them.
    // Getter elements past the 3rd valid example prove the scan stops:
    // touching them at all is the bug.
    const writer = createKbWriter({
      db,
      kbRepo: new KnowledgeBaseRepository(db),
      docRepo: new KbDocumentRepository(db),
      chunkRepo: new KbChunkRepository(db),
      subRepo: new SubscriptionRepository(db),
      embedTexts: async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3]),
    });
    let touchedBeyondCap = 0;
    const examples: any[] = [42, '   ', ' How long does shipping take? ', HUGE, 'Do you ship to Sydney?'];
    for (let i = 0; i < 5; i++) {
      Object.defineProperty(examples, examples.length, {
        enumerable: true,
        get() {
          touchedBeyondCap++;
          return HUGE;
        },
      });
    }
    await writer({
      tenantId: TENANT_A,
      suggestionId: 'sugg-count-cap',
      title: 'Shipping times',
      answer: 'Shipping takes 3-5 business days Australia-wide and is free.',
      topic: 'shipping',
      exampleQuestions: examples,
    });
    expect(touchedBeyondCap).toBe(0);
    const content = (db
      .prepare('SELECT content FROM kb_chunks WHERE tenant_id = ?')
      .all(TENANT_A) as any[]).map((c) => c.content).join('\n');
    // First 3 VALID examples kept, in order, invalid/blank skipped —
    // same selection the old filter/map/slice produced.
    expect(content).toContain('How long does shipping take?');
    expect(content).toContain('Do you ship to Sydney?');
    expect(content.length).toBeLessThan(4_000);
  });
});
