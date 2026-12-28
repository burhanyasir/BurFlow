/**
 * Security99 (hunt-0253): kb_documents / kb_chunks / knowledge_bases
 * id-keyed destructive + status writes tenant-scoped — the residual
 * security98 named (its slice was parent-keyed child LIST reads on
 * kb_documents/scanned_pages/webhook_deliveries; this is the
 * document-id-keyed DELETE/COUNT/status class on kb_chunks and the
 * document/KB rows themselves).
 *
 * Every prod caller checked the parent row's tenant, but the child
 * query did not scope the child's own tenant_id (the direct SQL in
 * knowledge-indexing.ts already did — the repositories were the
 * residual):
 *  - KbDocumentRepository.deleteChunks(documentId) — admin document
 *    delete (fallback path) and kb-writer rollback deleted a planted
 *    tenant-B chunk sitting under tenant A's document.
 *  - KbChunkRepository.deleteByDocument / countByDocument — same
 *    planted row deleted / counted for tenant A.
 *  - KbDocumentRepository.updateChunkCount / updateStatus /
 *    markDeleted and KnowledgeBaseRepository.delete / updateStatus
 *    — id-only writes, so a caller holding tenant A's context could
 *    flip/delete tenant B's document/KB row by id.
 *
 * Fix pattern (security92/95/98): optional tenantId on each repo
 * method (unscoped legacy callers exact-unchanged), every prod
 * caller passes its tenant. Tenant B rows must stay exact-untouched.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, KbChunkRepository, ApiKeyRepository,
  AnalyticsRepository, SubscriptionRepository, LeadRepository,
  HandoffRequestRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAdminRoutes } from '../routes/admin';

const SECRET = 'security99-test-secret';
const DOC_A = '11111111-1111-4111-8111-111111111111';
const DOC_B = '22222222-2222-4222-8222-222222222222';
const DOC_LEGACY = '33333333-3333-4333-8333-333333333333';

let db: any;
let server: any;
let base = '';
let tokenA = '';
let tenantAId = '';
let tenantBId = '';
let kbAId = '';
let kbBId = '';
let kbB2Id = '';
let docRepo: KbDocumentRepository;
let chunkRepo: KbChunkRepository;
let kbRepo: KnowledgeBaseRepository;

const chunkRows = (tenantId: string) => db.prepare(
  'SELECT id, document_id, tenant_id, content FROM kb_chunks WHERE tenant_id = ? ORDER BY id',
).all(tenantId);
const docRow = (id: string) => db.prepare(
  'SELECT id, tenant_id, status, chunk_count, error FROM kb_documents WHERE id = ?',
).get(id);
const kbRow = (id: string) => db.prepare(
  'SELECT id, tenant_id, status, document_count FROM knowledge_bases WHERE id = ?',
).get(id);

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);
  chunkRepo = new KbChunkRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security99.test`, password: 'password123', name: label,
    });
    const tenantId = tenantRepo.create({ name: `Sec99 ${label}`, ownerId: owner.id }).id;
    const token = jwt.sign(
      { sub: owner.id, email: owner.email, name: label, tenantId, role: 'owner' },
      SECRET, { expiresIn: '1h' },
    );
    return { tenantId, token };
  };
  const a = mkTenant('a');
  const b = mkTenant('b');
  tokenA = a.token;
  tenantAId = a.tenantId;
  tenantBId = b.tenantId;
  kbAId = kbRepo.create(tenantAId, 'KB A').id;
  kbBId = kbRepo.create(tenantBId, 'KB B').id;
  kbB2Id = kbRepo.create(tenantBId, 'KB B2').id;

  const now = new Date().toISOString();
  const insertDoc = db.prepare(
    `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, status, chunk_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'text', 'published', ?, ?, ?)`,
  );
  insertDoc.run(DOC_A, kbAId, tenantAId, 'a-doc.txt', 2, now, now);
  insertDoc.run(DOC_B, kbBId, tenantBId, 'b-doc.txt', 7, now, now);
  insertDoc.run(DOC_LEGACY, kbAId, tenantAId, 'legacy.txt', 1, now, now);

  const insertChunk = db.prepare(
    `INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, '{}', ?)`,
  );
  // Tenant A legit chunks under A's document.
  insertChunk.run('chunk-a1', DOC_A, kbAId, tenantAId, 'alpha legit one', now);
  insertChunk.run('chunk-a2', DOC_A, kbAId, tenantAId, 'alpha legit two', now);
  // Planted tenant-B chunk under tenant A's document id.
  insertChunk.run('chunk-planted-b', DOC_A, kbBId, tenantBId, 'bravo planted secret', now);
  // Tenant B's own legit chunk under B's document.
  insertChunk.run('chunk-b1', DOC_B, kbBId, tenantBId, 'bravo legit', now);
  insertChunk.run('chunk-legacy', DOC_LEGACY, kbAId, tenantAId, 'legacy chunk', now);

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  // No knowledgeDeps: exercises the admin delete fallback path
  // (docRepo.deleteChunks + updateStatus).
  app.use('/api/admin', auth, tenantGuard, createAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    kbRepo, docRepo, new ApiKeyRepository(db), new AnalyticsRepository(db),
    new SubscriptionRepository(db), new MessageRepository(db),
    new LeadRepository(db), new HandoffRequestRepository(db),
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security99 kb document/chunk write tenant scope', () => {
  it('countByDocument scoped: planted B chunk not counted for A', () => {
    expect((chunkRepo as any).countByDocument(DOC_A, tenantAId)).toBe(2);
    expect((chunkRepo as any).countByDocument(DOC_B, tenantAId)).toBe(0);
    expect((chunkRepo as any).countByDocument(DOC_B, tenantBId)).toBe(1);
  });

  it('document/KB status writes with wrong tenant are no-ops, B exact-untouched', () => {
    const docBBefore = docRow(DOC_B);
    const kbBBefore = kbRow(kbB2Id);
    (docRepo as any).updateChunkCount(DOC_B, 99, tenantAId);
    (docRepo as any).updateStatus(DOC_B, 'failed', 'planted error', tenantAId);
    (docRepo as any).markDeleted(DOC_B, tenantAId);
    (kbRepo as any).updateStatus(kbB2Id, 'failed', 42, tenantAId);
    expect((kbRepo as any).delete(kbB2Id, tenantAId)).toBe(false);
    expect(docRow(DOC_B)).toEqual(docBBefore);
    expect(kbRow(kbB2Id)).toEqual(kbBBefore);
  });

  it('document/KB status writes with own tenant still work', () => {
    (docRepo as any).updateChunkCount(DOC_LEGACY, 5, tenantAId);
    expect(docRow(DOC_LEGACY)).toMatchObject({ status: 'published', chunk_count: 5 });
    (kbRepo as any).updateStatus(kbAId, 'completed', 3, tenantAId);
    expect(kbRow(kbAId)).toMatchObject({ status: 'completed', document_count: 3 });
  });

  it('admin DELETE A document: A chunks gone, planted B chunk + B rows exact-untouched', async () => {
    const bChunksBefore = chunkRows(tenantBId);
    const docBBefore = docRow(DOC_B);
    const res = await fetch(`${base}/api/admin/knowledge/documents/${DOC_A}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(res.status).toBe(200);
    expect(docRow(DOC_A)).toMatchObject({ status: 'deleted' });
    expect(chunkRows(tenantAId).filter((r: any) => r.document_id === DOC_A)).toEqual([]);
    // Planted B chunk under A's document and B's own rows survive exact.
    expect(chunkRows(tenantBId)).toEqual(bChunksBefore);
    expect(docRow(DOC_B)).toEqual(docBBefore);
  });

  it('deleteByDocument scoped: wrong tenant deletes nothing, own tenant exact', () => {
    expect((chunkRepo as any).deleteByDocument(DOC_B, tenantAId)).toBe(0);
    expect(chunkRows(tenantBId).filter((r: any) => r.document_id === DOC_B)).toHaveLength(1);
    expect((chunkRepo as any).deleteByDocument(DOC_B, tenantBId)).toBe(1);
    // Planted row still there: it belongs to B, under A's (deleted) doc.
    expect(chunkRows(tenantBId).map((r: any) => r.id)).toEqual(['chunk-planted-b']);
  });

  it('legacy unscoped callers unchanged', () => {
    expect(chunkRepo.countByDocument(DOC_LEGACY)).toBe(1);
    expect(chunkRepo.deleteByDocument(DOC_LEGACY)).toBe(1);
    expect(chunkRepo.countByDocument(DOC_LEGACY)).toBe(0);
  });
});
