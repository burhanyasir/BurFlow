/**
 * Team7 OPS 1032 (2026-12-28): due-scan backlog-age visibility.
 *
 * Candidate wedge: ops-0832 (dec28) exposed the knowledge queue
 * backlog (queuedCount + oldestQueuedAgeMs + backloggedJobs), and
 * ops-0832 (dec27) exposed the per-scan wedge (activeScanAgeMs /
 * stuckScanCount). The scan-side BACKLOG twin is still missing:
 * health says nothing about scans whose next_scan_at is already
 * past but which have not run. The scheduler tick is sequential,
 * capped at 20 due scans, each with a 600s deadline — so a due
 * scan behind two legit batches waits ~6.7h, and a tick that
 * throws before claiming anything (listDueScans/DB failure is
 * caught + logged, heartbeat still refreshed in finally) leaves
 * every tenant's recurring scan un-run while /api/health reads
 * healthy with lastTickAt fresh and no active scan. The owner's
 * knowledge base silently goes stale (sale dates, prices) with
 * no operator signal — exactly the class the knowledge backlog
 * signal closed on the other loop.
 *
 * Fix: WebsiteScanRepository.dueScanBacklog(nowIso) counts rows
 * matching listDueScans' own due predicate (next_scan_at <= now,
 * status queued/completed/failed — crawling is the stuck signal,
 * cancelled/future/manual-null are not due work) and returns the
 * oldest next_scan_at. Scheduler getStatus surfaces dueScanCount
 * (-1 = probe unavailable, throw-free like the knowledge worker)
 * + oldestDueScanAtMs. The snapshot exposes
 * scanJobs.dueScanCount + oldestDueScanAgeMs (clock-skew clamped)
 * and backloggedJobs names websiteScanScheduler when the oldest
 * due scan has waited past 4h — beyond one full worst-case tick
 * (20 x 600s = 200min) plus margin, so a single legit batch
 * never trips it; past it, due intake is beating drain or the
 * tick is not claiming. Keyword-checkable degraded, deliberately
 * OUTSIDE readiness/allHealthy per ops-0453/0653/0753/0832.
 * Counts/ages only, no tenant/scan ids.
 */
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { WebsiteScanRepository } from '@conversation-engine/saas-core';
import { backgroundLoopStatuses } from '../background-loops';
import { createWebsiteScanScheduler } from '../scheduler';

const NOW = 1_800_000_000_000;
const BACKLOG_MS = 4 * 60 * 60_000;
const healthyKnowledge = { running: true, lastTickAtMs: NOW - 5_000 };

function snap(scheduler: Record<string, unknown>) {
  return backgroundLoopStatuses({
    knowledgeWorker: healthyKnowledge as any,
    websiteScanScheduler: {
      running: true, lastTickAtMs: NOW - 60_000,
      activeScanStartedAtMs: null, lastScanSettledAtMs: NOW - 60_000,
      ...scheduler,
    } as any,
  }, NOW);
}

describe('ops 1032 due-scan backlog snapshot', () => {
  it('fresh due scans read healthy with count + oldest age exposed', () => {
    const s = snap({ dueScanCount: 3, oldestDueScanAtMs: NOW - 10 * 60_000 });
    expect(s.status).toBe('healthy');
    expect(s.backloggedJobs).toEqual([]);
    expect((s as any).scanJobs.dueScanCount).toBe(3);
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBe(10 * 60_000);
  });

  it('oldest due past 4h degrades via backloggedJobs, tick fresh + no active/stuck scan', () => {
    const s = snap({ dueScanCount: 25, oldestDueScanAtMs: NOW - BACKLOG_MS - 1 });
    expect(s.status).toBe('degraded');
    expect(s.backloggedJobs).toEqual(['websiteScanScheduler']);
    expect(s.staleJobs).toEqual([]);
    expect(s.stuckJobs).toEqual([]);
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBe(BACKLOG_MS + 1);
  });

  it('exactly at the bound is not backlogged', () => {
    const s = snap({ dueScanCount: 1, oldestDueScanAtMs: NOW - BACKLOG_MS });
    expect(s.status).toBe('healthy');
    expect(s.backloggedJobs).toEqual([]);
  });

  it('no due scans: null age, healthy', () => {
    const s = snap({ dueScanCount: 0, oldestDueScanAtMs: null });
    expect(s.status).toBe('healthy');
    expect((s as any).scanJobs.dueScanCount).toBe(0);
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBeNull();
  });

  it('broken probe: dueScanCount -1 stays visible, age null, no backlog claim', () => {
    const s = snap({ dueScanCount: -1, oldestDueScanAtMs: null });
    expect((s as any).scanJobs.dueScanCount).toBe(-1);
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBeNull();
    expect(s.backloggedJobs).toEqual([]);
  });

  it('absent probe fields (older caller) read null, never backlogged', () => {
    const s = snap({});
    expect((s as any).scanJobs.dueScanCount).toBeNull();
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBeNull();
    expect(s.backloggedJobs).toEqual([]);
    expect(s.status).toBe('healthy');
  });

  it('clock skew: future oldest-due clamps to age 0', () => {
    const s = snap({ dueScanCount: 2, oldestDueScanAtMs: NOW + 90_000 });
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBe(0);
    expect(s.backloggedJobs).toEqual([]);
  });

  it('knowledge + due-scan backlogs list together', () => {
    const s = backgroundLoopStatuses({
      knowledgeWorker: {
        running: true, lastTickAtMs: NOW, queuedCount: 5,
        oldestQueuedAtMs: NOW - 61 * 60_000,
      } as any,
      websiteScanScheduler: {
        running: true, lastTickAtMs: NOW,
        dueScanCount: 9, oldestDueScanAtMs: NOW - BACKLOG_MS - 1,
      } as any,
    }, NOW);
    expect(s.status).toBe('degraded');
    expect(s.backloggedJobs).toEqual(['knowledgeWorker', 'websiteScanScheduler']);
  });

  it('non-running scheduler is not listed backlogged (state degrades), raw age stays', () => {
    const s = snap({
      running: false, dueScanCount: 4,
      oldestDueScanAtMs: NOW - BACKLOG_MS - 5_000,
    });
    expect(s.status).toBe('degraded');
    expect(s.backloggedJobs).toEqual([]);
    expect((s as any).scanJobs.oldestDueScanAgeMs).toBe(BACKLOG_MS + 5_000);
  });
});

