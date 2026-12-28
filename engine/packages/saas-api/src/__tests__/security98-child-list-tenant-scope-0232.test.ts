/**
 * Security98 (sup-0232): parent-keyed child list reads must be
 * tenant-scoped. security90-95 closed this class for messages
 * (conversation_id-keyed reads); the same shape remained for the
 * other child tables that carry their own tenant_id:
 *
 *  - kb_documents       via listByKnowledgeBase(kbId)
 *  - scanned_pages      via listByScan(scanId) / listMetadataByScan(scanId)
 *  - webhook_deliveries via listByWebhook(webhookId)
 *
 * Every prod caller checks the PARENT belongs to the requesting
 * tenant, but the child query never scoped tenant_id, so an
 * inconsistent/planted child row (tenant B) sitting under tenant
 * A's parent leaked B's filename/sourceUrl, page url/title/content
 * and webhook payload/response_body into A's dashboard — and the
 * scanner's liveDocs count/status read for A's KB included B's doc.
 *
 * Fix shape follows security92/95: optional tenantId on the repo
 * method (unscoped legacy callers unchanged), every prod caller
 * passes its tenant.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
  KbDocumentRepository, ScannedPageRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';

const NOW = new Date().toISOString();

function seed() {
  const db: any = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const ownerA = userRepo.create({ email: 'a@security98.test', password: 'password123', name: 'A' });
  const ownerB = userRepo.create({ email: 'b@security98.test', password: 'password123', name: 'B' });
  const tenantA = tenantRepo.create({ name: 'Sec98 A', ownerId: ownerA.id }).id;
  const tenantB = tenantRepo.create({ name: 'Sec98 B', ownerId: ownerB.id }).id;

  // Tenant A parents.
  db.prepare(
    'INSERT INTO knowledge_bases (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run('kb-a', tenantA, 'A KB', NOW, NOW);
  db.prepare(
    'INSERT INTO website_scans (id, tenant_id, root_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run('scan-a', tenantA, 'https://a.example.test/', NOW, NOW);
  db.prepare(
    'INSERT INTO webhooks (id, tenant_id, url, events, signing_secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('hook-a', tenantA, 'https://a.example.test/hook', '[]', 'secret-a', NOW, NOW);

  // Legit tenant-A children.
  db.prepare(
    `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, source_url, status, chunk_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'url', ?, 'published', 3, ?, ?)`,
  ).run('doc-a', 'kb-a', tenantA, 'a-page.html', 'https://a.example.test/pricing', NOW, NOW);
  db.prepare(
    `INSERT INTO scanned_pages (id, scan_id, tenant_id, url, title, content, status, crawled_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'added', ?, ?, ?)`,
  ).run('page-a', 'scan-a', tenantA, 'https://a.example.test/pricing', 'A Pricing', 'A page body', NOW, NOW, NOW);
  db.prepare(
    `INSERT INTO webhook_deliveries (id, webhook_id, tenant_id, event_type, payload, status, response_body, created_at)
     VALUES (?, ?, ?, 'lead.created', ?, 'delivered', ?, ?)`,
  ).run('del-a', 'hook-a', tenantA, JSON.stringify({ lead: 'a-lead' }), 'a-ok', NOW);

  // Planted tenant-B children under tenant A's parents.
  db.prepare(
    `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, source_url, status, chunk_count, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'url', ?, 'published', 99, ?, ?, ?)`,
  ).run('doc-b-planted', 'kb-a', tenantB, 'b-secret.html', 'https://b.example.test/secret', 'b-error', NOW, NOW);
  db.prepare(
    `INSERT INTO scanned_pages (id, scan_id, tenant_id, url, title, content, status, crawled_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'added', ?, ?, ?)`,
  ).run('page-b-planted', 'scan-a', tenantB, 'https://b.example.test/secret', 'B Secret', 'B page body', NOW, NOW, NOW);
  db.prepare(
    `INSERT INTO webhook_deliveries (id, webhook_id, tenant_id, event_type, payload, status, response_body, created_at)
     VALUES (?, ?, ?, 'lead.created', ?, 'delivered', ?, ?)`,
  ).run('del-b-planted', 'hook-a', tenantB, JSON.stringify({ lead: 'b-lead-secret' }), 'b-response-secret', NOW);

  return { db, tenantA, tenantB };
}

describe('security98: parent-keyed child list reads are tenant-scoped', () => {
  it('kb_documents: planted tenant-B doc under tenant A KB is not listed for A', () => {
    const { db, tenantA } = seed();
    const docs = new KbDocumentRepository(db).listByKnowledgeBase('kb-a', tenantA);
    expect(docs.map((d: any) => d.id)).toEqual(['doc-a']);
    expect(JSON.stringify(docs)).not.toContain('b-secret');
    // Legit row exact.
    expect(docs[0].filename).toBe('a-page.html');
    expect(docs[0].chunkCount).toBe(3);
  });

  it('scanned_pages: planted tenant-B page under tenant A scan is not listed for A (full + metadata)', () => {
    const { db, tenantA } = seed();
    const repo = new ScannedPageRepository(db);
    const pages = repo.listByScan('scan-a', tenantA);
    expect(pages.map((p: any) => p.id)).toEqual(['page-a']);
    expect(JSON.stringify(pages)).not.toContain('B Secret');
    const meta = repo.listMetadataByScan('scan-a', tenantA);
    expect(meta.map((p: any) => p.id)).toEqual(['page-a']);
    expect(JSON.stringify(meta)).not.toContain('b.example.test');
  });

  it('webhook_deliveries: planted tenant-B delivery under tenant A webhook is not listed/counted for A', () => {
    const { db, tenantA } = seed();
    const result = new WebhookDeliveryRepository(db).listByWebhook('hook-a', 1, 20, tenantA);
    expect(result.total).toBe(1);
    expect(result.deliveries.map((d: any) => d.id)).toEqual(['del-a']);
    expect(JSON.stringify(result)).not.toContain('b-lead-secret');
    expect(JSON.stringify(result)).not.toContain('b-response-secret');
  });

  it('unscoped legacy callers keep exact previous behaviour', () => {
    const { db } = seed();
    expect(new KbDocumentRepository(db).listByKnowledgeBase('kb-a')).toHaveLength(2);
    expect(new ScannedPageRepository(db).listByScan('scan-a')).toHaveLength(2);
    expect(new ScannedPageRepository(db).listMetadataByScan('scan-a')).toHaveLength(2);
    expect(new WebhookDeliveryRepository(db).listByWebhook('hook-a', 1, 20).total).toBe(2);
  });

  it('every prod caller passes its tenant', () => {
    const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8');
    expect(read('../routes/knowledge-base.ts')).toContain('listByKnowledgeBase(kb.id, req.user.tenantId)');
    expect(read('../routes/website-scanner.ts')).toContain('listMetadataByScan(scan.id, tenantId)');
    expect(read('../routes/webhooks.ts')).toContain('listByWebhook(req.params.id, page, limit, req.tenantId!)');
    const scanner = readFileSync(
      resolve(__dirname, '../../../saas-core/src/services/website-scanner.ts'), 'utf8',
    );
    expect(scanner).toContain('listByKnowledgeBase(kb.id, scan.tenantId)');
  });
});
