/**
 * Team7 OPS hunt 0832 (2026-12-27): per-scan scheduler heartbeat —
 * scan-level wedge visibility, twin of ops-0753 knowledge jobs.
 *
 * Ops-0653 made the website-scan scheduler LOOP visible in
 * /api/health (lastTickAt/staleJobs), but the tick heartbeat is
 * begin+finish with a 4h stale window (legit worst tick: 20 due
 * scans x 600s deadline cap = 200min). That leaves the scan-level
 * wedge invisible for hours and indistinguishable from a busy tick:
 * one scan hanging past its deadline (post-crawl sync/brand call
 * with no timeout, DB-bridge stall) blocks every later due scan
 * sequentially, yet health reads healthy until the 4h loop stale.
 *
 * Fix: processDueScans reports per-scan started/settled progress
 * (saas-core API: optional callback, a throwing callback never
 * breaks the scan pass); the scheduler records the active scan's
 * start at dispatch only (never refreshed — a wedged scan cannot
 * mask itself) and a settled timestamp only when a scan settles.
 * A scan older than 30m — reclaimStaleCrawling's own stranded
 * bound, well past the 600s crawl deadline cap — is stuck.
 * checks.backgroundJobs gains a scanJobs block {activeScanAgeMs,
 * stuckScanCount, lastScanSettledAt} and stuckJobs can name
 * websiteScanScheduler, keyword-checkable degraded, deliberately
 * OUTSIDE readiness/allHealthy per ops-0453/0653/0753 (restarting
 * does not unhang the scan; chat still works). Ages/counts only —
 * no tenant or scan ids.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { WebsiteScannerService } from '@conversation-engine/saas-core';
import { backgroundLoopStatuses } from '../background-loops';
import { createWebsiteScanScheduler } from '../scheduler';

const NOW = 1_800_000_000_000;
const STUCK_MS = 30 * 60_000; // reclaimStaleCrawling stranded bound
const healthyKnowledge = { running: true, lastTickAtMs: NOW - 5_000 };

describe('ops 0832 backgroundJobs scan-job snapshot', () => {
  it('busy tick progressing scan-to-scan reads healthy with scan ages exposed', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: healthyKnowledge,
      websiteScanScheduler: {
        running: true,
        // Tick began 100min ago (long legit batch) but scans settle.
        lastTickAtMs: NOW - 100 * 60_000,
        activeScanStartedAtMs: NOW - 3 * 60_000,
        lastScanSettledAtMs: NOW - 3 * 60_000,
      } as any,
    }, NOW);
    expect(snap.status).toBe('healthy');
    expect(snap.staleJobs).toEqual([]);
    expect((snap as any).stuckJobs).toEqual([]);
    expect((snap as any).scanJobs).toEqual({
      activeScanAgeMs: 3 * 60_000,
      stuckScanCount: 0,
      lastScanSettledAt: new Date(NOW - 3 * 60_000).toISOString(),
      // Ops 1032 due-scan backlog fields: absent probe reads null.
      dueScanCount: null,
      oldestDueScanAgeMs: null,
    });
  });

  it('wedged scan degrades via stuckJobs long before the 4h loop stale', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: healthyKnowledge,
      websiteScanScheduler: {
        running: true,
        lastTickAtMs: NOW - STUCK_MS - 60_000, // tick begin; far from 4h stale
        activeScanStartedAtMs: NOW - STUCK_MS - 60_000,
        lastScanSettledAtMs: NOW - STUCK_MS - 5 * 60_000,
      } as any,
    }, NOW);
    expect(snap.status).toBe('degraded');
    expect((snap as any).stuckJobs).toEqual(['websiteScanScheduler']);
    // Scan wedge is distinct from loop wedge: tick not yet stale.
    expect(snap.staleJobs).toEqual([]);
    expect((snap as any).scanJobs.stuckScanCount).toBe(1);
    expect((snap as any).scanJobs.activeScanAgeMs).toBe(STUCK_MS + 60_000);
  });

  it('idle scheduler: null ages, no stuck, last settled still reported', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: healthyKnowledge,
      websiteScanScheduler: {
        running: true, lastTickAtMs: NOW,
        activeScanStartedAtMs: null, lastScanSettledAtMs: NOW - 60_000,
      } as any,
    }, NOW);
    expect(snap.status).toBe('healthy');
    expect((snap as any).scanJobs).toEqual({
      activeScanAgeMs: null, stuckScanCount: 0,
      lastScanSettledAt: new Date(NOW - 60_000).toISOString(),
      dueScanCount: null, oldestDueScanAgeMs: null,
    });
  });

  it('missing/stopped probe: stable scanJobs shape, stuckJobs excludes it (state degrades)', () => {
    const missing = backgroundLoopStatuses({
      knowledgeWorker: healthyKnowledge, websiteScanScheduler: null,
    }, NOW);
    expect(missing.status).toBe('degraded');
    expect((missing as any).stuckJobs).toEqual([]);
    expect((missing as any).scanJobs).toEqual({
      activeScanAgeMs: null, stuckScanCount: 0, lastScanSettledAt: null,
      dueScanCount: null, oldestDueScanAgeMs: null,
    });

    const stopped = backgroundLoopStatuses({
      knowledgeWorker: healthyKnowledge,
      websiteScanScheduler: {
        running: false, lastTickAtMs: NOW,
        activeScanStartedAtMs: NOW - STUCK_MS - 1, lastScanSettledAtMs: null,
      } as any,
    }, NOW);
    expect(stopped.status).toBe('degraded');
    expect((stopped as any).stuckJobs).toEqual([]);
    // Raw count still visible for the operator.
    expect((stopped as any).scanJobs.stuckScanCount).toBe(1);
  });

  it('future scan start (clock skew) clamps age at 0 and is never stuck', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: healthyKnowledge,
      websiteScanScheduler: {
        running: true, lastTickAtMs: NOW,
        activeScanStartedAtMs: NOW + 60_000, lastScanSettledAtMs: null,
      } as any,
    }, NOW);
    expect(snap.status).toBe('healthy');
    expect((snap as any).scanJobs.activeScanAgeMs).toBe(0);
    expect((snap as any).scanJobs.stuckScanCount).toBe(0);
  });

  it('knowledge + scan wedges list together in stuckJobs', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: {
        running: true, lastTickAtMs: NOW, activeJobs: 3,
        oldestActiveJobStartedAtMs: NOW - STUCK_MS - 1,
        stuckJobCount: 3, lastJobCompletedAtMs: null,
      } as any,
      websiteScanScheduler: {
        running: true, lastTickAtMs: NOW - STUCK_MS - 1,
        activeScanStartedAtMs: NOW - STUCK_MS - 1, lastScanSettledAtMs: null,
      } as any,
    }, NOW);
    expect(snap.status).toBe('degraded');
    expect((snap as any).stuckJobs).toEqual(['knowledgeWorker', 'websiteScanScheduler']);
  });
});

describe('ops 0832 scheduler per-scan heartbeat', () => {
  const deps: any = { scanRepo: {}, pageRepo: {}, kbRepo: {}, docRepo: {}, chunkRepo: {} };

  it('started records active scan, settled clears it and stamps last settled', async () => {
    let release!: () => void;
    const scheduler = createWebsiteScanScheduler(deps, {
      intervalMs: 60_000,
      processDueScans: async (_now: string, onProgress: any) => {
        onProgress({ phase: 'started' });
        await new Promise<void>((r) => { release = r; });
        onProgress({ phase: 'settled' });
        onProgress({ phase: 'started' });
        onProgress({ phase: 'settled' });
        return [{}, {}];
      },
    } as any);
    expect((scheduler.getStatus() as any).activeScanStartedAtMs).toBeNull();
    expect((scheduler.getStatus() as any).lastScanSettledAtMs).toBeNull();
    const tick = scheduler.runNow();
    await new Promise((r) => setTimeout(r, 10));
    const activeAt = (scheduler.getStatus() as any).activeScanStartedAtMs;
    expect(typeof activeAt).toBe('number');
    expect((scheduler.getStatus() as any).lastScanSettledAtMs).toBeNull();
    // Overlap skip records nothing: a wedged scan cannot refresh itself.
    await scheduler.runNow();
    expect((scheduler.getStatus() as any).activeScanStartedAtMs).toBe(activeAt);
    release();
    await tick;
    expect((scheduler.getStatus() as any).activeScanStartedAtMs).toBeNull();
    expect(typeof (scheduler.getStatus() as any).lastScanSettledAtMs).toBe('number');
  });

  it('throwing due-scan pass clears active scan without faking a settle', async () => {
    const scheduler = createWebsiteScanScheduler(deps, {
      intervalMs: 60_000,
      processDueScans: async (_now: string, onProgress: any) => {
        onProgress({ phase: 'started' });
        throw new Error('listDueScans exploded');
      },
    } as any);
    await scheduler.runNow();
    expect(scheduler.getStatus().tickInFlight).toBe(false);
    expect((scheduler.getStatus() as any).activeScanStartedAtMs).toBeNull();
    // No scan settled, so no settled stamp may appear.
    expect((scheduler.getStatus() as any).lastScanSettledAtMs).toBeNull();
  });
});

describe('ops 0832 saas-core processDueScans progress callback', () => {
  function scannerWithDue(ids: string[]) {
    const scanRepo: any = {
      reclaimStaleCrawling: () => 0,
      listDueScans: () => ids.map((id) => ({ id })),
      // Cancelled rows return from runScan immediately — the pass
      // still dispatches and settles each due scan in order.
      findById: (id: string) => ({ id, status: 'cancelled', tenantId: 't1' }),
    };
    return new WebsiteScannerService(
      { scanRepo, pageRepo: {}, kbRepo: {}, docRepo: {}, chunkRepo: {} } as any, {},
    );
  }

  it('reports started/settled per due scan, in order', async () => {
    const events: string[] = [];
    const results = await (scannerWithDue(['a', 'b']) as any).processDueScans(
      new Date().toISOString(), 20, (p: any) => events.push(p.phase),
    );
    expect(results).toHaveLength(2);
    expect(events).toEqual(['started', 'settled', 'started', 'settled']);
  });

  it('a throwing progress callback never breaks the scan pass', async () => {
    const results = await (scannerWithDue(['a']) as any).processDueScans(
      new Date().toISOString(), 20, () => { throw new Error('observer boom'); },
    );
    expect(results).toHaveLength(1);
  });

  it('no callback keeps the old two-argument behaviour', async () => {
    const results = await scannerWithDue(['a']).processDueScans(new Date().toISOString());
    expect(results).toHaveLength(1);
  });
});

describe('ops 0832 server wiring', () => {
  const server = readFileSync(join(__dirname, '..', 'server.ts'), 'utf-8');

  it('scanJobs rides checks.backgroundJobs in /api/health, never /api/ready', () => {
    const healthBlock = server.slice(server.indexOf("app.get('/api/health'"), server.indexOf("app.get('/api/metrics'"));
    expect(healthBlock).toContain('scanJobs');
    const readyBlock = server.slice(server.indexOf("app.get('/api/ready'"), server.indexOf("app.get('/api/health'"));
    expect(readyBlock).not.toContain('scanJobs');
    expect(readyBlock).not.toContain('stuckJobs');
    expect(readyBlock).not.toContain('backgroundJobs');
  });
});
