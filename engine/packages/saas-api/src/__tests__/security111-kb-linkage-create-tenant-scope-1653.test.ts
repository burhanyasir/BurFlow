/**
 * Security111 (hunt-1653): KB linkage-create minting tenant scope —
 * the residual hunt-1553 / sup-1632 named. security98 scoped the
 * child-list reads and security99 the id-keyed writes, both
 * assuming a planted cross-tenant row could exist; the create side
 * still minted them:
 *  - KbDocumentRepository.create accepted any knowledgeBaseId, so a
 *    tenant-A document could be planted under tenant B's KB
 *    (cascade-deleted with B's KB, visible to any unscoped legacy
 *    reader, inflating B-side linkage).
 *  - KbChunkRepository.insertMany accepted any knowledgeBaseId /
 *    documentId, so tenant-A chunks could be planted under B's KB
 *    and/or B's document.
 * Every prod caller already passes own-tenant ids (knowledge-base
 * route post-load check, kb-writer oldest-KB/created KB, scanner
 * listByTenant/created KB + findBySourceUrl doc, onboarding demo
 * KB), so this is defense-in-depth: the repository must refuse
 * foreign linkage itself instead of relying on every present/
 * future caller. Same-tenant KB/document mismatch (scanner reuses
 * a findBySourceUrl document minted under another own KB) is a
 * legacy shape and stays allowed; only cross-tenant linkage and
 * missing parents are refused, with one generic message that does
 * not distinguish foreign from missing. Tenant B rows
 * exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository, KbChunkRepository,
} from '@conversation-engine/saas-core';

let db: any;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let tenantAId = '';
let tenantBId = '';
let kbAId = '';
let kbA2Id = '';
let kbBId = '';
let docAId = '';
let docBId = '';

const kbRow = (id: string) => db.prepare(
  'SELECT * FROM knowledge_bases WHERE id = ?',
).get(id);
const docRow = (id: string) => db.prepare(
  'SELECT * FROM kb_documents WHERE id = ?',
).get(id);
const chunkRows = (tenantId: string) => db.prepare(
  'SELECT document_id, knowledge_base_id, tenant_id, content FROM kb_chunks WHERE tenant_id = ? ORDER BY content',
).all(tenantId);
const plantedDocs = () => db.prepare(
  'SELECT COUNT(*) AS c FROM kb_documents WHERE tenant_id = ? AND knowledge_base_id = ?',
).get(tenantAId, kbBId).c;

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  chunkRepo = new KbChunkRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security111.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec111 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  kbAId = kbRepo.create(tenantAId, 'A KB').id;
  kbA2Id = kbRepo.create(tenantAId, 'A second KB').id;
  kbBId = kbRepo.create(tenantBId, 'B KB').id;
  docAId = docRepo.create({
    knowledgeBaseId: kbAId, tenantId: tenantAId,
    filename: 'a-guide.pdf', sourceType: 'pdf',
  }).id;
  docBId = docRepo.create({
    knowledgeBaseId: kbBId, tenantId: tenantBId,
    filename: 'b-secret.pdf', sourceType: 'pdf',
  }).id;
  chunkRepo.insertMany(kbBId, tenantBId, docBId, [{ content: 'b-private-chunk' }]);
});

describe('security111 kb linkage-create tenant scope', () => {
  it('document create under another tenant KB is refused, nothing minted', () => {
    const beforeKbB = kbRow(kbBId);
    const beforeDocB = docRow(docBId);
    expect(() => docRepo.create({
      knowledgeBaseId: kbBId, tenantId: tenantAId,
      filename: 'planted.pdf', sourceType: 'pdf',
    })).toThrow();
    expect(plantedDocs()).toBe(0);
    expect(kbRow(kbBId)).toEqual(beforeKbB);
    expect(docRow(docBId)).toEqual(beforeDocB);
  });

  it('document create own KB exact, missing KB refused with same shape', () => {
    const doc = docRepo.create({
      knowledgeBaseId: kbAId, tenantId: tenantAId,
      filename: 'a-second.pdf', sourceType: 'text',
    });
    expect(doc.knowledgeBaseId).toBe(kbAId);
    expect(doc.tenantId).toBe(tenantAId);
    expect(doc.filename).toBe('a-second.pdf');
    expect(() => docRepo.create({
      knowledgeBaseId: 'no-such-kb', tenantId: tenantAId,
      filename: 'orphan.pdf', sourceType: 'pdf',
    })).toThrow();
    expect(db.prepare(
      "SELECT COUNT(*) AS c FROM kb_documents WHERE filename = 'orphan.pdf'",
    ).get().c).toBe(0);
  });

  it('chunk insertMany with foreign KB and/or foreign document is refused', () => {
    const beforeBChunks = chunkRows(tenantBId);
    // Foreign KB, own document.
    expect(() => chunkRepo.insertMany(kbBId, tenantAId, docAId, [
      { content: 'planted-under-b-kb' },
    ])).toThrow();
    // Own KB, foreign document.
    expect(() => chunkRepo.insertMany(kbAId, tenantAId, docBId, [
      { content: 'planted-under-b-doc' },
    ])).toThrow();
    // Both foreign.
    expect(() => chunkRepo.insertMany(kbBId, tenantAId, docBId, [
      { content: 'planted-under-both' },
    ])).toThrow();
    expect(chunkRows(tenantAId)).toEqual([]);
    expect(chunkRows(tenantBId)).toEqual(beforeBChunks);
  });

  it('chunk insertMany own linkage exact, same-tenant KB mismatch legacy kept', () => {
    expect(chunkRepo.insertMany(kbAId, tenantAId, docAId, [
      { content: 'a-chunk-one' }, { content: 'a-chunk-two' },
    ])).toBe(2);
    // Scanner legacy shape: document minted under one own KB, chunks
    // written under another own KB (findBySourceUrl reuse). Same
    // tenant, so not a cross-tenant leak — must not break rescans.
    expect(chunkRepo.insertMany(kbA2Id, tenantAId, docAId, [
      { content: 'a-chunk-legacy-kb' },
    ])).toBe(1);
    expect(chunkRows(tenantAId).map((r: any) => r.content)).toEqual([
      'a-chunk-legacy-kb', 'a-chunk-one', 'a-chunk-two',
    ]);
  });

  it('chunk insertMany missing parents refused, tenant B rows exact-untouched', () => {
    const beforeKbB = kbRow(kbBId);
    const beforeDocB = docRow(docBId);
    const beforeBChunks = chunkRows(tenantBId);
    expect(() => chunkRepo.insertMany('no-such-kb', tenantAId, docAId, [
      { content: 'orphan-kb-chunk' },
    ])).toThrow();
    expect(() => chunkRepo.insertMany(kbAId, tenantAId, 'no-such-doc', [
      { content: 'orphan-doc-chunk' },
    ])).toThrow();
    expect(chunkRows(tenantAId).map((r: any) => r.content)).not.toContain('orphan-kb-chunk');
    expect(chunkRows(tenantAId).map((r: any) => r.content)).not.toContain('orphan-doc-chunk');
    expect(kbRow(kbBId)).toEqual(beforeKbB);
    expect(docRow(docBId)).toEqual(beforeDocB);
    expect(chunkRows(tenantBId)).toEqual(beforeBChunks);
  });
});
