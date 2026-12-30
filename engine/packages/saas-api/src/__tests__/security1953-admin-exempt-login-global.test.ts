/**
 * Hunt-1953 SECOPS (2026-12-30), from hunt-1853 H3 + H2:
 *
 * H3: the global per-IP limiter exemption was a bare prefix
 * (`req.path.startsWith('/api/admin')`). Express mounts are
 * segment-boundary, so POST /api/administrator (or /api/adminXYZ)
 * matched NO admin mount (1MB parser, 300/min limiter, routes),
 * fell to the global 10MB JSON parser, 404'd — with no rate limit
 * at all. Unauthenticated CPU/memory DoS. The exemption must be
 * segment-boundary and case-insensitive (Express routing is
 * case-insensitive, so /API/ADMIN/... reaches the admin mounts and
 * must stay exempt, while /api/Administrator must not).
 *
 * H2: login had per IP+email and per-email buckets but no GLOBAL
 * ceiling (signup got one in security71/72). Rotating IP+email
 * pairs each burn one sync bcrypt-12 compare on the event loop,
 * unbounded in aggregate. Fix mirrors signup: one shared constant
 * bucket across BOTH login surfaces (/api/auth/login +
 * /api/owner/auth/login — alternating must not double the
 * ceiling), consuming only credential-shaped POSTs so junk
 * requests cannot burn the bucket and lock legitimate users out.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as rateLimitModule from '../middleware/rate-limit';
import { isGlobalRateLimitExempt } from '../middleware/rate-limit';

const EXPECTED_CAP = 60;
const CAP =
  (rateLimitModule as any).LOGIN_GLOBAL_MAX_PER_MIN ?? EXPECTED_CAP;
// On the unfixed base the shared ceiling does not exist: fall through
// so the flood below demonstrates the defect behaviourally (every
// rotating login attempt accepted) instead of failing on a missing
// import.
const loginGlobalRateLimit =
  (rateLimitModule as any).loginGlobalRateLimit ??
  ((_req: any, _res: any, next: any) => next());

describe('hunt1953 H3: admin exemption is segment-boundary', () => {
  const req = (method: string, path: string) => ({ method, path } as any);

  it('exempts the real admin mount in every Express spelling', () => {
    for (const p of [
      '/api/admin', '/api/admin/', '/api/admin/sessions',
      '/API/ADMIN', '/Api/Admin/Sessions', '/api/ADMIN/leads',
    ]) {
      expect(isGlobalRateLimitExempt(req('GET', p)), p).toBe(true);
      expect(isGlobalRateLimitExempt(req('POST', p)), p).toBe(true);
    }
  });

  it('does NOT exempt prefix lookalikes that reach no admin mount', () => {
    for (const p of [
      '/api/administrator', '/api/adminXYZ', '/api/admin-anything',
      '/api/Administrator', '/api/ADMINISTRATOR', '/api/admin2/x',
      '/api/adm', '/api/chat',
    ]) {
      expect(isGlobalRateLimitExempt(req('POST', p)), p).toBe(false);
      expect(isGlobalRateLimitExempt(req('GET', p)), p).toBe(false);
    }
  });

  it('liveness exemption unchanged (exact GET/HEAD only)', () => {
    expect(isGlobalRateLimitExempt(req('GET', '/health'))).toBe(true);
    expect(isGlobalRateLimitExempt(req('GET', '/HEALTH/'))).toBe(true);
    expect(isGlobalRateLimitExempt(req('POST', '/health'))).toBe(false);
    expect(isGlobalRateLimitExempt(req('GET', '/health/detailed'))).toBe(false);
    expect(isGlobalRateLimitExempt(req('GET', '/healthz'))).toBe(false);
  });
});

describe('hunt1953 H2: global login ceiling', () => {
  let server: http.Server;
  let port = 0;
  let handlerHits = 0;

  function request(path: string, body: any): Promise<number> {
    const payload = JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path, method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
          agent: false,
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode || 0));
        },
      );
      r.on('error', reject);
      r.end(payload);
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    // Mirror index.ts: the shared ceiling on both login surfaces.
    app.use('/api/auth/login', loginGlobalRateLimit);
    app.use('/api/owner/auth/login', loginGlobalRateLimit);
    const handler = (_req: any, res: any) => {
      handlerHits += 1;
      res.status(401).json({ error: 'Invalid credentials' });
    };
    app.post('/api/auth/login', handler);
    app.post('/api/owner/auth/login', handler);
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

  it('index.ts mounts the shared ceiling on both login surfaces', () => {
    const indexSource = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(indexSource).toMatch(/app\.use\('\/api\/auth\/login', loginGlobalRateLimit\)/);
    expect(indexSource).toMatch(/app\.use\('\/api\/owner\/auth\/login', loginGlobalRateLimit\)/);
  });

  it('junk (no credential shape) does not burn the bucket', async () => {
    for (let i = 0; i < 5; i += 1) {
      expect(await request('/api/auth/login', {})).toBe(401);
      expect(await request('/api/auth/login', { email: `junk-${i}@sec1953.test` })).toBe(401);
    }
    handlerHits = 0;
  });

  it('caps rotating-email logins across alternating surfaces at the shared ceiling', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < CAP + 5; i += 1) {
      const path = i % 2 === 0 ? '/api/auth/login' : '/api/owner/auth/login';
      statuses.push(await request(path, {
        email: `flood-${i}@sec1953.test`,
        password: 'password123',
      }));
    }
    expect(statuses.filter((s) => s === 401)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    // Nothing reaches the bcrypt-burning handler past the ceiling.
    expect(handlerHits).toBe(CAP);
  });
});
