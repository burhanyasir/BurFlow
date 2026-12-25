/**
 * Team 7 ops (2026-12-25 02:32): cold-wake/deploy-rollback readiness,
 * next asal check after ops 0032 (recent-lag window age/samples).
 *
 * Defects reproduced here:
 *  1. Health/readiness/detailed carried NO Cache-Control. The load
 *     harness already treats a cache-served health sample as invalid
 *     (HIT/Age check), yet the origin never forbade caching — an
 *     intermediary replaying a stale 200 after a deploy, rollback or
 *     DB loss is a false-green monitor/rollback verification.
 *  2. Event-loop lag had fields but no alerting signal: status stayed
 *     'ok' through an 8.5s/11.3s freeze, nothing was logged when the
 *     60s recent window rotated, and basic uptime monitors cannot
 *     threshold a numeric field — only keyword/status checks. The
 *     detailed payload needs a keyword-checkable eventLoop check and
 *     the rotation needs a log line a log alert can fire on.
 *  3. The rollback runbook (engine/DEPLOYMENT_CHECKLIST.md) still
 *     described Docker/PM2/localhost:3456 rollback and claimed SQLite
 *     backward-compatibility — none of that is the live topology
 *     (Render backend + Vercel frontend, Neon PG forward-only
 *     migrations). Following it during an incident wastes the window
 *     and hides that schema does not roll back with code.
 *
 * Local only; synthetic in-memory DB, no network.
 */
import { describe, it, expect } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createDatabase } from '@conversation-engine/saas-core';
import {
  createHealthRoutes,
  eventLoopCheck,
  EVENT_LOOP_LAG_ALERT_THRESHOLD_MS,
  rotateRecentLagWindow,
} from '../routes/health';

async function request(
  app: express.Express,
  path: string,
): Promise<{ status: number; body: any; headers: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: JSON.parse(data), headers: res.headers });
        });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

function buildApp(): { app: express.Express; db: any } {
  const db = createDatabase(':memory:');
  const app = express();
  app.use('/api', createHealthRoutes(db as any));
  return { app, db };
}

describe('ops 0232 health cache + lag alerting + rollback runbook', () => {
  it('health/readiness/detailed/live forbid caching (no-store)', async () => {
    const { app, db } = buildApp();
    for (const path of ['/api/health', '/api/health/ready', '/api/health/detailed', '/api/health/live']) {
      const res = await request(app, path);
      expect(res.status, path).toBe(200);
      expect(String(res.headers['cache-control'] || ''), path).toContain('no-store');
    }
    db.close();
  });

  it('detailed carries a keyword-checkable eventLoop check consistent with the lag fields', async () => {
    const { app, db } = buildApp();
    const res = await request(app, '/api/health/detailed');
    expect(res.status).toBe(200);
    const check = res.body.checks.eventLoop;
    expect(check).toBeDefined();
    expect(Object.keys(check).sort()).toEqual(['recentMaxMs', 'status', 'thresholdMs']);
    expect(check.thresholdMs).toBe(EVENT_LOOP_LAG_ALERT_THRESHOLD_MS);
    expect(check.recentMaxMs).toBe(res.body.eventLoopLagRecentMaxMs);
    expect(check.status).toBe(
      check.recentMaxMs >= check.thresholdMs ? 'degraded' : 'healthy',
    );
    db.close();
  });

  it('eventLoopCheck flips to degraded at the threshold, healthy below it', () => {
    expect(EVENT_LOOP_LAG_ALERT_THRESHOLD_MS).toBeGreaterThan(0);
    expect(eventLoopCheck(0).status).toBe('healthy');
    expect(eventLoopCheck(EVENT_LOOP_LAG_ALERT_THRESHOLD_MS - 1).status).toBe('healthy');
    expect(eventLoopCheck(EVENT_LOOP_LAG_ALERT_THRESHOLD_MS).status).toBe('degraded');
    // Live-observed freezes (8.5s / 11.3s) must read degraded.
    expect(eventLoopCheck(8498).status).toBe('degraded');
    expect(eventLoopCheck(11283).status).toBe('degraded');
  });

  it('recent-window rotation logs an alert only when the window froze', () => {
    const logged: Array<{ fields: any; msg: string }> = [];
    const logFn = (fields: any, msg: string) => logged.push({ fields, msg });

    const calm = rotateRecentLagWindow(
      { recentMaxMs: 40, recentP95Ms: 21, windowMs: 60_000, samples: 3000 },
      logFn,
    );
    expect(calm).toBe(false);
    expect(logged).toHaveLength(0);

    const froze = rotateRecentLagWindow(
      { recentMaxMs: 8498, recentP95Ms: 120, windowMs: 68_500, samples: 2900 },
      logFn,
    );
    expect(froze).toBe(true);
    expect(logged).toHaveLength(1);
    expect(logged[0].msg).toContain('event_loop_lag');
    expect(logged[0].fields.recentMaxMs).toBe(8498);
    expect(logged[0].fields.windowMs).toBe(68_500);
  });

  it('rollback runbook describes the live topology, not Docker/PM2/SQLite', () => {
    const doc = readFileSync(
      new URL('../../../../DEPLOYMENT_CHECKLIST.md', import.meta.url),
      'utf8',
    );
    const section = doc.slice(doc.indexOf('## Rollback Plan'));
    expect(section).toContain('Render');
    expect(section).toContain('Vercel');
    expect(section).toContain('/api/health/ready');
    expect(section).toContain('forward-only');
    expect(section).not.toContain('docker-compose.previous');
    expect(section).not.toContain('pm2 restart');
    expect(section).not.toContain('SQLite schema is backward-compatible');
  });
});
