/**
 * Team 8 — P0 Phase 1 write-path consistency (2026-12-22, wired-dark,
 * flag OFF). Two remaining pieces of the recordTurnQuality / kbWriter
 * blocker that are provable flag-OFF without a migration or a new KB
 * write path:
 *  - Partial write: the quality row was inserted first with
 *    is_knowledge_gap=1, then cluster/question capture could fail and
 *    leave a gap flag with no gap row (and an incremented/orphan
 *    cluster). No transaction wrapper exists on the async pool
 *    interface, so the fix is best-effort compensation: reset the gap
 *    flag (the quality score itself is real and stays), undo the
 *    cluster increment / drop a newly-created empty cluster, rethrow.
 *  - kbWriter last gate: malformed entry fields threw TypeError
 *    (numeric tenantId/answer/title, non-array exampleQuestions),
 *    non-string examples were String()-coerced into the KB document
 *    ("[object Object]"), and tenantId/suggestionId were unbounded —
 *    an over-long suggestionId became a huge LIKE needle in the dedupe
 *    lookup and was stored in every chunk's metadata. Ids over the
 *    128 record cap are REJECTED, never truncated (truncation could
 *    false-dedupe two different suggestions into one).
 * Still blocked (needs migration/design, not guessed here): cluster
 * race across instances (unique tenant+topic index + dedupe first),
 * true atomicity (pool transaction), turn idempotency (chat-side
 * turn/message id), prod migration 025 verification.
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
  recordTurnQuality,
  recordTurnQualityAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKbWriter } from '../services/knowledge-quality/kb-writer';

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

const gapInput = {
  tenantId: TENANT_A,
  conversationId: 'conv-1',
  question: 'Do you ship to Perth and how long does delivery take?',
  responseText: 'That is not listed here, so I will not guess.',
  businessType: 'ecommerce store',
};

/** Sync db wrapper that fails only the gap-question insert. */
function failingGapDb() {
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => {
      if (/INSERT INTO unanswered_questions/i.test(sql)) {
        return {
          run: () => { throw new Error('gap insert failed'); },
          get: () => { throw new Error('gap insert failed'); },
          all: () => { throw new Error('gap insert failed'); },
        };
      }
      return db.prepare(sql);
    },
  };
}

/** Async db wrapper that fails only the gap-question insert. */
function failingGapAsyncDb() {
  return {
    exec: (sql: string) => asyncDb.exec(sql),
    query: (sql: string, p?: unknown[]) => asyncDb.query(sql, p),
    get: (sql: string, p?: unknown[]) => asyncDb.get(sql, p),
    run: (sql: string, p?: unknown[]) => {
      if (/INSERT INTO unanswered_questions/i.test(sql)) {
        return Promise.reject(new Error('gap insert failed'));
      }
      return asyncDb.run(sql, p);
    },
  };
}

