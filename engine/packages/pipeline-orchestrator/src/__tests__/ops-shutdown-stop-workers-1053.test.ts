import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { KnowledgeWorker } from '../knowledge-worker';
import { createWebsiteScanScheduler } from '../scheduler';

/**
 * Ops 1053: orchestrator shutdown never stopped its background loops.
 *
 * server.ts starts the knowledge worker (5s poll, claims queued
 * documents) and the website-scan scheduler (60s tick, starts due
 * scans) at module load, but its graceful shutdown only closed the
 * HTTP server. During the up-to-10s drain window both loops kept
 * running, so a poll/tick landing after SIGTERM claimed a document
 * or started a scan that process.exit then cut mid-work: the
 * document sat in 'processing' until the 30-minute stale lease
 * reclaimed it, and the scan row was left mid-flight the same way.
 * The saas-api twin stops every worker/scheduler in shutdown
 * ("Stop accepting new crawl jobs"); the orchestrator stopped none.
 *
 * Fix: shutdown stops both loops before draining HTTP. In-flight
 * work is untouched (no abort seam here; it settles inside the
 * drain window or lease-reclaims exactly as before) — the fix only
 * stops NEW claims/ticks from starting during drain.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('ops1053 stop() prevents new work (mechanism shutdown invokes)', () => {
  it('knowledge worker claims nothing after stop()', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE knowledge_queue (
      document_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, source_type TEXT NOT NULL,
      original_name TEXT NOT NULL, content_hash TEXT, status TEXT NOT NULL DEFAULT 'queued',
      error TEXT, queued_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
    const processDocument = vi.fn(async () => ({ chunks: [{}], knowledgeVersion: 1 }));
    const worker = new KnowledgeWorker(
      { db, processDocument, processParsedDocument: vi.fn() } as any,
      { upsertDocument: vi.fn() } as any,
      { pollIntervalMs: 15 },
    );
    worker.start();
    worker.stop();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO knowledge_queue (document_id, tenant_id, source_type, original_name, content_hash, status, error, queued_at, updated_at)
       VALUES ('doc-drain', 'tenant-1', 'text', 'doc-drain.txt', 'h', 'queued', NULL, ?, ?)`,
    ).run(now, now);
    worker.registerContent('doc-drain', 'queued during drain');
    await sleep(80);
    const row = db.prepare('SELECT status FROM knowledge_queue WHERE document_id = ?').get('doc-drain') as any;
    expect(row.status).toBe('queued');
    expect(processDocument).not.toHaveBeenCalled();
    db.close();
  });

  it('scan scheduler ticks no more after stop()', async () => {
    const processDueScans = vi.fn(async () => []);
    const scheduler = createWebsiteScanScheduler(
      {
        scanRepo: { dueScanBacklog: () => ({ dueCount: 0, oldestDueAtMs: null }) },
        pageRepo: {}, kbRepo: {}, docRepo: {}, chunkRepo: {},
      } as any,
      { intervalMs: 15, processDueScans },
    );
    scheduler.start();
    await sleep(40);
    const ticksAtStop = processDueScans.mock.calls.length;
    expect(ticksAtStop).toBeGreaterThan(0);
    scheduler.stop();
    await sleep(80);
    expect(processDueScans.mock.calls.length).toBe(ticksAtStop);
    expect(scheduler.getStatus().running).toBe(false);
  });
});

describe('ops1053 shutdown wiring (server.ts)', () => {
  const src = readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
  const shutdownBody = src.slice(src.indexOf('function shutdown(signal: string)'));

  it('shutdown stops the knowledge worker before draining HTTP', () => {
    const stopAt = shutdownBody.indexOf('knowledgeWorker.stop()');
    const closeAt = shutdownBody.indexOf('\n    server.close(');
    expect(stopAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(-1);
    expect(stopAt).toBeLessThan(closeAt);
  });

  it('shutdown stops the website-scan scheduler before draining HTTP', () => {
    const stopAt = shutdownBody.indexOf('websiteScanScheduler.stop()');
    const closeAt = shutdownBody.indexOf('\n    server.close(');
    expect(stopAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(-1);
    expect(stopAt).toBeLessThan(closeAt);
  });
});
