import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'http';
import { createHmac } from 'crypto';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WebhookRepository, WebhookDeliveryRepository, hashToken,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import { processPendingWebhookDeliveries } from '../workers/webhook-delivery-worker';
import { signWebhookPayload, verifyWebhookSignature } from '../services/webhook-dispatcher';

// Security P1 batch 3 (2026-12-21): (1) refresh-token reuse after
// rotation must revoke the whole session family; (2) outbound webhook
// signature must cover timestamp + delivery id (replay), and a webhook
// with an empty signing secret must never be sent unsigned.

const JWT_SECRET = 'security3-test-secret';
const future = () => new Date(Date.now() + 3_600_000).toISOString();

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let refreshRepo: RefreshTokenRepository;
let webhookRepo: WebhookRepository;
let deliveryRepo: WebhookDeliveryRepository;
let tenantId: string;
let userId: string;
let server: http.Server;
let port: number;

function request(method: string, path: string, body?: any): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path, method, agent: false,
        headers: {
          'Content-Type': 'application/json', Connection: 'close',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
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

beforeEach(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  refreshRepo = new RefreshTokenRepository(db);
  webhookRepo = new WebhookRepository(db);
  deliveryRepo = new WebhookDeliveryRepository(db);
  const user = userRepo.create({ email: 'sec3@test.com', password: 'password123', name: 'Sec3' });
  userId = user.id;
  tenantId = tenantRepo.create({ name: 'Sec3 Co', ownerId: user.id }).id;
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshRepo, JWT_SECRET));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => { port = (server.address() as any).port; resolve(); });
  });
});
afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('refresh-token reuse detection', () => {
  it('replaying a rotated token after the grace window revokes the replacement session too', async () => {
    refreshRepo.create(userId, 'old-token-1', future());
    const first = await request('POST', '/api/auth/refresh', { refreshToken: 'old-token-1' });
    expect(first.status).toBe(200);
    const replacement = first.body.refreshToken;
    expect(replacement).toBeTruthy();
    // Simulate the replay happening well after rotation (stolen old token).
    db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?')
      .run(new Date(Date.now() - 10 * 60_000).toISOString(), hashToken('old-token-1'));
    const tvBefore = (userRepo.findById(userId) as any).tokenVersion ?? 0;

    const replay = await request('POST', '/api/auth/refresh', { refreshToken: 'old-token-1' });
    expect(replay.status).toBe(401);

    // The replacement (whoever holds it) must be dead, and outstanding
    // access JWTs invalidated via tokenVersion.
    const after = await request('POST', '/api/auth/refresh', { refreshToken: replacement });
    expect(after.status).toBe(401);
    expect(((userRepo.findById(userId) as any).tokenVersion ?? 0)).toBeGreaterThan(tvBefore);
  });

  it('immediate duplicate refresh (concurrent tab / lost response) does not nuke the new session', async () => {
    refreshRepo.create(userId, 'old-token-2', future());
    const first = await request('POST', '/api/auth/refresh', { refreshToken: 'old-token-2' });
    expect(first.status).toBe(200);
    const dup = await request('POST', '/api/auth/refresh', { refreshToken: 'old-token-2' });
    expect(dup.status).toBe(401);
    const after = await request('POST', '/api/auth/refresh', { refreshToken: first.body.refreshToken });
    expect(after.status).toBe(200);
  });

  it('unknown token is a plain 401 and does not disturb live sessions', async () => {
    refreshRepo.create(userId, 'live-token-3', future());
    const bad = await request('POST', '/api/auth/refresh', { refreshToken: 'never-issued' });
    expect(bad.status).toBe(401);
    const ok = await request('POST', '/api/auth/refresh', { refreshToken: 'live-token-3' });
    expect(ok.status).toBe(200);
  });

  it('cleanExpired retains revoked-but-unexpired hashes so reuse stays detectable', () => {
    const live = refreshRepo.create(userId, 'tok-live', future());
    refreshRepo.revoke(live.id);
    refreshRepo.create(userId, 'tok-expired', new Date(Date.now() - 1000).toISOString());
    refreshRepo.cleanExpired();
    const rows = db.prepare('SELECT token_hash FROM refresh_tokens').all() as any[];
    expect(rows.map((r) => r.token_hash)).toContain(hashToken('tok-live'));
    expect(rows.map((r) => r.token_hash)).not.toContain(hashToken('tok-expired'));
  });
});

describe('outbound webhook signature covers timestamp + delivery id', () => {
  const okUrl = async (u: string) => new URL(u);

  it('worker signs timestamp.deliveryId.body, not body alone', async () => {
    const wh = webhookRepo.create(tenantId, 'https://example.com/hook', ['lead.captured'], 'test-signing-secret');
    const body = JSON.stringify({ event: 'lead.captured' });
    const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', body);
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary.delivered).toBe(1);
    const [, init] = fetchImpl.mock.calls[0] as any[];
    const ts = init.headers['X-BurFlow-Timestamp'];
    const deliveryId = init.headers['X-BurFlow-Delivery'];
    expect(deliveryId).toBe(delivery.id);
    const expected = createHmac('sha256', 'test-signing-secret')
      .update(`${ts}.${deliveryId}.${body}`).digest('hex');
    expect(init.headers['X-BurFlow-Signature']).toBe(expected);
    // Captured payload cannot be replayed under a fresh timestamp/delivery.
    expect(verifyWebhookSignature(body, 'test-signing-secret', init.headers['X-BurFlow-Signature'], ts, deliveryId)).toBe(true);
    expect(verifyWebhookSignature(body, 'test-signing-secret', init.headers['X-BurFlow-Signature'], new Date().toISOString(), 'other-delivery')).toBe(false);
  });

  it('sign/verify round-trip binds timestamp and delivery; stale timestamp rejected', () => {
    const ts = new Date().toISOString();
    const sig = signWebhookPayload('{"a":1}', 's3cret', ts, 'del-1');
    expect(sig).not.toBe(createHmac('sha256', 's3cret').update('{"a":1}').digest('hex'));
    expect(verifyWebhookSignature('{"a":1}', 's3cret', sig, ts, 'del-1')).toBe(true);
    expect(verifyWebhookSignature('{"a":1}', 's3cret', sig, ts, 'del-2')).toBe(false);
    const stale = new Date(Date.now() - 10 * 60_000).toISOString();
    const staleSig = signWebhookPayload('{"a":1}', 's3cret', stale, 'del-1');
    expect(verifyWebhookSignature('{"a":1}', 's3cret', staleSig, stale, 'del-1')).toBe(false);
  });

  it('webhook with empty signing secret is never sent unsigned', async () => {
    const wh = webhookRepo.create(tenantId, 'https://example.com/hook', ['lead.captured'], '');
    const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', JSON.stringify({ event: 'lead.captured' }));
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(summary.delivered).toBe(0);
    expect(summary.terminalFailed).toBe(1);
    expect(deliveryRepo.findById(delivery.id)!.status).toBe('failed');
  });
});
