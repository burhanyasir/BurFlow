import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, WidgetConfigRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository, hashToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createPasswordResetRoutes } from '../routes/auth-password-reset';
import { createVerifyRoutes } from '../routes/auth-verify';
import { createTeamRoutes, createInvitationAcceptRoutes } from '../routes/team';
import { setEmailProvider, ConsoleEmailProvider, EmailPayload, EmailService } from '../services/email';
import type Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import http from 'http';

const TEST_DB = join(__dirname, '__test_email_auth__.db');
const JWT_SECRET = 'test-secret-email-auth';

class FakeEmailProvider implements EmailService {
  sent: EmailPayload[] = [];
  result = true;
  async send(payload: EmailPayload): Promise<boolean> {
    this.sent.push(payload);
    return this.result;
  }
  to(email: string): EmailPayload[] {
    return this.sent.filter((p) => p.to === email);
  }
}

let db: Database.Database;
let userRepo: UserRepository;
let invitationRepo: InvitationRepository;
let app: express.Express;
const fake = new FakeEmailProvider();

function request(method: string, path: string, body?: any, token?: string) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const data = body ? JSON.stringify(body) : '';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (data) headers['Content-Length'] = String(Buffer.byteLength(data));
      const req = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
        let out = '';
        res.on('data', (c) => { out += c; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode || 0, body: out ? JSON.parse(out) : null }); });
      });
      req.end(data);
    });
  });
}

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();

let ownerToken = '';

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  const teamRepo = new TeamMemberRepository(db);
  invitationRepo = new InvitationRepository(db);
  const activityRepo = new ActivityRepository(db);
  setEmailProvider(fake);

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET, new WidgetConfigRepository(db)));
  app.use('/api/auth', createPasswordResetRoutes(userRepo, refreshTokenRepo));
  app.use('/api/auth', createVerifyRoutes(userRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  app.use('/api/team', auth, createInvitationAcceptRoutes(teamRepo, invitationRepo, activityRepo, tenantRepo, userRepo));
  app.use('/api/team', auth, requireTenant(tenantRepo), createTeamRoutes(teamRepo, invitationRepo, activityRepo, tenantRepo, userRepo));

  const res = await request('POST', '/api/auth/signup', {
    email: 'owner@example.com', password: 'password123', name: 'Owner', companyName: 'Owner Co',
  });
  ownerToken = res.body.token;
});

