/**
 * Team7 OPS 0832 (2026-12-28): knowledge queue backlog-age visibility.
 *
 * Both named candidates are already in the integrate tip (ops-0753
 * knowledge job wedge + ops-0832 per-scan heartbeat, shipped in
 * #238), so this is the next ops gap in the same surface: the queue
 * BACKLOG. Health exposed queued=<count> only inside a dependency
 * detail string, with no age. A worker whose poll is fresh and whose
 * jobs settle (not stuck) but whose throughput cannot drain intake —
 * or whose slots cycle slow documents while one tenant's upload
 * starves behind them — read healthy forever: queued=5 fresh and
 * queued=5 waiting six hours were indistinguishable, and the owner's
 * documents silently never index.
 *
 * Fix: worker getStatus also reports oldestQueuedAtMs (MIN(updated_at)
 * over queued rows — updated_at is when a row entered 'queued', so a
 * stale-lease reclaim restarts the wait clock instead of tripping the
 * signal instantly on an ancient queued_at). The snapshot surfaces
 * knowledgeJobs.queuedCount + oldestQueuedAgeMs (clock-skew clamped)
 * and backloggedJobs names knowledgeWorker when the oldest queued
 * document has waited past 60m (2x the 30m stale-processing lease,
 * 720 polls at 5s — a normal burst drains well inside it; past it,
 * intake is beating throughput). Keyword-checkable degraded,
 * deliberately OUTSIDE readiness/allHealthy per ops-0453/0653/0753.
 * Counts/ages only, no tenant/document ids. getStatus stays
 * throw-free on a broken queue table (queuedCount=-1, age null).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import Database from 'better-sqlite3';
import { KnowledgeWorker } from '../knowledge-worker';
import { backgroundLoopStatuses } from '../background-loops';

const NOW = 1_800_000_000_000;
const BACKLOG_MS = 60 * 60_000;

function snap(knowledge: Record<string, unknown>) {
  return backgroundLoopStatuses({
    knowledgeWorker: {
      running: true, lastTickAtMs: NOW - 5_000,
      activeJobs: 3, oldestActiveJobStartedAtMs: NOW - 60_000,
      stuckJobCount: 0, lastJobCompletedAtMs: NOW - 30_000,
      ...knowledge,
    } as any,
    websiteScanScheduler: { running: true, lastTickAtMs: NOW - 60_000 },
  }, NOW);
}

describe('ops 0832 knowledge backlog snapshot', () => {
  it('fresh queue reads healthy with count + oldest age exposed', () => {
    const s = snap({ queuedCount: 5, oldestQueuedAtMs: NOW - 120_000 });
    expect(s.status).toBe('healthy');
    expect((s as any).backloggedJobs).toEqual([]);
    expect((s as any).knowledgeJobs.queuedCount).toBe(5);
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBe(120_000);
  });

  it('oldest queued past 60m degrades via backloggedJobs, poll fresh + jobs settling (not stale/stuck)', () => {
    const s = snap({ queuedCount: 5, oldestQueuedAtMs: NOW - BACKLOG_MS - 1 });
    expect(s.status).toBe('degraded');
    expect((s as any).backloggedJobs).toEqual(['knowledgeWorker']);
    expect(s.staleJobs).toEqual([]);
    expect(s.stuckJobs).toEqual([]);
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBe(BACKLOG_MS + 1);
  });

  it('exactly at the bound is not backlogged', () => {
    const s = snap({ queuedCount: 1, oldestQueuedAtMs: NOW - BACKLOG_MS });
    expect(s.status).toBe('healthy');
    expect((s as any).backloggedJobs).toEqual([]);
  });

  it('empty queue: null age, healthy', () => {
    const s = snap({ queuedCount: 0, oldestQueuedAtMs: null });
    expect(s.status).toBe('healthy');
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBeNull();
    expect((s as any).knowledgeJobs.queuedCount).toBe(0);
  });

  it('broken queue table: queuedCount -1 stays visible, age null, no backlog claim', () => {
    const s = snap({ queuedCount: -1, oldestQueuedAtMs: null });
    expect((s as any).knowledgeJobs.queuedCount).toBe(-1);
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBeNull();
    expect((s as any).backloggedJobs).toEqual([]);
  });

  it('absent probe fields (older caller) read null, never backlogged', () => {
    const s = snap({});
    expect((s as any).knowledgeJobs.queuedCount).toBeNull();
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBeNull();
    expect((s as any).backloggedJobs).toEqual([]);
    expect(s.status).toBe('healthy');
  });

  it('clock skew: future oldest-queued clamps to age 0', () => {
    const s = snap({ queuedCount: 2, oldestQueuedAtMs: NOW + 90_000 });
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBe(0);
    expect((s as any).backloggedJobs).toEqual([]);
  });

  it('non-running worker is not listed backlogged (state already degrades), raw age stays', () => {
    const s = backgroundLoopStatuses({
      knowledgeWorker: {
        running: false, lastTickAtMs: NOW - 5_000,
        queuedCount: 4, oldestQueuedAtMs: NOW - BACKLOG_MS - 5_000,
      } as any,
      websiteScanScheduler: { running: true, lastTickAtMs: NOW - 60_000 },
    }, NOW);
    expect(s.status).toBe('degraded');
    expect((s as any).backloggedJobs).toEqual([]);
    expect((s as any).knowledgeJobs.oldestQueuedAgeMs).toBe(BACKLOG_MS + 5_000);
  });
});

describe('ops 0832 worker getStatus oldest-queued', () => {
  function workerWithQueue(rows: Array<[string, string, string]>) {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE knowledge_queue (
      document_id TEXT, tenant_id TEXT, source_type TEXT, original_name TEXT,
      content_hash TEXT, status TEXT, queued_at TEXT, updated_at TEXT, error TEXT)`);
    const ins = db.prepare(
      `INSERT INTO knowledge_queue (document_id, tenant_id, source_type, original_name, status, queued_at, updated_at)
       VALUES (?, 't1', 'file', 'x', ?, ?, ?)`);
    for (const [id, status, updatedAt] of rows) ins.run(id, status, updatedAt, updatedAt);
    const worker = new KnowledgeWorker({ db } as any, {} as any);
    return { db, worker };
  }

  it('oldest queued row wins; processing/failed rows ignored', () => {
    const old = new Date(NOW - 90 * 60_000).toISOString();
    const newer = new Date(NOW - 10 * 60_000).toISOString();
    const ancient = new Date(NOW - 500 * 60_000).toISOString();
    const { worker } = workerWithQueue([
      ['d1', 'queued', newer],
      ['d2', 'queued', old],
      ['d3', 'processing', ancient],
      ['d4', 'failed', ancient],
    ]);
    const status = worker.getStatus() as any;
    expect(status.queuedCount).toBe(2);
    expect(status.oldestQueuedAtMs).toBe(NOW - 90 * 60_000);
  });

  it('no queued rows: oldestQueuedAtMs null', () => {
    const { worker } = workerWithQueue([
      ['d1', 'processing', new Date(NOW).toISOString()],
    ]);
    const status = worker.getStatus() as any;
    expect(status.queuedCount).toBe(0);
    expect(status.oldestQueuedAtMs).toBeNull();
  });

  it('broken queue table: getStatus does not throw, -1 + null', () => {
    const db = new Database(':memory:'); // no knowledge_queue table
    const worker = new KnowledgeWorker({ db } as any, {} as any);
    const status = worker.getStatus() as any;
    expect(status.queuedCount).toBe(-1);
    expect(status.oldestQueuedAtMs).toBeNull();
  });

  it('backlog rides checks.backgroundJobs in /api/health, never /api/ready', () => {
    const server = readFileSync(join(__dirname, '..', 'server.ts'), 'utf8');
    const healthBlock = server.slice(server.indexOf("app.get('/api/health'"));
    expect(healthBlock).toContain('backgroundJobs');
    const readyIdx = server.indexOf("app.get('/api/ready'");
    if (readyIdx >= 0) {
      const readyBlock = server.slice(readyIdx, server.indexOf('app.', readyIdx + 10));
      expect(readyBlock).not.toContain('backgroundJobs');
      expect(readyBlock).not.toContain('backloggedJobs');
    }
  });
});
