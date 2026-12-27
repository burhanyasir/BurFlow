/**
 * security74 (ops hunt 2026-12-27 01:53): team-invite email has a
 * per-recipient bucket (5/hour) and a per-tenant bucket (30/hour,
 * security43) but NO global ceiling. Signup is bounded at 120 new
 * accounts / 15min (security71/72) — an attacker minting workspaces
 * at that rate gets 30 fresh invite emails/hour per workspace, each
 * to a DISTINCT recipient, so neither security43 bucket ever trips
 * while aggregate invite mail is effectively unbounded: Resend quota
 * and sender-domain reputation burn, arbitrary-address spam from
 * BurFlow's domain. Auth resend mail got its shared global ceiling
 * in security73; the invite channel was left out.
 *
 * Fix: a separate global invite-email budget (120 sends / 15min,
 * mirroring security71/73) claimed synchronously only when a real
 * invite email is about to be sent — invalid/409/plan-refused
 * invites consume nothing. When the ceiling is hit the invitation
 * is still created and the raw token still returned once, with
 * emailSent:false, so a legit admin shares the accept link manually
 * (the existing delivery-failure path) instead of being locked out;
 * only the email stops. Separate from the auth-email budget so an
 * invite flood cannot lock out password resets, or vice versa.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createTeamRoutes } from '../routes/team';
import * as emailModule from '../services/email';
import {
  setEmailProvider, ConsoleEmailProvider, EmailPayload, EmailService,
} from '../services/email';

const JWT_SECRET = 'security74-invite-global-secret-0123456789';
const CAP: number =
  (emailModule as any).INVITE_EMAIL_GLOBAL_MAX_PER_WINDOW ?? 120;

class FakeEmailProvider implements EmailService {
  sent: EmailPayload[] = [];
  async send(payload: EmailPayload): Promise<boolean> {
    this.sent.push(payload);
    return true;
  }
}
const fake = new FakeEmailProvider();

let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let server: any;
let base: string;

async function request(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

function makeOwner(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  const token = generateToken(
    { sub: user.id, email: user.email, name: user.name, tenantId: tenant.id, role: 'owner', tv: user.tokenVersion ?? 0 },
    JWT_SECRET,
  );
  return { user, tenant, token };
}

beforeAll(async () => {
  setEmailProvider(fake);
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  const app = express();
  app.use(express.json());
  app.use('/api/team', authMiddleware(JWT_SECRET, userRepo), requireTenant(tenantRepo),
    createTeamRoutes(
      new TeamMemberRepository(db), new InvitationRepository(db),
      new ActivityRepository(db), tenantRepo, userRepo,
    ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}, 120_000);

afterAll(async () => {
  setEmailProvider(new ConsoleEmailProvider());
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

describe('security74 invite-email global flood ceiling', () => {
  it('junk invites consume no budget and send nothing', async () => {
    const { token } = makeOwner('junk-owner@test.com');
    for (let i = 0; i < 10; i++) {
      const bad = await request('POST', '/api/team/invite',
        { email: `not-an-email-${i}`, role: 'viewer' }, token);
      expect(bad.status).toBe(400);
      const badRole = await request('POST', '/api/team/invite',
        { email: `junk${i}@test.com`, role: 'owner' }, token);
      expect(badRole.status).toBe(400);
    }
    expect(fake.sent.length).toBe(0);
    // A legit invite right after the junk still emails.
    const ok = await request('POST', '/api/team/invite',
      { email: 'first-real@test.com', role: 'viewer' }, token);
    expect(ok.status).toBe(201);
    expect(ok.body.emailSent).toBe(true);
    expect(fake.sent.length).toBe(1);
  }, 120_000);

  it('distinct-recipient flood across many tenants stops emailing at the global cap; invites still created with manual link', async () => {
    // 6 fresh workspaces, each well under its 30/hour tenant bucket,
    // every recipient distinct (per-recipient bucket never trips).
    const owners = Array.from({ length: 6 }, (_, i) => makeOwner(`flood-owner-${i}@test.com`));
    let n = 0;
    while (fake.sent.length < CAP) {
      const owner = owners[n % owners.length];
      const res = await request('POST', '/api/team/invite',
        { email: `flood-victim-${n}@test.com`, role: 'viewer' }, owner.token);
      expect(res.status).toBe(201);
      expect(res.body.emailSent).toBe(true);
      n++;
      if (n > CAP + 50) throw new Error('flood loop did not reach cap');
    }
    expect(fake.sent.length).toBe(CAP);

    // Past the ceiling: no more email leaves, from ANY tenant, but
    // the invitation is still created and the token returned once
    // so the admin can share the accept link manually.
    for (let i = 0; i < 3; i++) {
      const res = await request('POST', '/api/team/invite',
        { email: `over-cap-${i}@test.com`, role: 'viewer' }, owners[i].token);
      expect(res.status).toBe(201);
      expect(res.body.emailSent).toBe(false);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.token.length).toBeGreaterThan(0);
    }
    expect(fake.sent.length).toBe(CAP);
  }, 120_000);

  it('invite ceiling does not consume the auth-email budget', async () => {
    // Separate budgets: password-reset / verification mail must not
    // be locked out by an invite flood (and vice versa).
    expect((emailModule as any).tryConsumeAuthEmailGlobal()).toBe(true);
  });
});
