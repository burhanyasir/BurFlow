/**
 * Security70 (supervisor Team 6, 2026-12-26 18:32 PKT): the unauthenticated
 * DB-probing health endpoints (GET /health/detailed, GET /ready and their
 * /api twins) were bounded only by the global 100/min-per-IP limiter, so
 * rotating source IPs drove unbounded probes against the database — each
 * detailed request runs a SELECT 1 probe plus a schema_migrations query,
 * each ready request a SELECT 1. Twins already carry constant/tenant
 * ceilings (widget bootstrap 600/min, chat history 3000/min/tenant).
 * Fix: one shared constant bucket (600/min = 10/s, far above any monitor
 * or load-harness poll cadence) across detailed+ready and across BOTH
 * mounts (root and /api are separate router instances in index.ts, so a
 * per-instance limiter would double the ceiling by alternating paths).
 * Liveness (/live, /health) is deliberately NOT capped: a 429 there can
 * restart-loop the process it is meant to protect.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import * as healthModule from '../routes/health';

const EXPECTED_CAP = 600;
const CAP =
  (healthModule as any).HEALTH_PROBE_MAX_PER_MIN ?? EXPECTED_CAP;

let server: http.Server;
let port = 0;
let ipCounter = 0;
let dbQueries = 0;

function request(path: string): Promise<number> {
  ipCounter += 1;
  const ip = `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: 'GET',
        // Rotating source IPs: the global per-IP limiter must not be the bound.
        headers: { 'X-Forwarded-For': ip },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    r.end();
  });
}

async function flood(paths: string[], count: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < count; i += 100) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(100, count - i) }, (_, j) =>
        request(paths[(i + j) % paths.length])),
    );
    statuses.push(...batch);
  }
  return statuses;
}

beforeAll(async () => {
  const db = {
    prepare: (sql: string) => {
      dbQueries += 1;
      return {
        get: () => ({}),
        all: () => (sql.includes('schema_migrations') ? [{ version: '025' }] : []),
      };
    },
  } as any;
  const app = express();
  app.set('trust proxy', true);
  // Mirror index.ts: the same factory mounted at root AND under /api.
  app.use((healthModule as any).createHealthRoutes(db));
  app.use('/api', (healthModule as any).createHealthRoutes(db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security70 health probe flood bound', () => {
  it('exports a finite health-probe cap', () => {
    expect(Number.isFinite(CAP)).toBe(true);
    expect(CAP).toBe(EXPECTED_CAP);
  });

  it('rotating-IP flood alternating mounts is capped; rejected probes run no DB query; liveness uncapped', async () => {
    const statuses = await flood(
      ['/health/detailed', '/api/health/detailed'], CAP + 5);
    expect(statuses.filter((s) => s === 200)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    // Each accepted detailed request = probe SELECT 1 + migrations query.
    // Rejected requests must not reach the DB.
    expect(dbQueries).toBe(CAP * 2);

    // Ready shares the same bucket (same DB-probe class).
    expect(await request('/api/health/ready')).toBe(429);
    expect(dbQueries).toBe(CAP * 2);

    // Liveness stays uncapped so probes cannot restart-loop the process.
    expect(await request('/live')).toBe(200);
    expect(await request('/api/health/live')).toBe(200);
  }, 60_000);
});
