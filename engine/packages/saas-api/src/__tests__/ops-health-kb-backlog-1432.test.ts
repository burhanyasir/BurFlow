import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import Database from 'better-sqlite3';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { KbJobQueue } from '../workers/kb-job-queue';

// Team7 OPS 1432: webhook due-delivery backlog (1232) landed, but the
// kbIndex loop still had only start-state + tick heartbeat. The poll
// heartbeats every 15s even when both concurrency slots are held by
// crawls that never settle (timeout aborts, slot frees only on
// settle) or a signup/rescan burst beats the ~2-concurrent drain —
// due kb_jobs pile up for hours, tenant knowledge stays stale, and
// /health/detailed reads healthy. checks.backgroundJobs now carries
// backlogs.kbIndex {dueCount, oldestDueAgeMs} + backloggedJobs
// naming kbIndex past 60m oldest-due (pipeline knowledge-queue 0832
// precedent), keyword-alertable, outside readiness/allHealthy
// (ops-0453), counts/ages only — no tenant/job ids on this
// unauthenticated endpoint.

async function request(app: express.Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

const HOUR = 60 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function makeQueueDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE kb_jobs (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, job_type TEXT NOT NULL DEFAULT 'crawl',
      status TEXT NOT NULL DEFAULT 'pending', website_url TEXT,
      max_depth INTEGER NOT NULL DEFAULT 2, max_pages INTEGER NOT NULL DEFAULT 20,
      payload TEXT DEFAULT '{}', result TEXT, error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0, max_retries INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT, started_at TEXT, completed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  return db;
}

function seedJob(db: Database.Database, row: Record<string, any>): void {
  db.prepare(
    `INSERT INTO kb_jobs (id, tenant_id, status, website_url, retry_count, max_retries,
       next_retry_at, started_at, created_at, updated_at)
     VALUES (?, ?, ?, 'https://shop.example/', ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id, row.tenantId ?? 'tenant-1', row.status ?? 'pending',
    row.retryCount ?? 0, row.maxRetries ?? 3,
    row.nextRetryAt ?? null, row.startedAt ?? null,
    row.createdAt, row.updatedAt ?? row.createdAt,
  );
}

describe('kbIndex due-job backlog (ops 1432)', () => {
  beforeEach(async () => {
    const reg = await import('../utils/background-jobs').catch(() => null) as any;
    reg?.resetBackgroundJobStatuses();
  });
  afterEach(async () => {
    const reg = await import('../utils/background-jobs').catch(() => null) as any;
    reg?.resetBackgroundJobStatuses();
  });

  it('queue dueJobBacklog mirrors claimNext + lease-reclaim due predicates, due-since age', () => {
    const db = makeQueueDb();
    const now = Date.now();
    // Due: pending never attempted, created 2h ago.
    seedJob(db, { id: 'due-old', createdAt: iso(now - 2 * HOUR) });
    // Due: pending retry, backoff expired 90m ago (created long ago —
    // age must start at due time, not enqueue, or legit backoff trips).
    seedJob(db, { id: 'due-retry', retryCount: 1, createdAt: iso(now - 10 * HOUR), nextRetryAt: iso(now - 90 * 60_000) });
    // Due: running with heartbeat 80m ago — lease (10m) expired 70m
    // ago, reclaimable back to pending (crashed/zombie worker).
    seedJob(db, {
      id: 'due-lease', status: 'running', createdAt: iso(now - 3 * HOUR),
      startedAt: iso(now - 80 * 60_000), updatedAt: iso(now - 80 * 60_000),
    });
    // Not due: future retry backoff, running with fresh heartbeat,
    // running lease-expired but retries exhausted (reclaim -> failed,
    // never claimable again), completed, failed.
    seedJob(db, { id: 'future', retryCount: 1, createdAt: iso(now - 5 * HOUR), nextRetryAt: iso(now + HOUR) });
    seedJob(db, {
      id: 'live', status: 'running', createdAt: iso(now - 5 * HOUR),
      startedAt: iso(now - 60_000), updatedAt: iso(now - 60_000),
    });
    seedJob(db, {
      id: 'exhausted', status: 'running', retryCount: 3, maxRetries: 3,
      createdAt: iso(now - 5 * HOUR),
      startedAt: iso(now - 80 * 60_000), updatedAt: iso(now - 80 * 60_000),
    });
    seedJob(db, { id: 'done', status: 'completed', createdAt: iso(now - 5 * HOUR) });
    seedJob(db, { id: 'dead', status: 'failed', retryCount: 3, createdAt: iso(now - 5 * HOUR) });
    const queue = new KbJobQueue(db as never);
    const backlog = (queue as any).dueJobBacklog(new Date(now));
    expect(backlog.dueCount).toBe(3);
    expect(backlog.oldestDueAt).toBe(iso(now - 2 * HOUR));
    db.close();
  });

  it('queue backlog empty reads zero/null; lease-only oldest is heartbeat+lease', () => {
    const db = makeQueueDb();
    const queue = new KbJobQueue(db as never);
    const now = Date.now();
    expect((queue as any).dueJobBacklog(new Date(now))).toEqual({ dueCount: 0, oldestDueAt: null });
    seedJob(db, {
      id: 'lease-only', status: 'running', createdAt: iso(now - 3 * HOUR),
      startedAt: iso(now - 80 * 60_000), updatedAt: iso(now - 80 * 60_000),
    });
    const backlog = (queue as any).dueJobBacklog(new Date(now));
    expect(backlog.dueCount).toBe(1);
    expect(backlog.oldestDueAt).toBe(iso(now - 70 * 60_000));
    db.close();
  });

  it('health names kbIndex backlogged past 60m oldest-due, stays 200/ok, no ids', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running', () => true);
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    reg.markBackgroundJobBacklogProbe('kbIndex', () => ({
      dueCount: 42, oldestDueAtMs: now - 2 * HOUR,
    }));
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.status).toBe(200);
    expect(detailed.body.status).toBe('ok');
    const bg = detailed.body.checks.backgroundJobs;
    expect(bg.status).toBe('degraded');
    expect(bg.backloggedJobs).toEqual(['kbIndex']);
    expect(bg.backlogs.kbIndex.dueCount).toBe(42);
    expect(bg.backlogs.kbIndex.oldestDueAgeMs).toBeGreaterThanOrEqual(2 * HOUR - 5000);
    expect(Object.keys(bg.backlogs.kbIndex).sort()).toEqual(['dueCount', 'oldestDueAgeMs']);
    expect(bg.staleJobs).toEqual([]);
    db.close();
  });

  it('fresh/small kb backlog reads healthy; counts still exposed', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running', () => true);
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    reg.markBackgroundJobBacklogProbe('kbIndex', () => ({
      dueCount: 3, oldestDueAtMs: now - 5 * 60_000,
    }));
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    const bg = detailed.body.checks.backgroundJobs;
    expect(bg.status).toBe('healthy');
    expect(bg.backloggedJobs).toEqual([]);
    expect(bg.backlogs.kbIndex.dueCount).toBe(3);
    db.close();
  });

  it('throwing kb backlog probe reads -1/null and never crashes or degrades health', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running', () => true);
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    reg.markBackgroundJobBacklogProbe('kbIndex', () => { throw new Error('table gone'); });
    const snap = reg.backgroundJobStatuses(now);
    expect(snap.backlogs.kbIndex).toEqual({ dueCount: -1, oldestDueAgeMs: null });
    expect(snap.backloggedJobs).toEqual([]);
    expect(snap.status).toBe('healthy');
  });

  it('disabled kbIndex with old backlog is not named backlogged (operator choice)', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    reg.markBackgroundJob('kbIndex', 'disabled');
    reg.markBackgroundJobBacklogProbe('kbIndex', () => ({
      dueCount: 9, oldestDueAtMs: now - 5 * HOUR,
    }));
    const snap = reg.backgroundJobStatuses(now);
    expect(snap.backloggedJobs).toEqual([]);
    expect(snap.backlogs.kbIndex.dueCount).toBe(9);
  });

  it('index.ts wires the real kb queue backlog probe into the registry', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(src).toContain("markBackgroundJobBacklogProbe('kbIndex'");
    expect(src).toContain('dueJobBacklog');
  });
});
