import { describe, it, expect, beforeAll } from 'vitest';
import {
  createDatabase, LeadRepository, MessageRepository, ConversationRepository,
  AnalyticsService,
} from '@conversation-engine/saas-core';
import { explainLeadScore } from '../services/lead-scoring';
import { validateCrmPatch, applyCrmPatch, crmOf, hasCrmPatch } from '../services/lead-crm';
import { getVisitorFunnelSummary, validateVisitorBatch } from '../services/visitor-behavior';
import { dispatchLeadAlerts } from '../services/lead-notifier';

let db: any;
const TENANT = 'tenant-gaps';
const NOW = new Date('2026-12-16T12:00:00.000Z');

function makeLead(overrides: Record<string, any> = {}): any {
  return {
    id: 'lead-1', tenantId: TENANT, sessionId: 'sess-1', conversationId: null,
    email: 'a@example.com', phone: null, name: 'A', company: null,
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
    source: 'chat', metadata: {}, notes: null,
    createdAt: '2026-12-16T10:00:00.000Z', updatedAt: '2026-12-16T10:00:00.000Z',
    ...overrides,
  };
}

beforeAll(() => {
  db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('owner-1', 'owner@gaps.test', 'x', 'Owner', ?, ?)`,
  ).run(NOW.toISOString(), NOW.toISOString());
  db.prepare(
    `INSERT INTO tenants (id, name, slug, owner_id, settings, created_at, updated_at)
     VALUES (?, 'Gaps', 'gaps', 'owner-1', '{}', ?, ?)`,
  ).run(TENANT, NOW.toISOString(), NOW.toISOString());
});

describe('lead scoring reasons / decay / value', () => {
  it('explains score from stored fields only and does not invent value', () => {
    const s = explainLeadScore(makeLead(), NOW);
    expect(s.score).toBe(80);
    expect(s.decayedScore).toBe(80);
    expect(s.reasons).toContain('Sales-qualified');
    expect(s.reasons).toContain('High buying intent');
    expect(s.reasons.some(r => r.includes('email'))).toBe(true);
    expect(s.value).toBeNull();
    expect(s.valueNote).toMatch(/not estimated/);
  });

  it('decays open leads with a 30-day half-life, keeps won, zeroes lost', () => {
    const stale = explainLeadScore(makeLead({
      updatedAt: '2026-11-16T12:00:00.000Z', // exactly 30 days before NOW
    }), NOW);
    expect(stale.daysSinceActivity).toBe(30);
    expect(stale.decayedScore).toBe(40);
    expect(stale.reasons.some(r => r.includes('decay'))).toBe(true);

    const won = explainLeadScore(makeLead({
      updatedAt: '2026-01-01T00:00:00.000Z',
      metadata: { crm: { stage: 'won' } },
    }), NOW);
    expect(won.decayedScore).toBe(80);

    const lost = explainLeadScore(makeLead({ metadata: { crm: { stage: 'lost' } } }), NOW);
    expect(lost.decayedScore).toBe(0);
  });

  it('value is recorded revenue first, else team estimate, else null', () => {
    const recorded = explainLeadScore(makeLead({
      metadata: {
        revenue: { amount: 500, currency: 'usd', recordedAt: NOW.toISOString() },
        crm: { stage: 'won', expectedValue: { amount: 999, currency: 'EUR' } },
      },
    }), NOW);
    expect(recorded.value).toEqual({ amount: 500, currency: 'USD', basis: 'recorded_revenue' });

    const expected = explainLeadScore(makeLead({
      metadata: { crm: { stage: 'proposal', expectedValue: { amount: 250, currency: 'aud' } } },
    }), NOW);
    expect(expected.value).toEqual({ amount: 250, currency: 'AUD', basis: 'team_estimate' });
  });

  it('expectedValue CRM patch validates and round-trips', () => {
    expect(hasCrmPatch({ expectedValue: null })).toBe(true);
    const good = validateCrmPatch({ expectedValue: { amount: 100.005, currency: 'usd' } });
    expect(good.errors).toEqual([]);
    const lead = makeLead();
    const metadata = applyCrmPatch(lead, good.patch, 'owner@example.com');
    expect(crmOf({ ...lead, metadata }).expectedValue).toEqual({ amount: 100.01, currency: 'USD' });

    expect(validateCrmPatch({ expectedValue: { amount: -1, currency: 'USD' } }).errors.length).toBe(1);
    expect(validateCrmPatch({ expectedValue: { amount: 10, currency: 'dollars' } }).errors.length).toBe(1);
    const cleared = applyCrmPatch({ ...lead, metadata }, { expectedValue: null }, null);
    expect(crmOf({ ...lead, metadata: cleared }).expectedValue).toBeNull();
  });
});

describe('engagement funnel (widget open / message / lead / booking / purchase)', () => {
  it('accepts widget_open and message_sent ingest events', () => {
    const ok = validateVisitorBatch({
      consent: 'not_denied', sessionKey: 'sess_abc12345',
      events: [
        { type: 'widget_open', path: '/', seq: 2 },
        { type: 'message_sent', path: '/', seq: 3 },
      ],
    }, TENANT);
    expect(ok.ok).toBe(true);
  });

  it('counts in-order sessions, then recorded stages without fake conversion', () => {
    const at = new Date(NOW.getTime() - 60_000);
    const insert = (type: string, session: string, seq: number) => db.prepare(
      'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
    ).run(`e-${session}-${seq}`, TENANT, `visitor_${type}`,
      JSON.stringify({ path: '/', pageType: 'home', seq, sessionHash: session }), at.toISOString());
    // s1 completes page -> open -> message; s2 opens without page_view
    // first (does not count past step 1); s3 only page_view.
    insert('page_view', 's1', 1); insert('widget_open', 's1', 2); insert('message_sent', 's1', 3);
    insert('widget_open', 's2', 1); insert('message_sent', 's2', 2);
    insert('page_view', 's3', 1);

    const leadRepo = new LeadRepository(db);
    leadRepo.create({
      tenantId: TENANT, sessionId: 'chat-1', email: 'buyer@example.com',
      qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
      source: 'chat',
      metadata: {
        bookingRequests: [{ id: 'b1', status: 'requested', requestedAt: NOW.toISOString() }],
        revenue: { amount: 120, currency: 'USD', recordedAt: NOW.toISOString() },
      },
    });
    leadRepo.create({
      tenantId: TENANT, sessionId: 'chat-2', email: 'plain@example.com',
      qualificationStatus: 'unqualified', leadScore: 10, buyingIntent: 'low', source: 'chat',
    });

    const summary = getVisitorFunnelSummary(db, TENANT, 30, NOW);
    const stages = Object.fromEntries(summary.engagementFunnel.stages.map(s => [s.type, s]));
    expect(stages.page_view.count).toBe(2);
    expect(stages.widget_open.count).toBe(1);
    expect(stages.message_sent.count).toBe(1);
    expect(stages.widget_open.conversionFromPreviousPct).toBe(50);
    expect(stages.lead).toMatchObject({ count: 2, basis: 'recorded', conversionFromPreviousPct: null });
    expect(stages.booking.count).toBe(1);
    expect(stages.purchase.count).toBe(1);
    expect(summary.engagementFunnel.note).toMatch(/no store order feed/);
  });
});

describe('batched repositories + bounded topic scan', () => {
  it('listByConversations / findBySessions return per-key results in one call', () => {
    const convRepo = new ConversationRepository(db);
    const msgRepo = new MessageRepository(db);
    const leadRepo = new LeadRepository(db);
    const c1 = convRepo.create(TENANT, 'batch-sess-1');
    const c2 = convRepo.create(TENANT, 'batch-sess-2');
    msgRepo.create({ conversationId: c1.id, tenantId: TENANT, role: 'user', content: 'hi', sequenceNumber: 1 });
    msgRepo.create({ conversationId: c1.id, tenantId: TENANT, role: 'assistant', content: 'hello', sequenceNumber: 2 });
    msgRepo.create({ conversationId: c2.id, tenantId: TENANT, role: 'user', content: 'price?', sequenceNumber: 1 });

    const byConv = msgRepo.listByConversations([c1.id, c2.id], 500);
    expect(byConv.get(c1.id)?.length).toBe(2);
    expect(byConv.get(c2.id)?.length).toBe(1);
    expect(msgRepo.listByConversations([], 500).size).toBe(0);

    const bySession = leadRepo.findBySessions(TENANT, ['chat-1', 'chat-2', 'missing']);
    expect(bySession.get('chat-1')?.email).toBe('buyer@example.com');
    expect(bySession.has('missing')).toBe(false);
    // Tenant isolation: another tenant sees none of these sessions.
    expect(leadRepo.findBySessions('other-tenant', ['chat-1']).size).toBe(0);
  });

  it('topic breakdown reports sampled=false on small data', () => {
    const breakdown = new AnalyticsService(db).getTopicBreakdown(TENANT);
    expect(breakdown.sampled).toBe(false);
    expect(breakdown.total).toBeGreaterThan(0);
  });
});

describe('notification settings wiring', () => {
  it('emailLeadAlerts=false suppresses email dispatch but not Slack counting', () => {
    const lead = makeLead();
    const mailer: any = { sendLeadAlert: async () => ({}) };
    const withEmail = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'ops@example.com', emailLeadAlerts: true },
      lead,
    });
    expect(withEmail).toBe(1);
    const withoutEmail = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'ops@example.com', emailLeadAlerts: false },
      lead,
    });
    expect(withoutEmail).toBe(0);
  });
});
