/**
 * Security79 (hunt 0553, 2026-12-27). Workspace minting had no count
 * bound at all: POST /api/tenants (any authenticated user) and
 * POST /api/agency/workspaces (agency admin, child owned by the
 * agency owner) both called TenantRepository.create() unchecked, and
 * the only limiter in front was the global 100/min per-IP bucket.
 * One free account rotating IPs could mint unbounded workspaces, and
 * every workspace carries a fresh set of per-tenant allowances
 * (free-plan conversation/document quotas, 20 API keys, 20 webhooks,
 * team seats, invite/lead-alert budgets) — the root multiplier under
 * every per-tenant ceiling security58-78 added. Signup is globally
 * capped (security71/72); workspace creation was the uncapped mint
 * behind it.
 * Fix: at most 20 owned workspaces per owner (agency children count
 * toward the agency owner who owns them), enforced synchronously in
 * TenantRepository.create() so no caller (tenants/agency/auth/
 * pipeline/owner-admin) can bypass, surfaced by the routes as a 400
 * RESOURCE_LIMIT. 20 is far above real use (one business, a few
 * brands, a starting agency roster; same ceiling as security58's
 * webhook/API-key caps). Deleting a workspace frees a slot, other
 * owners are unaffected, invalid requests consume nothing, and the
 * deterministic createIdempotent first-workspace provisioning (one
 * fixed id per user, cannot multiply) stays exempt so Google
 * sign-in can never be locked out by the cap.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, TeamMemberRepository,
} from '@conversation-engine/saas-core';
import { createTenantRoutes } from '../routes/tenants';
import { createAgencyRoutes } from '../routes/agency';

const CAP = 20;

let db: any;
let app: express.Express;
let tenantRepo: TenantRepository;
let userRepo: UserRepository;

async function request(
  method: string, path: string, opts: { user?: string; tenant?: string; body?: any } = {},
) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path, method,
          headers: {
            'Content-Type': 'application/json',
            ...(opts.user ? { 'x-test-user': opts.user } : {}),
            ...(opts.tenant ? { 'x-test-tenant': opts.tenant } : {}),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      r.on('error', (err) => { server.close(); reject(err); });
      if (opts.body !== undefined) r.write(JSON.stringify(opts.body));
      r.end();
    });
  });
}

function makeUser(email: string) {
  return userRepo.create({ email, password: 'password123', name: email.split('@')[0] });
}

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const a = express();
  a.use(express.json({ limit: '2mb' }));
  a.use((req: any, _res: any, next: any) => {
    const sub = req.headers['x-test-user'];
    req.tenantId = req.headers['x-test-tenant'] || undefined;
    req.user = sub
      ? { sub, role: 'owner', name: 'Test User', email: 'test@example.com', tenantId: req.tenantId }
      : undefined;
    next();
  });
  a.use('/api/tenants', createTenantRoutes(tenantRepo, userRepo, 'test-secret'));
  a.use('/api/agency', createAgencyRoutes({
    tenantRepo, jwtSecret: 'test-secret',
    teamRepo: new TeamMemberRepository(db), userRepo,
  }));
  app = a;
}, 120_000);

describe('security79 workspace count cap', () => {
  it('POST /api/tenants stops at exactly 20 owned workspaces', async () => {
    const owner = makeUser('flood@sec79.example');
    for (let i = 0; i < CAP; i++) {
      const r = await request('POST', '/api/tenants', {
        user: owner.id, body: { name: `Flood Co ${i}` },
      });
      expect(r.status).toBe(201);
    }
    for (let i = 0; i < 5; i++) {
      const r = await request('POST', '/api/tenants', {
        user: owner.id, body: { name: `Flood Extra ${i}` },
      });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('RESOURCE_LIMIT');
    }
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(CAP);
  });

  it('agency client workspaces count toward the agency owner cap', async () => {
    const owner = makeUser('agency@sec79.example');
    const parent = tenantRepo.create({ name: 'Agency Parent', ownerId: owner.id });
    // Parent + 19 children = cap.
    for (let i = 0; i < CAP - 1; i++) {
      const r = await request('POST', '/api/agency/workspaces', {
        user: owner.id, tenant: parent.id, body: { name: `Client ${i}` },
      });
      expect(r.status).toBe(201);
    }
    const over = await request('POST', '/api/agency/workspaces', {
      user: owner.id, tenant: parent.id, body: { name: 'Client Over' },
    });
    expect(over.status).toBe(400);
    expect(over.body.code).toBe('RESOURCE_LIMIT');
    // The plain tenants route is the same budget, not a second mint.
    const over2 = await request('POST', '/api/tenants', {
      user: owner.id, body: { name: 'Side Workspace' },
    });
    expect(over2.status).toBe(400);
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(CAP);
  });

  it('repository create() is the choke point; other owners unaffected; delete frees a slot', () => {
    const owner = makeUser('repo@sec79.example');
    const made: string[] = [];
    for (let i = 0; i < CAP; i++) {
      made.push(tenantRepo.create({ name: `Repo Co ${i}`, ownerId: owner.id }).id);
    }
    expect(() => tenantRepo.create({ name: 'Repo Over', ownerId: owner.id }))
      .toThrow(/at most 20/);
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(CAP);

    const other = makeUser('other@sec79.example');
    expect(tenantRepo.create({ name: 'Other Co', ownerId: other.id }).id).toBeTruthy();

    expect(tenantRepo.delete(made[0])).toBe(true);
    expect(tenantRepo.create({ name: 'Repo Refill', ownerId: owner.id }).id).toBeTruthy();
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(CAP);
  });

  it('junk consumes nothing: invalid and unauthenticated creates leave every slot', async () => {
    const owner = makeUser('junk@sec79.example');
    const bad = await request('POST', '/api/tenants', { user: owner.id, body: { name: '' } });
    expect(bad.status).toBe(400);
    const anon = await request('POST', '/api/tenants', { body: { name: 'Anon Co' } });
    expect(anon.status).toBe(401);
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(0);
    const ok = await request('POST', '/api/tenants', {
      user: owner.id, body: { name: 'First Real Co' },
    });
    expect(ok.status).toBe(201);
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(1);
  });

  it('createIdempotent first-workspace provisioning stays exempt at the cap', () => {
    const owner = makeUser('google@sec79.example');
    for (let i = 0; i < CAP; i++) {
      tenantRepo.create({ name: `Google Co ${i}`, ownerId: owner.id });
    }
    const id = `tenant-${owner.id.replace(/-/g, '')}`;
    const first = tenantRepo.createIdempotent({
      id, name: 'Google Org', ownerId: owner.id,
    });
    expect(first.created).toBe(true);
    const again = tenantRepo.createIdempotent({
      id, name: 'Google Org', ownerId: owner.id,
    });
    expect(again.created).toBe(false);
    expect(again.tenant.id).toBe(id);
    // Exactly one deterministic workspace can ever come from this path.
    expect(tenantRepo.findByOwner(owner.id)).toHaveLength(CAP + 1);
  });
});
