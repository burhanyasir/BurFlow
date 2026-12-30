import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';

// Team6 OPS 0553: the four background jobs (webhook delivery, autopilot,
// booking reminders, KB index) start non-fatally inside the listen
// callback — a start failure was log-only, so /health/detailed reported
// status ok while reminders/autopilot/webhooks/KB indexing were dead.
// Twins on the same surface: checks.migrations proved only the latest
// version (a half-applied set with 025 present read identical to a full
// set), and the boot optional-env warnings were invisible after boot.
// All three are visibility only: none may flip readiness/allHealthy
// (ops-0453 distinction — restarting does not fix a config-off job, a
// pending migration, or a missing optional var, and a 503 would
// restart-loop the API that is otherwise serving chat).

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

async function registry() {
  return import('../utils/background-jobs');
}

describe('health/detailed background-job + migration + env-warning visibility (ops 0553)', () => {
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    savedEnv = { ...process.env };
    const reg = await registry().catch(() => null);
    reg?.resetBackgroundJobStatuses();
  });
  afterEach(async () => {
    process.env = savedEnv as NodeJS.ProcessEnv;
    const reg = await registry().catch(() => null);
    reg?.resetBackgroundJobStatuses();
  });

  it('jobs never started read degraded per-job, yet detailed stays 200/ok and /ready stays ready', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.status).toBe(200);
    expect(detailed.body.status).toBe('ok');
    expect(detailed.body.checks.backgroundJobs).toEqual({
      status: 'degraded',
      jobs: {
        webhookDelivery: 'not_started',
        autopilot: 'not_started',
        bookingReminders: 'not_started',
        kbIndex: 'not_started',
        refreshTokenCleanup: 'not_started',
      },
      lastTickAt: {
        webhookDelivery: null,
        autopilot: null,
        bookingReminders: null,
        kbIndex: null,
        refreshTokenCleanup: null,
      },
      staleJobs: [],
      backlogs: {},
      backloggedJobs: [],
      cleanupLastSuccessAt: {
        webhookDelivery: null,
        autopilot: null,
        bookingReminders: null,
        kbIndex: null,
        refreshTokenCleanup: null,
      },
      cleanupFailingJobs: [],
    });
    const ready = await request(app, '/ready');
    expect(ready.status).toBe(200);
    db.close();
  });

  it('running + intentionally disabled jobs read healthy with exact states', async () => {
    const reg = await registry();
    reg.markBackgroundJob('webhookDelivery', 'running');
    reg.markBackgroundJob('autopilot', 'disabled');
    reg.markBackgroundJob('bookingReminders', 'running');
    reg.markBackgroundJob('kbIndex', 'running');
    reg.markBackgroundJob('refreshTokenCleanup', 'running');
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.body.checks.backgroundJobs).toEqual({
      status: 'healthy',
      jobs: {
        webhookDelivery: 'running',
        autopilot: 'disabled',
        bookingReminders: 'running',
        kbIndex: 'running',
        refreshTokenCleanup: 'running',
      },
      lastTickAt: {
        webhookDelivery: null,
        autopilot: null,
        bookingReminders: null,
        kbIndex: null,
        refreshTokenCleanup: null,
      },
      staleJobs: [],
      backlogs: {},
      backloggedJobs: [],
      cleanupLastSuccessAt: {
        webhookDelivery: null,
        autopilot: null,
        bookingReminders: null,
        kbIndex: null,
        refreshTokenCleanup: null,
      },
      cleanupFailingJobs: [],
    });
    db.close();
  });

  it('a failed start degrades only that job; a running job whose probe dies reads stopped', async () => {
    const reg = await registry();
    reg.markBackgroundJob('webhookDelivery', 'running', () => false);
    reg.markBackgroundJob('autopilot', 'failed_to_start');
    reg.markBackgroundJob('bookingReminders', 'running');
    reg.markBackgroundJob('kbIndex', 'running', () => true);
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.status).toBe(200);
    expect(detailed.body.checks.backgroundJobs).toEqual({
      status: 'degraded',
      jobs: {
        webhookDelivery: 'stopped',
        autopilot: 'failed_to_start',
        bookingReminders: 'running',
        kbIndex: 'running',
        refreshTokenCleanup: 'not_started',
      },
      lastTickAt: {
        webhookDelivery: null,
        autopilot: null,
        bookingReminders: null,
        kbIndex: null,
        refreshTokenCleanup: null,
      },
      staleJobs: [],
      backlogs: {},
      backloggedJobs: [],
      cleanupLastSuccessAt: {
        webhookDelivery: null,
        autopilot: null,
        bookingReminders: null,
        kbIndex: null,
        refreshTokenCleanup: null,
      },
      cleanupFailingJobs: [],
    });
    db.close();
  });

  it('migrations report applied/expected/pending counts, not just the latest version', async () => {
    const db = createDatabase(':memory:') as any;
    db.prepare('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY)').run();
    db.prepare('DELETE FROM schema_migrations').run();
    for (const v of ['001', '002', '025']) {
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(v);
    }
    const app = express();
    app.use(createHealthRoutes(db));
    const detailed = await request(app, '/health/detailed');
    const m = detailed.body.checks.migrations;
    expect(m.latestApplied).toBe('025');
    expect(m.qualityTurns025Applied).toBe(true);
    expect(m.appliedCount).toBe(3);
    expect(typeof m.expectedCount).toBe('number');
    expect(m.expectedCount).toBeGreaterThanOrEqual(25);
    expect(m.pendingCount).toBe(m.expectedCount - 3);
    db.close();
  });

  it('migrations unknown (no table) report null counts, never a guessed zero', async () => {
    const db = createDatabase(':memory:') as any;
    db.prepare('DROP TABLE IF EXISTS schema_migrations').run();
    const app = express();
    app.use(createHealthRoutes(db));
    const detailed = await request(app, '/health/detailed');
    const m = detailed.body.checks.migrations;
    expect(m.latestApplied).toBeNull();
    expect(m.appliedCount).toBeNull();
    expect(m.pendingCount).toBeNull();
    expect(typeof m.expectedCount).toBe('number');
    db.close();
  });

  it('ops reports the optional-env warning count (count only, no names or values)', async () => {
    const { OPTIONAL_WARN_ENV_VARS } = await import('../utils/env-config');
    for (const { key } of OPTIONAL_WARN_ENV_VARS) delete process.env[key];
    process.env.WHOP_WEBHOOK_SECRET = 'planted-secret-value-0553';
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.body.checks.ops.optionalEnvMissingCount)
      .toBe(OPTIONAL_WARN_ENV_VARS.length - 1);
    expect(JSON.stringify(detailed.body)).not.toContain('planted-secret-value-0553');
    db.close();
  });

  it('index.ts wires every job start outcome into the registry and clears the autopilot timer on shutdown', () => {
    const index = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
    for (const job of ['webhookDelivery', 'autopilot', 'bookingReminders', 'kbIndex', 'refreshTokenCleanup']) {
      expect(index).toContain(`markBackgroundJob('${job}'`);
    }
    expect(index).toContain('autopilotSchedulerTimer');
    expect(index).toMatch(/clearInterval\(autopilotSchedulerTimer\)/);
    // The optional-warn list has one home shared by boot + health.
    expect(index).not.toContain("key: 'WHOP_CHECKOUT_STARTER_MONTHLY'");
  });
});
