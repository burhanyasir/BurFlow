import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { hashPassword } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { createAuthRoutes } from '../routes/auth';
import { createOwnerAuthRoutes } from '../routes/owner-auth';

// Team 6/7 jan1 slice (synthetic data only):
// 1. Ops honesty: /health must not report database "connected" when the
//    async pool is dead but the sync bridge flag is alive — chat reads
//    ride the pool, so a green /health hid a visitor-facing outage.
// 2. Auth enumeration: owner login answered 403 for a non-owner email
//    and 401 for the owner email (an oracle for the platform-owner
//    mailbox), and regular login returned instantly for unknown users
//    while known users paid a bcrypt compare (timing oracle).

async function request(
  app: express.Express, method: string, path: string, body?: unknown,
): Promise<{ status: number; body: any; ms: number }> {
  const http = require('http');
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const started = Date.now();
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path, method,
          headers: payload ? { 'Content-Type': 'application/json' } : {},
        },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            resolve({
              status: res.statusCode,
              body: data ? JSON.parse(data) : null,
              ms: Date.now() - started,
            });
          });
        },
      );
      r.on('error', reject);
      if (payload) r.write(payload);
      r.end();
    });
  });
}

function syncDbStub(bridgeDead: boolean) {
  return {
    bridgeDead,
    prepare: () => ({ get: () => ({ 1: 1 }), all: () => [] }),
  } as any;
}

describe('security-ops jan1: health honesty', () => {
  it('GET /health is degraded (still 200 liveness) when async pool is dead but bridge flag alive', async () => {
    const app = express();
    const asyncDb = { query: async () => { throw new Error('pool down (synthetic)'); } } as any;
    app.use(createHealthRoutes(syncDbStub(false), { asyncDb }));
    const res = await request(app, 'GET', '/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');
    expect(res.body.database).toBe('disconnected');
  });

  it('GET /health stays ok when async pool answers, and probes are cached/single-flight', async () => {
    let queries = 0;
    const app = express();
    const asyncDb = { query: async () => { queries++; return [{ '?column?': 1 }]; } } as any;
    app.use(createHealthRoutes(syncDbStub(false), { asyncDb }));
    const first = await request(app, 'GET', '/health');
    const second = await request(app, 'GET', '/health');
    expect(first.body.status).toBe('ok');
    expect(first.body.database).toBe('connected');
    expect(second.body.status).toBe('ok');
    // Liveness is exempt from the global limiter, so an uncached probe
    // per hit would let a flood drive unbounded pool queries.
    expect(queries).toBe(1);
  });

  it('GET /health is degraded when bridge is dead even if pool answers (existing honesty kept)', async () => {
    const app = express();
    const asyncDb = { query: async () => [{ '?column?': 1 }] } as any;
    app.use(createHealthRoutes(syncDbStub(true), { asyncDb }));
    const res = await request(app, 'GET', '/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');
    expect(res.body.database).toBe('disconnected');
  });
});

describe('security-ops jan1: login enumeration', () => {
  const OWNER_EMAIL = 'synthetic-owner@example.test';
  let savedOwnerEmail: string | undefined;
  let savedOwnerPassword: string | undefined;

  beforeAll(() => {
    savedOwnerEmail = process.env.OWNER_EMAIL;
    savedOwnerPassword = process.env.OWNER_PASSWORD;
    process.env.OWNER_EMAIL = OWNER_EMAIL;
    process.env.OWNER_PASSWORD = hashPassword('synthetic-owner-password');
  });

  afterAll(() => {
    if (savedOwnerEmail === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = savedOwnerEmail;
    if (savedOwnerPassword === undefined) delete process.env.OWNER_PASSWORD;
    else process.env.OWNER_PASSWORD = savedOwnerPassword;
  });

  function ownerApp() {
    const app = express();
    app.use(express.json());
    const userRepo = {
      findByEmail: (email: string) => (email === OWNER_EMAIL
        ? {
          id: 'synthetic-owner-id', email: OWNER_EMAIL, name: 'Synthetic Owner',
          passwordHash: hashPassword('synthetic-account-password'),
          emailVerified: true, tokenVersion: 0,
        }
        : null),
      findById: () => null,
    } as any;
    app.use('/api/owner/auth', createOwnerAuthRoutes(userRepo, {} as any, 'synthetic-jwt-secret'));
    return app;
  }

  it('owner login: non-owner email gets the same 401 as a wrong password (no mailbox oracle)', async () => {
    const app = ownerApp();
    const wrongEmail = await request(app, 'POST', '/api/owner/auth/login',
      { email: 'someone-else@example.test', password: 'whatever-password' });
    const wrongPassword = await request(app, 'POST', '/api/owner/auth/login',
      { email: OWNER_EMAIL, password: 'whatever-password' });
    expect(wrongEmail.status).toBe(401);
    expect(wrongEmail.body).toEqual({ error: 'Invalid credentials' });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body).toEqual(wrongEmail.body);
  }, 30_000);

  it('regular login: unknown user pays a bcrypt compare (no instant-return timing oracle)', async () => {
    const app = express();
    app.use(express.json());
    const userRepo = { findByEmail: () => null, findById: () => null } as any;
    const tenantRepo = { roleForUser: () => null } as any;
    app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, {} as any, 'synthetic-jwt-secret'));
    // Warm up server/JIT so the measured request is handler time only.
    await request(app, 'POST', '/api/auth/login',
      { email: 'warmup@example.test', password: 'whatever-password' });
    const res = await request(app, 'POST', '/api/auth/login',
      { email: 'nobody@example.test', password: 'whatever-password' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid credentials' });
    // A cost-12 bcrypt compare cannot complete in a few ms; an instant
    // return is the enumeration signal this guards.
    expect(res.ms).toBeGreaterThanOrEqual(40);
  }, 30_000);
});
