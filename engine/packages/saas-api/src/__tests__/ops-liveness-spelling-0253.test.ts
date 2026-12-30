/**
 * Ops hunt 0253: liveness exemption must cover every spelling the
 * health router itself serves.
 *
 * load2153 exempted exact GET/HEAD liveness paths from the global
 * 100/min/IP limiter (a 429 on the restart-deciding probe can
 * restart-loop the process). But Express routing is case-insensitive
 * and trailing-slash tolerant by default, so GET /health/, /HEALTH
 * and /api/Live all reach the same liveness handlers — while the
 * exact-match exemption missed them and the global limiter capped
 * them. A monitor configured with a trailing slash (common) sharing
 * an IP bucket with visitor traffic, or polling fast during an
 * incident, 429s the exact probe load2153 meant to protect.
 *
 * Fix shape: normalise case + one trailing slash in the shared
 * predicate before the exact-set check. DB-probing detailed/ready
 * spellings stay capped in every spelling; non-GET stays capped.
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

describe('liveness exemption spelling parity (ops0253)', () => {
  it('predicate exempts case/trailing-slash liveness spellings only', () => {
    const req = (method: string, path: string) => ({ method, path } as any);
    for (const p of ['/health/', '/HEALTH', '/Health/Live/', '/live/', '/LIVE',
      '/api/health/', '/API/HEALTH', '/api/live/', '/api/Health/Live']) {
      expect(isGlobalRateLimitExempt(req('GET', p)), p).toBe(true);
      expect(isGlobalRateLimitExempt(req('HEAD', p)), p).toBe(true);
      expect(isGlobalRateLimitExempt(req('POST', p)), p).toBe(false);
    }
    // DB-probing endpoints stay capped in every spelling.
    for (const p of ['/health/detailed/', '/HEALTH/DETAILED', '/ready/', '/READY',
      '/health/ready/', '/api/health/detailed/', '/api/Ready', '/healthz/', '/']) {
      expect(isGlobalRateLimitExempt(req('GET', p)), p).toBe(false);
    }
  });

  it('router serves the spellings and they stay 200 past the global cap', async () => {
    // The spellings really are liveness (not 404) before the cap burns.
    expect(await request('GET', '/health/')).toBe(200);
    expect(await request('GET', '/HEALTH')).toBe(200);
    // Burn the whole global bucket (max 3) on a capped path.
    expect(await request('POST', '/api/chat')).toBe(200);
    expect(await request('POST', '/api/chat')).toBe(200);
    expect(await request('POST', '/api/chat')).toBe(200);
    expect(await request('POST', '/api/chat')).toBe(429);
    for (let i = 0; i < 3; i++) {
      expect(await request('GET', '/health/')).toBe(200);
      expect(await request('GET', '/HEALTH')).toBe(200);
      expect(await request('GET', '/api/live/')).toBe(200);
      expect(await request('GET', '/API/HEALTH/LIVE')).toBe(200);
    }
    // Detailed/ready spellings keep the global cap.
    expect(await request('GET', '/health/detailed/')).toBe(429);
    expect(await request('GET', '/READY')).toBe(429);
  });
});
