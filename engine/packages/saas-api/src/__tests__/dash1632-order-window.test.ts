import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateOrderEvent, recordOrderEvent, summarizeOrderFeed,
} from '../services/order-feed';

/**
 * Bought window attribution (dash1632): an order belongs to the
 * window in which it became a bought order. A later continuation
 * notice inside a newer window — partial refund, completion, or a
 * lead-link correction reposted with a fresh timestamp — must not
 * resurrect an old order into that window's Bought count/revenue.
 * A genuine re-purchase (refunded, then paid again) does belong to
 * the newer window, and a first-ever report that is already
 * partially_refunded still counts (no earlier paid report exists).
 */
describe('order feed window attribution (dash1632)', () => {
  it('continuation notices do not pull a pre-window order into the window; re-purchase does', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'window@test.example', password: 'password123', name: 'Window' });
      const tenantId = tenants.create({ name: 'Window Co', ownerId: owner.id }).id;
      const now = Date.now();
      const day = 86_400_000;
      const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
      const since = at(30);
      const send = (body: any) => {
        const validated = validateOrderEvent(body, tenantId, now);
        expect(validated.ok).toBe(true);
        if (!validated.ok) throw new Error(validated.error);
        return recordOrderEvent(db as any, tenantId, validated.event);
      };

      // Paid 40 days ago (before the 30-day window); a partial
      // refund notice 2 days ago must not make it a bought order
      // of THIS window.
      send({ orderId: 'OLD-PARTIAL', amount: 100, currency: 'AUD', occurredAt: at(40) });
      send({ orderId: 'OLD-PARTIAL', status: 'partially_refunded', amount: 80, currency: 'AUD', occurredAt: at(2) });

      // Paid before the window; lead-link correction reposted
      // inside the window with a fresh timestamp.
      send({ orderId: 'OLD-CORRECTION', amount: 50, currency: 'AUD', occurredAt: at(40) });
      send({ orderId: 'OLD-CORRECTION', amount: 50, currency: 'AUD', leadId: 'lead-old', occurredAt: at(1) });

      // Paid before the window, refunded before the window, then
      // genuinely paid again inside the window: counts.
      send({ orderId: 'REBOUGHT', amount: 60, currency: 'AUD', occurredAt: at(40) });
      send({ orderId: 'REBOUGHT', status: 'refunded', occurredAt: at(35) });
      send({ orderId: 'REBOUGHT', amount: 60, currency: 'AUD', occurredAt: at(3) });

      // First-ever report is already partially refunded, inside
      // the window: still a bought order at the net amount.
      send({ orderId: 'NEW-PARTIAL', status: 'partially_refunded', amount: 45, currency: 'AUD', occurredAt: at(2) });

      // Paid and partially refunded both inside the window: counts
      // once at the net amount.
      send({ orderId: 'NEW-ORDER', amount: 70, currency: 'AUD', occurredAt: at(5) });
      send({ orderId: 'NEW-ORDER', status: 'partially_refunded', amount: 65, currency: 'AUD', occurredAt: at(4) });

      const summary = summarizeOrderFeed(db as any, tenantId, since);
      expect(summary.orders).toBe(3);
      expect(summary.revenueByCurrency).toEqual([
        { currency: 'AUD', amount: 170, orders: 3 },
      ]);
      expect(summary.leadIds).not.toContain('lead-old');
      expect(summary.truncated).toBe(false);
    } finally {
      db.close();
    }
  });
});
