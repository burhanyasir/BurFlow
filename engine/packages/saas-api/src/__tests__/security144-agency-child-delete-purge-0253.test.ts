/**
 * security144 (hunt 0253, 2026-12-30): deleting an agency parent
 * cascade-deletes its client (child) workspaces in the DB
 * (tenants.parent_tenant_id ON DELETE CASCADE), but the deletion
 * routes only ran the external purges for the named tenant:
 * security143 pipeline API-key revocation, security96 knowledge
 * pipeline purge and security97 in-process cache clearing never ran
 * for the children. A deleted client workspace's synced pipeline key
 * copies therefore kept authenticating, its knowledge corpus stayed
 * in the pipeline tables and its caches kept serving — for a tenant
 * that no longer exists. Account deletion had the same hole whenever
 * the parent was processed before the child (the child's key rows
 * were already cascade-destroyed when its turn came).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createServer, type Server } from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  ConversationRepository, UsageRepository, KnowledgeBaseRepository,
  KbDocumentRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, SignupEventRepository,
} from '@conversation-engine/saas-core';
import { createTenantRoutes } from '../routes/tenants';
import { createAccountRoutes } from '../routes/account';
import { createOwnerAdminRoutes } from '../routes/owner-admin';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';

const JWT_SECRET = 'security144-test-secret';
const OWNER_EMAIL = 'platform-owner@security144.test';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let apiKeyRepo: ApiKeyRepository;
let appServer: Server;
let captureServer: Server;
let base: string;
let ownerToken: string;
const revokeCalls: Array<{ tenantId: string; keyPrefix: string; keyId: string | null }> = [];
const cacheCleared: string[] = [];
let savedPipelineUrl: string | undefined;
let savedOwnerEmail: string | undefined;

registerTenantDeletionCacheClearer((tenantId) => { cacheCleared.push(tenantId); });

async function request(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

/** Agency parent + client child (+ grandchild) + unrelated neighbour. */
function seedAgency(key: string) {
  const owner = userRepo.create({
    email: `${key}@security144.test`, password: 'password123', name: `${key} Owner`,
  });
  const parent = tenantRepo.create({ name: `${key} Agency`, ownerId: owner.id });
  const child = tenantRepo.create({
    name: `${key} Client`, ownerId: owner.id, parentTenantId: parent.id,
  });
  const grandchild = tenantRepo.create({
    name: `${key} Sub`, ownerId: owner.id, parentTenantId: child.id,
  });
  const neighbourOwner = userRepo.create({
    email: `${key}-neighbour@security144.test`, password: 'password123', name: 'Neighbour',
  });
  const neighbour = tenantRepo.create({ name: `${key} Neighbour`, ownerId: neighbourOwner.id });

  const keys: Record<string, { id: string; keyPrefix: string }> = {};
  for (const [label, tenant] of Object.entries({ parent, child, grandchild, neighbour })) {
    keys[label] = apiKeyRepo.create(tenant.id, `${label}-live`, 'admin' as any).record;
    db.prepare('INSERT INTO knowledge_snapshots (id, tenant_id) VALUES (?, ?)')
      .run(`${key}-${label}-snap`, tenant.id);
  }
  return { owner, parent, child, grandchild, neighbour, keys };
}

function expectPurged(key: string, label: string, tenantId: string, keyId: string) {
  expect(tenantRepo.findById(tenantId)).toBeNull();
  expect(revokeCalls.some((c) => c.tenantId === tenantId && c.keyId === keyId)).toBe(true);
  expect(cacheCleared).toContain(tenantId);
  const row = db.prepare('SELECT id FROM knowledge_snapshots WHERE id = ?')
    .get(`${key}-${label}-snap`);
  expect(row).toBeUndefined();
}

function expectNeighbourUntouched(key: string, neighbourId: string, keyId: string) {
  expect(tenantRepo.findById(neighbourId)).not.toBeNull();
  expect(revokeCalls.some((c) => c.tenantId === neighbourId)).toBe(false);
  expect(cacheCleared).not.toContain(neighbourId);
  const row = db.prepare('SELECT id FROM knowledge_snapshots WHERE id = ?')
    .get(`${key}-neighbour-snap`);
  expect(row).toBeTruthy();
  expect(apiKeyRepo.findByTenant(neighbourId).map((k: any) => k.id)).toContain(keyId);
}

