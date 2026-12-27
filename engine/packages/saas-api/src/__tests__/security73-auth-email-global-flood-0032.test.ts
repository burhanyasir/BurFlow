/**
 * Security73 (supervisor 2026-12-27 00:32): forgot-password and
 * resend-verification carry per-IP 5/15min mount limiters and a
 * per-recipient 120s cooldown (security61), but no global ceiling.
 * Rotating IPs against many DISTINCT registered recipients therefore
 * send unbounded auth email: each recipient is inside their own
 * cooldown, yet the shared provider quota / sender reputation burns
 * and every victim gets a token-rotating mail. Signup verification
 * is already bounded by the security71/72 account-creation ceiling;
 * these resend channels were not bounded at all in aggregate.
 * Fix: one shared global auth-email budget (120 sends / 15min,
 * mirroring the account-creation ceiling) claimed synchronously
 * only when a real send is about to happen — nonexistent/verified
 * addresses and cooldown hits consume nothing, so junk cannot lock
 * out real users, and alternating forgot/resend cannot double the
 * ceiling. Unauthenticated responses stay generic either way (no
 * enumeration); the authenticated resend gets an honest 429.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createPasswordResetRoutes } from '../routes/auth-password-reset';
import { createVerifyRoutes } from '../routes/auth-verify';
import {
  setEmailProvider, ConsoleEmailProvider, EmailPayload, EmailService,
} from '../services/email';

const JWT_SECRET = 'security73-test-secret';

class FakeEmailProvider implements EmailService {
  sent: EmailPayload[] = [];
  async send(payload: EmailPayload): Promise<boolean> {
    this.sent.push(payload);
    return true;
  }
}

const fake = new FakeEmailProvider();
const users = new Map<string, any>();
function addUser(email: string, emailVerified: boolean) {
  const user = {
    id: `u-${users.size}`, email, emailVerified,
    resetToken: null, resetTokenExpiry: null,
    verificationToken: null, verificationTokenExpiry: null,
  };
  users.set(email, user);
  return user;
}
const stubRepo: any = {
  findByEmail: (email: string) => users.get(String(email).trim().toLowerCase()) || null,
  findById: (id: string) => [...users.values()].find((u) => u.id === id) || null,
  update: (id: string, patch: any) => {
    const user = [...users.values()].find((u) => u.id === id);
    if (user) Object.assign(user, patch);
    return user;
  },
};

let server: http.Server;
let port = 0;
function request(path: string, body: any) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => { out += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: out ? JSON.parse(out) : null }));
      },
    );
    r.on('error', reject);
    r.end(data);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function settle() { await sleep(150); }

beforeAll(async () => {
  setEmailProvider(fake);
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createPasswordResetRoutes(stubRepo));
  app.use('/api/auth', createVerifyRoutes(stubRepo, JWT_SECRET));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  setEmailProvider(new ConsoleEmailProvider());
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security73 auth-email global flood', () => {
  it('junk addresses consume no budget and send nothing', async () => {
    for (let i = 0; i < 60; i++) {
      const a = await request('/api/auth/forgot-password', { email: `ghost${i}@example.com` });
      const b = await request('/api/auth/resend-verification-by-email', { email: `ghost${i}@example.com` });
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
    }
    await settle();
    expect(fake.sent.length).toBe(0);
  });

  it('per-recipient cooldown still sends exactly once', async () => {
    addUser('first@example.com', true);
    const a = await request('/api/auth/forgot-password', { email: 'first@example.com' });
    await settle();
    const b = await request('/api/auth/forgot-password', { email: 'first@example.com' });
    await settle();
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(fake.sent.filter((p) => p.to === 'first@example.com').length).toBe(1);
  });

  it('distinct-recipient flood across both channels stops at the shared ceiling', async () => {
    // 1 send already used above. 69 forgot + 70 resend distinct
    // recipients, alternating channels: shared ceiling is 120 total.
    const forgotEmails: string[] = [];
    const resendEmails: string[] = [];
    for (let i = 0; i < 69; i++) {
      const email = `forgot${i}@example.com`;
      addUser(email, true);
      forgotEmails.push(email);
    }
    for (let i = 0; i < 70; i++) {
      const email = `resend${i}@example.com`;
      addUser(email, false);
      resendEmails.push(email);
    }
    const responses: Array<{ status: number; body: any }> = [];
    for (let i = 0; i < 70; i++) {
      if (i < forgotEmails.length) {
        responses.push(await request('/api/auth/forgot-password', { email: forgotEmails[i] }));
      }
      responses.push(await request('/api/auth/resend-verification-by-email', { email: resendEmails[i] }));
    }
    await settle();
    // Every response stays the generic 200 — ceiling or not, the
    // caller cannot tell whether the account exists or mail went out.
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(fake.sent.length).toBe(120);
  });
});
