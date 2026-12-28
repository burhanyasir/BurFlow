/**
 * Security113 (hunt-1853): knowledge-base + kb-document id-keyed
 * read tenant scope. KnowledgeBaseRepository.findById and
 * KbDocumentRepository.findById were id-only (security99 scoped
 * their writes, security112 scoped the api-key read; these reads
 * were the next residual). Tenant-known prod callers —
 * knowledge-base GET/DELETE /:id, GET/POST /:id/documents and
 * admin DELETE /knowledge/documents/:id + retry — compared
 * tenantId AFTER loading the foreign row (KB name/description,
 * document filename/sourceUrl), so another tenant's row entered
 * the request before the 404. Defense-in-depth, same as 108-112:
 * refuse a cross-tenant id in SQL when caller knows the tenant.
 *
 * Fix: optional tenantId on both findById scopes SQL
 * (WHERE id = ? AND tenant_id = ?); route reads + create requeries
 * pass it. Unscoped legacy unchanged. Tenant B rows untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository,
} from '@conversation-engine/saas-core';

let db: any;
let kbRepo: KnowledgeBaseRepository;
let docRepo: KbDocumentRepository;
let tenantAId = '';
let tenantBId = '';
let kbAId = '';
let kbBId = '';
let docAId = '';
let docBId = '';

const kbRow = (id: string) => db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(id);
const docRow = (id: string) => db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  kbRepo = new KnowledgeBaseRepository(db);
  docRepo = new KbDocumentRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security113.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec113 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  kbAId = kbRepo.create(tenantAId, 'A private KB', 'A secret description').id;
  kbBId = kbRepo.create(tenantBId, 'B private KB', 'B secret description').id;
  docAId = docRepo.create({
    knowledgeBaseId: kbAId, tenantId: tenantAId,
    filename: 'a-private.pdf', sourceType: 'pdf',
  }).id;
  docBId = docRepo.create({
    knowledgeBaseId: kbBId, tenantId: tenantBId,
    filename: 'b-private.pdf', sourceType: 'url', sourceUrl: 'https://b.example/private',
  }).id;
});

describe('security113 kb/document read tenant scope', () => {
  it('scoped kb findById refuses another tenant KB', () => {
    expect((kbRepo as any).findById(kbBId, tenantAId)).toBeNull();
  });

  it('scoped document findById refuses another tenant document', () => {
    expect((docRepo as any).findById(docBId, tenantAId)).toBeNull();
  });

  it('scoped findById returns own KB/document exact', () => {
    const kb = (kbRepo as any).findById(kbAId, tenantAId);
    expect(kb?.tenantId).toBe(tenantAId);
    expect(kb?.name).toBe('A private KB');
    const doc = (docRepo as any).findById(docAId, tenantAId);
    expect(doc?.tenantId).toBe(tenantAId);
    expect(doc?.filename).toBe('a-private.pdf');
    expect(doc?.knowledgeBaseId).toBe(kbAId);
  });

  it('unscoped legacy findById unchanged', () => {
    expect(kbRepo.findById(kbBId)?.tenantId).toBe(tenantBId);
    expect(kbRepo.findById(kbBId)?.name).toBe('B private KB');
    expect(docRepo.findById(docBId)?.tenantId).toBe(tenantBId);
    expect(docRepo.findById(docBId)?.filename).toBe('b-private.pdf');
  });

  it('missing id scoped+unscoped null, B rows exact-untouched, create requery exact', () => {
    const beforeKb = kbRow(kbBId);
    const beforeDoc = docRow(docBId);
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((kbRepo as any).findById(missing, tenantAId)).toBeNull();
    expect((docRepo as any).findById(missing, tenantAId)).toBeNull();
    expect(kbRepo.findById(missing)).toBeNull();
    expect(docRepo.findById(missing)).toBeNull();
    expect((kbRepo as any).findById(kbBId, tenantAId)).toBeNull();
    expect((docRepo as any).findById(docBId, tenantAId)).toBeNull();
    expect(kbRow(kbBId)).toEqual(beforeKb);
    expect(docRow(docBId)).toEqual(beforeDoc);
    const kb2 = kbRepo.create(tenantAId, 'A second KB');
    expect(kb2.tenantId).toBe(tenantAId);
    const doc2 = docRepo.create({
      knowledgeBaseId: kb2.id, tenantId: tenantAId,
      filename: 'a-second.pdf', sourceType: 'pdf',
    });
    expect(doc2.tenantId).toBe(tenantAId);
    expect(doc2.filename).toBe('a-second.pdf');
  });
});
