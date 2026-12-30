import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  TeamMemberRepository, InvitationRepository, WebhookRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

/**
 * Security142 (hunt 2353, 2026-12-29): pre-hijack support-ticket plant.
 * security50 cancelled pending manual-billing rows (payment
 * confirmations / plan requests) planted while an account was
 * unverified, because a platform-owner approval after the claim would
 * act on a squatter's filing attributed to the mailbox owner's email.
 * The third email-keyed table, support_tickets, was missed: ticket
 * creation (POST /api/support/tickets) is authenticated-only, so a
 * squatter holding the signup session files a ticket under the
 * victim's email + tenant, and it survives the claim as an OPEN item
 * in the platform owner's inbox and in the claiming owner's own
 * "Your messages" list — an impersonation channel ("please change my
 * email / refund to X / delete my account") the owner can act on
 * after the claim believing the mailbox owner asked. Fix: on claim,
 * close every non-closed ticket scoped to the owned tenants or the
 * claimed email (same scope as the billing rows), never delete — the
 * audit trail stays for owner review, the queue/waiting counts stand
 * down, and a legit unverified user re-files in one click after
 * verifying.
 */
let db: any;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let deps: PrehijackPurgeDeps;

function makeUser(email: string) {
  const user = userRepo.create({ email, password: 'password123', name: email });
  const tenant = tenantRepo.create({ name: `${email} Co`, ownerId: user.id });
  return { user, tenant };
}

function addTicket(id: string, tenantId: string | null, email: string, status: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO support_tickets (id, tenant_id, user_email, user_name, subject, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, tenantId, email, 'Planted', `subject ${id}`, 'dashboard', status, now, now);
}

function ticketStatus(id: string): string {
  return db.prepare('SELECT status FROM support_tickets WHERE id = ?').get(id).status;
}

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  db.exec(`CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL, user_name TEXT,
    subject TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'dashboard', status TEXT DEFAULT 'open',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  deps = {
    tenantRepo,
    apiKeyRepo: new ApiKeyRepository(db),
    teamMemberRepo: new TeamMemberRepository(db),
    invitationRepo: new InvitationRepository(db),
    webhookRepo: new WebhookRepository(db),
    widgetConfigRepo: new WidgetConfigRepository(db),
    db,
  } as PrehijackPurgeDeps;
}, 120_000);

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
});

describe('security142 pre-hijack support tickets', () => {
  it('claim purge closes planted open/replied tickets; closed and foreign tickets untouched', async () => {
    const squatter = makeUser('victim-ticket@company.com');
    const other = makeUser('other-ticket@company.com');
    // Planted while unverified: open ticket on the owned tenant, a
    // replied one filed under the claimed email from elsewhere
    // (tenant-less / foreign tenant), and an already-closed one.
    addTicket('t-open', squatter.tenant.id, squatter.user.email, 'open');
    addTicket('t-replied', other.tenant.id, 'Victim-Ticket@Company.com', 'replied');
    addTicket('t-closed', squatter.tenant.id, squatter.user.email, 'closed');
    // A different customer's live ticket must not be touched.
    addTicket('t-foreign', other.tenant.id, other.user.email, 'open');

    const result: any = await purgePrehijackPersistence(deps, squatter.user.id, squatter.user.email);

    expect(ticketStatus('t-open')).toBe('closed');
    expect(ticketStatus('t-replied')).toBe('closed');
    expect(ticketStatus('t-closed')).toBe('closed');
    expect(ticketStatus('t-foreign')).toBe('open');
    expect(result.supportTicketsClosed).toBe(2);
    // Never deleted: rows stay for owner review.
    const rows = db.prepare('SELECT COUNT(*) AS n FROM support_tickets').get();
    expect(rows.n).toBe(4);
  }, 120_000);

  it('no planted tickets is a no-op', async () => {
    const clean = makeUser('victim-noticket@company.com');
    const result: any = await purgePrehijackPersistence(deps, clean.user.id, clean.user.email);
    expect(result.supportTicketsClosed).toBe(0);
    expect(ticketStatus('t-foreign')).toBe('open');
  }, 120_000);
});
