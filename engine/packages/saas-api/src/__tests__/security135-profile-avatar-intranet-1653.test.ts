/**
 * Security135: profile avatarUrl stored-URL residual of the
 * security131-134 intranet class.
 *
 * PUT /auth/me fenced avatarUrl only to a leading http(s):// pattern,
 * so `http://192.168.1.1/admin`, `http://169.254.169.254/`,
 * `https://router.local/x.png` and credential-bearing
 * `https://trusted.example@evil.example/x.png` were stored verbatim
 * and handed back by GET /auth/me and the tenant-admin user list
 * (admin.ts /users) for auto-loading as an <img> in other people's
 * dashboards — the one stored image URL the shared isSafeImageUrl
 * guard (widget avatar/logo, tenant branding, agency branding) never
 * covered. A profile avatar is hosted publicly or nobody else can
 * see it anyway.
 *
 * Fix: PUT /auth/me rejects any non-empty avatarUrl that is not a
 * public http(s) image URL (isSafeImageUrl, literal-host check —
 * DNS names resolving private are not resolved, same residual as
 * security131-134); GET /auth/me and admin /users drop legacy
 * stored values that fail the same guard. Public https avatars
 * (incl. Google profile pictures) stay byte-identical.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';

const TEST_DB = join(__dirname, '__test_security135__.db');
const JWT_SECRET = 'security135-test-secret';

let db: any;
let app: express.Express;
let userRepo: UserRepository;
let userId: string;
let token: string;

function request(method: string, path: string, body?: any) {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  const user = userRepo.create({ email: 'avatar-sec135@test.com', password: 'password123', name: 'Avatar' });
  userId = user.id;
  token = jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: 'owner', tv: 0 },
    JWT_SECRET, { algorithm: 'HS256' },
  );
});

afterAll(() => {
  try { db?.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('security135 profile avatar intranet URL', () => {
  it('control: a public https avatar is accepted and returned verbatim', async () => {
    const res = await request('PUT', '/api/auth/me', {
      avatarUrl: 'https://lh3.googleusercontent.com/a/avatar.png',
    });
    expect(res.status).toBe(200);
    expect(res.body.user.avatarUrl).toBe('https://lh3.googleusercontent.com/a/avatar.png');
  });

  it('private/loopback/link-local/local and credential-bearing avatar URLs are refused, stored value untouched', async () => {
    for (const avatarUrl of [
      'http://192.168.1.1/admin.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:2375/v1.24/containers/json',
      'https://router.local/avatar.png',
      'https://nas.internal/avatar.png',
      'http://[::ffff:127.0.0.1]/avatar.png',
      'https://trusted.example@evil.example/avatar.png',
    ]) {
      const res = await request('PUT', '/api/auth/me', { avatarUrl });
      expect(res.status, avatarUrl).toBe(400);
      expect(userRepo.findById(userId)?.avatarUrl, avatarUrl)
        .toBe('https://lh3.googleusercontent.com/a/avatar.png');
    }
  });

  it('legacy stored private avatar is dropped on read, not handed back', async () => {
    userRepo.update(userId, { avatarUrl: 'http://192.168.1.1/admin.png' });
    const res = await request('GET', '/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.user.avatarUrl ?? null).toBeNull();
  });
});