afterAll(() => {
  setEmailProvider(new ConsoleEmailProvider());
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('team invitations', () => {
  it('normalizes the email, hashes the token at rest, and emails the invitee', async () => {
    const res = await request('POST', '/api/team/invite', { email: '  Mixed@Example.com ', role: 'viewer' }, ownerToken);
    expect(res.status).toBe(201);
    expect(res.body.email).toBe('mixed@example.com');
    expect(res.body.emailSent).toBe(true);
    const rawToken = res.body.token;
    expect(rawToken).toBeTruthy();

    const row = db.prepare('SELECT token, email FROM invitations WHERE id = ?').get(res.body.id) as any;
    expect(row.email).toBe('mixed@example.com');
    expect(row.token).not.toBe(rawToken);
    expect(row.token).toBe(hashToken(rawToken));
    expect(invitationRepo.findByToken(rawToken)?.id).toBe(res.body.id);

    const emails = fake.to('mixed@example.com');
    expect(emails).toHaveLength(1);
    expect(emails[0].text).toContain(`/invite/${rawToken}`);

    // Case-variant duplicate is the same invitee.
    const dup = await request('POST', '/api/team/invite', { email: 'MIXED@example.com', role: 'admin' }, ownerToken);
    expect(dup.status).toBe(409);
  });

  it('reports emailSent:false when delivery fails but keeps the invitation', async () => {
    fake.result = false;
    try {
      const res = await request('POST', '/api/team/invite', { email: 'bounce@example.com', role: 'viewer' }, ownerToken);
      expect(res.status).toBe(201);
      expect(res.body.emailSent).toBe(false);
      expect(invitationRepo.findByToken(res.body.token)?.email).toBe('bounce@example.com');
    } finally {
      fake.result = true;
    }
  });

  it('no longer resolves legacy plaintext invite tokens (security20)', async () => {
    // The plaintext fallback also accepted the stored hash itself as
    // a live join token (DB leak = join links). Pre-hashing invites
    // carried a 7-day TTL, so legacy rows are expired; lookup is
    // hash-only now and a plaintext-stored row does not resolve.
    const res = await request('POST', '/api/team/invite', { email: 'legacy@example.com', role: 'viewer' }, ownerToken);
    db.prepare('UPDATE invitations SET token = ? WHERE id = ?').run('legacy-plaintext-token', res.body.id);
    expect(invitationRepo.findByToken('legacy-plaintext-token')).toBeNull();
  });

  it('refuses accept from an unverified account, allows it once verified', async () => {
    const signup = await request('POST', '/api/auth/signup', {
      email: 'invitee@example.com', password: 'password123', name: 'Invitee', companyName: 'Invitee Co',
    });
    const inviteeToken = signup.body.token;
    const invite = await request('POST', '/api/team/invite', { email: 'invitee@example.com', role: 'support_agent' }, ownerToken);
    expect(invite.status).toBe(201);

    const refused = await request('POST', `/api/team/invitations/accept/${invite.body.token}`, {}, inviteeToken);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('EMAIL_NOT_VERIFIED');

    const invitee = userRepo.findByEmail('invitee@example.com')!;
    userRepo.update(invitee.id, { emailVerified: true });
    const accepted = await request('POST', `/api/team/invitations/accept/${invite.body.token}`, {}, inviteeToken);
    expect(accepted.status).toBe(200);
    expect(accepted.body.success).toBe(true);
  });
});

describe('password change', () => {
  it('invalidates an outstanding reset token', async () => {
    const user = userRepo.create({ email: 'pwchange@example.com', password: 'password123', name: 'Pw' });
    userRepo.update(user.id, { resetToken: 'outstanding-reset-token', resetTokenExpiry: inMs(30 * 60_000) });
    expect(userRepo.findByResetToken('outstanding-reset-token')?.id).toBe(user.id);

    const login = await request('POST', '/api/auth/login', { email: 'pwchange@example.com', password: 'password123' });
    const change = await request('PUT', '/api/auth/password',
      { currentPassword: 'password123', newPassword: 'new-password-456' }, login.body.token);
    expect(change.status).toBe(200);

    expect(userRepo.findByResetToken('outstanding-reset-token')).toBeNull();
    const reset = await request('POST', '/api/auth/reset-password',
      { token: 'outstanding-reset-token', password: 'another-password-1' });
    expect(reset.status).toBe(400);
  });
});

describe('forgot-password cooldown and rotation', () => {
  it('does not rotate or re-send inside the per-recipient cooldown', async () => {
    const user = userRepo.create({ email: 'cool@example.com', password: 'password123', name: 'Cool' });
    // Issued 30s ago (expiry = issued + 1h TTL).
    userRepo.update(user.id, { resetToken: 'fresh-reset-token', resetTokenExpiry: inMs(60 * 60_000 - 30_000) });
    const before = fake.to('cool@example.com').length;

    const res = await request('POST', '/api/auth/forgot-password', { email: 'cool@example.com' });
    expect(res.status).toBe(200);
    await sleep(50);
    expect(fake.to('cool@example.com')).toHaveLength(before);
    expect(userRepo.findByResetToken('fresh-reset-token')?.id).toBe(user.id);
  });

  it('rotates only after a successful send', async () => {
    const user = userRepo.create({ email: 'rotate@example.com', password: 'password123', name: 'Rotate' });
    userRepo.update(user.id, { resetToken: 'old-reset-token', resetTokenExpiry: inMs(30 * 60_000) });

    const res = await request('POST', '/api/auth/forgot-password', { email: 'rotate@example.com' });
    expect(res.status).toBe(200);
    await waitFor(() => fake.to('rotate@example.com').length > 0);
    const match = fake.to('rotate@example.com')[0].text.match(/reset-password\?token=([a-f0-9]+)/);
    expect(match).toBeTruthy();
    await waitFor(() => userRepo.findByResetToken(match![1])?.id === user.id);
    expect(userRepo.findByResetToken('old-reset-token')).toBeNull();
  });

  it('keeps the old link valid when delivery fails', async () => {
    const user = userRepo.create({ email: 'failmail@example.com', password: 'password123', name: 'Fail' });
    userRepo.update(user.id, { resetToken: 'surviving-reset-token', resetTokenExpiry: inMs(30 * 60_000) });
    fake.result = false;
    try {
      const res = await request('POST', '/api/auth/forgot-password', { email: 'failmail@example.com' });
      expect(res.status).toBe(200); // generic response either way
      await waitFor(() => fake.to('failmail@example.com').length > 0);
      await sleep(50);
      expect(userRepo.findByResetToken('surviving-reset-token')?.id).toBe(user.id);
    } finally {
      fake.result = true;
    }
  });
});

describe('resend verification', () => {
  it('authenticated resend reports 502 on delivery failure and keeps the old link', async () => {
    const user = userRepo.create({ email: 'resend@example.com', password: 'password123', name: 'Resend' });
    userRepo.update(user.id, { verificationToken: 'old-verify-token', verificationTokenExpiry: inMs(60 * 60_000) });
    const login = await request('POST', '/api/auth/login', { email: 'resend@example.com', password: 'password123' });

    fake.result = false;
    try {
      const res = await request('POST', '/api/auth/resend-verification', {}, login.body.token);
      expect(res.status).toBe(502);
      expect(userRepo.findByVerificationToken('old-verify-token')?.id).toBe(user.id);
    } finally {
      fake.result = true;
    }

    const ok = await request('POST', '/api/auth/resend-verification', {}, login.body.token);
    expect(ok.status).toBe(200);
    const emails = fake.to('resend@example.com');
    const match = emails[emails.length - 1].text.match(/verify-email\?token=([a-f0-9]+)/);
    expect(match).toBeTruthy();
    expect(userRepo.findByVerificationToken(match![1])?.id).toBe(user.id);
    expect(userRepo.findByVerificationToken('old-verify-token')).toBeNull();
  });

  it('enforces the cooldown on authenticated and by-email resend', async () => {
    const user = userRepo.create({ email: 'coolverify@example.com', password: 'password123', name: 'CoolVerify' });
    // Issued 30s ago (expiry = issued + 24h TTL).
    userRepo.update(user.id, { verificationToken: 'fresh-verify-token', verificationTokenExpiry: inMs(24 * 60 * 60_000 - 30_000) });
    const login = await request('POST', '/api/auth/login', { email: 'coolverify@example.com', password: 'password123' });
    const before = fake.to('coolverify@example.com').length;

    const authed = await request('POST', '/api/auth/resend-verification', {}, login.body.token);
    expect(authed.status).toBe(429);
    expect(authed.body.code).toBe('EMAIL_COOLDOWN');

    const byEmail = await request('POST', '/api/auth/resend-verification-by-email', { email: 'coolverify@example.com' });
    expect(byEmail.status).toBe(200); // generic, no enumeration
    await sleep(50);
    expect(fake.to('coolverify@example.com')).toHaveLength(before);
    expect(userRepo.findByVerificationToken('fresh-verify-token')?.id).toBe(user.id);
  });
});
