import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash1632 — per-type visitor-signal isolation, totals surfaces.
 *
 * Earlier rounds gated commerce signals out of raw stages, comparison
 * stage lists, top/entry/exit paths, dwell and journeys for known
 * booking/SaaS kinds. The aggregate totals were not gated: a stray
 * commerce session (only /cart + add_to_cart + checkout on a clinic)
 * still inflated totalSessions, the page_view stage, the source mix,
 * the daily visitors chart and the engagement page_view step — so the
 * owner saw visitors/page views that no visible surface could explain,
 * and conversion percentages divided by commerce page views.
 */
describe('per-type visitor totals server gate (dash1632)', () => {
  it('clinic/SaaS totals exclude commerce-only sessions and commerce page views; store/unknown keep them', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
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
        const batches = [
          {
            // Own visitor who also wandered onto a stray shop page.
            sessionKey: 'sess_totals_1',
            events: [
              { type: 'page_view', path: '/', source: 'google', seq: 1 },
              { type: 'page_view', path: '/products/vest', seq: 2 },
              { type: 'add_to_cart', path: '/products/vest', seq: 3 },
              { type: 'widget_open', path: '/', seq: 4 },
              { type: 'message_sent', path: '/', seq: 5 },
            ],
          },
          {
            // Commerce-only session: no own page at all.
            sessionKey: 'sess_totals_2',
            events: [
              { type: 'page_view', path: '/cart', source: 'facebook', seq: 1 },
              { type: 'add_to_cart', path: '/cart', seq: 2 },
              { type: 'checkout_view', path: '/checkout', seq: 3 },
            ],
          },
          {
            sessionKey: 'sess_totals_3',
            events: [
              { type: 'page_view', path: '/services', source: 'google', seq: 1 },
              { type: 'page_exit', path: '/checkout', dwellMs: 45_000, seq: 2 },
              { type: 'page_exit', path: '/services', dwellMs: 5_000, seq: 3 },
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
      const summaries = {
        store: getVisitorFunnelSummary(db as any, mk('tot-store@test.example', 'Totals Store', 'ecommerce'), 30, new Date(), { compare: true }),
        clinic: getVisitorFunnelSummary(db as any, mk('tot-clinic@test.example', 'Totals Clinic', 'clinic'), 30, new Date(), { compare: true }),
        saas: getVisitorFunnelSummary(db as any, mk('tot-saas@test.example', 'Totals SaaS', 'saas'), 30, new Date(), { compare: true }),
        unknown: getVisitorFunnelSummary(db as any, mk('tot-unknown@test.example', 'Totals Unknown'), 30, new Date(), { compare: true }),
      };
      const stage = (s: typeof summaries.store, type: string) =>
        s.stages.find((x) => x.type === type);
      const today = (s: typeof summaries.store) =>
        s.dailySessions[s.dailySessions.length - 1];
      const engagement = (s: typeof summaries.store, type: string) =>
        s.engagementFunnel.stages.find((x) => x.type === type)?.count;

      for (const summary of [summaries.clinic, summaries.saas]) {
        // The commerce-only session is not one of this tenant's visitors.
        expect(summary.totalSessions).toBe(2);
        expect(summary.comparison?.current.totalSessions).toBe(2);
        // Page views/exits count own pages only (/, /services).
        expect(stage(summary, 'page_view')).toMatchObject({ events: 2, sessions: 2 });
        expect(stage(summary, 'page_exit')).toMatchObject({ events: 1, sessions: 1 });
        // Source mix reconciles with own page-view sessions; the
        // commerce-only facebook session never appears.
        expect(summary.sources.map((x) => x.source)).toEqual(['google']);
        expect(summary.sources[0]).toMatchObject({ sessions: 2, pageViews: 2, sharePct: 100 });
        // Daily visitors chart agrees with the totals above.
        expect(today(summary)).toMatchObject({ sessions: 2, pageViews: 2 });
        // Engagement first step counts own page-view sessions only;
        // widget/message steps are untouched.
        expect(engagement(summary, 'page_view')).toBe(2);
        expect(engagement(summary, 'widget_open')).toBe(1);
        expect(engagement(summary, 'message_sent')).toBe(1);
      }

      // Store + unknown (recorded-data rescue) keep every signal.
      for (const summary of [summaries.store, summaries.unknown]) {
        expect(summary.totalSessions).toBe(3);
        expect(summary.comparison?.current.totalSessions).toBe(3);
        expect(stage(summary, 'page_view')).toMatchObject({ events: 4, sessions: 3 });
        expect(stage(summary, 'page_exit')).toMatchObject({ events: 2, sessions: 1 });
        // The stray /products/vest view carries no source bucket.
        expect(summary.sources.map((x) => x.source)).toEqual(['google', 'facebook', 'unknown']);
        expect(today(summary)).toMatchObject({ sessions: 3, pageViews: 4 });
        expect(engagement(summary, 'page_view')).toBe(3);
      }
    } finally {
      db.close();
    }
  });
});
