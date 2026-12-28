/**
 * Security106 (sup-1232): citation analytics tenant scope.
 * CitationAnalyticsRepository.getOverview joined kb_documents on
 * document_id alone (`LEFT JOIN kb_documents d ON d.id =
 * c.document_id`), so a citation row under tenant A pointing at
 * tenant B's document leaked B's filename into A's citations
 * overview / top-documents (admin-activation routes). Every KB
 * retrieval JOIN elsewhere already carries
 * `AND kb_documents.tenant_id = kb_chunks.tenant_id`; citation was
 * the outlier. recordCitation also accepted any documentId with no
 * ownership check, letting a caller mint exactly that cross-tenant
 * row, and its increment UPDATE was id-only.
 *
 * Fix: JOIN conditioned on d.tenant_id = c.tenant_id (foreign doc
 * reads filename null, row itself stays A's), recordCitation
 * refuses a document that exists under another tenant (unknown id
 * keeps legacy behaviour — FK would reject it on insert anyway),
 * increment UPDATE scoped id+tenant_id. Own-tenant record/overview
 * unchanged; tenant B rows exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository,
  CitationAnalyticsRepository,
} from '@conversation-engine/saas-core';

let db: any;
let citeRepo: CitationAnalyticsRepository;
let tenantAId = '';
let tenantBId = '';
let docAId = '';
let docBId = '';

const citeRows = (tenantId: string) => db.prepare(
  `SELECT id, tenant_id, document_id, total_citations,
          unique_conversations, avg_confidence, last_cited_at, created_at
   FROM citation_analytics WHERE tenant_id = ? ORDER BY document_id`,
).all(tenantId);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  const docRepo = new KbDocumentRepository(db);
  citeRepo = new CitationAnalyticsRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security106.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec106 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  const kbA = kbRepo.create(tenantAId, 'A KB', 'docs');
  const kbB = kbRepo.create(tenantBId, 'B KB', 'docs');
  docAId = docRepo.create({
    knowledgeBaseId: kbA.id, tenantId: tenantAId,
    filename: 'a-pricing.pdf', sourceType: 'pdf',
  }).id;
  docBId = docRepo.create({
    knowledgeBaseId: kbB.id, tenantId: tenantBId,
    filename: 'b-secret-roadmap.pdf', sourceType: 'pdf',
  }).id;
});

describe('security106 citation analytics tenant scope', () => {
  it('planted cross-tenant citation row does not leak B filename into A overview', () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO citation_analytics
         (id, tenant_id, document_id, total_citations, unique_conversations,
          avg_confidence, last_cited_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('cite-planted-a-b', tenantAId, docBId, 7, 3, 0.9, now, now);
    const overview = citeRepo.getOverview(tenantAId);
    const names = overview.topDocuments.map((d: any) => d.documentName);
    expect(names).not.toContain('b-secret-roadmap.pdf');
    const planted = overview.topDocuments.find((d: any) => d.citationCount === 7);
    expect(planted?.documentName ?? null).toBeNull();
  });

  it('recordCitation refuses another tenant document (no row minted)', () => {
    const beforeB = citeRows(tenantBId);
    citeRepo.recordCitation(tenantAId, docBId, 0.95);
    const aRows = citeRows(tenantAId).filter((r: any) => r.document_id === docBId);
    // Only the planted row from the previous test, count unchanged.
    expect(aRows).toHaveLength(1);
    expect(aRows[0].total_citations).toBe(7);
    expect(citeRows(tenantBId)).toEqual(beforeB);
  });

  it('own-tenant recordCitation creates, increments and shows filename', () => {
    citeRepo.recordCitation(tenantAId, docAId, 0.9);
    citeRepo.recordCitation(tenantAId, docAId, 0.7);
    const overview = citeRepo.getOverview(tenantAId);
    const own = overview.topDocuments.find(
      (d: any) => d.documentName === 'a-pricing.pdf',
    );
    expect(own?.citationCount).toBe(2);
    expect(overview.unusedDocuments.map((d: any) => d.filename))
      .not.toContain('b-secret-roadmap.pdf');
  });

  it('tenant B overview unaffected by A activity', () => {
    citeRepo.recordCitation(tenantBId, docBId, 0.8);
    const overview = citeRepo.getOverview(tenantBId);
    expect(overview.totalCitations).toBe(1);
    expect(overview.topDocuments[0]?.documentName).toBe('b-secret-roadmap.pdf');
    expect(overview.topDocuments[0]?.citationCount).toBe(1);
  });
});
