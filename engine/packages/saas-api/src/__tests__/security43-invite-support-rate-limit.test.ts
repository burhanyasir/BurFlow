/**
 * security43: authenticated abuse endpoints that send email / fill the
 * platform-owner inbox had no dedicated rate limit — only the global
 * 100/min/IP budget, which IP rotation bypasses.
 *
 * - POST /api/team/invite emails an arbitrary address. The pending-seat
 *   plan cap does not bound it: invite -> cancel -> re-invite loops
 *   forever, and several workspaces can target the same victim. That
 *   turns BurFlow's sender domain into an email-bombing / Resend-quota
 *   burn cannon for any workspace admin.
 * - POST /api/support/tickets stores a 10k-char ticket + message per
 *   call for any signed-in user, unbounded per account: owner-inbox
 *   flooding and DB growth from one free account.
 *
 * Fix: per-recipient invite bucket (5/hour, across tenants) plus
 * per-tenant invite bucket (30/hour), and a per-user support-ticket
 * bucket (10/hour). Legit invites/tickets and other users/recipients
 * are unaffected.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  ConversationRepository, MessageRepository, SubscriptionRepository,
  WidgetConfigRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createTeamRoutes } from '../routes/team';
import { createSupportRoutes } from '../routes/support';

const JWT_SECRET = 'security43-test-secret';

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

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  const token = generateToken(
    { sub: user.id, email: user.email, name: user.name, tenantId: tenant.id, role: 'owner', tv: user.tokenVersion ?? 0 },
    JWT_SECRET,
  );
  return { user, tenant, token };
}

beforeAll(async () => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET, userRepo);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/team', auth, tenantGuard, createTeamRoutes(
    new TeamMemberRepository(db), new InvitationRepository(db),
    new ActivityRepository(db), tenantRepo, userRepo,
  ));
  app.use('/api/support', createSupportRoutes(
    userRepo, tenantRepo, new ConversationRepository(db), new MessageRepository(db),
    new SubscriptionRepository(db), new WidgetConfigRepository(db),
    new TeamMemberRepository(db), db, JWT_SECRET,
    { send: async () => ({ ok: true }) } as any,
  ));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}, 120_000);

afterAll(() => server?.close());

describe('security43 invite/support rate limits', () => {
  it('invite -> cancel -> re-invite loop to one recipient is capped per recipient', async () => {
    const { token } = makeUser('inviter-a@test.com');
    for (let i = 0; i < 5; i++) {
      const res = await request('POST', '/api/team/invite',
        { email: 'victim@test.com', role: 'viewer' }, token);
      expect(res.status).toBe(201);
      const cancelled = await request('DELETE', `/api/team/invitations/${res.body.id}`, undefined, token);
      expect(cancelled.status).toBe(200);
    }
    const capped = await request('POST', '/api/team/invite',
      { email: 'victim@test.com', role: 'viewer' }, token);
    expect(capped.status).toBe(429);
  }, 120_000);

  it('recipient cap is shared across tenants; a different recipient still works', async () => {
    const { token } = makeUser('inviter-b@test.com');
    const capped = await request('POST', '/api/team/invite',
      { email: 'Victim@Test.com', role: 'viewer' }, token);
    expect(capped.status).toBe(429);
    const ok = await request('POST', '/api/team/invite',
      { email: 'someone-else@test.com', role: 'viewer' }, token);
    expect(ok.status).toBe(201);
  }, 120_000);

  it('support ticket flooding is capped per user; other users unaffected', async () => {
    const a = makeUser('ticket-a@test.com');
    for (let i = 0; i < 10; i++) {
      const res = await request('POST', '/api/support/tickets',
        { subject: `help ${i}`, message: 'please help' }, a.token);
      expect(res.status).toBe(200);
    }
    const capped = await request('POST', '/api/support/tickets',
      { subject: 'help 11', message: 'please help' }, a.token);
    expect(capped.status).toBe(429);

    const b = makeUser('ticket-b@test.com');
    const ok = await request('POST', '/api/support/tickets',
      { subject: 'real issue', message: 'please help' }, b.token);
    expect(ok.status).toBe(200);
  }, 120_000);
});
