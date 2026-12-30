import { describe, it, expect, vi, afterEach } from 'vitest';
import { WebsiteScannerService } from '../services/website-scanner';

/**
 * Ops 0653 (2026-12-29): one poison due scan starved every tenant's
 * recurring rescan. processDueScans awaited runScan per due scan with
 * no per-scan isolation, but runScan CAN throw outside runScanLocked's
 * catch: the row vanished between listDueScans and runScan ("Scan …
 * not found"), findById/markFailed themselves throw while the DB is
 * faulting, etc. listDueScans is oldest-first, so the same poison row
 * headed every tick: the pass aborted before scans 2..20, the
 * scheduler caught + logged + refreshed its heartbeat, and no other
 * tenant's due rescan ever ran while health read fresh. Every sibling
 * drain isolates per item (reminder all-tenants, autopilot per-tenant,
 * webhook per-delivery); the due-scan pass was the outlier.
 *
 * Fix contract: a throwing scan is logged and skipped, the rest of
 * the pass still runs, settled progress still fires for it, and the
 * pass resolves with the scans that did settle. The poison row stays
 * due (visible in the due-scan backlog) and retries next tick — it
 * just no longer holds the queue hostage.
 */
function scannerWithDue(
  ids: string[],
  findById: (id: string) => any,
) {
  const scanRepo: any = {
    reclaimStaleCrawling: () => 0,
    listDueScans: () => ids.map((id) => ({ id })),
    findById,
  };
  return new WebsiteScannerService(
    { scanRepo, pageRepo: {}, kbRepo: {}, docRepo: {}, chunkRepo: {} } as any,
    {},
  );
}

// Cancelled rows return from runScan immediately — a settled scan
// that needs no crawl/DB machinery (0832 harness shape).
const cancelled = (id: string) => ({ id, status: 'cancelled', tenantId: 't1' });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ops 0653 due-scan poison isolation', () => {
  it('a due scan that vanished before runScan does not abort the rest of the pass', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events: string[] = [];
    const scanner = scannerWithDue(
      ['poison', 'good1', 'good2'],
      (id) => (id === 'poison' ? null : cancelled(id)),
    );
    const results = await scanner.processDueScans(
      new Date().toISOString(), 20, (p: any) => events.push(p.phase),
    );
    expect(results.map((r: any) => r.id)).toEqual(['good1', 'good2']);
    // Settled fires for the poison scan too — the wedge signal must
    // not read it as still-active.
    expect(events).toEqual([
      'started', 'settled', 'started', 'settled', 'started', 'settled',
    ]);
    // The skip is honest, not silent: one warning naming the scan.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('poison');
  });

  it('a scan whose repo reads throw (DB fault) is skipped, later scans still run', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scanner = scannerWithDue(
      ['good1', 'poison', 'good2'],
      (id) => {
        if (id === 'poison') throw new Error('database is locked');
        return cancelled(id);
      },
    );
    const results = await scanner.processDueScans(new Date().toISOString());
    expect(results.map((r: any) => r.id)).toEqual(['good1', 'good2']);
  });

  it('an all-poison pass resolves empty instead of throwing the tick', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scanner = scannerWithDue(['a', 'b'], () => null);
    await expect(
      scanner.processDueScans(new Date().toISOString()),
    ).resolves.toEqual([]);
  });

  it('a healthy pass is unchanged: every due scan settles in order, no warnings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scanner = scannerWithDue(['a', 'b'], cancelled);
    const results = await scanner.processDueScans(new Date().toISOString());
    expect(results.map((r: any) => r.id)).toEqual(['a', 'b']);
    expect(warn).not.toHaveBeenCalled();
  });
});
