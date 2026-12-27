import { describe, it, expect } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createAgencyRoutes } from '../routes/agency';

// Latency sup-2032: lat1553/1632/1753/1832 moved the auth chains and
// the roles-middleware effectiveRole gate onto the async pool. The
// agency route BODY still read roles through the sync bridge:
//   - GET  /workspaces       roleForUser(current) gates child listing
//   - POST /switch-workspace roleForUser(current) admin gate for
//     switching INTO a child + roleForUser(target) membership gate
//     whose value is minted into the new token.
// asyncDb is already wired into createAgencyRoutes (1832, for the
// adminOnly gate); only the handler reads were left sync. This slice
// moves exactly those three reads onto roleForUserAsync: same order,
// same verdicts/statuses, no cache (demotion/removal still bites on
// the next request), exact sync fallback when no pool / no twin.
// findById/hasTenantAccess/findSubTenantsByParentId in these handlers
// remain sync — a separate residual, untouched here.

const SECRET = 'lat2032-agency-secret';
const USER_ID = 'user-2032';
const AGENCY = 'agency-2032';
const CHILD = 'child-2032';
const CHILD2 = 'child2-2032';
const OTHER = 'other-2032';
const fakeAsyncDb = { dialect: 'postgres' } as any;
const boom = (name: string) => () => { throw new Error(`sync ${name} must not run when asyncDb present`); };

const TENANTS: Record<string, any> = {
  [AGENCY]: { id: AGENCY, name: 'Agency', slug: 'agency', plan: 'pro', subscriptionStatus: 'active', customDomain: null, createdAt: '2026-01-01', parentTenantId: null, ownerId: 'owner-2032' },
  [CHILD]: { id: CHILD, name: 'Child', slug: 'child', plan: 'starter', subscriptionStatus: 'active', customDomain: null, createdAt: '2026-01-02', parentTenantId: AGENCY, ownerId: 'owner-2032' },
  [CHILD2]: { id: CHILD2, name: 'Child2', slug: 'child2', plan: 'starter', subscriptionStatus: 'active', customDomain: null, createdAt: '2026-01-03', parentTenantId: AGENCY, ownerId: 'owner-2032' },
  [OTHER]: { id: OTHER, name: 'Other', slug: 'other', plan: 'free', subscriptionStatus: 'active', customDomain: null, createdAt: '2026-01-04', parentTenantId: null, ownerId: 'someone-else' },
};

function request(app: express.Express, method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode, body: parsed });
          });
        });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

/**
 * Sync-forbidden tenant repo: role exists only via roleForUserAsync.
 * roles maps tenantId -> role|null for USER_ID; access maps tenantId
 * -> hasTenantAccess verdict (defaults to role != null).
 */
function agencyApp(opts: {
  roles?: Record<string, string | null>;
  access?: Record<string, boolean>;
  currentTenant?: string;
  failAsync?: boolean;
  asyncDb?: any;
  withTwin?: boolean;
  syncRoles?: boolean;
} = {}) {
  const calls: string[] = [];
  const roles = opts.roles ?? { [AGENCY]: 'admin', [CHILD]: 'viewer' };
  const roleOf = (tenantId: string, userId: string) =>
    userId === USER_ID ? (roles[tenantId] ?? null) : null;
  const repo: any = {
    roleForUser: opts.syncRoles
      ? (tenantId: string, userId: string) => { calls.push(`sync:${tenantId}:${userId}`); return roleOf(tenantId, userId); }
      : boom('tenantRepo.roleForUser'),
    findById: (id: string) => TENANTS[id] ?? null,
    findSubTenantsByParentId: (id: string) =>
      Object.values(TENANTS).filter((t: any) => t.parentTenantId === id),
    hasTenantAccess: (tenantId: string, userId: string) =>
      opts.access && tenantId in opts.access
        ? opts.access[tenantId]
        : roleOf(tenantId, userId) !== null,
  };
  if (opts.withTwin !== false) {
    repo.roleForUserAsync = async (_db: any, tenantId: string, userId: string) => {
      calls.push(`async:${tenantId}:${userId}`);
      if (opts.failAsync) throw new Error('pool down');
      return roleOf(tenantId, userId);
    };
  }
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: USER_ID, email: 'u@test.com', name: 'U', role: 'owner', tv: 7 };
    req.tenantId = opts.currentTenant ?? AGENCY;
    next();
  });
  app.use('/api/agency', createAgencyRoutes({
    tenantRepo: repo, jwtSecret: SECRET,
    asyncDb: opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb,
  }));
  return { app, calls };
}

