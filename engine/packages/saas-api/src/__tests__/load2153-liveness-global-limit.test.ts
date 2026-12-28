/**
 * Loadprep 2153: liveness must not be capped by the global limiter.
 *
 * security70 documented liveness (/live, /health) as deliberately NOT
 * capped — a 429 there can restart-loop the process — and capped only
 * the DB-probing detailed/ready endpoints. But index.ts mounts the
 * global 100/min/IP limiter BEFORE the health routers with only an
 * /api/admin skip, so in production liveness WAS capped: a monitor /
 * Render health probe sharing an IP bucket with visitor traffic (or
 * polling fast during an incident) could 429 the exact probe that
 * decides restarts. The security70 suite mounted the health router
 * alone, so it never saw the global limiter in front.
 *
 * Fix shape: one shared skip predicate for the global limiter —
 * existing /api/admin prefix (own 300/min limiter) plus exact
 * GET/HEAD liveness paths only. Detailed/ready keep both the global
 * per-IP cap and their shared 600/min bucket; lookalike paths and
 * non-GET liveness paths stay capped.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createRateLimit, isGlobalRateLimitExempt } from '../middleware/rate-limit';
import { createHealthRoutes } from '../routes/health';

let server: http.Server;
let port = 0;

function request(method: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { hostname: '127.0.0.1', port, path, method, agent: false },
      (res) => { res.resume(); res.on('end', () => resolve(res.statusCode || 0)); },
    );
    r.on('error', reject);
    r.end();
  });
}

beforeAll(async () => {
  const db = {
    bridgeDead: false,
    prepare: () => ({ get: () => ({}), all: () => [{ version: '025' }] }),
  } as any;
  const app = express();
  // Mirror index.ts order: global limiter first, health routers after.
  app.use(createRateLimit({
    windowMs: 60_000, max: 3,
    keyFn: (req) => req.ip || 'unknown',
    skip: isGlobalRateLimitExempt,
  }));
  app.use(createHealthRoutes(db));
  app.use('/api', createHealthRoutes(db));
  app.all('/api/chat', (_req, res) => res.json({ ok: true }));
  app.all('/api/admin/ping', (_req, res) => res.json({ ok: true }));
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

describe('global limiter liveness exemption (load2153)', () => {
  it('predicate exempts exact GET/HEAD liveness + /api/admin only', () => {
    const req = (method: string, path: string) => ({ method, path } as any);
    for (const p of ['/health', '/health/live', '/live', '/api/health', '/api/health/live', '/api/live']) {
      expect(isGlobalRateLimitExempt(req('GET', p)), p).toBe(true);
      expect(isGlobalRateLimitExempt(req('HEAD', p)), p).toBe(true);
      expect(isGlobalRateLimitExempt(req('POST', p)), p).toBe(false);
    }
    expect(isGlobalRateLimitExempt(req('GET', '/api/admin/sessions'))).toBe(true);
    for (const p of ['/health/detailed', '/ready', '/health/ready', '/api/health/detailed',
      '/api/ready', '/api/health/ready', '/healthz', '/api/healthz', '/api/chat', '/']) {
      expect(isGlobalRateLimitExempt(req('GET', p)), p).toBe(false);
    }
  });

  it('liveness stays 200 past the global cap; capped paths still 429', async () => {
    // Burn the whole global bucket (max 3) on a capped path.
    expect(await request('POST', '/api/chat')).toBe(200);
    expect(await request('POST', '/api/chat')).toBe(200);
    expect(await request('POST', '/api/chat')).toBe(200);
    expect(await request('POST', '/api/chat')).toBe(429);
    // Liveness: never 429, both mounts, repeatedly.
    for (let i = 0; i < 5; i++) {
      expect(await request('GET', '/api/health')).toBe(200);
      expect(await request('GET', '/health')).toBe(200);
      expect(await request('GET', '/api/live')).toBe(200);
    }
    // Admin keeps its existing exemption (own limiter downstream).
    expect(await request('GET', '/api/admin/ping')).toBe(200);
    // DB-probing endpoints stay behind the global cap.
    expect(await request('GET', '/api/health/detailed')).toBe(429);
    expect(await request('GET', '/api/ready')).toBe(429);
  });
});