beforeAll(async () => {
  savedPipelineUrl = process.env.PIPELINE_URL;
  savedOwnerEmail = process.env.OWNER_EMAIL;
  process.env.OWNER_EMAIL = OWNER_EMAIL;

  captureServer = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      if (req.url === '/api/internal/revoke-key') {
        try { revokeCalls.push(JSON.parse(data)); } catch { /* ignore */ }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    });
  });
  await new Promise<void>((resolve) => captureServer.listen(0, '127.0.0.1', resolve));
  process.env.PIPELINE_URL = `http://127.0.0.1:${(captureServer.address() as any).port}`;

  db = createDatabase(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS knowledge_snapshots (id TEXT PRIMARY KEY, tenant_id TEXT)');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);

  const platformOwner = userRepo.create({
    email: OWNER_EMAIL, password: 'password123', name: 'Platform Owner',
  });
  ownerToken = jwt.sign(
    { sub: platformOwner.id, email: OWNER_EMAIL, role: 'owner', panel: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );

  const app = express();
  app.use(express.json());
  const stubUser = (req: any, _res: any, next: any) => {
    req.user = { sub: req.headers['x-test-user'], role: 'owner' };
    next();
  };
  app.use('/api/tenants', stubUser, createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, {
    knowledgeDb: db, apiKeyRepo,
  }));
  app.use('/api/account', stubUser, createAccountRoutes(userRepo, tenantRepo, {
    knowledgeDb: db, apiKeyRepo,
  }));
  app.use('/api/owner', createOwnerAdminRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new UsageRepository(db),
    new KnowledgeBaseRepository(db), new KbDocumentRepository(db), apiKeyRepo,
    new AnalyticsRepository(db), new SubscriptionRepository(db),
    new MessageRepository(db), new LeadRepository(db), new HandoffRequestRepository(db),
    new TeamMemberRepository(db), JWT_SECRET, new SignupEventRepository(db), db, db,
  ));
  await new Promise<void>((resolve) => { appServer = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(appServer.address() as any).port}`;
});

afterAll(async () => {
  if (savedPipelineUrl === undefined) delete process.env.PIPELINE_URL;
  else process.env.PIPELINE_URL = savedPipelineUrl;
  if (savedOwnerEmail === undefined) delete process.env.OWNER_EMAIL;
  else process.env.OWNER_EMAIL = savedOwnerEmail;
  await new Promise<void>((resolve) => appServer.close(() => resolve()));
  await new Promise<void>((resolve) => captureServer.close(() => resolve()));
});

describe('security144 agency child workspaces purged with parent deletion', () => {
  it('workspace delete of the agency parent purges child + grandchild', async () => {
    const s = seedAgency('alpha');
    const res = await request('DELETE', `/api/tenants/${s.parent.id}`,
      { password: 'password123' }, { 'x-test-user': s.owner.id });
    expect(res.status).toBe(200);
    expectPurged('alpha', 'parent', s.parent.id, s.keys.parent.id);
    expectPurged('alpha', 'child', s.child.id, s.keys.child.id);
    expectPurged('alpha', 'grandchild', s.grandchild.id, s.keys.grandchild.id);
    expectNeighbourUntouched('alpha', s.neighbour.id, s.keys.neighbour.id);
  });

  it('account delete purges child workspaces even when parent goes first', async () => {
    const s = seedAgency('bravo');
    const res = await request('DELETE', '/api/account',
      { password: 'password123' }, { 'x-test-user': s.owner.id });
    expect(res.status).toBe(200);
    expectPurged('bravo', 'parent', s.parent.id, s.keys.parent.id);
    expectPurged('bravo', 'child', s.child.id, s.keys.child.id);
    expectPurged('bravo', 'grandchild', s.grandchild.id, s.keys.grandchild.id);
    expectNeighbourUntouched('bravo', s.neighbour.id, s.keys.neighbour.id);
  });

  it('platform-owner delete of the agency parent purges child + grandchild', async () => {
    const s = seedAgency('charlie');
    const res = await request('DELETE', `/api/owner/tenants/${s.parent.id}`, undefined,
      { Authorization: `Bearer ${ownerToken}` });
    expect(res.status).toBe(200);
    expectPurged('charlie', 'parent', s.parent.id, s.keys.parent.id);
    expectPurged('charlie', 'child', s.child.id, s.keys.child.id);
    expectPurged('charlie', 'grandchild', s.grandchild.id, s.keys.grandchild.id);
    expectNeighbourUntouched('charlie', s.neighbour.id, s.keys.neighbour.id);
  });
});
