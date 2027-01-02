import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant, enforceTenantAccess } from '../middleware/tenant';
import { createTenantRoutes } from '../routes/tenants';
import { createAuthRoutes } from '../routes/auth';

// dashboard1153: live signed-in Settings > "Your business" shows
// "Couldn't load your business details" + generic loading-error text
// + Retry (kind transient/other — not access, not no-workspace),
// while the dashboard shell loads. This mounts the EXACT production
// chain from index.ts (auth -> tenantGuard -> enforceTenantAccess ->
// tenant routes), which older tenant-route tests omitted, and probes
// every tenant-id / claim shape the frontend can produce.
const TEST_DB = join(__dirname, '__test_dashboard1153__.db');
const JWT_SECRET = 'dashboard1153-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let server: http.Server;
let base: string;

let owner: any;
let tenantA: any; // UUID id (email signup / agency create)
let tenantB: any; // second owned workspace
let googleTenant: any; // tenant-<32hex> deterministic Google id
let slugTenant: any; // slug-shaped seeded/demo-style id (settings-async jan1)
let adminUser: any;
let viewerUser: any;

function tokenFor(user: any, tenantId: string | undefined, role = 'owner'): string {
  return generateToken(
    { sub: user.id, email: user.email, name: user.name, tenantId, role, tv: user.tokenVersion ?? 0 },
    JWT_SECRET,
  );
}

