import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository,
  CitationAnalyticsRepository,
} from '@conversation-engine/saas-core';

/**
 * dash1653-dec29 — "How well answers matched" counted documents,
 * not answers. getConfidenceDistribution bucketed each document by
 * its lifetime avg_confidence and COUNT(*)ed rows, so one document
 * quoted 1,000 times at a weak 0.2 average and one quoted once at
 * 0.9 rendered a 50% weak / 50% strong bar under copy about how
 * closely quoted text matched each question — although 99.9% of
 * the answers visitors actually got were weak matches. dash2353
 * weighted the average; the distribution beside it stayed
 * unweighted. A legacy row with NULL avg_confidence also fell
 * into the ELSE branch and read as a strong match never measured.
 */

const makeTenant = (db: any, label: string) => {
  const owner = new UserRepository(db).create({
    email: `${label}@dash1653.test`, password: 'password123', name: label,
  });
  return new TenantRepository(db).create({ name: `Dash1653 ${label}`, ownerId: owner.id }).id;
};

const makeDoc = (db: any, tenantId: string, filename: string) => {
  const kb = new KnowledgeBaseRepository(db).create(tenantId, 'KB', 'docs');
  return new KbDocumentRepository(db).create({
    knowledgeBaseId: kb.id, tenantId, filename, sourceType: 'pdf',
  }).id;
};

const seedCitation = (db: any, tenantId: string, docId: string, total: number, avg: number | null) => {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO citation_analytics
       (id, tenant_id, document_id, total_citations, unique_conversations,
        avg_confidence, last_cited_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`cite-${docId}`, tenantId, docId, total, total, avg, now, now);
};

describe('citation match distribution weights answers, not documents (dash1653-dec29)', () => {
  it('a 1000-quote weak document outweighs a 1-quote strong one', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'weighted');
      const weak = makeDoc(db, tenantId, 'weak.pdf');
      const strong = makeDoc(db, tenantId, 'strong.pdf');
      seedCitation(db, tenantId, weak, 1000, 0.2);
      seedCitation(db, tenantId, strong, 1, 0.9);
      const dist = new CitationAnalyticsRepository(db).getConfidenceDistribution(tenantId);
      const byRange: Record<string, any> = {};
      for (const d of dist) byRange[d.range] = d;
      // count = answers quoted (the unit the panel copy describes);
      // documents stays available so the panel can name both.
      expect(byRange['low']?.count).toBe(1000);
      expect(byRange['low']?.documents).toBe(1);
      expect(byRange['high']?.count).toBe(1);
      expect(byRange['high']?.documents).toBe(1);
    } finally { db.close(); }
  });

  it('an unmeasured (NULL avg) row is never a strong match', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'nullavg');
      const doc = makeDoc(db, tenantId, 'legacy.pdf');
      seedCitation(db, tenantId, doc, 40, null);
      const dist = new CitationAnalyticsRepository(db).getConfidenceDistribution(tenantId);
      expect(dist).toEqual([]);
    } finally { db.close(); }
  });

  it('panel labels the bucket count as answers quoted, not documents', () => {
    const root = resolve(__dirname, '../../../../..');
    const src = readFileSync(
      resolve(root, 'frontend/src/pages/admin/citations/CitationDashboard.tsx'), 'utf8',
    );
    expect(src).not.toContain("{count} {count === 1 ? 'document'");
    expect(src).toContain('answers quoted');
  });
});
