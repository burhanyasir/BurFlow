/**
 * Security61 (supervisor round 2026-12-26 02:32, next unchecked
 * surface: unauthenticated auth-email sends). Forgot-password and
 * resend-verification (by-email + authenticated) carry a
 * per-recipient 120s cooldown, but the cooldown is derived from the
 * persisted token and the token is only persisted AFTER the provider
 * accepts the email (so a failed send keeps the old link valid).
 * The send runs detached/awaited while the old token is still in the
 * row, so a parallel burst — rotating IPs past the 5/15min per-IP
 * mount limiter — passes the cooldown check on every request and
 * sends one email per request: inbox bomb + shared email
 * quota/reputation burn + every earlier reset/verify link rotated
 * away. Sequential requests were already bounded; concurrency was
 * not checked.
 * Fix: claim the per-user send slot synchronously before sending
 * (reset and verify separately), release it after the token is
 * persisted (cooldown then takes over) or after a failed send
 * (retry stays possible, old link stays valid). Generic responses
 * unchanged, so no account enumeration is introduced.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase, UserRepository } from '@conversation-engine/saas-core';
import { createPasswordResetRoutes } from '../routes/auth-password-reset';
import { createVerifyRoutes } from '../routes/auth-verify';
import {
  setEmailProvider, ConsoleEmailProvider, EmailPayload, EmailService,
} from '../services/email';

const JWT_SECRET = '<redacted>';

class GatedEmailProvider implements EmailService {
  sent: EmailPayload[] = [];
  result = true;
  private gate: Promise<void> | null = null;
  private openGate: (() => void) | null = null;

  hold(): void {
    this.gate = new Promise<void>((resolve) => { this.openGate = resolve; });
  }
  release(): void {
    this.openGate?.();
    this.gate = null;
    this.openGate = null;
  }
  async send(payload: EmailPayload): Promise<boolean> {
    this.sent.push(payload);
    if (this.gate) await this.gate;
    return this.result;
  }
  to(email: string): EmailPayload[] {
    return this.sent.filter((p) => p.to === email);
  }
}

let db: any;
let userRepo: UserRepository;
let server: http.Server;
let port = 0;
const fake = new GatedEmailProvider();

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
async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await sleep(10);
  }
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  setEmailProvider(fake);
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createPasswordResetRoutes(userRepo));
  app.use('/api/auth', createVerifyRoutes(userRepo, JWT_SECRET));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  fake.release();
  setEmailProvider(new ConsoleEmailProvider());
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { db.close(); } catch { /* already closed */ }
});

describe('security61 auth-email parallel flood', () => {
  it('parallel forgot-password burst sends exactly one email', async () => {
    const user = userRepo.create({ email: 'burst@example.com', password: 'password123', name: 'Burst' });
    // Old token, outside the cooldown — the burst is what must be bounded.
    userRepo.update(user.id, {
      resetToken: 'old-reset-token',
      resetTokenExpiry: new Date(Date.now() + 30 * 60_000).toISOString(),
    });

    fake.hold();
    const burst = Array.from({ length: 10 }, () =>
      request('/api/auth/forgot-password', { email: 'burst@example.com' }));
    const results = await Promise.all(burst);
    for (const res of results) expect(res.status).toBe(200); // generic either way
    await sleep(50);
    // While the first send is still in flight, no second send may start.
    expect(fake.to('burst@example.com')).toHaveLength(1);

    fake.release();
    await sleep(50);
    expect(fake.to('burst@example.com')).toHaveLength(1);
    const match = fake.to('burst@example.com')[0].text.match(/reset-password\?token=([^\s]+)/);
    expect(match).toBeTruthy();
    await waitFor(() => userRepo.findByResetToken(match![1])?.id === user.id);
    expect(userRepo.findByResetToken('old-reset-token')).toBeNull();
  });

  it('parallel resend-verification-by-email burst sends exactly one email; another user unaffected', async () => {
    const user = userRepo.create({ email: 'vburst@example.com', password: 'password123', name: 'VBurst' });
    userRepo.update(user.id, {
      verificationToken: 'old-verify-token',
      verificationTokenExpiry: new Date(Date.now() + 60 * 60_000).toISOString(),
    });
    const other = userRepo.create({ email: 'vother@example.com', password: 'password123', name: 'VOther' });
    userRepo.update(other.id, {
      verificationToken: 'other-verify-token',
      verificationTokenExpiry: new Date(Date.now() + 60 * 60_000).toISOString(),
    });

    fake.hold();
    const burst = [
      ...Array.from({ length: 10 }, () =>
        request('/api/auth/resend-verification-by-email', { email: 'vburst@example.com' })),
      request('/api/auth/resend-verification-by-email', { email: 'vother@example.com' }),
    ];
    const results = await Promise.all(burst);
    for (const res of results) expect(res.status).toBe(200);
    await sleep(50);
    expect(fake.to('vburst@example.com')).toHaveLength(1);
    expect(fake.to('vother@example.com')).toHaveLength(1);

    fake.release();
    await sleep(50);
    expect(fake.to('vburst@example.com')).toHaveLength(1);
    const match = fake.to('vburst@example.com')[0].text.match(/verify-email\?token=([^\s]+)/);
    expect(match).toBeTruthy();
    await waitFor(() => userRepo.findByVerificationToken(match![1])?.id === user.id);
  });

  it('failed send releases the claim so a retry still sends and the old link survives', async () => {
    const user = userRepo.create({ email: 'retry@example.com', password: 'password123', name: 'Retry' });
    userRepo.update(user.id, {
      resetToken: 'surviving-reset-token',
      resetTokenExpiry: new Date(Date.now() + 30 * 60_000).toISOString(),
    });

    fake.result = false;
    try {
      const first = await request('/api/auth/forgot-password', { email: 'retry@example.com' });
      expect(first.status).toBe(200);
      await waitFor(() => fake.to('retry@example.com').length === 1);
      await sleep(50);
      expect(userRepo.findByResetToken('surviving-reset-token')?.id).toBe(user.id);

      const second = await request('/api/auth/forgot-password', { email: 'retry@example.com' });
      expect(second.status).toBe(200);
      await waitFor(() => fake.to('retry@example.com').length === 2);
      await sleep(50);
      expect(userRepo.findByResetToken('surviving-reset-token')?.id).toBe(user.id);
    } finally {
      fake.result = true;
    }
  });
});
