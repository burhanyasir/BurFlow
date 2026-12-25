import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash1832 — topPaths per-type gate must run before the LIMIT.
 *
 * topPaths fetched the 50 most-viewed paths and only then filtered
 * commerce page types out for known booking/SaaS kinds. A clinic or
 * SaaS site with many stray commerce paths (a leftover /shop with
 * dozens of product pages, each viewed more than the tenant's own
 * pages) crowded the tenant's own pages out of that 50-row window:
 * the owner saw a short or empty "top pages" list while the totals
 * (dash1632) correctly counted their own visitors — visits with no
 * visible pages to explain them, and no truncation flag anywhere.
 * The gate belongs in the SQL, like dwell (dash1632 ownSignalFilter),
 * so the LIMIT applies to the tenant's own pages. Store + unknown
 * (recorded-data rescue) keep commerce paths, and legacy rows
 * without a page type cannot be proven commerce and stay.
 */
describe('topPaths kind gate before LIMIT (dash1832)', () => {
  it('clinic/SaaS topPaths are the tenant own top 10 even when 45 commerce paths outrank them; store/unknown keep commerce', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const ownPages = [
        '/', '/services', '/about', '/team', '/contact',
        '/faq', '/reviews', '/locations', '/blog', '/book',
      ];
      const mk = (email: string, name: string, businessType?: string) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        if (businessType) {
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
             VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
          ).run(tenantId, businessType, now, now);
        }
        // 45 stray commerce paths, 2 views each — every one outranks
        // each own page (1 view) in a views-ordered top-50 window.
        const commerceEvents = Array.from({ length: 45 }, (_, i) => ({
          type: 'page_view',
          path: `/products/item-${String(i).padStart(2, '0')}`,
          seq: i + 1,
        }));
        for (const sessionKey of ['sess_paths_a', 'sess_paths_b']) {
          // Ingest batches cap at 20 events; chunk like the widget.
          for (let i = 0; i < commerceEvents.length; i += 15) {
            const batch = validateVisitorBatch(
              { consent: 'not_denied', sessionKey, events: commerceEvents.slice(i, i + 15) },
              tenantId,
            );
            if (!batch.ok) throw new Error(batch.error);
            recordVisitorEvents(db, tenantId, batch.batch);
          }
        }
        const ownBatch = validateVisitorBatch(
          {
            consent: 'not_denied',
            sessionKey: 'sess_paths_own',
            events: ownPages.map((path, i) => ({ type: 'page_view', path, seq: i + 1 })),
          },
          tenantId,
        );
        if (!ownBatch.ok) throw new Error(ownBatch.error);
        recordVisitorEvents(db, tenantId, ownBatch.batch);
        // Legacy row without a page type: cannot be proven commerce.
        db.prepare(
          'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
        ).run(
          `legacy-${tenantId}`, tenantId, 'visitor_page_view',
          JSON.stringify({ path: '/legacy-page', sessionHash: 'legacyhash' }),
          new Date().toISOString(),
        );
        return tenantId;
      };

      for (const [email, name, type] of [
        ['clinic1832@example.com', 'Clinic 1832', 'clinic'],
        ['saas1832@example.com', 'SaaS 1832', 'saas'],
      ] as const) {
        const summary = getVisitorFunnelSummary(db, mk(email, name, type), 30);
        // Legacy /legacy-page (1 view, no page type) + the 10 own
        // pages tie at 1 view; path order decides the top 10, so
        // exactly 10 rows and none of them commerce.
        expect(summary.topPaths).toHaveLength(10);
        expect(summary.topPaths.every((p) => p.pageType !== 'product')).toBe(true);
        expect(summary.topPaths.map((p) => p.path)).toContain('/');
        expect(summary.topPaths.map((p) => p.path)).toContain('/legacy-page');
        expect(summary.topPaths.some((p) => p.path.startsWith('/products/'))).toBe(false);
      }

      for (const [email, name, type] of [
        ['store1832@example.com', 'Store 1832', 'ecommerce'],
        ['unknown1832@example.com', 'Unknown 1832', undefined],
      ] as const) {
        const summary = getVisitorFunnelSummary(db, mk(email, name, type), 30);
        // Commerce paths (2 views) legitimately top a store/unknown
        // list: the first 10 by views then path.
        expect(summary.topPaths).toHaveLength(10);
        expect(summary.topPaths[0]).toMatchObject({ path: '/products/item-00', views: 2, sessions: 2 });
        expect(summary.topPaths.every((p) => p.pageType === 'product')).toBe(true);
      }
    } finally {
      db.close?.();
    }
  });
});
