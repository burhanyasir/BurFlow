/**
 * Team 8 — P0 Phase 1 kbWriter approve-path read bounds (2026-12-23
 * 04:32 PKT, wired-dark, flag BURFLOW_KNOWLEDGE_QUALITY OFF).
 *
 * Store draft/approve reads were bounded in SQL last run (c9c838c);
 * the kbWriter adapter they call on approval was not:
 *  1. alreadyWritten dedupe ran SELECT COUNT(*) over kb_chunks with a
 *     leading-% metadata LIKE — an existence question answered by
 *     scanning/counting every tenant chunk (embeddings table, tens of
 *     thousands of rows) instead of stopping at the first match.
 *  2. Oldest-KB selection loaded EVERY knowledge_bases row for the
 *     tenant (listByTenant: SELECT *, no LIMIT, description included)
 *     into memory just to sort and keep [0]; the plan check only ever
 *     read existing.length in the zero-KB branch (always 0).
 * Fix: SELECT 1 ... LIMIT 1 existence, and SELECT id ... ORDER BY
 * created_at ASC, id ASC LIMIT 1 for the oldest KB (same winner,
 * same id tiebreak as the old JS sort). Behaviour unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createDatabase,
  KnowledgeBaseRepository,
  KbDocumentRepository,
  KbChunkRepository,
  SubscriptionRepository,
} from '@conversation-engine/saas-core';
import { createKbWriter } from '../services/knowledge-quality/kb-writer';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';

const TENANT_A = 'tenant-a';
let db: any;
let sqlSeen: string[] = [];

function seedTenant(id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

/** Sync db wrapper recording every SQL string handed to prepare(). */
function capturingDb() {
  return {
    prepare(sql: string) {
      sqlSeen.push(sql);
      return db.prepare(sql);
    },
  };
}

function makeWriter() {
  return createKbWriter({
    db: capturingDb() as any,
    kbRepo: new KnowledgeBaseRepository(db),
    docRepo: new KbDocumentRepository(db),
    chunkRepo: new KbChunkRepository(db),
    subRepo: new SubscriptionRepository(db),
  });
}

const ENTRY = {
  tenantId: TENANT_A,
  suggestionId: 'sugg-1',
  title: 'Shipping times',
  answer: 'Shipping takes 3-5 business days Australia-wide and is free.',
  topic: 'shipping',
  exampleQuestions: ['How long does shipping take?'],
};

beforeEach(() => {
  db = createDatabase(':memory:');
  sqlSeen = [];
  seedTenant(TENANT_A);
});

describe('kbWriter approve reads are bounded in SQL', () => {
  it('flag stays OFF by default', () => {
    expect(knowledgeQualityEnabled({})).toBe(false);
  });

  it('dedupe existence check is SELECT 1 ... LIMIT 1, never COUNT(*) over kb_chunks', async () => {
    const writer = makeWriter();
    await writer(ENTRY);
    sqlSeen = [];
    await writer(ENTRY); // retry: dedupe hit, no duplicate write
    const dedupeSql = sqlSeen.filter((s) => /FROM kb_chunks/i.test(s) && /metadata LIKE/i.test(s));
    expect(dedupeSql.length).toBeGreaterThan(0);
    for (const sql of dedupeSql) {
      expect(sql).not.toMatch(/COUNT\s*\(\s*\*\s*\)/i);
      expect(sql).toMatch(/LIMIT 1/i);
    }
    const docs = db.prepare('SELECT COUNT(*) AS c FROM kb_documents WHERE tenant_id = ?').get(TENANT_A);
    expect(docs.c).toBe(1);
  });

  it('oldest-KB pick reads one id row (LIMIT 1), never SELECT * over all KBs', async () => {
    const kbRepo = new KnowledgeBaseRepository(db);
    const oldest = kbRepo.create(TENANT_A, 'Oldest KB', 'x'.repeat(50_000));
    db.prepare('UPDATE knowledge_bases SET created_at = ? WHERE id = ?')
      .run('2026-01-01T00:00:00.000Z', oldest.id);
    for (let i = 0; i < 20; i++) kbRepo.create(TENANT_A, `KB ${i}`, 'y'.repeat(50_000));

    sqlSeen = [];
    await makeWriter()(ENTRY);

    const kbReads = sqlSeen.filter((s) => /FROM knowledge_bases/i.test(s) && /^\s*SELECT/i.test(s));
    expect(kbReads.length).toBeGreaterThan(0);
    for (const sql of kbReads) {
      expect(sql).not.toMatch(/SELECT \*/i);
      expect(sql).toMatch(/LIMIT 1/i);
    }
    // Same winner as the old sort: the oldest KB got the document.
    const doc = db.prepare('SELECT knowledge_base_id FROM kb_documents WHERE tenant_id = ?').get(TENANT_A);
    expect(doc.knowledge_base_id).toBe(oldest.id);
  });

  it('created_at tie keeps the id-ASC tiebreak winner', async () => {
    const kbRepo = new KnowledgeBaseRepository(db);
    const a = kbRepo.create(TENANT_A, 'KB A');
    const b = kbRepo.create(TENANT_A, 'KB B');
    db.prepare('UPDATE knowledge_bases SET created_at = ? WHERE tenant_id = ?')
      .run('2026-01-01T00:00:00.000Z', TENANT_A);
    const winner = [a.id, b.id].sort()[0];

    await makeWriter()(ENTRY);

    const doc = db.prepare('SELECT knowledge_base_id FROM kb_documents WHERE tenant_id = ?').get(TENANT_A);
    expect(doc.knowledge_base_id).toBe(winner);
  });

  it('zero KBs still creates exactly one Owner answers KB', async () => {
    await makeWriter()(ENTRY);
    const kbs = db.prepare('SELECT name FROM knowledge_bases WHERE tenant_id = ?').all(TENANT_A);
    expect(kbs).toEqual([{ name: 'Owner answers' }]);
  });
});
