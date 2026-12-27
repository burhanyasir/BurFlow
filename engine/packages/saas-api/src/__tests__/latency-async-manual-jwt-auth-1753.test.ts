import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createSubscriptionRequestRoutes } from '../routes/subscription-requests';
import { createSupportRoutes } from '../routes/support';
import { createWidgetRoutes } from '../routes/widget';
import { TenantRepository } from '@conversation-engine/saas-core';

// Latency hunt-1753: dashboard JWT (1553) and API-key (1632) auth moved
// to the async pool, but the manual-JWT gates that bypass authMiddleware
// still read token-version / role / user rows on the sync bridge
// (Atomics.wait, 3.5s watchdog + respawn/retry per op, event loop frozen
// for visitor chat during a Neon stall):
//   - subscription-requests POST /request + GET /pending + ownerOnly
//   - support ownerOnly + userAuth (every ticket/inbox/payment route)
//   - widget tryJwtAuth (/config, /snippet, /context dashboard-JWT path)
//     + effectiveRole (/token, /owner-config, PUT/PATCH /config,
//     /verify-install — DB role re-read after widgetAuth already ran)
// Billing page loads /pending + /support/tickets together; owner inbox
// and widget dashboard hit the rest. Async twins already exist
// (checkTokenVersionAsync / roleForUserAsync / findByIdAsync /
// findByIdOrSlugAsync): verbatim SQL, same freshness (no cache added —
// revocation/demotion still next-request), exact sync fallback when no
// pool is wired, identical statuses/codes/order.

const SECRET = 'lat1753-secret';
const OWNER_EMAIL = 'platform-owner-1753@test.com';
const TENANT_ID = 'tenant-1753';
const OTHER_TENANT_ID = 'tenant-other-1753';
const USER_ID = 'user-1753';
const fakeAsyncDb = {
  dialect: 'postgres',
  // widgetAuth builds its own UserRepository(primaryDb); its async twin
  // reads through this pool handle.
  get: async (sql: string, params: any[]) => {
    if (sql.includes('FROM users')) {
      return params[0] === USER_ID
        ? { id: USER_ID, email: 'shop1753@test.com', name: 'Shop', token_version: 3, email_verified: 1 }
        : null;
    }
    return null;
  },
} as any;
const boom = (name: string) => () => { throw new Error(`sync ${name} must not run when asyncDb present`); };

const userToken = (tv = 3, tenantId = TENANT_ID, extra: Record<string, any> = {}) => jwt.sign(
  { sub: USER_ID, email: 'shop1753@test.com', name: 'Shop', role: 'owner', tenantId, tv, ...extra },
  SECRET, { algorithm: 'HS256' });
const ownerPanelToken = (tv = 3) => jwt.sign(
  { sub: USER_ID, email: OWNER_EMAIL, name: 'Owner', role: 'owner', panel: 'owner', tv },
  SECRET, { algorithm: 'HS256' });

/** Sync-forbidden repos whose async twins answer from fixtures. */
function asyncRepos(opts: { tv?: number; role?: string | null } = {}) {
  const tv = opts.tv ?? 3;
  const role = opts.role === undefined ? 'owner' : opts.role;
  const calls: string[] = [];
  const userRepo = {
    findById: boom('userRepo.findById'),
    findByIdAsync: async (_db: any, id: string) => {
      calls.push(`user.findByIdAsync:${id}`);
      return id === USER_ID
        ? { id: USER_ID, email: 'shop1753@test.com', name: 'Shop', tokenVersion: tv, emailVerified: true }
        : null;
    },
  } as any;
  const tenantRepo = {
    findById: boom('tenantRepo.findById'),
    findBySlug: boom('tenantRepo.findBySlug'),
    roleForUser: boom('tenantRepo.roleForUser'),
    findByOwner: boom('tenantRepo.findByOwner'),
    roleForUserAsync: async (_db: any, tenantId: string, userId: string) => {
      calls.push(`tenant.roleForUserAsync:${tenantId}:${userId}`);
      // Tenant isolation: role exists only in the caller's own tenant.
      return tenantId === TENANT_ID && userId === USER_ID ? role : null;
    },
    findByIdOrSlugAsync: async (_db: any, id: string) => {
      calls.push(`tenant.findByIdOrSlugAsync:${id}`);
      return id === TENANT_ID ? { id: TENANT_ID, slug: 'acme-1753', ownerId: USER_ID } : null;
    },
  } as any;
  return { userRepo, tenantRepo, calls };
}

