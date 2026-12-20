import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  EnhancedApiKeyRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware, publicChatAuth } from '../middleware/auth';
import { createApiKeyRoutes } from '../routes/api-keys';
import { createTenantRoutes } from '../routes/tenants';

/**
 * 2026-12-21 API-key permission + role P1 hunt.
 * Finding: Settings offered Read/Write/Admin key permissions but
 * publicChatAuth never read them — a read-only key could send chat
 * messages, create handoff leads and write visitor-behavior events.
 * Role finding: admins could open Settings but PUT /tenants/:id was
 * ownerId-only, so every admin save 403'd.
 */

const JWT_SECRET = 'apikey-role-0153-test-secret-0123456789';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let apiKeyRepo: ApiKeyRepository;
let enhancedRepo: EnhancedApiKeyRepository;
let tenantId: string;
let otherTenantId: string;
let ownerId: string;
let adminId: string;
let viewerId: string;
let supportId: string;
let server: http.Server;
let port: number;

function request(
  method: string, path: string, body?: any, headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method, agent: false,
        headers: {
          'Content-Type': 'application/json', Connection: 'close',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(raw || '{}') }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const tokenFor = (sub: string, email: string, tid = tenantId) =>
  generateToken({ sub, email, name: email, tenantId: tid, role: 'owner' }, JWT_SECRET);

function addMember(tid: string, userId: string, email: string, role: string) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`tm-${tid}-${userId}`, tid, userId, email, email, role, ownerId, now, now, now);
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);
  enhancedRepo = new EnhancedApiKeyRepository(db);
  const owner = userRepo.create({ email: 'owner0153@test.com', password: 'password123', name: 'Owner' });
  ownerId = owner.id;
  tenantId = tenantRepo.create({ name: 'Key Co', ownerId }).id;
  const otherOwner = userRepo.create({ email: 'other0153@test.com', password: 'password123', name: 'Other' });
  otherTenantId = tenantRepo.create({ name: 'Other Co', ownerId: otherOwner.id }).id;

  adminId = userRepo.create({ email: 'admin0153@test.com', password: 'password123', name: 'Admin' }).id;
  viewerId = userRepo.create({ email: 'viewer0153@test.com', password: 'password123', name: 'Viewer' }).id;
  supportId = userRepo.create({ email: 'support0153@test.com', password: 'password123', name: 'Support' }).id;
  addMember(tenantId, adminId, 'admin0153@test.com', 'admin');
  addMember(tenantId, viewerId, 'viewer0153@test.com', 'viewer');
  addMember(tenantId, supportId, 'support0153@test.com', 'support_agent');

  const app = express();
  app.use(express.json());
  app.use('/api/api-keys', authMiddleware(JWT_SECRET, userRepo), createApiKeyRoutes(enhancedRepo, tenantRepo));
  app.use('/api/tenants', authMiddleware(JWT_SECRET, userRepo), createTenantRoutes(tenantRepo, userRepo, JWT_SECRET));
  const ping = publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo);
  app.get('/api/chat-ping', ping, (req: any, res) => res.json({ ok: true, tenantId: req.tenantId }));
  app.post('/api/chat-ping', ping, (req: any, res) => res.json({ ok: true, tenantId: req.tenantId }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

describe('API-key permissions enforced on publicChatAuth', { timeout: 60_000 }, () => {
  it('read-only key can GET but cannot POST (chat/handoff/behavior are writes)', async () => {
    const { key } = enhancedRepo.create(tenantId, 'read-only', 'service', ownerId, undefined, ['read'] as any);
    const get = await request('GET', '/api/chat-ping', undefined, { 'x-api-key': key });
    expect(get.status).toBe(200);
    const post = await request('POST', '/api/chat-ping', { message: 'hi' }, { 'x-api-key': key });
    expect(post.status).toBe(403);
  });

  it('write and admin keys can POST; write implies read', async () => {
    const write = enhancedRepo.create(tenantId, 'writer', 'operator', ownerId, undefined, ['write'] as any);
    expect((await request('POST', '/api/chat-ping', {}, { 'x-api-key': write.key })).status).toBe(200);
    expect((await request('GET', '/api/chat-ping', undefined, { 'x-api-key': write.key })).status).toBe(200);
    const admin = enhancedRepo.create(tenantId, 'adm', 'admin', ownerId, undefined, ['admin'] as any);
    expect((await request('POST', '/api/chat-ping', {}, { 'x-api-key': admin.key })).status).toBe(200);
  });

  it('legacy key with no stored permissions keeps role-implied access (no break)', async () => {
    const legacy = enhancedRepo.create(tenantId, 'legacy', 'end-user', ownerId);
    expect((await request('POST', '/api/chat-ping', {}, { 'x-api-key': legacy.key })).status).toBe(200);
  });

  it('key for another tenant never resolves to this tenant', async () => {
    const foreign = enhancedRepo.create(otherTenantId, 'foreign', 'admin', ownerId, undefined, ['admin'] as any);
    const res = await request('POST', '/api/chat-ping', {}, { 'x-api-key': foreign.key });
    expect(res.status).toBe(200);
    expect(res.body.tenantId).toBe(otherTenantId);
  });
});

describe('API-key creation validates + stores explicit permissions', { timeout: 60_000 }, () => {
  const ownerAuth = () => ({ Authorization: `Bearer ${tokenFor(ownerId, 'owner0153@test.com')}` });

  it('rejects empty and unknown permissions instead of storing junk', async () => {
    expect((await request('POST', '/api/api-keys', { label: 'empty', role: 'service', permissions: [] }, ownerAuth())).status).toBe(400);
    expect((await request('POST', '/api/api-keys', { label: 'junk', role: 'service', permissions: ['root'] }, ownerAuth())).status).toBe(400);
    expect((await request('POST', '/api/api-keys', { label: 'junk2', role: 'service', permissions: 'admin' }, ownerAuth())).status).toBe(400);
  });

  it('omitted permissions derive from role and are stored explicitly', async () => {
    const res = await request('POST', '/api/api-keys', { label: 'derived', role: 'operator' }, ownerAuth());
    expect(res.status).toBe(201);
    expect(res.body.apiKey.permissions).toEqual(['read', 'write']);
    // The derived key actually works for writes.
    expect((await request('POST', '/api/chat-ping', {}, { 'x-api-key': res.body.key })).status).toBe(200);
  });

  it('read-only key minted via route cannot POST', async () => {
    const res = await request('POST', '/api/api-keys', { label: 'ro-route', role: 'service', permissions: ['read'] }, ownerAuth());
    expect(res.status).toBe(201);
    expect((await request('POST', '/api/chat-ping', {}, { 'x-api-key': res.body.key })).status).toBe(403);
  });
});

describe('lower roles cannot reach owner/admin actions', { timeout: 60_000 }, () => {
  it('viewer and support_agent cannot mint API keys; admin can', async () => {
    const viewer = await request('POST', '/api/api-keys', { label: 'v', role: 'admin', permissions: ['admin'] },
      { Authorization: `Bearer ${tokenFor(viewerId, 'viewer0153@test.com')}` });
    expect(viewer.status).toBe(403);
    const support = await request('POST', '/api/api-keys', { label: 's', role: 'admin', permissions: ['admin'] },
      { Authorization: `Bearer ${tokenFor(supportId, 'support0153@test.com')}` });
    expect(support.status).toBe(403);
    const admin = await request('POST', '/api/api-keys', { label: 'a', role: 'service', permissions: ['read'] },
      { Authorization: `Bearer ${tokenFor(adminId, 'admin0153@test.com')}` });
    expect(admin.status).toBe(201);
  });

  it('admin can save workspace settings (was always 403); viewer/support cannot', async () => {
    const admin = await request('PUT', `/api/tenants/${tenantId}`, { name: 'Key Co Renamed' },
      { Authorization: `Bearer ${tokenFor(adminId, 'admin0153@test.com')}` });
    expect(admin.status).toBe(200);
    const viewer = await request('PUT', `/api/tenants/${tenantId}`, { name: 'Viewer Rename' },
      { Authorization: `Bearer ${tokenFor(viewerId, 'viewer0153@test.com')}` });
    expect(viewer.status).toBe(403);
    const support = await request('PUT', `/api/tenants/${tenantId}`, { name: 'Support Rename' },
      { Authorization: `Bearer ${tokenFor(supportId, 'support0153@test.com')}` });
    expect(support.status).toBe(403);
  });

  it('admin of one tenant cannot save another tenant settings (isolation)', async () => {
    const res = await request('PUT', `/api/tenants/${otherTenantId}`, { name: 'Hijack' },
      { Authorization: `Bearer ${tokenFor(adminId, 'admin0153@test.com')}` });
    expect(res.status).toBe(403);
    expect(tenantRepo.findById(otherTenantId)?.name).toBe('Other Co');
  });

  it('admin still cannot delete the workspace (owner-only)', async () => {
    const res = await request('DELETE', `/api/tenants/${tenantId}`, { confirm: 'DELETE' },
      { Authorization: `Bearer ${tokenFor(adminId, 'admin0153@test.com')}` });
    expect(res.status).toBe(403);
    expect(tenantRepo.findById(tenantId)).not.toBeNull();
  });
});