function state() {
  const turns = db
    .prepare('SELECT is_knowledge_gap FROM conversation_quality_turns ORDER BY created_at, rowid')
    .all();
  const gaps = db.prepare('SELECT COUNT(*) AS n FROM unanswered_questions').get();
  const clusters = db
    .prepare('SELECT occurrence_count, avg_confidence, last_occurrence_at FROM unanswered_question_clusters')
    .all();
  return { turns, gaps: Number(gaps.n), clusters };
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('record partial-write compensation (sync + async twins)', () => {
  it('sync: gap insert failure resets gap flag, drops orphan cluster, rethrows', () => {
    expect(() => recordTurnQuality(failingGapDb() as any, gapInput)).toThrow(/gap insert failed/);
    const s = state();
    expect(s.turns).toEqual([{ is_knowledge_gap: 0 }]);
    expect(s.gaps).toBe(0);
    expect(s.clusters).toEqual([]);
  });

  it('sync: existing cluster increment is undone when the gap insert fails', () => {
    recordTurnQuality(db, gapInput);
    const before = state().clusters[0];
    expect(before.occurrence_count).toBe(1);
    expect(() =>
      recordTurnQuality(failingGapDb() as any, { ...gapInput, conversationId: 'conv-2' }),
    ).toThrow(/gap insert failed/);
    const s = state();
    expect(s.turns.map((t: any) => t.is_knowledge_gap)).toEqual([1, 0]);
    expect(s.gaps).toBe(1);
    expect(s.clusters).toEqual([before]);
  });

  it('async: gap insert failure resets gap flag, drops orphan cluster, rethrows', async () => {
    await expect(recordTurnQualityAsync(failingGapAsyncDb() as any, gapInput)).rejects.toThrow(
      /gap insert failed/,
    );
    const s = state();
    expect(s.turns).toEqual([{ is_knowledge_gap: 0 }]);
    expect(s.gaps).toBe(0);
    expect(s.clusters).toEqual([]);
  });

  it('async: existing cluster increment is undone when the gap insert fails', async () => {
    await recordTurnQualityAsync(asyncDb, gapInput);
    const before = state().clusters[0];
    await expect(
      recordTurnQualityAsync(failingGapAsyncDb() as any, { ...gapInput, conversationId: 'conv-2' }),
    ).rejects.toThrow(/gap insert failed/);
    const s = state();
    expect(s.turns.map((t: any) => t.is_knowledge_gap)).toEqual([1, 0]);
    expect(s.gaps).toBe(1);
    expect(s.clusters).toEqual([before]);
  });
});

describe('kbWriter last-gate shape/id bounds', () => {
  const ENTRY = {
    tenantId: TENANT_A,
    suggestionId: 'sugg-1',
    title: 'Shipping times',
    answer: 'Shipping takes 3-5 business days Australia-wide and is free.',
    topic: 'shipping',
    exampleQuestions: ['How long does shipping take?'],
  };

  function makeWriter() {
    return createKbWriter({
      db,
      kbRepo: new KnowledgeBaseRepository(db),
      docRepo: new KbDocumentRepository(db),
      chunkRepo: new KbChunkRepository(db),
      subRepo: new SubscriptionRepository(db),
    });
  }

  function kbCounts() {
    const docs = db.prepare('SELECT COUNT(*) AS n FROM kb_documents').get();
    const chunks = db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get();
    const kbs = db.prepare('SELECT COUNT(*) AS n FROM knowledge_bases').get();
    return { docs: Number(docs.n), chunks: Number(chunks.n), kbs: Number(kbs.n) };
  }

  it('malformed entry/ids reject cleanly and write nothing', async () => {
    const writer = makeWriter();
    await expect(writer(null as any)).rejects.toThrow(/tenantId is required/);
    await expect(writer({ ...ENTRY, tenantId: 42 as any })).rejects.toThrow(/tenantId is required/);
    await expect(writer({ ...ENTRY, tenantId: 't'.repeat(129) })).rejects.toThrow(/tenantId exceeds/);
    await expect(writer({ ...ENTRY, answer: 42 as any })).rejects.toThrow(/answer is required/);
    await expect(writer({ ...ENTRY, suggestionId: 's'.repeat(129) })).rejects.toThrow(
      /suggestionId exceeds/,
    );
    await expect(writer({ ...ENTRY, suggestionId: 42 as any })).rejects.toThrow(/suggestionId/);
    expect(kbCounts()).toEqual({ docs: 0, chunks: 0, kbs: 0 });
  });

  it('non-string title/topic/examples degrade, never coerce junk into the KB', async () => {
    await makeWriter()({
      ...ENTRY,
      title: 42 as any,
      topic: { t: 1 } as any,
      exampleQuestions: [42, { q: 1 }, null, 'How long does shipping take?'] as any,
    });
    const chunk = db.prepare('SELECT content, metadata FROM kb_chunks').get();
    expect(chunk.content).toContain('Owner answer');
    expect(chunk.content).toContain('How long does shipping take?');
    expect(chunk.content).not.toContain('[object Object]');
    expect(JSON.parse(chunk.metadata).topic).toBe('general');
  });

  it('non-array exampleQuestions is treated as none, not a TypeError', async () => {
    await makeWriter()({ ...ENTRY, exampleQuestions: 'How long?' as any });
    const chunk = db.prepare('SELECT content FROM kb_chunks').get();
    expect(chunk.content).toContain('3-5 business days');
    expect(chunk.content).not.toContain('Customers asked');
  });
});
