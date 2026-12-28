import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
import { buildRevenueAttribution } from '../services/revenue-attribution';

/**
 * sup0032-dash (2026-12-28) — the visitor funnel's recorded
 * Bought/booking stages counted malformed lead metadata that every
 * other owner surface rejects.
 *
 * The purchase stage checked only `Number(revenue.amount) > 0` and a
 * lexicographic `recordedAt >= since`, so a stored revenue with a
 * string amount, no/invalid currency, an amount past the recorded-
 * revenue cap, a garbage recordedAt ('not-a-date' sorts after every
 * ISO `since`) or a future recordedAt all counted as Bought — while
 * the ROI centre (recordedRevenue: malformed records count as none)
 * showed no recorded deal for the same lead. The owner saw a sale
 * in the funnel that no other surface could explain.
 *
 * The booking stage had the same date hole: a confirmed booking
 * with a garbage or future requestedAt counted in this window,
 * while the copilot ROI report (Date.parse) never counts it.
 *
 * Fix class: recorded stages use the same validity as the surfaces
 * they must reconcile with — recordedRevenue() for the sale record,
 * and a parseable timestamp inside [since, now] for both stages
 * (legacy rows without the timestamp still fall back to lead
 * creation). Per-type gates unchanged: store gets no booking
 * stage, clinic gets no purchase stage.
 */
describe('recorded bought/booking validity (sup0032-dash)', () => {
  const setup = (businessType: string) => {
    const db = createDatabase(':memory:');
    const users = new UserRepository(db);
    const tenants = new TenantRepository(db);
    const owner = users.create({
      email: `validity-${businessType}@test.example`, password: 'password123', name: 'Validity',
    });
    const tenantId = tenants.create({ name: 'Validity Co', ownerId: owner.id }).id;
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
       VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
    ).run(tenantId, businessType, nowIso, nowIso);
    return { db, tenantId, leadRepo: new LeadRepository(db) };
  };

  it('store: only a valid recorded sale inside the window counts as Bought', () => {
    const { db, tenantId, leadRepo } = setup('pet');
    try {
      const now = Date.now();
      const day = 86_400_000;
      const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
      const mk = (label: string, revenue: Record<string, unknown>) => leadRepo.create({
        tenantId, sessionId: `chat-${label}`, email: `${label}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat', metadata: { revenue },
      });

      const leads = [
        mk('valid', { amount: 59.95, currency: 'AUD', recordedAt: at(1) }),
        mk('legacy', { amount: 59.95, currency: 'AUD' }), // no recordedAt: lead creation fallback
        mk('string-amount', { amount: '59.95', currency: 'AUD', recordedAt: at(1) }),
        mk('no-currency', { amount: 59.95, recordedAt: at(1) }),
        mk('bad-currency', { amount: 59.95, currency: 'dollars', recordedAt: at(1) }),
        mk('over-cap', { amount: 2_000_000_000, currency: 'USD', recordedAt: at(1) }),
        mk('garbage-date', { amount: 59.95, currency: 'AUD', recordedAt: 'not-a-date' }),
        mk('future-date', { amount: 59.95, currency: 'AUD', recordedAt: at(-30) }),
        mk('before-window', { amount: 59.95, currency: 'AUD', recordedAt: at(40) }),
      ];

      const funnel = getVisitorFunnelSummary(db as any, tenantId, 30, new Date(now));
      const stages = funnel.engagementFunnel.stages;
      expect(stages.find((s) => s.type === 'purchase')?.count).toBe(2);
      // Per-type gate unchanged: a known store gets no booking stage.
      expect(stages.find((s) => s.type === 'booking')).toBeUndefined();

      // The ROI centre agrees on which records are valid sales at
      // all: the 4 malformed amount/currency records count nowhere.
      // (It is all-time and date-agnostic, so the garbage/future/
      // before-window records are still recorded deals there; only
      // this window's Bought stage excludes them.)
      const roi = buildRevenueAttribution(leads as any, []);
      expect(roi.funnel.recordedDeals).toBe(5);
    } finally {
      db.close();
    }
  });

  it('clinic: only a stood booking requested inside the window counts', () => {
    const { db, tenantId, leadRepo } = setup('clinic');
    try {
      const now = Date.now();
      const day = 86_400_000;
      const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
      const mk = (label: string, booking: Record<string, unknown>) => leadRepo.create({
        tenantId, sessionId: `chat-${label}`, email: `${label}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat', metadata: { bookingRequests: [{ id: `bk-${label}`, kind: 'appointment', ...booking }] },
      });

      mk('valid', { status: 'confirmed', requestedAt: at(1) });
      mk('legacy', { status: 'completed' }); // no requestedAt: lead creation fallback
      mk('garbage-date', { status: 'confirmed', requestedAt: 'not-a-date' });
      mk('future-date', { status: 'confirmed', requestedAt: at(-30) });
      mk('before-window', { status: 'confirmed', requestedAt: at(40) });
      mk('declined', { status: 'declined', requestedAt: at(1) });

      const funnel = getVisitorFunnelSummary(db as any, tenantId, 30, new Date(now));
      const stages = funnel.engagementFunnel.stages;
      expect(stages.find((s) => s.type === 'booking')?.count).toBe(2);
      // Per-type gate unchanged: a known clinic gets no purchase stage.
      expect(stages.find((s) => s.type === 'purchase')).toBeUndefined();
      expect(funnel.orderFeed).toBeNull();
    } finally {
      db.close();
    }
  });
});