describe('latency-2032 agency handler role reads ride the async pool', () => {
  it('GET /workspaces: admin lists only accessible children, role read async', async () => {
    const { app, calls } = agencyApp({ roles: { [AGENCY]: 'admin', [CHILD]: 'viewer', [CHILD2]: null } });
    const res = await request(app, 'GET', '/api/agency/workspaces');
    expect(res.status).toBe(200);
    expect(res.body.workspaces.map((w: any) => w.id)).toEqual([CHILD]);
    expect(res.body.parent).toBeNull();
    expect(calls).toEqual([`async:${AGENCY}:${USER_ID}`]);
  }, 30000);

  it('GET /workspaces: viewer in a child gets no children but the parent switch-back entry', async () => {
    const { app, calls } = agencyApp({
      currentTenant: CHILD,
      roles: { [CHILD]: 'viewer', [AGENCY]: 'viewer' },
    });
    const res = await request(app, 'GET', '/api/agency/workspaces');
    expect(res.status).toBe(200);
    expect(res.body.workspaces).toEqual([]);
    expect(res.body.parent?.id).toBe(AGENCY);
    expect(calls).toEqual([`async:${CHILD}:${USER_ID}`]);
  }, 30000);

  it('GET /workspaces: no role at all is non-admin (empty list, no leak)', async () => {
    const { app } = agencyApp({ roles: { [AGENCY]: null } });
    const res = await request(app, 'GET', '/api/agency/workspaces');
    expect(res.status).toBe(200);
    expect(res.body.workspaces).toEqual([]);
    expect(res.body.parent).toBeNull();
  }, 30000);

  it('POST /switch-workspace into child: admin gate + target role minted exactly, both async, in order', async () => {
    const { app, calls } = agencyApp({ roles: { [AGENCY]: 'admin', [CHILD]: 'support' } });
    const res = await request(app, 'POST', '/api/agency/switch-workspace', { subTenantId: CHILD });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('support');
    expect(res.body.tenant.id).toBe(CHILD);
    const claims: any = jwt.verify(res.body.token, SECRET);
    // Claim role in the incoming token said 'owner'; the minted role is
    // the DB target role only — no claim carry-over.
    expect(claims.role).toBe('support');
    expect(claims.tenantId).toBe(CHILD);
    expect(claims.tv).toBe(7);
    expect(calls).toEqual([`async:${AGENCY}:${USER_ID}`, `async:${CHILD}:${USER_ID}`]);
  }, 30000);

  it('POST /switch-workspace into child: demoted current role (viewer) is refused before target read', async () => {
    const { app, calls } = agencyApp({ roles: { [AGENCY]: 'viewer', [CHILD]: 'admin' } });
    const res = await request(app, 'POST', '/api/agency/switch-workspace', { subTenantId: CHILD });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Admin access required' });
    expect(calls).toEqual([`async:${AGENCY}:${USER_ID}`]);
  }, 30000);

  it('POST /switch-workspace back to parent: current role never read, membership role minted', async () => {
    const { app, calls } = agencyApp({
      currentTenant: CHILD,
      roles: { [CHILD]: 'viewer', [AGENCY]: 'viewer' },
    });
    const res = await request(app, 'POST', '/api/agency/switch-workspace', { subTenantId: AGENCY });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('viewer');
    expect(calls).toEqual([`async:${AGENCY}:${USER_ID}`]);
  }, 30000);

  it('POST /switch-workspace: removed from target (no role) is refused, no token', async () => {
    const { app, calls } = agencyApp({ roles: { [AGENCY]: 'owner', [CHILD]: null } });
    const res = await request(app, 'POST', '/api/agency/switch-workspace', { subTenantId: CHILD });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'You are not a member of that workspace' });
    expect(res.body.token).toBeUndefined();
    expect(calls).toEqual([`async:${AGENCY}:${USER_ID}`, `async:${CHILD}:${USER_ID}`]);
  }, 30000);

  it('POST /switch-workspace: unrelated workspace refused before any role read', async () => {
    const { app, calls } = agencyApp({ roles: { [AGENCY]: 'owner', [OTHER]: 'owner' } });
    const res = await request(app, 'POST', '/api/agency/switch-workspace', { subTenantId: OTHER });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Workspace does not belong to this agency' });
    expect(calls).toEqual([]);
  }, 30000);

  it('pool error keeps the exact old 500 verdicts on both handlers', async () => {
    const list = agencyApp({ failAsync: true });
    const res1 = await request(list.app, 'GET', '/api/agency/workspaces');
    expect(res1.status).toBe(500);
    expect(res1.body).toEqual({ error: 'Failed to list agency workspaces' });

    const sw = agencyApp({ failAsync: true });
    const res2 = await request(sw.app, 'POST', '/api/agency/switch-workspace', { subTenantId: CHILD });
    expect(res2.status).toBe(500);
    expect(res2.body).toEqual({ error: 'Failed to switch agency workspace' });
  }, 30000);

  it('sync fallback: no asyncDb wired -> sync roleForUser, same verdicts', async () => {
    const { app, calls } = agencyApp({
      asyncDb: null, syncRoles: true,
      roles: { [AGENCY]: 'admin', [CHILD]: 'viewer' },
    });
    const res = await request(app, 'POST', '/api/agency/switch-workspace', { subTenantId: CHILD });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('viewer');
    expect(calls).toEqual([`sync:${AGENCY}:${USER_ID}`, `sync:${CHILD}:${USER_ID}`]);
  }, 30000);

  it('sync fallback: asyncDb present but repo has no twin -> sync roleForUser', async () => {
    const { app, calls } = agencyApp({
      withTwin: false, syncRoles: true,
      roles: { [AGENCY]: 'owner', [CHILD]: 'admin' },
    });
    const res = await request(app, 'GET', '/api/agency/workspaces');
    expect(res.status).toBe(200);
    expect(res.body.workspaces.map((w: any) => w.id)).toEqual([CHILD]);
    expect(calls).toEqual([`sync:${AGENCY}:${USER_ID}`]);
  }, 30000);
});
