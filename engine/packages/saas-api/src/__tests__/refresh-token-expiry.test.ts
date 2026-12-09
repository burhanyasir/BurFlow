import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, hashToken,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';

const JWT_SECRET = 'refresh-expiry-test-secret';

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let refreshTokenRepo: RefreshTokenRepository;
let server: http.Server;
let port: number;
let userId: string;

async function postRefresh(refreshToken: string): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ refreshToken });
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/auth/refresh', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: JSON.parse(raw || '{}') }));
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
  refreshTokenRepo = new RefreshTokenRepository(db);
  const user = userRepo.create({ email: 'refresh@test.com', password: 'password123', name: 'Refresh User' });
  userId = user.id;
  tenantRepo.create({ name: 'Refresh Co', ownerId: user.id });

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

describe('refresh token expiry (P0)', () => {
  it('repository lookup does not return an expired token', () => {
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    refreshTokenRepo.create(userId, 'expired-raw-token', expiredAt);
    expect(refreshTokenRepo.findByTokenHash(hashToken('expired-raw-token'))).toBeNull();
  });

  it('expired refresh token is rejected by POST /refresh', async () => {
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    refreshTokenRepo.create(userId, 'expired-raw-token-2', expiredAt);
    const res = await postRefresh('expired-raw-token-2');
    expect(res.statusCode).toBe(401);
  });

  it('unexpired refresh token still rotates successfully', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    refreshTokenRepo.create(userId, 'fresh-raw-token', expiresAt);
    const res = await postRefresh('fresh-raw-token');
    expect(res.statusCode).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.refreshToken).toBeTruthy();
    expect(res.body.refreshToken).not.toBe('fresh-raw-token');
  });
});
