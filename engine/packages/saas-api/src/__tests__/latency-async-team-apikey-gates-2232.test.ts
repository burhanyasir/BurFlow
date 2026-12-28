import { describe, it, expect } from 'vitest';
import express from 'express';
import { createTeamRoutes } from '../routes/team';
import { createApiKeyRoutes } from '../routes/api-keys';

// Latency sup-2232 (Team 3): lat1553/1632/1753/1832/2032 moved the
// auth chains, roles-middleware gate and agency handler role reads
// onto the async pool. Two local gates still read the DB role through
// the sync bridge (Atomics.wait freezes the event loop for every
// other visitor — cold-wake/load-502 class):
//   - team.ts    effectiveRole -> ownerOnly / adminOrOwner
//   - api-keys.ts adminOnly
// Neither factory received asyncDb at all. This slice wires it
// (optional trailing param, exact sync fallback when no pool / no
// twin), same verdicts/statuses, fail-closed 'viewer' on a pool
// error exactly like the sync catch, no cache so demotion bites on
// the next request. Handler-body repo reads stay sync (residual).

const USER_ID = 'user-2232';
const TENANT = 'tenant-2232';
const INV_ID = '123e4567-e89b-12d3-a456-426614174000';
const fakeAsyncDb = { dialect: 'postgres' } as any;
const boom = () => { throw new Error('sync roleForUser must not run when asyncDb present'); };

function request(app: express.Express, method: string, path: string) {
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
      r.end();
    });
  });
}

function makeApp(opts: {
  role?: string | null;
  failAsync?: boolean;
  asyncDb?: any;
  withTwin?: boolean;
  syncRole?: boolean;
  jwtRole?: string;
} = {}) {
  const calls: string[] = [];
  const roleOf = () => (opts.role === undefined ? 'owner' : opts.role);
  const tenantRepo: any = {
    roleForUser: opts.syncRole
      ? (tenantId: string, userId: string) => { calls.push(`sync:${tenantId}:${userId}`); return roleOf(); }
      : boom,
    findById: (id: string) => ({ id, ownerId: USER_ID }),
  };
  if (opts.withTwin !== false) {
    tenantRepo.roleForUserAsync = async (_db: any, tenantId: string, userId: string) => {
      calls.push(`async:${tenantId}:${userId}`);
      if (opts.failAsync) throw new Error('pool down');
      return roleOf();
    };
  }
  const asyncDb = opts.asyncDb === undefined ? fakeAsyncDb : opts.asyncDb;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: USER_ID, email: 'u@test.com', name: 'U', role: opts.jwtRole ?? 'owner', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/team', createTeamRoutes(
    { findByTenant: () => [] } as any,
    { listByTenant: () => [], cancel: () => true } as any,
    { record: () => undefined, listByTenant: () => ({ items: [], total: 0 }) } as any,
    tenantRepo,
    {} as any,
    undefined,
    asyncDb,
  ));
  app.use('/api/api-keys', createApiKeyRoutes(
    { findByTenant: () => [] } as any,
    tenantRepo,
    undefined,
    asyncDb,
  ));
  return { app, calls };
}

describe('latency-2232 team + api-keys gates ride the async pool', () => {
  it('team adminOrOwner: owner passes invitations, role read async only', async () => {
    const { app, calls } = makeApp({ role: 'owner' });
    const res = await request(app, 'GET', '/api/team/invitations');
    expect(res.status).toBe(200);
    expect(calls).toEqual([`async:${TENANT}:${USER_ID}`]);
  }, 30000);

  it('team ownerOnly: admin (not owner) is 403 on cancel invitation', async () => {
    const { app, calls } = makeApp({ role: 'admin' });
    const res = await request(app, 'DELETE', `/api/team/invitations/${INV_ID}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Owner access required');
    expect(calls).toEqual([`async:${TENANT}:${USER_ID}`]);
  }, 30000);

  it('team: demoted viewer with owner JWT claim is 403 (DB role wins, no cache)', async () => {
    const { app } = makeApp({ role: 'viewer', jwtRole: 'owner' });
    const res = await request(app, 'GET', '/api/team/activity');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Admin or owner access required');
  }, 30000);

  it('team: pool error fails closed to viewer (403), never JWT owner', async () => {
    const { app } = makeApp({ failAsync: true, jwtRole: 'owner' });
    const res = await request(app, 'GET', '/api/team/invitations');
    expect(res.status).toBe(403);
  }, 30000);

  it('api-keys adminOnly: admin passes, role read async only', async () => {
    const { app, calls } = makeApp({ role: 'admin' });
    const res = await request(app, 'GET', '/api/api-keys');
    expect(res.status).toBe(200);
    expect(res.body.keys).toEqual([]);
    expect(calls).toEqual([`async:${TENANT}:${USER_ID}`]);
  }, 30000);

  it('api-keys: viewer with owner JWT claim is 403', async () => {
    const { app } = makeApp({ role: 'viewer', jwtRole: 'owner' });
    const res = await request(app, 'GET', '/api/api-keys');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Admin access required');
  }, 30000);

  it('api-keys: pool error fails closed to viewer (403)', async () => {
    const { app } = makeApp({ failAsync: true, jwtRole: 'owner' });
    const res = await request(app, 'GET', '/api/api-keys');
    expect(res.status).toBe(403);
  }, 30000);

  it('no pool: exact sync fallback still gates both routers', async () => {
    const { app, calls } = makeApp({ role: 'owner', asyncDb: null, syncRole: true });
    expect((await request(app, 'GET', '/api/team/invitations')).status).toBe(200);
    expect((await request(app, 'GET', '/api/api-keys')).status).toBe(200);
    expect(calls).toEqual([`sync:${TENANT}:${USER_ID}`, `sync:${TENANT}:${USER_ID}`]);
  }, 30000);

  it('pool without twin: exact sync fallback', async () => {
    const { app, calls } = makeApp({ role: 'owner', withTwin: false, syncRole: true });
    expect((await request(app, 'GET', '/api/api-keys')).status).toBe(200);
    expect(calls).toEqual([`sync:${TENANT}:${USER_ID}`]);
  }, 30000);
});
