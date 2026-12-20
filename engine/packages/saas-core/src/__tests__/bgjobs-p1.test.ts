import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '../db/database';
import { UserRepository, TenantRepository, WebsiteScanRepository } from '../db/repositories';

// Background-jobs hunt 2026-12-20 P1-1 remainder (failed-scan backoff
// already landed with scanner P1): conditional scan claim + stale
// 'crawling' reclaim, plus tenant-settings CAS used by autopilot ROI.

let db: Database.Database;
let scanRepo: WebsiteScanRepository;
let tenantRepo: TenantRepository;
let tenantId: string;

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  scanRepo = new WebsiteScanRepository(db);
  const user = userRepo.create({ email: 'bg@test.com', password: 'password123', name: 'BG' });
  tenantId = tenantRepo.create({ name: 'BG Tenant', ownerId: user.id }).id;
});

function makeScan(schedule: 'daily' | 'weekly' | 'manual', nextScanAt?: string) {
  return scanRepo.create({
    tenantId, rootUrl: 'https://bg.test/', crawlMode: 'discover', schedule, nextScanAt,
  });
}

describe('P1-1 conditional scan claim', () => {
  it('exactly one claim wins; a fresh crawling scan cannot be re-claimed', () => {
    const scan = makeScan('manual');
    expect(scanRepo.markRunning(scan.id)).toBe(true);
    expect(scanRepo.findById(scan.id)!.status).toBe('crawling');
    // Second tick/process racing the same scan loses.
    expect(scanRepo.markRunning(scan.id)).toBe(false);
  });

  it('cancelled and not-due completed scans are not claimable', () => {
    const cancelled = makeScan('manual');
    scanRepo.cancelRunning(tenantId);
    expect(scanRepo.markRunning(cancelled.id)).toBe(false);

    const done = makeScan('daily', new Date(Date.now() + 86_400_000).toISOString());
    db.prepare("UPDATE website_scans SET status = 'completed' WHERE id = ?").run(done.id);
    expect(scanRepo.markRunning(done.id)).toBe(false);
    // Once due, the same row is claimable again (scheduled rescan).
    db.prepare("UPDATE website_scans SET next_scan_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), done.id);
    expect(scanRepo.markRunning(done.id)).toBe(true);
  });

  it('failed scan in backoff is not claimable until next_scan_at', () => {
    const scan = makeScan('daily', new Date(Date.now() - 1000).toISOString());
    expect(scanRepo.markRunning(scan.id)).toBe(true);
    scanRepo.markFailed(scan.id, 'site down');
    const failed = scanRepo.findById(scan.id)!;
    expect(failed.status).toBe('failed');
    expect(new Date(failed.nextScanAt!).getTime()).toBeGreaterThan(Date.now() + 60_000);
    // No 60s hot-loop: neither due-listed nor claimable.
    expect(scanRepo.listDueScans(new Date().toISOString())).toEqual([]);
    expect(scanRepo.markRunning(scan.id)).toBe(false);
  });
});

describe('P1-1 stale crawling reclaim', () => {
  it('scheduled scan stuck crawling is re-queued due; manual is parked failed', () => {
    const scheduled = makeScan('daily', new Date(Date.now() - 1000).toISOString());
    const manual = makeScan('manual');
    const fresh = makeScan('daily', new Date(Date.now() - 1000).toISOString());
    const staleStart = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    db.prepare("UPDATE website_scans SET status = 'crawling', started_at = ? WHERE id IN (?, ?)")
      .run(staleStart, scheduled.id, manual.id);
    db.prepare("UPDATE website_scans SET status = 'crawling', started_at = ? WHERE id = ?")
      .run(new Date().toISOString(), fresh.id);

    expect(scanRepo.reclaimStaleCrawling()).toBe(2);

    const reclaimed = scanRepo.findById(scheduled.id)!;
    expect(reclaimed.status).toBe('queued');
    expect(scanRepo.listDueScans(new Date().toISOString()).map((s) => s.id)).toContain(scheduled.id);
    expect(scanRepo.markRunning(scheduled.id)).toBe(true);

    const parked = scanRepo.findById(manual.id)!;
    expect(parked.status).toBe('failed');
    expect(parked.lastError).toMatch(/interrupted/i);
    expect(parked.nextScanAt).toBeUndefined();

    // A scan legitimately crawling inside its lease is untouched.
    expect(scanRepo.findById(fresh.id)!.status).toBe('crawling');
  });
});

describe('tenant settings CAS (autopilot ROI claim substrate)', () => {
  it('guard abort leaves settings untouched; applied merge preserves other keys', () => {
    const before = tenantRepo.findById(tenantId)!.settings as any;
    const aborted = tenantRepo.mergeTenantSettings(tenantId, () => null);
    expect(aborted.applied).toBe(false);
    expect((tenantRepo.findById(tenantId)!.settings as any).branding).toEqual(before.branding);

    const applied = tenantRepo.mergeTenantSettings(tenantId, (settings) => ({
      ...settings, autopilot: { roi: { nextRunAt: '2030-01-01T00:00:00.000Z' } },
    }));
    expect(applied.applied).toBe(true);
    const after = tenantRepo.findById(tenantId)!.settings as any;
    expect(after.autopilot.roi.nextRunAt).toBe('2030-01-01T00:00:00.000Z');
    expect(after.branding).toEqual(before.branding);
  });
});
