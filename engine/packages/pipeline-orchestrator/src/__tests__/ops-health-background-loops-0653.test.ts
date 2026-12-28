/**
 * Team7 OPS hunt 0653 (2026-12-27): pipeline background-loop visibility.
 *
 * Twin of saas-api ops-0553/0632 on the pipeline surface. The pipeline
 * process runs two background loops:
 *  - KnowledgeWorker (5s poll): /api/health checks.knowledgeWorker
 *    reported only running/activeJobs/queued — a poll throwing every
 *    5s (queue table/DB broken) still read healthy forever.
 *  - WebsiteScanScheduler (60s tick, overlap-guarded): not in health
 *    at all — a wedged tick (processDueScans hanging past every scan
 *    deadline, e.g. a DB-bridge stall) silently stopped all recurring
 *    scans while /api/health and /api/ready said ok.
 *
 * Fix shape mirrors ops-0553/0632: each loop heartbeats with
 * wedge-proof semantics, /api/health gains checks.backgroundJobs
 * {status, jobs, lastTickAt, staleJobs} with a keyword-checkable
 * degraded status, deliberately OUTSIDE readiness/allHealthy (a
 * wedged scan tick must not 503 the container healthcheck into a
 * restart loop while chat still works; knowledgeWorker not-running
 * stays in dependencyChecks/readiness as ops-0453 put it).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import Database from 'better-sqlite3';
import { KnowledgeWorker } from '../knowledge-worker';
import { createWebsiteScanScheduler } from '../scheduler';
import {
  backgroundLoopStatuses,
  KNOWLEDGE_WORKER_STALE_AFTER_MS,
  WEBSITE_SCAN_SCHEDULER_STALE_AFTER_MS,
} from '../background-loops';

const NOW = 1_800_000_000_000;

describe('ops 0653 background-loop snapshot', () => {
  it('fresh running loops read healthy with lastTickAt and no stale jobs', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: { running: true, lastTickAtMs: NOW - 5_000 },
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - 60_000 },
    }, NOW);
    expect(snap.status).toBe('healthy');
    expect(snap.jobs).toEqual({ knowledgeWorker: 'running', websiteScanScheduler: 'running' });
    expect(snap.lastTickAt.knowledgeWorker).toBe(new Date(NOW - 5_000).toISOString());
    expect(snap.lastTickAt.websiteScanScheduler).toBe(new Date(NOW - 60_000).toISOString());
    expect(snap.staleJobs).toEqual([]);
  });

  it('wedged knowledge poll (running, tick older than stale window) degrades', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: { running: true, lastTickAtMs: NOW - KNOWLEDGE_WORKER_STALE_AFTER_MS - 1 },
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - 60_000 },
    }, NOW);
    expect(snap.status).toBe('degraded');
    expect(snap.staleJobs).toEqual(['knowledgeWorker']);
    expect(snap.jobs.knowledgeWorker).toBe('running');
  });

  it('wedged scan-scheduler tick degrades; a legit long tick inside the window does not', () => {
    // Legit worst tick: 20 due scans x 10min per-scan deadline cap =
    // 200min sequential. The stale window must exceed that.
    expect(WEBSITE_SCAN_SCHEDULER_STALE_AFTER_MS).toBeGreaterThan(20 * 600_000);
    const legit = backgroundLoopStatuses({
      knowledgeWorker: { running: true, lastTickAtMs: NOW },
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - 20 * 600_000 },
    }, NOW);
    expect(legit.status).toBe('healthy');
    const wedged = backgroundLoopStatuses({
      knowledgeWorker: { running: true, lastTickAtMs: NOW },
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - WEBSITE_SCAN_SCHEDULER_STALE_AFTER_MS - 1 },
    }, NOW);
    expect(wedged.status).toBe('degraded');
    expect(wedged.staleJobs).toEqual(['websiteScanScheduler']);
  });

  it('never-ticked running loop is not stale; not_started and stopped degrade without staleness', () => {
    const neverTicked = backgroundLoopStatuses({
      knowledgeWorker: { running: true, lastTickAtMs: null },
      websiteScanScheduler: { running: true, lastTickAtMs: null },
    }, NOW);
    expect(neverTicked.staleJobs).toEqual([]);
    expect(neverTicked.lastTickAt).toEqual({ knowledgeWorker: null, websiteScanScheduler: null });

    const missing = backgroundLoopStatuses({
      knowledgeWorker: { running: false, lastTickAtMs: NOW - 999_999_999 },
      websiteScanScheduler: null,
    }, NOW);
    expect(missing.status).toBe('degraded');
    expect(missing.jobs).toEqual({ knowledgeWorker: 'stopped', websiteScanScheduler: 'not_started' });
    expect(missing.staleJobs).toEqual([]);
  });
});

function makeWorker() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE knowledge_queue (
    document_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, source_type TEXT NOT NULL,
    original_name TEXT NOT NULL, content_hash TEXT, status TEXT NOT NULL DEFAULT 'queued',
    error TEXT, queued_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
  const pipeline: any = { db, processDocument: async () => ({ chunks: [], knowledgeVersion: 1 }) };
  const adminStore: any = { upsertDocument: () => undefined };
  const worker = new KnowledgeWorker(pipeline, adminStore, { pollIntervalMs: 60_000 });
  return { db, worker };
}

describe('ops 0653 knowledge worker heartbeat', () => {
  it('successful poll heartbeats; getStatus exposes lastTickAtMs', async () => {
    const { worker } = makeWorker();
    (worker as any).running = true;
    expect(worker.getStatus().lastTickAtMs).toBeNull();
    const before = Date.now();
    await (worker as any).poll();
    const tick = worker.getStatus().lastTickAtMs;
    expect(typeof tick).toBe('number');
    expect(tick!).toBeGreaterThanOrEqual(before);
  });

  it('a throwing poll does NOT heartbeat (wedge cannot mask itself)', async () => {
    const { db, worker } = makeWorker();
    (worker as any).running = true;
    await (worker as any).poll();
    const seeded = Date.now() - 10 * 60_000;
    (worker as any).lastTickAtMs = seeded;
    db.exec('DROP TABLE knowledge_queue');
    await expect((worker as any).poll()).rejects.toThrow();
    expect(worker.getStatus().lastTickAtMs).toBe(seeded);
    // And the snapshot over that state reads stale/degraded.
    const snap = backgroundLoopStatuses({
      knowledgeWorker: worker.getStatus(),
      websiteScanScheduler: { running: true, lastTickAtMs: Date.now() },
    });
    expect(snap.status).toBe('degraded');
    expect(snap.staleJobs).toEqual(['knowledgeWorker']);
  });

  it('saturated poll (all slots busy) still heartbeats — loop alive, jobs in flight', async () => {
    const { worker } = makeWorker();
    (worker as any).running = true;
    (worker as any).activeJobs = 99;
    await (worker as any).poll();
    expect(typeof worker.getStatus().lastTickAtMs).toBe('number');
  });

  it('getStatus does not throw when the queue table is gone (health must report, not 500)', () => {
    const { db, worker } = makeWorker();
    db.exec('DROP TABLE knowledge_queue');
    const status = worker.getStatus();
    expect(status.queuedCount).toBe(-1);
  });
});

describe('ops 0653 website scan scheduler heartbeat', () => {
  const deps: any = {
    scanRepo: {}, pageRepo: {}, kbRepo: {}, docRepo: {}, chunkRepo: {},
  };

  it('start seeds + tick begin/finish heartbeat; stop reads stopped', async () => {
    let ticks = 0;
    const scheduler = createWebsiteScanScheduler(deps, {
      intervalMs: 60_000,
      processDueScans: async () => { ticks++; return []; },
    });
    expect(scheduler.getStatus()).toEqual({ running: false, tickInFlight: false, lastTickAtMs: null, activeScanStartedAtMs: null, lastScanSettledAtMs: null, dueScanCount: -1, oldestDueScanAtMs: null });
    scheduler.start();
    // Immediate first tick runs; let it settle.
    await new Promise((r) => setTimeout(r, 20));
    const status = scheduler.getStatus();
    expect(status.running).toBe(true);
    expect(status.tickInFlight).toBe(false);
    expect(typeof status.lastTickAtMs).toBe('number');
    expect(ticks).toBe(1);
    scheduler.stop();
    expect(scheduler.getStatus().running).toBe(false);
  });

  it('overlap skip records nothing while a tick is wedged', async () => {
    let release!: () => void;
    const scheduler = createWebsiteScanScheduler(deps, {
      intervalMs: 60_000,
      processDueScans: () => new Promise<any[]>((r) => { release = () => r([]); }),
    });
    const first = scheduler.runNow();
    await new Promise((r) => setTimeout(r, 10));
    expect(scheduler.getStatus().tickInFlight).toBe(true);
    const beginTick = scheduler.getStatus().lastTickAtMs;
    expect(typeof beginTick).toBe('number');
    // Overlapping ticks must not refresh the heartbeat, or a wedged
    // tick would never age into stale.
    await new Promise((r) => setTimeout(r, 15));
    await scheduler.runNow();
    expect(scheduler.getStatus().lastTickAtMs).toBe(beginTick);
    const aged = Date.now() - WEBSITE_SCAN_SCHEDULER_STALE_AFTER_MS - 1_000;
    const snap = backgroundLoopStatuses({
      knowledgeWorker: { running: true, lastTickAtMs: Date.now() },
      websiteScanScheduler: { running: true, lastTickAtMs: aged },
    });
    expect(snap.staleJobs).toEqual(['websiteScanScheduler']);
    release();
    await first;
    expect(scheduler.getStatus().tickInFlight).toBe(false);
    // Finish heartbeat lands after the wedge clears.
    expect(scheduler.getStatus().lastTickAtMs!).toBeGreaterThan(beginTick!);
  });
});

describe('ops 0653 server wiring', () => {
  const server = readFileSync(join(__dirname, '..', 'server.ts'), 'utf-8');

  it('/api/health carries checks.backgroundJobs outside readiness/allHealthy', () => {
    const healthBlock = server.slice(server.indexOf("app.get('/api/health'"), server.indexOf("app.get('/api/metrics'"));
    expect(healthBlock).toContain('backgroundJobs');
    expect(healthBlock).toContain('backgroundLoopStatuses');
    // Readiness stays dependency-only: no backgroundJobs, no 503 on wedge.
    const readyBlock = server.slice(server.indexOf("app.get('/api/ready'"), server.indexOf("app.get('/api/health'"));
    expect(readyBlock).not.toContain('backgroundJobs');
    expect(readyBlock).toContain('dependencyChecks(false)');
  });

  it('scan scheduler status reaches health through a holder (created after routes)', () => {
    expect(server).toContain('websiteScanScheduler.getStatus()');
    expect(server).toMatch(/scanSchedulerStatus|websiteScanSchedulerHolder/);
  });
});
