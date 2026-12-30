/**
 * security143 (hunt 0153, 2026-12-30): deleting a workspace must
 * revoke its synced pipeline API-key copies.
 *
 * API keys are synced to the pipeline-orchestrator tenant registry
 * (sync-key seeds the tenant 'active' + the key copy, which then
 * authenticates independently — validateApiKey only needs the
 * registry row active). Key delete/rotate and the pre-hijack purge
 * revoke the pipeline copy, but none of the three tenant-deletion
 * paths did: workspace delete, account delete and platform-owner
 * tenant delete cascaded the SaaS-side tenant_api_keys rows away
 * (destroying the prefixes needed to revoke) while the pipeline
 * copies kept authenticating for a tenant that no longer exists.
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

const JWT_SECRET = 'security143-test-secret';
const OWNER_EMAIL = 'platform-owner@security143.test';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let apiKeyRepo: ApiKeyRepository;
let appServer: Server;
let captureServer: Server;
let base: string;
let ownerToken: string;
const revokeCalls: Array<{ tenantId: string; keyPrefix: string; keyId: string | null }> = [];
let savedPipelineUrl: string | undefined;
let savedOwnerEmail: string | undefined;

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

function seedTenantWithKeys(key: string) {
  const owner = userRepo.create({
    email: `${key}@security143.test`, password: 'password123', name: `${key} Owner`,
  });
  const tenant = tenantRepo.create({ name: `${key} Co`, ownerId: owner.id });
  const live1 = apiKeyRepo.create(tenant.id, 'live-1', 'admin' as any);
  const live2 = apiKeyRepo.create(tenant.id, 'live-2', 'end-user' as any);
  const dead = apiKeyRepo.create(tenant.id, 'already-revoked', 'admin' as any);
  apiKeyRepo.revoke(dead.record.id, tenant.id);
  return { owner, tenant, live: [live1.record, live2.record], dead: dead.record };
}

function expectRevokedFor(tenantId: string, live: Array<{ id: string; keyPrefix: string }>, deadId: string) {
  const mine = revokeCalls.filter((c) => c.tenantId === tenantId);
  expect(mine.map((c) => c.keyId).sort()).toEqual(live.map((k) => k.id).sort());
  for (const call of mine) {
    const key = live.find((k) => k.id === call.keyId)!;
    expect(call.keyPrefix).toBe(key.keyPrefix);
  }
  expect(mine.some((c) => c.keyId === deadId)).toBe(false);
}

beforeAll(async () => {
  savedPipelineUrl = process.env.PIPELINE_URL;
  savedOwnerEmail = process.env.OWNER_EMAIL;
  process.env.OWNER_EMAIL = OWNER_EMAIL;

  // Capture pipeline revoke-key calls.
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

describe('security143 tenant deletion revokes pipeline key copies', () => {
  it('workspace delete revokes every live key copy, not already-revoked ones', async () => {
    const { owner, tenant, live, dead } = seedTenantWithKeys('alpha');
    const res = await request('DELETE', `/api/tenants/${tenant.id}`,
      { password: 'password123' }, { 'x-test-user': owner.id });
    expect(res.status).toBe(200);
    expect(tenantRepo.findById(tenant.id)).toBeNull();
    expectRevokedFor(tenant.id, live, dead.id);
  });

  it('account delete revokes live key copies of every owned workspace', async () => {
    const { owner, tenant, live, dead } = seedTenantWithKeys('bravo');
    const second = tenantRepo.create({ name: 'bravo Two', ownerId: owner.id });
    const secondKey = apiKeyRepo.create(second.id, 'live-second', 'admin' as any).record;
    const res = await request('DELETE', '/api/account',
      { password: 'password123' }, { 'x-test-user': owner.id });
    expect(res.status).toBe(200);
    expectRevokedFor(tenant.id, live, dead.id);
    expectRevokedFor(second.id, [secondKey], dead.id);
  });

  it('platform-owner tenant delete revokes live key copies', async () => {
    const { tenant, live, dead } = seedTenantWithKeys('charlie');
    const res = await request('DELETE', `/api/owner/tenants/${tenant.id}`, undefined,
      { Authorization: `Bearer ${ownerToken}` });
    expect(res.status).toBe(200);
    expect(tenantRepo.findById(tenant.id)).toBeNull();
    expectRevokedFor(tenant.id, live, dead.id);
  });
});
