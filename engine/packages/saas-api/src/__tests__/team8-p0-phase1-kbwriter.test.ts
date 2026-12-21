/**
 * Team 8 — P0 Phase 1 kbWriter adapter (LOCAL, still unwired).
 *
 * Blocker from supervisor-1632: routes/store need an injected kbWriter, but
 * no adapter onto the existing KB document pipeline existed — wiring would
 * have needed a stub (approve silently broken) or a new KB write path.
 * This suite pins the adapter contract: existing repos only
 * (kbRepo/docRepo/chunkRepo), oldest-KB rule (knowledge-indexing
 * ensureKnowledgeBase precedent), plan-limit check before any write,
 * chunk+embed with keyword fallback, retry idempotency per suggestion,
 * and failure leaving no published half-written document.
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
import {
  recordTurnQuality,
  rankedKnowledgeGaps,
  draftKbSuggestion,
  approveKbSuggestion,
} from '../services/knowledge-quality/knowledge-quality-store';

let db: any;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let subRepo: SubscriptionRepository;
const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

function seedTenant(id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

function makeWriter(extra: any = {}) {
  return createKbWriter({ db, kbRepo, docRepo, chunkRepo, subRepo, ...extra });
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
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  chunkRepo = new KbChunkRepository(db);
  subRepo = new SubscriptionRepository(db);
});

describe('kbWriter adapter — existing pipeline only', () => {
  it('zero KBs: creates one Owner answers KB, faq doc published with retrievable chunk', async () => {
    const changed: string[] = [];
    await makeWriter({ onKnowledgeChanged: (t: string) => changed.push(t) })(ENTRY);

    const kbs = kbRepo.listByTenant(TENANT_A);
    expect(kbs.length).toBe(1);
    expect(kbs[0].name).toBe('Owner answers');
    const docs = docRepo.listByTenant(TENANT_A);
    expect(docs.length).toBe(1);
    expect(docs[0].knowledgeBaseId).toBe(kbs[0].id);
    expect(docs[0].sourceType).toBe('faq');
    expect(docs[0].status).toBe('published');
    expect(docs[0].chunkCount).toBeGreaterThan(0);
    const chunks = db.prepare('SELECT content, metadata FROM kb_chunks WHERE tenant_id = ?').all(TENANT_A);
    expect(chunks.length).toBe(docs[0].chunkCount);
    expect(chunks[0].content).toContain('3-5 business days');
    expect(chunks[0].content).toContain('How long does shipping take?');
    expect(JSON.parse(chunks[0].metadata).suggestionId).toBe('sugg-1');
    expect(JSON.parse(chunks[0].metadata).source).toBe('knowledge-quality');
    expect(changed).toEqual([TENANT_A]);
    // Nothing leaks to the other tenant.
    expect(docRepo.listByTenant(TENANT_B)).toEqual([]);
    expect(chunkRepo.countByTenant(TENANT_B)).toBe(0);
  });

  it('multiple KBs: reuses the OLDEST tenant KB, creates none', async () => {
    const oldest = kbRepo.create(TENANT_A, 'Website: example.com');
    db.prepare('UPDATE knowledge_bases SET created_at = ? WHERE id = ?')
      .run('2026-01-01T00:00:00.000Z', oldest.id);
    kbRepo.create(TENANT_A, 'Newer KB');

    await makeWriter()(ENTRY);

    expect(kbRepo.listByTenant(TENANT_A).length).toBe(2);
    expect(docRepo.listByTenant(TENANT_A)[0].knowledgeBaseId).toBe(oldest.id);
  });

  it('retry with same suggestionId is idempotent — no duplicate doc/chunks', async () => {
    const writer = makeWriter();
    await writer(ENTRY);
    await writer(ENTRY);
    expect(docRepo.listByTenant(TENANT_A).length).toBe(1);
    expect(chunkRepo.countByTenant(TENANT_A)).toBe(1);
  });

  it('plan limit (free = 5 documents) refuses BEFORE writing anything', async () => {
    const kb = kbRepo.create(TENANT_A, 'Main');
    for (let i = 0; i < 5; i++) {
      docRepo.create({ knowledgeBaseId: kb.id, tenantId: TENANT_A, filename: `doc-${i}`, sourceType: 'text' });
    }
    await expect(makeWriter()(ENTRY)).rejects.toMatchObject({ code: 'PLAN_LIMIT_EXCEEDED' });
    expect(docRepo.listByTenant(TENANT_A).length).toBe(5);
    expect(chunkRepo.countByTenant(TENANT_A)).toBe(0);
  });

  it('embedding provider failure still stores keyword-retrievable chunks', async () => {
    await makeWriter({
      embedTexts: async () => { throw new Error('provider down'); },
    })(ENTRY);
    const chunks = db.prepare('SELECT content, embedding FROM kb_chunks WHERE tenant_id = ?').all(TENANT_A);
    expect(chunks.length).toBe(1);
    expect(chunks[0].embedding).toBeNull();
    expect(docRepo.listByTenant(TENANT_A)[0].status).toBe('published');
  });

  it('embeddings are stored when the provider returns vectors', async () => {
    await makeWriter({ embedTexts: async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3]) })(ENTRY);
    const row = db.prepare('SELECT embedding FROM kb_chunks WHERE tenant_id = ?').get(TENANT_A);
    expect(row.embedding).not.toBeNull();
  });

  it('chunk insert failure marks the doc failed (never published) and rethrows', async () => {
    const brokenChunkRepo = {
      insertMany: () => { throw new Error('disk full'); },
      countByTenant: (t: string) => chunkRepo.countByTenant(t),
    };
    await expect(
      createKbWriter({ db, kbRepo, docRepo, chunkRepo: brokenChunkRepo as any, subRepo })(ENTRY),
    ).rejects.toThrow(/disk full/);
    const docs = docRepo.listByTenant(TENANT_A);
    expect(docs.length).toBe(1);
    expect(docs[0].status).toBe('failed');
    expect(chunkRepo.countByTenant(TENANT_A)).toBe(0);
  });

  it('blank answer / missing tenant throw and write nothing', async () => {
    await expect(makeWriter()({ ...ENTRY, answer: '  ' })).rejects.toThrow(/answer/);
    await expect(makeWriter()({ ...ENTRY, tenantId: '' })).rejects.toThrow(/tenantId/);
    expect(docRepo.listByTenant(TENANT_A)).toEqual([]);
    expect(kbRepo.listByTenant(TENANT_A)).toEqual([]);
  });

  it('end to end: approveKbSuggestion with the real adapter resolves the gap once', async () => {
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-1',
      question: 'How long does shipping take?',
      responseText: "I don't have that in the details listed here, but I can help with our products.",
      businessType: 'ecommerce',
    });
    const gap = rankedKnowledgeGaps(db, TENANT_A)[0];
    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    const result = await approveKbSuggestion(db, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Shipping takes 3-5 business days Australia-wide, free.',
      kbWriter: makeWriter(),
    });
    expect(result.resolvedQuestions).toBe(1);
    expect(rankedKnowledgeGaps(db, TENANT_A)).toEqual([]);
    const chunks = db.prepare('SELECT content FROM kb_chunks WHERE tenant_id = ?').all(TENANT_A);
    expect(chunks.length).toBe(1);
    expect(chunks[0].content).toContain('3-5 business days');
  });
});
