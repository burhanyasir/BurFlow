import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { createDatabase, WebhookDeliveryRepository } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';

// Team7 OPS 1232: pipeline health gained knowledge-queue (0832) and
// due-scan (1032) backlog age, but the saas-api webhook delivery loop
// still had only start-state + tick heartbeat. The pass is sequential
// (batch 50, 10s timeout per hop), so intake beating throughput — or
// flood-deferred rows coming due faster than they drain — piles due
// deliveries up for hours while the heartbeat stays fresh and
// /health/detailed reads healthy: lead events silently delayed.
// checks.backgroundJobs now carries backlogs.webhookDelivery
// {dueCount, oldestDueAgeMs} + backloggedJobs naming webhookDelivery
// past 60m oldest-due (beyond one worst-case legit batch), keyword-
// alertable, outside readiness/allHealthy (ops-0453), counts/ages
// only — no tenant/delivery ids on this unauthenticated endpoint.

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

function seedDelivery(db: any, row: Record<string, any>): void {
  db.prepare(
    'INSERT INTO webhook_deliveries (id, webhook_id, tenant_id, event_type, payload, status, attempt, max_attempts, next_retry_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    row.id, 'wh-1', 'tenant-1', 'lead.captured', '{}',
    row.status ?? 'pending', row.attempt ?? 1, row.maxAttempts ?? 3,
    row.nextRetryAt ?? null, row.createdAt,
  );
}

describe('webhook due-delivery backlog (ops 1232)', () => {
  beforeEach(async () => {
    const reg = await import('../utils/background-jobs').catch(() => null) as any;
    reg?.resetBackgroundJobStatuses();
  });
  afterEach(async () => {
    const reg = await import('../utils/background-jobs').catch(() => null) as any;
    reg?.resetBackgroundJobStatuses();
  });

  it('repo dueDeliveryBacklog mirrors listPendingRetry due predicate, due-since age', () => {
    const db: any = createDatabase(':memory:');
    db.exec('PRAGMA foreign_keys = OFF'); // seed rows only; predicate under test
    const now = Date.now();
    // Due: pending never attempted, created 2h ago.
    seedDelivery(db, { id: 'due-old', createdAt: iso(now - 2 * HOUR) });
    // Due: failed, backoff expired 90m ago (created long ago — age
    // must start at due time, not enqueue, or legit backoff trips).
    seedDelivery(db, { id: 'due-retry', status: 'failed', attempt: 2, createdAt: iso(now - 10 * HOUR), nextRetryAt: iso(now - 90 * 60_000) });
    // Due: delivering with expired lease 70m ago (crashed worker).
    seedDelivery(db, { id: 'due-lease', status: 'delivering', createdAt: iso(now - 3 * HOUR), nextRetryAt: iso(now - 70 * 60_000) });
    // Not due: future retry (backoff/flood defer), live lease,
    // delivered, terminal-exhausted failed.
    seedDelivery(db, { id: 'future', status: 'failed', attempt: 2, createdAt: iso(now - 5 * HOUR), nextRetryAt: iso(now + HOUR) });
    seedDelivery(db, { id: 'leased', status: 'delivering', createdAt: iso(now - 5 * HOUR), nextRetryAt: iso(now + 60_000) });
    seedDelivery(db, { id: 'done', status: 'delivered', createdAt: iso(now - 5 * HOUR) });
    seedDelivery(db, { id: 'terminal', status: 'failed', attempt: 4, maxAttempts: 3, createdAt: iso(now - 5 * HOUR) });
    const repo = new WebhookDeliveryRepository(db);
    const backlog = (repo as any).dueDeliveryBacklog(iso(now));
    expect(backlog.dueCount).toBe(3);
    expect(backlog.oldestDueAt).toBe(iso(now - 2 * HOUR));
    db.close();
  });

  it('repo backlog empty queue reads zero/null', () => {
    const db: any = createDatabase(':memory:');
    const repo = new WebhookDeliveryRepository(db);
    expect((repo as any).dueDeliveryBacklog(iso(Date.now()))).toEqual({ dueCount: 0, oldestDueAt: null });
    db.close();
  });

  it('health names webhookDelivery backlogged past 60m oldest-due, stays 200/ok', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running', () => true);
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    reg.markBackgroundJobBacklogProbe('webhookDelivery', () => ({
      dueCount: 137, oldestDueAtMs: now - 2 * HOUR,
    }));
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.status).toBe(200);
    expect(detailed.body.status).toBe('ok');
    const bg = detailed.body.checks.backgroundJobs;
    expect(bg.status).toBe('degraded');
    expect(bg.backloggedJobs).toEqual(['webhookDelivery']);
    expect(bg.backlogs.webhookDelivery.dueCount).toBe(137);
    expect(bg.backlogs.webhookDelivery.oldestDueAgeMs).toBeGreaterThanOrEqual(2 * HOUR - 5000);
    expect(bg.staleJobs).toEqual([]);
    db.close();
  });

  it('fresh/small backlog reads healthy; counts still exposed', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running', () => true);
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    reg.markBackgroundJobBacklogProbe('webhookDelivery', () => ({
      dueCount: 4, oldestDueAtMs: now - 5 * 60_000,
    }));
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    const bg = detailed.body.checks.backgroundJobs;
    expect(bg.status).toBe('healthy');
    expect(bg.backloggedJobs).toEqual([]);
    expect(bg.backlogs.webhookDelivery.dueCount).toBe(4);
    db.close();
  });

  it('throwing backlog probe reads -1/null and never crashes or degrades health', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running', () => true);
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    reg.markBackgroundJobBacklogProbe('webhookDelivery', () => { throw new Error('table gone'); });
    const snap = reg.backgroundJobStatuses(now);
    expect(snap.backlogs.webhookDelivery).toEqual({ dueCount: -1, oldestDueAgeMs: null });
    expect(snap.backloggedJobs).toEqual([]);
    expect(snap.status).toBe('healthy');
  });

  it('disabled job with old backlog is not named backlogged (operator choice)', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    reg.markBackgroundJob('webhookDelivery', 'disabled');
    reg.markBackgroundJobBacklogProbe('webhookDelivery', () => ({
      dueCount: 9, oldestDueAtMs: now - 5 * HOUR,
    }));
    const snap = reg.backgroundJobStatuses(now);
    expect(snap.backloggedJobs).toEqual([]);
    expect(snap.backlogs.webhookDelivery.dueCount).toBe(9);
  });

  it('clock-skew future oldest-due clamps age to zero, not negative/backlogged', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    reg.markBackgroundJob('webhookDelivery', 'running', () => true);
    reg.recordBackgroundJobTick('webhookDelivery', now);
    reg.markBackgroundJobBacklogProbe('webhookDelivery', () => ({
      dueCount: 1, oldestDueAtMs: now + HOUR,
    }));
    const snap = reg.backgroundJobStatuses(now);
    expect(snap.backlogs.webhookDelivery.oldestDueAgeMs).toBe(0);
    expect(snap.backloggedJobs).toEqual([]);
  });

  it('index.ts wires the real repo backlog probe into the registry', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(src).toContain('markBackgroundJobBacklogProbe');
    expect(src).toContain('dueDeliveryBacklog');
  });
});
