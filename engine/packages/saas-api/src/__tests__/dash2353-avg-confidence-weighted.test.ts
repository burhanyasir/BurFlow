import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository,
  CitationAnalyticsRepository, UnansweredQuestionClusterRepository,
} from '@conversation-engine/saas-core';

/**
 * dash2353 — owner-facing "average confidence" was not an average.
 * Every running update used (avg_confidence + new) / 2, an
 * exponential decay where the newest sample always weighs 50%:
 * a document quoted 100 times at 0.9 match strength read 50%
 * after one 0.1 quote (true mean 89.2%). The citations overview
 * then averaged those per-document averages unweighted, so a
 * 1-citation document cancelled a 100-citation one, and a tenant
 * with no citations at all read a fabricated 0% instead of
 * "not measured" (the card already renders null as —).
 * Same decay sat on unanswered-question clusters (sync, async
 * capture, and both knowledge-quality store twins), feeding the
 * gap panel's avgConfidence / impact score.
 */

const makeTenant = (db: any, label: string) => {
  const owner = new UserRepository(db).create({
    email: `${label}@dash2353.test`, password: 'password123', name: label,
  });
  return new TenantRepository(db).create({ name: `Dash2353 ${label}`, ownerId: owner.id }).id;
};

const makeDoc = (db: any, tenantId: string, filename: string) => {
  const kb = new KnowledgeBaseRepository(db).create(tenantId, 'KB', 'docs');
  return new KbDocumentRepository(db).create({
    knowledgeBaseId: kb.id, tenantId, filename, sourceType: 'pdf',
  }).id;
};

const seedCitation = (db: any, tenantId: string, docId: string, total: number, avg: number) => {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO citation_analytics
       (id, tenant_id, document_id, total_citations, unique_conversations,
        avg_confidence, last_cited_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`cite-${docId}`, tenantId, docId, total, total, avg, now, now);
};

describe('avg confidence is a count-weighted mean (dash2353)', () => {
  it('recordCitation weights by total_citations, not 50% decay', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'cite');
      const docId = makeDoc(db, tenantId, 'pricing.pdf');
      seedCitation(db, tenantId, docId, 100, 0.9);
      new CitationAnalyticsRepository(db).recordCitation(tenantId, docId, 0.1);
      const row = db.prepare(
        'SELECT total_citations, avg_confidence FROM citation_analytics WHERE tenant_id = ?',
      ).get(tenantId) as any;
      expect(row.total_citations).toBe(101);
      expect(row.avg_confidence).toBeCloseTo((100 * 0.9 + 0.1) / 101, 10);
    } finally { db.close(); }
  });

  it('cluster findOrCreate weights by occurrence_count', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'cluster');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO unanswered_question_clusters
           (id, tenant_id, topic, question_pattern, occurrence_count,
            avg_confidence, last_occurrence_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('cluster-1', tenantId, 'shipping', 'ship?', 99, 0.1, now, now);
      const cluster = new UnansweredQuestionClusterRepository(db)
        .findOrCreate(tenantId, 'shipping', 'ship?', 0.9);
      expect(cluster.occurrenceCount).toBe(100);
      expect(cluster.avgConfidence).toBeCloseTo((99 * 0.1 + 0.9) / 100, 10);
    } finally { db.close(); }
  });

  it('overview average is citation-weighted; none measured is null, not 0', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = makeTenant(db, 'overview');
      const repo = new CitationAnalyticsRepository(db);
      const empty = repo.getOverview(tenantId);
      expect(empty.totalCitations).toBe(0);
      expect(empty.averageConfidence).toBeNull();
      expect(empty.avgConfidence).toBeNull();

      const docA = makeDoc(db, tenantId, 'a.pdf');
      const docB = makeDoc(db, tenantId, 'b.pdf');
      seedCitation(db, tenantId, docA, 100, 0.9);
      seedCitation(db, tenantId, docB, 1, 0.1);
      const overview = repo.getOverview(tenantId);
      expect(overview.totalCitations).toBe(101);
      expect(overview.averageConfidence).toBeCloseTo((100 * 0.9 + 0.1) / 101, 10);
    } finally { db.close(); }
  });

  it('no decay update remains on any twin (async capture, quality store)', () => {
    const root = resolve(__dirname, '../../../..');
    for (const rel of [
      'packages/saas-core/src/db/repositories.ts',
      'packages/saas-api/src/services/knowledge-quality/knowledge-quality-store.ts',
    ]) {
      const src = readFileSync(resolve(root, rel), 'utf8');
      expect(src, rel).not.toContain('(avg_confidence + ?) / 2');
    }
  });
});
