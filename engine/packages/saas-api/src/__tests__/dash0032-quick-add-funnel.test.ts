import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash0032 (2026-12-26) — quick-add / buy-now sessions vanished from
 * the owner funnel.
 *
 * The widget fires add_to_cart wherever the button is: a quick-add
 * on the home/search page (no product page, so no product_view) and
 * a buy-now straight to checkout are ordinary store journeys. The
 * sequential funnel required every earlier milestone in order
 * (page_view -> product_view -> add_to_cart -> checkout_view), so a
 * quick-add session stopped at page_view and the dashboard rows
 * (which read the sequential counts) showed "Added to cart 0 /
 * Reached checkout 0" while the raw stages and the trend rows in
 * the same panel counted those very sessions.
 *
 * A commerce milestone counts when it happens after a page view in
 * the same session; skipping an earlier milestone (quick-add,
 * buy-now) must not erase it. A milestone before any page view
 * still does not count, and a known clinic/SaaS workspace still
 * gets no commerce funnel at all (per-type gate unchanged).
 */
describe('quick-add / buy-now funnel milestones (dash0032)', () => {
  it('add-to-cart and checkout after a visit count even when product view was skipped', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const mk = (email: string, name: string, businessType: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
           VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
        ).run(tenantId, businessType, now, now);
        const batches = [
          { // Full journey.
            sessionKey: 'sess_qa_full',
            events: [
              { type: 'page_view', path: '/', seq: 1 },
              { type: 'product_view', path: '/products/vest', seq: 2 },
              { type: 'add_to_cart', path: '/products/vest', seq: 3 },
              { type: 'checkout_view', path: '/checkout', seq: 4 },
            ],
          },
          { // Quick-add from home: no product page was ever viewed.
            sessionKey: 'sess_qa_quick',
            events: [
              { type: 'page_view', path: '/', seq: 1 },
              { type: 'add_to_cart', path: '/', seq: 2 },
              { type: 'checkout_view', path: '/checkout', seq: 3 },
            ],
          },
          { // Buy-now: straight to checkout, no product/cart step.
            sessionKey: 'sess_qa_buynow',
            events: [
              { type: 'page_view', path: '/', seq: 1 },
              { type: 'checkout_view', path: '/checkout', seq: 2 },
            ],
          },
          { // Add before any page view does not count; the product
            // view after the visit does.
            sessionKey: 'sess_qa_early',
            events: [
              { type: 'add_to_cart', path: '/', seq: 1 },
              { type: 'page_view', path: '/', seq: 2 },
              { type: 'product_view', path: '/products/vest', seq: 3 },
            ],
          },
          { // Checkout with no visit at all does not count.
            sessionKey: 'sess_qa_novisit',
            events: [
              { type: 'checkout_view', path: '/checkout', seq: 1 },
            ],
          },
        ];
        for (const b of batches) {
          const batch = validateVisitorBatch({ consent: 'not_denied', ...b }, tenantId);
          expect(batch.ok).toBe(true);
          if (batch.ok) recordVisitorEvents(db as any, tenantId, batch.batch);
        }
        return tenantId;
      };

      const store = getVisitorFunnelSummary(
        db as any, mk('qa-store@test.example', 'QA Store', 'ecommerce'), 30, new Date(),
      );
      expect(store.sequentialFunnel).toEqual([
        { type: 'page_view', sessions: 4, conversionFromPreviousPct: null, conversionFromFirstPct: 100 },
        { type: 'product_view', sessions: 2, conversionFromPreviousPct: 50, conversionFromFirstPct: 50 },
        // Full + quick-add. The pre-visit add stays out.
        { type: 'add_to_cart', sessions: 2, conversionFromPreviousPct: 100, conversionFromFirstPct: 50 },
        // Full + quick-add + buy-now: more than the add step, so no
        // >100% "conversion from previous" is presented.
        { type: 'checkout_view', sessions: 3, conversionFromPreviousPct: null, conversionFromFirstPct: 75 },
      ]);
      // Raw stages still count every recorded session, order aside.
      expect(store.stages.find((s) => s.type === 'add_to_cart')?.sessions).toBe(3);
      expect(store.stages.find((s) => s.type === 'checkout_view')?.sessions).toBe(4);

      // Per-type gate unchanged: a clinic gets no commerce funnel.
      const clinic = getVisitorFunnelSummary(
        db as any, mk('qa-clinic@test.example', 'QA Clinic', 'clinic'), 30, new Date(),
      );
      expect(clinic.sequentialFunnel).toEqual([]);
    } finally {
      db.close();
    }
  });
});
