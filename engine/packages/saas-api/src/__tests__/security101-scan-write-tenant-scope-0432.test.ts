/**
 * Security101 (sup-0432): website_scans / scanned_pages id-keyed status
 * writes tenant-scoped — the next candidate from the integrate-0353 list
 * (same optional-tenantId pattern as security92/95/98/99/100).
 *
 * WebsiteScanRepository.cancelRunning was already tenant-scoped and
 * ScannedPageRepository list reads took an optional tenantId
 * (security98), but every id-keyed write was id-only: markRunning
 * (conditional claim), setCounts, markCompleted, markFailed (schedule
 * read + status write), updateSchedule, and
 * ScannedPageRepository.updateStatus. Prod callers resolved the scan
 * row first (route tenant lookup, scanner service scan.tenantId), but
 * the repository query itself did not scope the row's own tenant_id —
 * so a caller holding tenant A's context could claim / recount /
 * complete / fail+reschedule / re-schedule tenant B's scan by id, and
 * mark tenant B's scanned page deleted.
 *
 * Fix pattern: optional tenantId on each repo method (unscoped legacy
 * callers exact-unchanged), every prod caller passes its tenant.
 * Tenant B rows must stay exact-untouched.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  WebsiteScanRepository, ScannedPageRepository,
} from '@conversation-engine/saas-core';

let db: any;
let scanRepo: WebsiteScanRepository;
let pageRepo: ScannedPageRepository;
let tenantAId = '';
let tenantBId = '';
let scanAId = '';
let scanA2Id = '';
let scanBId = '';
let scanLegacyId = '';
let pageAId = '';
let pageBId = '';
let pageLegacyId = '';

const scanRow = (id: string) => db.prepare(
  `SELECT id, tenant_id, status, schedule, next_scan_at, pages_discovered,
          pages_scanned, pages_indexed, brand_tone, confidence_score,
          last_error, started_at, completed_at, updated_at
   FROM website_scans WHERE id = ?`,
).get(id);

const pageRow = (id: string) => db.prepare(
  'SELECT id, scan_id, tenant_id, status, updated_at FROM scanned_pages WHERE id = ?',
).get(id);

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  scanRepo = new WebsiteScanRepository(db);
  pageRepo = new ScannedPageRepository(db);

  const mkTenant = (label: string) => {
    const owner = userRepo.create({
      email: `${label}@security101.test`, password: 'password123', name: label,
    });
    return tenantRepo.create({ name: `Sec101 ${label}`, ownerId: owner.id }).id;
  };
  tenantAId = mkTenant('a');
  tenantBId = mkTenant('b');

  const mkScan = (tenantId: string, host: string) => scanRepo.create({
    tenantId, rootUrl: `https://${host}.example.com/`,
    crawlMode: 'discover', schedule: 'daily',
  }).id;
  scanAId = mkScan(tenantAId, 'a');
  scanA2Id = mkScan(tenantAId, 'a2');
  scanBId = mkScan(tenantBId, 'b');
  scanLegacyId = mkScan(tenantAId, 'legacy');

  pageAId = pageRepo.create({
    scanId: scanAId, tenantId: tenantAId,
    url: 'https://a.example.com/', status: 'added', content: 'a',
  }).id;
  pageBId = pageRepo.create({
    scanId: scanBId, tenantId: tenantBId,
    url: 'https://b.example.com/', status: 'added', content: 'b',
  }).id;
  pageLegacyId = pageRepo.create({
    scanId: scanLegacyId, tenantId: tenantAId,
    url: 'https://legacy.example.com/', status: 'added', content: 'legacy',
  }).id;
});

describe('security101 scan/page write tenant scope', () => {
  it('wrong-tenant markRunning does not claim tenant B scan', () => {
    const before = scanRow(scanBId);
    expect((scanRepo as any).markRunning(scanBId, { tenantId: tenantAId })).toBe(false);
    expect(scanRow(scanBId)).toEqual(before);
  });

  it('wrong-tenant setCounts/markCompleted do not recount or complete tenant B scan', () => {
    const before = scanRow(scanBId);
    (scanRepo as any).setCounts(scanBId, { pagesScanned: 999 }, tenantAId);
    expect(scanRow(scanBId)).toEqual(before);
    (scanRepo as any).markCompleted(scanBId, {
      counts: { pagesScanned: 999 }, brandTone: 'planted', confidenceScore: 1,
    }, tenantAId);
    expect(scanRow(scanBId)).toEqual(before);
  });

  it('wrong-tenant markFailed/updateSchedule do not fail or reschedule tenant B scan', () => {
    const before = scanRow(scanBId);
    (scanRepo as any).markFailed(scanBId, 'planted failure', tenantAId);
    expect(scanRow(scanBId)).toEqual(before);
    (scanRepo as any).updateSchedule(scanBId, 'weekly', '2999-01-01T00:00:00.000Z', tenantAId);
    expect(scanRow(scanBId)).toEqual(before);
  });

  it('wrong-tenant scanned-page updateStatus does not delete tenant B page', () => {
    const before = pageRow(pageBId);
    (pageRepo as any).updateStatus(pageBId, 'deleted', tenantAId);
    expect(pageRow(pageBId)).toEqual(before);
  });

  it('legit tenant A writes still work exact (claim/counts/complete/schedule/fail/page)', () => {
    expect((scanRepo as any).markRunning(scanAId, { tenantId: tenantAId })).toBe(true);
    expect(scanRow(scanAId).status).toBe('crawling');

    (scanRepo as any).setCounts(scanAId, { pagesDiscovered: 4, pagesScanned: 3 }, tenantAId);
    expect(scanRow(scanAId).pages_scanned).toBe(3);

    (scanRepo as any).markCompleted(scanAId, {
      counts: { pagesIndexed: 2 }, brandTone: 'warm', confidenceScore: 0.9,
    }, tenantAId);
    expect(scanRow(scanAId).status).toBe('completed');
    expect(scanRow(scanAId).pages_indexed).toBe(2);
    expect(scanRow(scanAId).brand_tone).toBe('warm');

    (scanRepo as any).updateSchedule(scanAId, 'weekly', '2999-01-01T00:00:00.000Z', tenantAId);
    expect(scanRow(scanAId).schedule).toBe('weekly');
    expect(scanRow(scanAId).next_scan_at).toBe('2999-01-01T00:00:00.000Z');

    (scanRepo as any).markFailed(scanA2Id, 'real failure', tenantAId);
    expect(scanRow(scanA2Id).status).toBe('failed');
    expect(scanRow(scanA2Id).last_error).toBe('real failure');
    // Daily schedule keeps its failure backoff when scoped correctly.
    expect(scanRow(scanA2Id).next_scan_at).toBeTruthy();

    (pageRepo as any).updateStatus(pageAId, 'deleted', tenantAId);
    expect(pageRow(pageAId).status).toBe('deleted');

    // Tenant B still untouched by all of the above.
    expect(scanRow(scanBId).status).toBe('queued');
    expect(scanRow(scanBId).schedule).toBe('daily');
    expect(pageRow(pageBId).status).toBe('added');
  });

  it('legacy unscoped callers unchanged', () => {
    expect(scanRepo.markRunning(scanLegacyId)).toBe(true);
    expect(scanRow(scanLegacyId).status).toBe('crawling');
    scanRepo.setCounts(scanLegacyId, { pagesScanned: 7 });
    expect(scanRow(scanLegacyId).pages_scanned).toBe(7);
    scanRepo.updateSchedule(scanLegacyId, 'manual');
    expect(scanRow(scanLegacyId).schedule).toBe('manual');
    pageRepo.updateStatus(pageLegacyId, 'deleted');
    expect(pageRow(pageLegacyId).status).toBe('deleted');
    scanRepo.markFailed(scanLegacyId, 'legacy failure');
    expect(scanRow(scanLegacyId).status).toBe('failed');
    expect(scanRow(scanLegacyId).next_scan_at).toBeNull();
  });
});
