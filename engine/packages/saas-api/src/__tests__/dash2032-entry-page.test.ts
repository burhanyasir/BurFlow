import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * Entry page honesty (dash2032): the dashboard labels entryPages
 * "First page they landed on", but for a known booking/SaaS kind the
 * commerce gate was applied BEFORE picking the first view — a clinic
 * session that landed on a stray /shop page and then moved to
 * /services was reported as having landed on /services. The gated
 * page must not leak, and the next page must not be promoted into a
 * landing page it never was: that session contributes no entry page.
 * Symmetric with the dash1832 exit-page fix.
 */
describe('visitor entry page (dash2032)', () => {
  it('clinic: landing on a gated commerce page does not promote the next page to entry', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'clinic-entry@test.example', password: 'password123', name: 'Clinic' });
      const tenantId = tenants.create({ name: 'Clinic Co', ownerId: owner.id }).id;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', 'clinic', ?, ?)`,
      ).run(tenantId, now, now);
      const send = (sessionKey: string, events: any[]) => {
        const validated = validateVisitorBatch(
          { consent: 'not_denied', sessionKey, events }, tenantId,
        );
        expect(validated.ok).toBe(true);
        if (!validated.ok) throw new Error(validated.error);
        return recordVisitorEvents(db as any, tenantId, validated.batch);
      };

      // Landed on the stray shop page, then moved to services.
      send('sess_clinic_shop_first', [
        { type: 'page_view', path: '/shop', seq: 1 },
        { type: 'page_view', path: '/services', seq: 2 },
      ]);
      // Landed on services directly — a real entry page.
      send('sess_clinic_services_first', [
        { type: 'page_view', path: '/services', seq: 1 },
        { type: 'page_view', path: '/about', seq: 2 },
      ]);

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      // Only the session that actually landed on /services counts;
      // /shop never leaks and /services is not double-counted.
      expect(summary.entryPages).toEqual([
        { path: '/services', pageType: 'other', sessions: 1 },
      ]);
    } finally {
      db.close();
    }
  });

  it('store: landing on a product page is still the entry page', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'store-entry@test.example', password: 'password123', name: 'Store' });
      const tenantId = tenants.create({ name: 'Store Co', ownerId: owner.id }).id;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', 'ecommerce', ?, ?)`,
      ).run(tenantId, now, now);
      const validated = validateVisitorBatch({
        consent: 'not_denied',
        sessionKey: 'sess_store_product_first',
        events: [
          { type: 'page_view', path: '/products/vest', seq: 1 },
          { type: 'page_view', path: '/cart', seq: 2 },
        ],
      }, tenantId);
      expect(validated.ok).toBe(true);
      if (!validated.ok) throw new Error(validated.error);
      recordVisitorEvents(db as any, tenantId, validated.batch);

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.entryPages).toEqual([
        { path: '/products/vest', pageType: 'product', sessions: 1 },
      ]);
    } finally {
      db.close();
    }
  });
});
