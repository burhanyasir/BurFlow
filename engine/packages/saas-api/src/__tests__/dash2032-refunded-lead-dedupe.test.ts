import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import {
  validateOrderEvent, recordOrderEvent, summarizeOrderFeed,
} from '../services/order-feed';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

/**
 * dash2032 — a refunded/cancelled feed order must still dedupe the
 * manual revenue on the lead it references.
 *
 * summarizeOrderFeed only returned leadIds for COUNTED orders, so
 * once a linked order was refunded (latest status refunded/
 * cancelled) its lead fell out of the dedupe set and the lead's
 * manually recorded revenue for that same sale counted again:
 * Bought showed 1 for a sale the store had refunded. The refund
 * notice also usually carries no leadId, so the link has to be
 * read from the order's latest lead-linked event (in-window, or
 * pre-window when the paid event predates the window and only the
 * refund lands inside it), never from the bare latest event.
 * A link moved to another lead dedupes only the new lead.
 */
describe('refunded order lead dedupe (dash2032)', () => {
  it('refunded/cancelled linked orders do not resurrect manual lead revenue as Bought', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'refund@test.example', password: 'password123', name: 'Refund' });
      const tenantId = tenants.create({ name: 'Refund Co', ownerId: owner.id }).id;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', 'pet', ?, ?)`,
      ).run(tenantId, nowIso, nowIso);

      const leadRepo = new LeadRepository(db);
      const mkLead = (label: string) => leadRepo.create({
        tenantId, sessionId: `chat-${label}`, email: `${label}@example.com`,
        qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high',
        source: 'chat',
        metadata: { revenue: { amount: 59.95, currency: 'AUD', recordedAt: nowIso } },
      }).id;
      const leadA = mkLead('a'); // paid linked, then bare refund in window
      const leadB = mkLead('b'); // paid linked pre-window, bare refund in window
      const leadC = mkLead('c'); // link moved away to leadD, then cancelled
      const leadD = mkLead('d');
      const leadE = mkLead('e'); // manual revenue, no feed order: still counts

      const now = Date.now();
      const day = 86_400_000;
      const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
      const send = (body: any) => {
        const validated = validateOrderEvent(body, tenantId, now);
        expect(validated.ok).toBe(true);
        if (!validated.ok) throw new Error(validated.error);
        return recordOrderEvent(db as any, tenantId, validated.event);
      };

      send({ orderId: 'A', amount: 59.95, currency: 'AUD', leadId: leadA, occurredAt: at(5) });
      send({ orderId: 'A', status: 'refunded', occurredAt: at(4) });

      send({ orderId: 'B', amount: 59.95, currency: 'AUD', leadId: leadB, occurredAt: at(40) });
      send({ orderId: 'B', status: 'refunded', occurredAt: at(2) });

      send({ orderId: 'C', amount: 59.95, currency: 'AUD', leadId: leadC, occurredAt: at(5) });
      send({ orderId: 'C', amount: 59.95, currency: 'AUD', leadId: leadD, occurredAt: at(4) });
      send({ orderId: 'C', status: 'cancelled', occurredAt: at(3) });

      const summary = summarizeOrderFeed(db as any, tenantId, at(30));
      expect(summary.orders).toBe(0);
      expect(summary.leadIds).toEqual(expect.arrayContaining([leadA, leadB, leadD]));
      expect(summary.leadIds).not.toContain(leadC);
      expect(summary.leadIds).not.toContain(leadE);

      const funnel = getVisitorFunnelSummary(db as any, tenantId, 30, new Date(now));
      const purchase = funnel.engagementFunnel.stages.find((s) => s.type === 'purchase');
      // Only leadC (link moved away) + leadE (never linked) count.
      expect(purchase?.count).toBe(2);
      expect(funnel.orderFeed?.orders).toBe(0);
    } finally {
      db.close();
    }
  });
});