function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json: any = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { /* non-JSON */ }
        resolve({ status: res.statusCode || 0, json, text: raw });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);

  owner = userRepo.create({ email: 'owner1153@test.com', password: 'password123', name: 'Owner' });
  tenantA = tenantRepo.create({ name: 'Alpha Co', ownerId: owner.id });
  tenantB = tenantRepo.create({ name: 'Beta Co', ownerId: owner.id });
  googleTenant = tenantRepo.createIdempotent({
    id: `tenant-${owner.id.replace(/-/g, '')}`,
    name: "Owner's Organization",
    ownerId: owner.id,
  }).tenant;
  // Slug-shaped id, same shape as seeded/demo workspaces in this
  // system (e.g. burflow-1e3aad): the strict TENANT_ID_RE used to
  // 400 every Settings load/save for such a workspace.
  slugTenant = tenantRepo.createIdempotent({
    id: 'slugco-1e3aad',
    name: 'Slug Co',
    ownerId: owner.id,
  }).tenant;

  adminUser = userRepo.create({ email: 'admin1153@test.com', password: 'password123', name: 'Admin' });
  viewerUser = userRepo.create({ email: 'viewer1153@test.com', password: 'password123', name: 'Viewer' });
  const now = new Date().toISOString();
  db.prepare('INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('tm-admin-1153', tenantA.id, adminUser.id, adminUser.email, 'Admin', 'admin', owner.id, now, now);
  db.prepare('INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('tm-viewer-1153', tenantA.id, viewerUser.id, viewerUser.email, 'Viewer', 'viewer', owner.id, now, now);

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET, userRepo);
  const tenantGuard = requireTenant(tenantRepo, {});
  // Exact production mount (index.ts): auth, tenantGuard,
  // enforceTenantAccess(), createTenantRoutes(...).
  app.use('/api/tenants', auth, tenantGuard, enforceTenantAccess(),
    createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, {}));
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('dashboard1153 settings tenant load — production chain', () => {
  it('owner, claim = own UUID tenant, GET own tenant', async () => {
    const res = await call('GET', `/api/tenants/${tenantA.id}`, tokenFor(owner, tenantA.id));
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe(tenantA.id);
    expect(res.json.tenant.settings).toBeTypeOf('object');
  });

  it('owner, claim = Google deterministic tenant id, GET it', async () => {
    const res = await call('GET', `/api/tenants/${googleTenant.id}`, tokenFor(owner, googleTenant.id));
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe(googleTenant.id);
  });

  it('owner of two workspaces, claim=A, frontend asks B', async () => {
    // Handler role gate (owner of B) decides; the mount-level
    // enforceTenantAccess() watches req.params.tenantId, which this
    // router never sets (its param is :id), so it is a no-op here.
    const res = await call('GET', `/api/tenants/${tenantB.id}`, tokenFor(owner, tenantA.id));
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe(tenantB.id);
  });

  it('claim points at a deleted workspace, frontend asks owned B', async () => {
    const dead = '550e8400-e29b-41d4-a716-446655440000';
    // The live failure shape: tenantGuard 404s on the dead claim
    // before the handler runs, frontend kind='other' -> generic
    // loading-error + Retry that can never succeed.
    const res = await call('GET', `/api/tenants/${tenantB.id}`, tokenFor(owner, dead));
    expect(res.status).toBe(404);
  });

  it('admin member, claim = tenant, GET tenant', async () => {
    const res = await call('GET', `/api/tenants/${tenantA.id}`, tokenFor(adminUser, tenantA.id, 'admin'));
    expect(res.status).toBe(200);
  });

  it('viewer member, claim = tenant, GET tenant', async () => {
    const res = await call('GET', `/api/tenants/${tenantA.id}`, tokenFor(viewerUser, tenantA.id, 'viewer'));
    expect(res.status).toBe(403);
  });

  it('no tenant claim at all, GET owned tenant', async () => {
    const res = await call('GET', `/api/tenants/${tenantA.id}`, tokenFor(owner, undefined));
    expect(res.status).toBe(400);
  });

  it('GET /api/tenants list (frontend workspace switcher shape)', async () => {
    const res = await call('GET', '/api/tenants', tokenFor(owner, tenantA.id));
    expect(res.status).toBe(200);
    expect(res.json.tenants.map((t: any) => t.id)).toContain(tenantA.id);
  });

  // dashboard1153 fix: a session whose claim is dead/absent could
  // never recover — switch-workspace sits behind tenantGuard and
  // the frontend stores no refresh token, so Settings retried a
  // 404/400 forever. POST /api/auth/rescope re-mints the access
  // token for a workspace the caller verifiably belongs to.
  it('rescope from a dead claim mints a token that loads settings', async () => {
    const dead = '550e8400-e29b-41d4-a716-446655440000';
    const res = await call('POST', '/api/auth/rescope', tokenFor(owner, dead), { tenantId: tenantB.id });
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe(tenantB.id);
    expect(res.json.role).toBe('owner');
    const loaded = await call('GET', `/api/tenants/${tenantB.id}`, res.json.token);
    expect(loaded.status).toBe(200);
    expect(loaded.json.tenant.id).toBe(tenantB.id);
  });

  it('rescope from no claim mints a token that loads settings', async () => {
    const res = await call('POST', '/api/auth/rescope', tokenFor(owner, undefined), { tenantId: tenantA.id });
    expect(res.status).toBe(200);
    const loaded = await call('GET', `/api/tenants/${tenantA.id}`, res.json.token);
    expect(loaded.status).toBe(200);
  });

  it('rescope refuses a workspace the caller does not belong to', async () => {
    const stranger = userRepo.create({ email: 'stranger1153@test.com', password: 'password123', name: 'Stranger' });
    const own = tenantRepo.create({ name: 'Stranger Co', ownerId: stranger.id });
    const res = await call('POST', '/api/auth/rescope', tokenFor(owner, tenantA.id), { tenantId: own.id });
    expect(res.status).toBe(403);
    expect(res.json.token).toBeUndefined();
  });

  it('rescope mints the exact DB role for a member, never owner', async () => {
    const res = await call('POST', '/api/auth/rescope', tokenFor(viewerUser, undefined, 'viewer'), { tenantId: tenantA.id });
    expect(res.status).toBe(200);
    expect(res.json.role).toBe('viewer');
    // Viewer still cannot read settings — access text, not a load error.
    const loaded = await call('GET', `/api/tenants/${tenantA.id}`, res.json.token);
    expect(loaded.status).toBe(403);
  });

  it('malformed stored settings JSON does not 500 the settings load', async () => {
    const legacy = tenantRepo.create({ name: 'Legacy Co', ownerId: owner.id });
    db.prepare('UPDATE tenants SET settings = ? WHERE id = ?').run('{{not-json', legacy.id);
    const res = await call('GET', `/api/tenants/${legacy.id}`, tokenFor(owner, legacy.id));
    expect(res.status).toBe(200);
    expect(res.json.tenant.settings).toEqual({});
  });

  // settings-async jan1 (audit class 5): slug-shaped owned workspace
  // must load/save in Settings; authorization is guard membership +
  // handler DB-role gate, not id shape.
  it('owner, claim = slug-shaped tenant id, GET it loads 200', async () => {
    const res = await call('GET', `/api/tenants/${slugTenant.id}`, tokenFor(owner, slugTenant.id));
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe('slugco-1e3aad');
    expect(res.json.tenant.name).toBe('Slug Co');
  });

  it('owner PUT save on slug-shaped tenant id succeeds', async () => {
    const res = await call('PUT', `/api/tenants/${slugTenant.id}`, tokenFor(owner, slugTenant.id),
      { name: 'Slug Co Renamed' });
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe('slugco-1e3aad');
    expect(res.json.tenant.name).toBe('Slug Co Renamed');
    const loaded = await call('GET', `/api/tenants/${slugTenant.id}`, tokenFor(owner, slugTenant.id));
    expect(loaded.status).toBe(200);
    expect(loaded.json.tenant.name).toBe('Slug Co Renamed');
  });

  it('non-owner still 403 on slug-shaped tenant id', async () => {
    const outsider = userRepo.create({ email: 'outsider1153@test.com', password: 'password123', name: 'Outsider' });
    const own = tenantRepo.create({ name: 'Outsider Co', ownerId: outsider.id });
    const res = await call('GET', `/api/tenants/${slugTenant.id}`, tokenFor(outsider, own.id));
    expect(res.status).toBe(403);
    expect(res.json.tenant).toBeUndefined();
    const put = await call('PUT', `/api/tenants/${slugTenant.id}`, tokenFor(outsider, own.id),
      { name: 'Hijacked' });
    expect(put.status).toBe(403);
  });

  it('garbage tenant id still 400s before any load', async () => {
    const res = await call('GET', '/api/tenants/bad%20id', tokenFor(owner, tenantA.id));
    expect(res.status).toBe(400);
    const long = await call('GET', `/api/tenants/${'a'.repeat(129)}`, tokenFor(owner, tenantA.id));
    expect(long.status).toBe(400);
  });

  it('rescope with slug-shaped tenant id mints a token that loads settings', async () => {
    const res = await call('POST', '/api/auth/rescope', tokenFor(owner, undefined), { tenantId: slugTenant.id });
    expect(res.status).toBe(200);
    expect(res.json.tenant.id).toBe('slugco-1e3aad');
    expect(res.json.role).toBe('owner');
    const loaded = await call('GET', `/api/tenants/${slugTenant.id}`, res.json.token);
    expect(loaded.status).toBe(200);
    expect(loaded.json.tenant.id).toBe('slugco-1e3aad');
  });

  // settings-async jan1 (audit class 4): with asyncDb wired, the
  // Settings read path (GET /:id, GET /, /auth/me, /auth/rescope)
  // must ride the async pool — zero sync tenantRepo reads — and
  // return payloads identical to the sync path. The stub delegates
  // to the same SQLite db, so only the transport differs.
  it('asyncDb-stubbed handlers return same payloads with zero sync tenant reads', async () => {
    let asyncCalls = 0;
    const asyncDb: any = {
      dialect: 'sqlite',
      query: async (sql: string, params: unknown[] = []) => {
        asyncCalls++;
        return db.prepare(sql).all(...params);
      },
      get: async (sql: string, params: unknown[] = []) => {
        asyncCalls++;
        return db.prepare(sql).get(...params);
      },
      run: async (sql: string, params: unknown[] = []) => {
        asyncCalls++;
        const r = db.prepare(sql).run(...params);
        return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
      },
      exec: async (sql: string) => { asyncCalls++; db.exec(sql); },
    };

    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRoutes(
      userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET,
      undefined, undefined, undefined, undefined, undefined, asyncDb,
    ));
    const auth = authMiddleware(JWT_SECRET, userRepo);
    const tenantGuard = requireTenant(tenantRepo, { asyncDb });
    app.use('/api/tenants', auth, tenantGuard, enforceTenantAccess(),
      createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { asyncDb }));
    const asyncServer = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const asyncBase = `http://127.0.0.1:${(asyncServer.address() as any).port}`;
    const callAsync = (method: string, path: string, token?: string, body?: unknown) => {
      const saved = base;
      base = asyncBase;
      return call(method, path, token, body).finally(() => { base = saved; });
    };

    // Count sync tenant reads during the async-path calls only.
    const syncCounts = { findById: 0, findByOwner: 0, findByMember: 0 };
    const originals = {
      findById: tenantRepo.findById.bind(tenantRepo),
      findByOwner: tenantRepo.findByOwner.bind(tenantRepo),
      findByMember: tenantRepo.findByMember.bind(tenantRepo),
    };
    (tenantRepo as any).findById = (...a: any[]) => { syncCounts.findById++; return (originals.findById as any)(...a); };
    (tenantRepo as any).findByOwner = (...a: any[]) => { syncCounts.findByOwner++; return (originals.findByOwner as any)(...a); };
    (tenantRepo as any).findByMember = (...a: any[]) => { syncCounts.findByMember++; return (originals.findByMember as any)(...a); };

    try {
      const ownerToken = tokenFor(owner, slugTenant.id);
      const getAsync = await callAsync('GET', `/api/tenants/${slugTenant.id}`, ownerToken);
      const listAsync = await callAsync('GET', '/api/tenants', ownerToken);
      const meAsync = await callAsync('GET', '/api/auth/me', ownerToken);
      // Member path: admin belongs to tenantA only via team_members,
      // so /me must surface it through findByMemberAsync.
      const meAdminAsync = await callAsync('GET', '/api/auth/me', tokenFor(adminUser, tenantA.id, 'admin'));
      const rescopeAsync = await callAsync('POST', '/api/auth/rescope', tokenFor(owner, undefined), { tenantId: slugTenant.id });
      expect(syncCounts).toEqual({ findById: 0, findByOwner: 0, findByMember: 0 });
      expect(asyncCalls).toBeGreaterThan(0);

      expect(getAsync.status).toBe(200);
      expect(listAsync.status).toBe(200);
      expect(meAsync.status).toBe(200);
      expect(meAdminAsync.status).toBe(200);
      expect(meAdminAsync.json.tenants.map((t: any) => t.id)).toContain(tenantA.id);
      expect(rescopeAsync.status).toBe(200);
      expect(rescopeAsync.json.tenant.id).toBe('slugco-1e3aad');
      expect(rescopeAsync.json.role).toBe('owner');

      // Same payloads as the sync path (token string itself differs
      // by mint time, so compare the tenant/role payload).
      const getSync = await call('GET', `/api/tenants/${slugTenant.id}`, ownerToken);
      expect(getAsync.json).toEqual(getSync.json);
      const listSync = await call('GET', '/api/tenants', ownerToken);
      expect(listAsync.json).toEqual(listSync.json);
      const meSync = await call('GET', '/api/auth/me', ownerToken);
      expect(meAsync.json).toEqual(meSync.json);
      const rescopeSync = await call('POST', '/api/auth/rescope', tokenFor(owner, undefined), { tenantId: slugTenant.id });
      expect(rescopeAsync.json.tenant).toEqual(rescopeSync.json.tenant);
      expect(rescopeAsync.json.role).toBe(rescopeSync.json.role);
    } finally {
      (tenantRepo as any).findById = originals.findById;
      (tenantRepo as any).findByOwner = originals.findByOwner;
      (tenantRepo as any).findByMember = originals.findByMember;
      await new Promise<void>((resolve) => asyncServer.close(() => resolve()));
    }
  });

  // groupE jan2: DELETE /:id + GET /:id/members kept the strict
  // id shape after Settings GET/PUT moved to bounded — a slug
  // workspace could load Settings but never delete itself from
  // Danger zone (400 validation before the owner/reauth gates).
  it('slug workspace: members loads, delete reaches owner+reauth gates', async () => {
    const ownerToken = tokenFor(owner, slugTenant.id);
    const members = await call('GET', `/api/tenants/${slugTenant.id}/members`, ownerToken);
    expect(members.status).toBe(200);
    expect(members.json.members[0].email).toBe('owner1153@test.com');

    // No confirmation body: must fail at reauth, not id validation.
    const del = await call('DELETE', `/api/tenants/${slugTenant.id}`, ownerToken, {});
    expect(del.status).toBe(400);
    expect(JSON.stringify(del.json)).not.toContain('valid tenant id');

    // Non-owner still denied; garbage id still 400s pre-DB.
    const stranger = await call('DELETE', `/api/tenants/${slugTenant.id}`, tokenFor(viewerUser, tenantA.id, 'viewer'), {});
    expect([403, 404]).toContain(stranger.status);
    const garbage = await call('GET', '/api/tenants/..%2Fetc/members', ownerToken);
    expect([400, 404]).toContain(garbage.status);
    // Workspace untouched by the failed deletes.
    const still = await call('GET', `/api/tenants/${slugTenant.id}`, ownerToken);
    expect(still.status).toBe(200);
  });
});
