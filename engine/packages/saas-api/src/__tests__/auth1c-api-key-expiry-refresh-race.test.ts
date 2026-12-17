import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  EnhancedApiKeyRepository, RefreshTokenRepository, generateToken, hashToken,
  isApiKeyExpired,
} from '@conversation-engine/saas-core';
import { SqliteTenantRegistry } from '@conversation-engine/tenant-registry';
import { authMiddleware, publicChatAuth } from '../middleware/auth';
import { createAuthRoutes } from '../routes/auth';
import { createApiKeyRoutes } from '../routes/api-keys';

/**
 * Phase 1C: (1) API-key expiry was accepted at creation, never stored and
 * never checked on any auth path; (2) refresh rotation was
 * SELECT -> revoke -> create, so concurrent exchanges of one token both
 * minted sessions. These tests pin the class-level fixes on every path:
 * SaaS repository lookup, publicChatAuth, the create route, the pipeline
 * tenant registry, and atomic single-use refresh rotation.
 */

const JWT_SECRET = 'auth1c-test-secret';
const past = () => new Date(Date.now() - 60_000).toISOString();
const future = () => new Date(Date.now() + 3_600_000).toISOString();

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let apiKeyRepo: ApiKeyRepository;
let enhancedRepo: EnhancedApiKeyRepository;
let refreshRepo: RefreshTokenRepository;
let tenantId: string;
let userId: string;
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

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  apiKeyRepo = new ApiKeyRepository(db);
  enhancedRepo = new EnhancedApiKeyRepository(db);
  refreshRepo = new RefreshTokenRepository(db);
  const user = userRepo.create({ email: 'auth1c@test.com', password: 'password123', name: 'Auth1C' });
  userId = user.id;
  tenantId = tenantRepo.create({ name: 'Auth1C Co', ownerId: user.id }).id;

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshRepo, JWT_SECRET));
  app.use('/api/api-keys', authMiddleware(JWT_SECRET, userRepo), createApiKeyRoutes(enhancedRepo, tenantRepo));
  app.get('/api/chat-ping', publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo), (req: any, res) => {
    res.json({ ok: true, tenantId: req.tenantId });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

describe('isApiKeyExpired (fail-closed)', () => {
  it('null/undefined = no expiry, future = valid', () => {
    expect(isApiKeyExpired(null)).toBe(false);
    expect(isApiKeyExpired(undefined)).toBe(false);
    expect(isApiKeyExpired(future())).toBe(false);
  });
  it('past and unparseable = dead', () => {
    expect(isApiKeyExpired(past())).toBe(true);
    expect(isApiKeyExpired('not-a-date')).toBe(true);
    expect(isApiKeyExpired('')).toBe(true);
  });
});

describe('API-key expiry storage', () => {
  it('Enhanced create stores + normalizes expiresAt (was silently dropped)', () => {
    const expiry = future();
    const { record } = enhancedRepo.create(tenantId, 'expiring', 'end-user', userId, expiry);
    expect(record.expiresAt).toBe(new Date(expiry).toISOString());
    expect(enhancedRepo.findById(record.id)!.expiresAt).toBe(new Date(expiry).toISOString());
  });

  it('Enhanced create with unparseable expiry throws instead of minting forever-key', () => {
    expect(() => enhancedRepo.create(tenantId, 'bad', 'end-user', userId, 'garbage')).toThrow(/expiresAt/);
    expect(() => apiKeyRepo.create(tenantId, 'bad', 'end-user', userId, 'garbage')).toThrow(/expiresAt/);
  });

  it('create route: invalid expiresAt is 400, valid is stored and returned', async () => {
    const token = generateToken(
      { sub: userId, email: 'auth1c@test.com', name: 'Auth1C', tenantId, role: 'owner' }, JWT_SECRET,
    );
    const bad = await request('POST', '/api/api-keys', { label: 'bad', expiresAt: 'whenever' },
      { Authorization: `Bearer ${token}` });
    expect(bad.status).toBe(400);

    const expiry = future();
    const ok = await request('POST', '/api/api-keys', { label: 'good', expiresAt: expiry },
      { Authorization: `Bearer ${token}` });
    expect(ok.status).toBe(201);
    expect(ok.body.apiKey.expiresAt).toBe(new Date(expiry).toISOString());
  });
});

describe('API-key expiry enforcement (SaaS auth path)', () => {
  it('findByPrefix hides expired and malformed-expiry keys, returns live ones', () => {
    const expired = apiKeyRepo.create(tenantId, 'expired', 'end-user', userId, past());
    expect(apiKeyRepo.findByPrefix(expired.record.keyPrefix)).toBeNull();

    const live = apiKeyRepo.create(tenantId, 'live', 'end-user', userId, future());
    expect(apiKeyRepo.findByPrefix(live.record.keyPrefix)?.id).toBe(live.record.id);

    const noExpiry = apiKeyRepo.create(tenantId, 'forever', 'end-user');
    expect(apiKeyRepo.findByPrefix(noExpiry.record.keyPrefix)?.id).toBe(noExpiry.record.id);

    // Legacy/corrupt row written directly: unparseable expiry must not auth.
    const corrupt = apiKeyRepo.create(tenantId, 'corrupt', 'end-user', userId, future());
    db.prepare('UPDATE tenant_api_keys SET expires_at = ? WHERE id = ?').run('zzz-not-a-date', corrupt.record.id);
    expect(apiKeyRepo.findByPrefix(corrupt.record.keyPrefix)).toBeNull();
  });

  it('publicChatAuth: expired key 401, live key passes', async () => {
    const expired = enhancedRepo.create(tenantId, 'expired-http', 'end-user', userId, past());
    const denied = await request('GET', '/api/chat-ping', undefined, { 'x-api-key': expired.key });
    expect(denied.status).toBe(401);

    const live = enhancedRepo.create(tenantId, 'live-http', 'end-user', userId, future());
    const allowed = await request('GET', '/api/chat-ping', undefined, { 'x-api-key': live.key });
    expect(allowed.status).toBe(200);
    expect(allowed.body.tenantId).toBe(tenantId);
  });

  it('rotate refuses expired/revoked keys instead of resurrecting them', () => {
    const expired = enhancedRepo.create(tenantId, 'expired-rotate', 'end-user', userId, past());
    expect(enhancedRepo.rotate(expired.record.id, tenantId)).toBeNull();

    const live = enhancedRepo.create(tenantId, 'live-rotate', 'end-user', userId, future());
    const rotated = enhancedRepo.rotate(live.record.id, tenantId);
    expect(rotated?.key).toBeTruthy();
    expect(rotated!.record.expiresAt).toBe(live.record.expiresAt);

    enhancedRepo.revoke(live.record.id, tenantId);
    expect(enhancedRepo.rotate(live.record.id, tenantId)).toBeNull();
  });
});

describe('API-key expiry enforcement (pipeline tenant registry)', () => {
  it('validateApiKey/resolveApiKey reject expired + malformed, accept live/none', async () => {
    const registry = new SqliteTenantRegistry(':memory:');
    try {
      registry.seedTenant('t1', 'active');
      registry.seedApiKey('t1', 'sk_expiredkey123', 'expired', 'end-user', past());
      expect(await registry.validateApiKey('sk_expiredkey123')).toBeNull();

      const live = registry.seedApiKey('t1', 'sk_livekey123456', 'live', 'end-user', future());
      expect((await registry.validateApiKey('sk_livekey123456'))?.tenantId).toBe('t1');
      expect(await registry.resolveApiKey(live.keyHash)).toBe('t1');

      registry.seedApiKey('t1', 'sk_foreverkey123', 'forever');
      expect((await registry.validateApiKey('sk_foreverkey123'))?.tenantId).toBe('t1');

      expect(() => registry.seedApiKey('t1', 'sk_badkey1234567', 'bad', 'end-user', 'garbage'))
        .toThrow(/expiresAt/);
    } finally {
      registry.close();
    }
  });

  it('re-seeding same secret with an expiry replaces the no-expiry copy', async () => {
    const registry = new SqliteTenantRegistry(':memory:');
    try {
      registry.seedTenant('t1', 'active');
      registry.seedApiKey('t1', 'sk_resynckey1234', 'synced');
      expect(await registry.validateApiKey('sk_resynckey1234')).not.toBeNull();
      // Expiry update via re-sync: the stale forever-copy must not survive.
      registry.seedApiKey('t1', 'sk_resynckey1234', 'synced', 'end-user', past());
      expect(await registry.validateApiKey('sk_resynckey1234')).toBeNull();
    } finally {
      registry.close();
    }
  });
});

describe('refresh rotation is atomic and single-use', () => {
  it('rotate: exactly one exchange wins, loser gets null, one replacement exists', () => {
    refreshRepo.create(userId, 'race-token-1', future());
    const hash = hashToken('race-token-1');
    const first = refreshRepo.rotate(hash, 'race-token-1-next', future());
    const second = refreshRepo.rotate(hash, 'race-token-1-other', future());
    expect(first?.userId).toBe(userId);
    expect(second).toBeNull();
    // Loser's replacement was never inserted; winner's is live.
    expect(refreshRepo.findByTokenHash(hashToken('race-token-1-other'))).toBeNull();
    expect(refreshRepo.findByTokenHash(hashToken('race-token-1-next'))).not.toBeNull();
    expect(refreshRepo.findByTokenHash(hash)).toBeNull();
  });

  it('rotate rejects expired, revoked and malformed-expiry tokens without inserting', () => {
    refreshRepo.create(userId, 'expired-rotate-token', past());
    expect(refreshRepo.rotate(hashToken('expired-rotate-token'), 'x-next', future())).toBeNull();
    expect(refreshRepo.findByTokenHash(hashToken('x-next'))).toBeNull();

    const live = refreshRepo.create(userId, 'revoked-rotate-token', future());
    expect(refreshRepo.revoke(live.id)).toBe(true);
    expect(refreshRepo.revoke(live.id)).toBe(false); // conditional: second claim loses
    expect(refreshRepo.rotate(hashToken('revoked-rotate-token'), 'y-next', future())).toBeNull();

    refreshRepo.create(userId, 'malformed-rotate-token', future());
    db.prepare('UPDATE refresh_tokens SET expires_at = ? WHERE token_hash = ?')
      .run('zzz-not-a-date', hashToken('malformed-rotate-token'));
    expect(refreshRepo.rotate(hashToken('malformed-rotate-token'), 'z-next', future())).toBeNull();
    expect(refreshRepo.findByTokenHash(hashToken('z-next'))).toBeNull();
  });

  it('POST /refresh: parallel exchanges of one token yield exactly one session', async () => {
    refreshRepo.create(userId, 'http-race-token', future());
    const results = await Promise.all([
      request('POST', '/api/auth/refresh', { refreshToken: 'http-race-token' }),
      request('POST', '/api/auth/refresh', { refreshToken: 'http-race-token' }),
      request('POST', '/api/auth/refresh', { refreshToken: 'http-race-token' }),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(2);
    // Replay after the race also fails.
    const replay = await request('POST', '/api/auth/refresh', { refreshToken: 'http-race-token' });
    expect(replay.status).toBe(401);
  });

  it('POST /refresh: malformed-expiry row is 401 (NaN must not wave through)', async () => {
    refreshRepo.create(userId, 'http-malformed-token', future());
    db.prepare('UPDATE refresh_tokens SET expires_at = ? WHERE token_hash = ?')
      .run('zzz-not-a-date', hashToken('http-malformed-token'));
    const res = await request('POST', '/api/auth/refresh', { refreshToken: 'http-malformed-token' });
    expect(res.status).toBe(401);
  });
});

describe('API-key pipeline revoke-sync on delete/rotate', () => {
  it('create syncs with key id, rotate revokes old prefix, delete revokes', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const originalFetch = global.fetch;
    process.env.PIPELINE_URL = 'http://pipeline.test';
    process.env.INTERNAL_SYNC_KEY = 'sync-test-key';
    global.fetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }) as any;
    const settle = () => new Promise((r) => setTimeout(r, 30));
    try {
      const token = generateToken(
        { sub: userId, email: 'auth1c@test.com', name: 'Auth1C', tenantId, role: 'owner' }, JWT_SECRET,
      );
      const auth = { Authorization: `Bearer ${token}` };
      const created = await request('POST', '/api/api-keys', { label: 'revoke-sync' }, auth);
      expect(created.status).toBe(201);
      const keyId = created.body.apiKey.id;
      const oldPrefix = created.body.apiKey.keyPrefix;
      await settle();
      const sync = calls.find((c) => c.url.endsWith('/api/internal/sync-key'));
      expect(sync?.body.keyId).toBe(keyId);
      expect(sync?.body.tenantId).toBe(tenantId);

      calls.length = 0;
      const rotated = await request('PUT', `/api/api-keys/${keyId}/rotate`, undefined, auth);
      expect(rotated.status).toBe(200);
      expect(rotated.body.keyPrefix).not.toBe(oldPrefix);
      await settle();
      const revokeOld = calls.find((c) => c.url.endsWith('/api/internal/revoke-key'));
      expect(revokeOld?.body).toMatchObject({ tenantId, keyPrefix: oldPrefix, keyId });
      const syncNew = calls.find((c) => c.url.endsWith('/api/internal/sync-key'));
      expect(syncNew?.body.keyId).toBe(keyId);
      expect(syncNew?.body.apiKey).toBe(rotated.body.key);

      calls.length = 0;
      const deleted = await request('DELETE', `/api/api-keys/${keyId}`, undefined, auth);
      expect(deleted.status).toBe(200);
      await settle();
      const revokeDeleted = calls.find((c) => c.url.endsWith('/api/internal/revoke-key'));
      expect(revokeDeleted?.body).toMatchObject({ tenantId, keyPrefix: rotated.body.keyPrefix, keyId });
    } finally {
      global.fetch = originalFetch;
      delete process.env.PIPELINE_URL;
      delete process.env.INTERNAL_SYNC_KEY;
    }
  });
});
