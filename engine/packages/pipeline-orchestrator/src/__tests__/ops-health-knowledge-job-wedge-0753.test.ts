/**
 * Team7 OPS hunt 0753 (2026-12-27): knowledge job-level wedge visibility.
 *
 * Ops-0653 made the knowledge POLL loop visible in /api/health
 * (checks.backgroundJobs lastTickAt/staleJobs), but the heartbeat
 * records on a saturated poll too — deliberately, the loop is alive.
 * That leaves the job-level wedge invisible: if every processItem
 * hangs (e.g. an embedding call with no timeout), all 3 slots stay
 * busy forever, the saturated poll keeps heartbeating fresh, the
 * stale-lease reclaim skips in-flight rows, queued documents pile up,
 * and health reads healthy with only activeJobs=3 to show for it. A
 * single wedged job among flowing ones is likewise indistinguishable
 * from busy.
 *
 * Fix: the worker tracks each in-flight job's start time (recorded at
 * claim/dispatch only — a poll must never refresh it, or the wedge
 * masks itself exactly like the loop heartbeat would) and a
 * completion timestamp recorded only when a job actually settles.
 * A job older than the worker's own stale-processing lease (30m —
 * the bound past which the system already calls a row stranded) is
 * stuck. checks.backgroundJobs gains stuckJobs + a knowledgeJobs
 * block {activeJobs, oldestActiveJobAgeMs, stuckJobCount,
 * lastJobCompletedAt}, keyword-checkable degraded, deliberately
 * OUTSIDE readiness/allHealthy per ops-0453/0653 (restarting does
 * not unhang an upstream call; chat still works). Counts/ages only —
 * no tenant or document ids. getStatus stays throw-free on a broken
 * queue table: the new fields are in-memory.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import Database from 'better-sqlite3';
import { KnowledgeWorker } from '../knowledge-worker';
import { backgroundLoopStatuses } from '../background-loops';

const NOW = 1_800_000_000_000;
const LEASE_MS = 30 * 60_000; // default staleProcessingMs

describe('ops 0753 backgroundJobs knowledge-job snapshot', () => {
  it('fresh poll + young active job reads healthy with job ages exposed', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: {
        running: true, lastTickAtMs: NOW - 5_000,
        activeJobs: 1, oldestActiveJobStartedAtMs: NOW - 60_000,
        stuckJobCount: 0, lastJobCompletedAtMs: NOW - 120_000,
      } as any,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - 60_000 },
    }, NOW);
    expect(snap.status).toBe('healthy');
    expect((snap as any).stuckJobs).toEqual([]);
    expect(snap.staleJobs).toEqual([]);
    expect((snap as any).knowledgeJobs).toEqual({
      activeJobs: 1,
      oldestActiveJobAgeMs: 60_000,
      stuckJobCount: 0,
      lastJobCompletedAt: new Date(NOW - 120_000).toISOString(),
      queuedCount: null, oldestQueuedAgeMs: null, // ops 0832 backlog fields
    });
  });

  it('saturated-but-wedged jobs degrade via stuckJobs while the poll stays fresh (not stale)', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: {
        running: true, lastTickAtMs: NOW - 5_000, // saturated poll heartbeating
        activeJobs: 3, oldestActiveJobStartedAtMs: NOW - LEASE_MS - 60_000,
        stuckJobCount: 3, lastJobCompletedAtMs: NOW - LEASE_MS - 60_000,
      } as any,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - 60_000 },
    }, NOW);
    expect(snap.status).toBe('degraded');
    expect((snap as any).stuckJobs).toEqual(['knowledgeWorker']);
    // Job wedge is distinct from loop wedge: poll is fresh, not stale.
    expect(snap.staleJobs).toEqual([]);
    expect((snap as any).knowledgeJobs.stuckJobCount).toBe(3);
    expect((snap as any).knowledgeJobs.oldestActiveJobAgeMs).toBe(LEASE_MS + 60_000);
  });

  it('idle worker: null ages, no stuck, last completion still reported', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: {
        running: true, lastTickAtMs: NOW,
        activeJobs: 0, oldestActiveJobStartedAtMs: null,
        stuckJobCount: 0, lastJobCompletedAtMs: null,
      } as any,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW },
    }, NOW);
    expect(snap.status).toBe('healthy');
    expect((snap as any).knowledgeJobs).toEqual({
      activeJobs: 0, oldestActiveJobAgeMs: null, stuckJobCount: 0, lastJobCompletedAt: null, queuedCount: null, oldestQueuedAgeMs: null,
    });
  });

  it('missing/stopped probe: stable knowledgeJobs shape, stuckJobs empty (state already degrades)', () => {
    const missing = backgroundLoopStatuses({
      knowledgeWorker: null,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW },
    }, NOW);
    expect(missing.status).toBe('degraded');
    expect((missing as any).stuckJobs).toEqual([]);
    expect((missing as any).knowledgeJobs).toEqual({
      activeJobs: null, oldestActiveJobAgeMs: null, stuckJobCount: 0, lastJobCompletedAt: null, queuedCount: null, oldestQueuedAgeMs: null,
    });

    const stopped = backgroundLoopStatuses({
      knowledgeWorker: {
        running: false, lastTickAtMs: NOW,
        activeJobs: 1, oldestActiveJobStartedAtMs: NOW - LEASE_MS - 1,
        stuckJobCount: 1, lastJobCompletedAtMs: null,
      } as any,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW },
    }, NOW);
    expect(stopped.status).toBe('degraded');
    expect((stopped as any).stuckJobs).toEqual([]);
    // Raw count still visible for the operator.
    expect((stopped as any).knowledgeJobs.stuckJobCount).toBe(1);
  });

  it('future start timestamp (clock skew) clamps age at 0, never negative', () => {
    const snap = backgroundLoopStatuses({
      knowledgeWorker: {
        running: true, lastTickAtMs: NOW,
        activeJobs: 1, oldestActiveJobStartedAtMs: NOW + 60_000,
        stuckJobCount: 0, lastJobCompletedAtMs: null,
      } as any,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW },
    }, NOW);
    expect((snap as any).knowledgeJobs.oldestActiveJobAgeMs).toBe(0);
    expect(snap.status).toBe('healthy');
  });
});

function makeWorker(processDocument?: any) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE knowledge_queue (
    document_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, source_type TEXT NOT NULL,
    original_name TEXT NOT NULL, content_hash TEXT, status TEXT NOT NULL DEFAULT 'queued',
    error TEXT, queued_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
  const pipeline: any = {
    db,
    processDocument: processDocument ?? vi.fn(async () => ({ chunks: [{}], knowledgeVersion: 1 })),
  };
  const adminStore: any = { upsertDocument: () => undefined };
  const worker = new KnowledgeWorker(pipeline, adminStore, { pollIntervalMs: 60_000 });
  (worker as any).running = true;
  const insert = (id: string) => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO knowledge_queue (document_id, tenant_id, source_type, original_name, content_hash, status, error, queued_at, updated_at)
       VALUES (?, 'tenant-1', 'text', ?, 'h', 'queued', NULL, ?, ?)`,
    ).run(id, `${id}.txt`, now, now);
    worker.registerContent(id, 'hello knowledge');
  };
  const settle = async () => {
    for (let i = 0; i < 50 && (worker as any).activeJobs > 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { db, worker, insert, settle };
}

describe('ops 0753 knowledge worker job tracking', () => {
  it('completed job clears oldest-active and records completion time', async () => {
    const { worker, insert, settle } = makeWorker();
    expect(worker.getStatus()).toMatchObject({
      activeJobs: 0, oldestActiveJobStartedAtMs: null, stuckJobCount: 0, lastJobCompletedAtMs: null,
    });
    insert('doc-1');
    const before = Date.now();
    await (worker as any).poll();
    await settle();
    const status = worker.getStatus();
    expect(status.activeJobs).toBe(0);
    expect(status.oldestActiveJobStartedAtMs).toBeNull();
    expect(status.stuckJobCount).toBe(0);
    expect(typeof status.lastJobCompletedAtMs).toBe('number');
    expect(status.lastJobCompletedAtMs!).toBeGreaterThanOrEqual(before);
  });

  it('failed job still settles: completion recorded, slot freed, not stuck', async () => {
    const { worker, insert, settle } = makeWorker(
      vi.fn(async () => { throw new Error('embedding upstream down'); }),
    );
    insert('doc-1');
    await (worker as any).poll();
    await settle();
    const status = worker.getStatus();
    expect(status.activeJobs).toBe(0);
    expect(status.stuckJobCount).toBe(0);
    expect(typeof status.lastJobCompletedAtMs).toBe('number');
  });

  it('wedged job ages into stuck past the lease; polls never refresh its start time', async () => {
    let release!: () => void;
    const { worker, insert, settle } = makeWorker(
      vi.fn(() => new Promise((r) => { release = () => r({ chunks: [{}], knowledgeVersion: 1 }); })),
    );
    insert('doc-1');
    await (worker as any).poll();
    await new Promise((r) => setTimeout(r, 10));
    let status = worker.getStatus();
    expect(status.activeJobs).toBe(1);
    expect(status.stuckJobCount).toBe(0); // young job is busy, not stuck
    expect(typeof status.oldestActiveJobStartedAtMs).toBe('number');
    expect(status.lastJobCompletedAtMs).toBeNull();

    // Age the job past the lease, as a hang would. Boundary: exactly
    // at the lease is not stuck, past it is.
    const inFlight = (worker as any).inFlight as Map<string, number>;
    inFlight.set('doc-1', Date.now() - LEASE_MS);
    expect(worker.getStatus().stuckJobCount).toBe(0);
    const agedStart = Date.now() - LEASE_MS - 1_000;
    inFlight.set('doc-1', agedStart);
    status = worker.getStatus();
    expect(status.stuckJobCount).toBe(1);
    expect(status.oldestActiveJobStartedAtMs).toBe(agedStart);

    // Further polls (incl. saturated-style) must not refresh the job
    // start — that would mask the wedge forever.
    await (worker as any).poll();
    expect(worker.getStatus().oldestActiveJobStartedAtMs).toBe(agedStart);
    expect(worker.getStatus().stuckJobCount).toBe(1);

    // Snapshot over the live status: degraded via stuckJobs, poll fresh.
    const snap = backgroundLoopStatuses({
      knowledgeWorker: worker.getStatus() as any,
      websiteScanScheduler: { running: true, lastTickAtMs: Date.now() },
    });
    expect(snap.status).toBe('degraded');
    expect((snap as any).stuckJobs).toEqual(['knowledgeWorker']);
    expect(snap.staleJobs).toEqual([]);
    expect((snap as any).knowledgeJobs.lastJobCompletedAt).toBeNull();

    release();
    await settle();
    expect(worker.getStatus().stuckJobCount).toBe(0);
    expect(typeof worker.getStatus().lastJobCompletedAtMs).toBe('number');
  });

  it('getStatus does not throw on a broken queue table; in-memory job fields still report', async () => {
    let release!: () => void;
    const { db, worker, insert } = makeWorker(
      vi.fn(() => new Promise((r) => { release = () => r({ chunks: [{}], knowledgeVersion: 1 }); })),
    );
    insert('doc-1');
    await (worker as any).poll();
    await new Promise((r) => setTimeout(r, 10));
    ((worker as any).inFlight as Map<string, number>).set('doc-1', Date.now() - LEASE_MS - 1_000);
    db.exec('DROP TABLE knowledge_queue');
    const status = worker.getStatus(); // health must report, not 500
    expect(status.queuedCount).toBe(-1);
    expect(status.activeJobs).toBe(1);
    expect(status.stuckJobCount).toBe(1);
    release();
  });
});

describe('ops 0753 server wiring', () => {
  const server = readFileSync(join(__dirname, '..', 'server.ts'), 'utf-8');

  it('stuck visibility rides checks.backgroundJobs in /api/health, outside readiness', () => {
    const healthBlock = server.slice(server.indexOf("app.get('/api/health'"), server.indexOf("app.get('/api/metrics'"));
    expect(healthBlock).toContain('backgroundJobs');
    expect(healthBlock).toContain('backgroundLoopStatuses');
    const readyBlock = server.slice(server.indexOf("app.get('/api/ready'"), server.indexOf("app.get('/api/health'"));
    expect(readyBlock).not.toContain('backgroundJobs');
    expect(readyBlock).not.toContain('stuckJobs');
  });

  it('dependency detail carries stuck count without changing readiness status semantics', () => {
    expect(server).toContain('stuckJobs=${worker.stuckJobCount}');
    // Running worker stays healthy in dependencyChecks (ops-0453):
    // stuck degrades only the backgroundJobs block, not readiness.
    expect(server).toMatch(/knowledgeWorker: worker\.running\s*\n?\s*\? \{ status: 'healthy'/);
  });
});