/** Fake sync db for route bodies (writes/lists stay sync this slice). */
function fakeDb() {
  return {
    exec: () => {},
    prepare: (sql: string) => ({
      get: (..._a: any[]) => null,
      all: (..._a: any[]) => [],
      run: (..._a: any[]) => ({ changes: 1 }),
    }),
  } as any;
}

function buildApp(opts: { tv?: number; role?: string | null; asyncDb?: any } = {}) {
  const { userRepo, tenantRepo, calls } = asyncRepos(opts);
  const asyncDb = opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb;
  const app = express();
  app.use(express.json());
  app.use('/api/billing/requests', createSubscriptionRequestRoutes(
    userRepo, tenantRepo, {} as any, SECRET, fakeDb(), asyncDb));
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, {} as any, {} as any, {} as any, {} as any, {} as any,
    fakeDb(), SECRET, { send: async () => ({ ok: true }) } as any, asyncDb));
  const widgetConfigRepo = { get: () => ({ allowedDomains: [], allowlistRequired: false, widgetPaused: false }) } as any;
  app.use('/api/widget', createWidgetRoutes(
    widgetConfigRepo, SECRET, tenantRepo,
    { primaryDb: { prepare: boom('primaryDb.prepare') } as any, asyncDb }, userRepo));
  return { app, calls };
}

function request(app: express.Express, method: string, path: string, body?: any, token?: string) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return new Promise<{ status: number; body: any; text: string }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* text body */ }
          resolve({ status: res.statusCode, body: parsed, text: data });
        });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

