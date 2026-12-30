import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';

// Team7 OPS 0632: ops-0553 made background-job START state visible, but a
// wedged tick still reads running forever — autopilot/reminder intervals
// stay armed while the tick hangs, and the kb/webhook isRunning probes
// only prove the timer exists. checks.backgroundJobs now also carries
// lastTickAt per job plus staleJobs: a running job whose last completed/
// begun tick (per-job heartbeat semantics in background-jobs.ts) is older
// than a generous multiple of its cadence degrades the check (keyword-
// alertable, still outside readiness/allHealthy per ops-0453 — a restart
// loop does not unwedge a hung tick's root cause either).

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

const MIN = 60_000;

describe('health/detailed background-job tick staleness (ops 0632)', () => {
  beforeEach(async () => {
    const reg = await import('../utils/background-jobs').catch(() => null) as any;
    reg?.resetBackgroundJobStatuses();
  });
  afterEach(async () => {
    const reg = await import('../utils/background-jobs').catch(() => null) as any;
    reg?.resetBackgroundJobStatuses();
  });

  it('fresh ticks read healthy with lastTickAt exposed and no stale jobs', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      reg.markBackgroundJob(job, 'running');
      reg.recordBackgroundJobTick(job, now - 1000);
    }
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    const bg = detailed.body.checks.backgroundJobs;
    expect(bg.status).toBe('healthy');
    expect(bg.staleJobs).toEqual([]);
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      expect(bg.lastTickAt[job]).toBe(new Date(now - 1000).toISOString());
    }
    db.close();
  });

  it('a wedged tick (running, last tick far past cadence) degrades and names the job, detailed stays 200/ok', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    reg.markBackgroundJob('webhookDelivery', 'running', () => true);
    reg.recordBackgroundJobTick('webhookDelivery', now - 1000);
    // Autopilot cadence is hourly; 4h since last tick = wedged, yet the
    // interval is still armed so state alone read running/healthy.
    reg.markBackgroundJob('autopilot', 'running');
    reg.recordBackgroundJobTick('autopilot', now - 4 * 60 * MIN);
    reg.markBackgroundJob('bookingReminders', 'running');
    reg.recordBackgroundJobTick('bookingReminders', now - 1000);
    reg.markBackgroundJob('kbIndex', 'running', () => true);
    reg.recordBackgroundJobTick('kbIndex', now - 1000);
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.status).toBe(200);
    expect(detailed.body.status).toBe('ok');
    const bg = detailed.body.checks.backgroundJobs;
    expect(bg.jobs.autopilot).toBe('running');
    expect(bg.staleJobs).toEqual(['autopilot']);
    expect(bg.status).toBe('degraded');
    const ready = await request(app, '/ready');
    expect(ready.status).toBe(200);
    db.close();
  });

  it('per-job thresholds respect cadence: 20min-old reminder tick is not stale, 40min is; disabled/never-ticked never stale', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    reg.markBackgroundJob('webhookDelivery', 'disabled');
    reg.recordBackgroundJobTick('webhookDelivery', now - 24 * 60 * MIN);
    reg.markBackgroundJob('autopilot', 'running'); // first tick pending (hourly): no tick yet
    reg.markBackgroundJob('bookingReminders', 'running');
    reg.recordBackgroundJobTick('bookingReminders', now - 20 * MIN);
    reg.markBackgroundJob('kbIndex', 'running', () => true);
    reg.recordBackgroundJobTick('kbIndex', now - 1000);
    reg.markBackgroundJob('refreshTokenCleanup', 'running');
    reg.recordBackgroundJobTick('refreshTokenCleanup', now - 1000);
    let snap = reg.backgroundJobStatuses(now);
    expect(snap.staleJobs).toEqual([]);
    expect(snap.status).toBe('healthy');
    expect(snap.lastTickAt.autopilot).toBeNull();

    reg.recordBackgroundJobTick('bookingReminders', now - 40 * MIN);
    snap = reg.backgroundJobStatuses(now);
    expect(snap.staleJobs).toEqual(['bookingReminders']);
    expect(snap.status).toBe('degraded');
  });

  it('a tick recorded before the start mark survives it (kb/webhook tick inside start())', async () => {
    const reg = await import('../utils/background-jobs') as any;
    const now = Date.now();
    reg.recordBackgroundJobTick('kbIndex', now - 500);
    reg.markBackgroundJob('kbIndex', 'running', () => true);
    const snap = reg.backgroundJobStatuses(now);
    expect(snap.jobs.kbIndex).toBe('running');
    expect(snap.lastTickAt.kbIndex).toBe(new Date(now - 500).toISOString());
    expect(snap.staleJobs).toEqual([]);
  });

  it('every job loop wires its heartbeat (overlap-skipped ticks must not mask a wedge)', () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
    expect(read('../workers/webhook-delivery-worker.ts'))
      .toContain("recordBackgroundJobTick('webhookDelivery')");
    expect(read('../workers/kb-index-worker.ts'))
      .toContain("recordBackgroundJobTick('kbIndex')");
    expect(read('../services/reminder-dispatch.ts'))
      .toContain("recordBackgroundJobTick('bookingReminders')");
    expect(read('../routes/copilot-autopilot.ts'))
      .toContain("recordBackgroundJobTick('autopilot')");
  });
});
