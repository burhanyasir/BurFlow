import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, hashPassword,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';
import { frontendBaseUrl } from '../services/frontend-url';
import type Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import http from 'http';

const TEST_DB = join(__dirname, '__test_reset_link_auth__.db');
let db: Database.Database;
let app: express.Express;

function post(path: string, body: unknown) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = JSON.stringify(body);
      const req = http.request(
        { hostname: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let out = '';
          res.on('data', (c) => { out += c; });
          res.on('end', () => { server.close(); resolve({ status: res.statusCode || 0, body: out ? JSON.parse(out) : null }); });
        },
      );
      req.end(data);
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const user = userRepo.create({
    email: 'owner@example.com', name: 'Owner', password: 'user-password-1',
  });
  tenantRepo.create({ name: 'BurFlow AI', ownerId: user.id } as any);
  process.env.OWNER_EMAIL = 'owner@example.com';
  process.env.OWNER_PASSWORD = hashPassword('owner-password-1');
  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    userRepo, tenantRepo, new RefreshTokenRepository(db), 'test-secret',
    new WidgetConfigRepository(db),
  ));
});

afterAll(() => {
  delete process.env.OWNER_EMAIL;
  delete process.env.OWNER_PASSWORD;
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('frontendBaseUrl (reset/verify email links)', () => {
  it('never returns the Render API host', () => {
    expect(frontendBaseUrl('https://burflow.onrender.com'))
      .toBe('https://bur-flow.vercel.app');
  });
  it('keeps a real frontend APP_URL and local dev', () => {
    expect(frontendBaseUrl('https://bur-flow.vercel.app/')).toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('http://localhost:5178')).toBe('http://localhost:5178');
  });
  it('falls back when APP_URL is unset or malformed', () => {
    expect(frontendBaseUrl('')).toBe('https://bur-flow.vercel.app');
    expect(frontendBaseUrl('not a url')).toBe('https://bur-flow.vercel.app');
  });
});

describe('main login owner parity', () => {
  it('accepts the owner password for OWNER_EMAIL like /owner does', async () => {
    const res = await post('/api/auth/login', { email: 'owner@example.com', password: 'owner-password-1' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
  });
  it('still accepts the user password and rejects wrong ones', async () => {
    expect((await post('/api/auth/login', { email: 'owner@example.com', password: 'user-password-1' })).status).toBe(200);
    expect((await post('/api/auth/login', { email: 'owner@example.com', password: 'wrong-password' })).status).toBe(401);
  });
});