describe('ops 1032 repository dueScanBacklog', () => {
  function repoWith(rows: Array<[string, string | null]>) {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE website_scans (
      id TEXT, tenant_id TEXT, root_url TEXT, status TEXT,
      schedule TEXT, next_scan_at TEXT, created_at TEXT, updated_at TEXT)`);
    const ins = db.prepare(
      `INSERT INTO website_scans (id, tenant_id, root_url, status, schedule, next_scan_at, created_at, updated_at)
       VALUES (?, 't1', 'https://x.test/', ?, 'daily', ?, ?, ?)`);
    rows.forEach(([status, next], i) => {
      const ts = next ?? new Date(NOW).toISOString();
      ins.run(`s${i}`, status, next, ts, ts);
    });
    return new WebsiteScanRepository(db as any);
  }
  const iso = (ms: number) => new Date(ms).toISOString();

  it('counts only listDueScans-due rows; oldest next_scan_at wins', () => {
    const repo = repoWith([
      ['completed', iso(NOW - 5 * 60 * 60_000)], // due, oldest
      ['queued', iso(NOW - 60_000)],             // due
      ['failed', iso(NOW - 2 * 60 * 60_000)],    // due (backoff elapsed)
      ['failed', iso(NOW + 60 * 60_000)],        // backoff future: not due
      ['completed', iso(NOW + 24 * 60 * 60_000)],// scheduled future
      ['crawling', iso(NOW - 9 * 60 * 60_000)],  // active: stuck signal, not backlog
      ['cancelled', iso(NOW - 9 * 60 * 60_000)], // dead
      ['queued', null],                          // manual queued: not due-listed
    ]);
    const backlog = (repo as any).dueScanBacklog(iso(NOW));
    expect(backlog.dueCount).toBe(3);
    expect(backlog.oldestDueAtMs).toBe(NOW - 5 * 60 * 60_000);
  });

  it('nothing due: count 0, oldest null', () => {
    const repo = repoWith([['completed', iso(NOW + 60_000)]]);
    const backlog = (repo as any).dueScanBacklog(iso(NOW));
    expect(backlog.dueCount).toBe(0);
    expect(backlog.oldestDueAtMs).toBeNull();
  });
});

describe('ops 1032 scheduler getStatus due-scan probe', () => {
  const baseDeps: any = { pageRepo: {}, kbRepo: {}, docRepo: {}, chunkRepo: {} };

  it('surfaces repo backlog facts', () => {
    const scheduler = createWebsiteScanScheduler({
      ...baseDeps,
      scanRepo: { dueScanBacklog: () => ({ dueCount: 7, oldestDueAtMs: NOW - 123_000 }) },
    } as any, { processDueScans: async () => [] } as any);
    const status = scheduler.getStatus() as any;
    expect(status.dueScanCount).toBe(7);
    expect(status.oldestDueScanAtMs).toBe(NOW - 123_000);
  });

  it('throwing repo probe: getStatus does not throw, -1 + null', () => {
    const scheduler = createWebsiteScanScheduler({
      ...baseDeps,
      scanRepo: { dueScanBacklog: () => { throw new Error('no such table'); } },
    } as any, { processDueScans: async () => [] } as any);
    const status = scheduler.getStatus() as any;
    expect(status.dueScanCount).toBe(-1);
    expect(status.oldestDueScanAtMs).toBeNull();
  });

  it('repo without the probe (older fake): -1 + null, never throws', () => {
    const scheduler = createWebsiteScanScheduler({
      ...baseDeps, scanRepo: {},
    } as any, { processDueScans: async () => [] } as any);
    const status = scheduler.getStatus() as any;
    expect(status.dueScanCount).toBe(-1);
    expect(status.oldestDueScanAtMs).toBeNull();
  });
});