describe('async manual-JWT auth gates (latency-1753)', () => {
  beforeAll(() => { process.env.OWNER_EMAIL = OWNER_EMAIL; process.env.NODE_ENV = 'test'; });
  afterAll(() => { delete process.env.OWNER_EMAIL; });

  it('subscription GET /pending: token-version + role via async pool', async () => {
    const { app, calls } = buildApp();
    const ok = await request(app, 'GET', '/api/billing/requests/pending', undefined, userToken());
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ request: null });
    expect(calls).toContain(`user.findByIdAsync:${USER_ID}`);
    expect(calls).toContain(`tenant.roleForUserAsync:${TENANT_ID}:${USER_ID}`);
  });

  it('subscription /pending: revoked 401 SESSION_REVOKED, cross-tenant 403, invalid/expired 401', async () => {
    const { app } = buildApp({ tv: 9 });
    const revoked = await request(app, 'GET', '/api/billing/requests/pending', undefined, userToken(3));
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe('SESSION_REVOKED');

    const { app: app2 } = buildApp();
    const cross = await request(app2, 'GET', '/api/billing/requests/pending', undefined, userToken(3, OTHER_TENANT_ID));
    expect(cross.status).toBe(403);

    expect((await request(app2, 'GET', '/api/billing/requests/pending', undefined, 'not-a-token')).status).toBe(401);
    const expired = jwt.sign(
      { sub: USER_ID, email: 'shop1753@test.com', role: 'owner', tenantId: TENANT_ID, tv: 3 },
      SECRET, { algorithm: 'HS256', expiresIn: -10 });
    expect((await request(app2, 'GET', '/api/billing/requests/pending', undefined, expired)).status).toBe(401);
    expect((await request(app2, 'GET', '/api/billing/requests/pending')).status).toBe(401);
  });

  it('subscription POST /request: user + role via async pool, viewer 403', async () => {
    const { app, calls } = buildApp();
    const ok = await request(app, 'POST', '/api/billing/requests/request', { plan: 'pro' }, userToken());
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    expect(calls).toContain(`tenant.roleForUserAsync:${TENANT_ID}:${USER_ID}`);

    const { app: viewerApp } = buildApp({ role: 'viewer' });
    const denied = await request(viewerApp, 'POST', '/api/billing/requests/request', { plan: 'pro' }, userToken());
    expect(denied.status).toBe(403);
  });

  it('subscription ownerOnly + support ownerOnly/userAuth: token-version via async pool', async () => {
    const { app, calls } = buildApp();
    expect((await request(app, 'GET', '/api/billing/requests/list', undefined, ownerPanelToken())).status).toBe(200);
    expect((await request(app, 'GET', '/api/support/inbox', undefined, ownerPanelToken())).status).toBe(200);
    expect((await request(app, 'GET', '/api/support/tickets?status=all', undefined, userToken())).status).toBe(200);
    expect(calls.filter((c) => c.startsWith('user.findByIdAsync')).length).toBeGreaterThanOrEqual(3);

    const { app: revokedApp } = buildApp({ tv: 9 });
    const inbox = await request(revokedApp, 'GET', '/api/support/inbox', undefined, ownerPanelToken(3));
    expect(inbox.status).toBe(401);
    expect(inbox.body.code).toBe('SESSION_REVOKED');
    expect((await request(revokedApp, 'GET', '/api/support/tickets', undefined, userToken(3))).status).toBe(401);
    // Non-owner panel claim still 403 before any DB read.
    const impostor = jwt.sign(
      { sub: USER_ID, email: 'impostor@test.com', role: 'owner', panel: 'owner', tv: 3 },
      SECRET, { algorithm: 'HS256' });
    expect((await request(app, 'GET', '/api/support/inbox', undefined, impostor)).status).toBe(403);
  });

  it('widget tryJwtAuth (/snippet): token-version + tenant slug via async pool, revoked falls through', async () => {
    const { app, calls } = buildApp();
    const ok = await request(app, 'GET', '/api/widget/snippet', undefined, userToken());
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('data-tenant-id\', \'acme-1753\'');
    expect(calls).toContain(`user.findByIdAsync:${USER_ID}`);
    expect(calls).toContain(`tenant.findByIdOrSlugAsync:${TENANT_ID}`);

    const { app: revokedApp } = buildApp({ tv: 9 });
    const revoked = await request(revokedApp, 'GET', '/api/widget/snippet', undefined, userToken(3));
    expect(revoked.status).toBe(400);
    expect(revoked.body).toEqual({ error: 'Widget token required' });
  });

  it('widget effectiveRole (/owner-config): DB role via async pool wins over owner claim', async () => {
    const { app, calls } = buildApp();
    const ok = await request(app, 'GET', '/api/widget/owner-config', undefined, userToken());
    expect(ok.status).toBe(200);
    expect(calls).toContain(`tenant.roleForUserAsync:${TENANT_ID}:${USER_ID}`);

    const { app: viewerApp } = buildApp({ role: 'viewer' });
    const denied = await request(viewerApp, 'GET', '/api/widget/owner-config', undefined, userToken());
    expect(denied.status).toBe(403);
  });

  it('TenantRepository.findByOwnerAsync twin: verbatim SQL, row order kept', async () => {
    const repo = new TenantRepository({} as any);
    const seen: Array<[string, any[]]> = [];
    const row = (id: string) => ({
      id, name: id, slug: id, owner_id: USER_ID, plan: 'free',
      subscription_status: 'active', settings: '{}', created_at: 'x', updated_at: 'x',
    });
    const db = {
      dialect: 'postgres',
      query: async (sql: string, params: any[]) => { seen.push([sql, params]); return [row('t1'), row('t2')]; },
    } as any;
    const found = await (repo as any).findByOwnerAsync(db, USER_ID);
    expect(found.map((t: any) => t.id)).toEqual(['t1', 't2']);
    expect(found[0].ownerId).toBe(USER_ID);
    expect(seen).toEqual([['SELECT * FROM tenants WHERE owner_id = ?', [USER_ID]]]);
  });

  it('sync fallback unchanged when no asyncDb wired', async () => {
    const calls: string[] = [];
    const userRepo = {
      findById: (id: string) => { calls.push('user.findById'); return { id, email: 'shop1753@test.com', name: 'Shop', tokenVersion: 3 }; },
    } as any;
    const tenantRepo = {
      findById: (id: string) => ({ id, slug: 'acme-1753', ownerId: USER_ID }),
      findBySlug: () => null,
      roleForUser: () => { calls.push('tenant.roleForUser'); return 'owner'; },
    } as any;
    const app = express();
    app.use(express.json());
    app.use('/api/billing/requests', createSubscriptionRequestRoutes(
      userRepo, tenantRepo, {} as any, SECRET, fakeDb()));
    app.use('/api/support', createSupportRoutes(
      userRepo, tenantRepo, {} as any, {} as any, {} as any, {} as any, {} as any,
      fakeDb(), SECRET, { send: async () => ({ ok: true }) } as any));
    app.use('/api/widget', createWidgetRoutes(
      { get: () => ({}) } as any, SECRET, tenantRepo,
      { primaryDb: fakeDb() } as any, userRepo));

    expect((await request(app, 'GET', '/api/billing/requests/pending', undefined, userToken())).status).toBe(200);
    expect((await request(app, 'GET', '/api/support/tickets', undefined, userToken())).status).toBe(200);
    const snippet = await request(app, 'GET', '/api/widget/snippet', undefined, userToken());
    expect(snippet.status).toBe(200);
    expect(snippet.text).toContain('acme-1753');
    expect(calls).toContain('user.findById');
    expect(calls).toContain('tenant.roleForUser');
  });
});
