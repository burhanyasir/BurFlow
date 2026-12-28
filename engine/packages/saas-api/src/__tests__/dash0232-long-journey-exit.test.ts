import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash0232: a journey longer than the 8-leg display cap was cut to
 * its first 8 legs with no marker, so the panel showed the visitor
 * ending on page 8 while exitPages reported the real final page —
 * and two sessions sharing the first 8 pages but leaving from
 * different pages merged into one "common journey" neither of them
 * took. Page from/to is a core owner signal on every business
 * type, so the capped journey must keep its first and last legs
 * and mark the omitted middle, exactly like a gated commerce step.
 */
describe('long visitor journey keeps its exit leg (dash0232)', () => {
  it('store/clinic/SaaS/unknown: capped journey ends on the real final page, divergent exits never merge', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const shared = Array.from({ length: 8 }, (_, i) => `/page-${i + 1}`);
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
        const sessions = [
          { sessionKey: 'sess_long_a', paths: [...shared, '/final-a'] },
          { sessionKey: 'sess_long_b', paths: [...shared, '/final-b'] },
          { sessionKey: 'sess_short_c', paths: ['/', '/about'] },
        ];
        for (const s of sessions) {
          const batch = validateVisitorBatch({
            consent: 'not_denied',
            sessionKey: s.sessionKey,
            events: [
              ...s.paths.map((path, i) => ({ type: 'page_view', path, seq: i + 1 })),
              {
                type: 'page_exit',
                path: s.paths[s.paths.length - 1],
                dwellMs: 45_000,
                seq: s.paths.length + 1,
              },
            ],
          }, tenantId);
          expect(batch.ok).toBe(true);
          if (batch.ok) recordVisitorEvents(db as any, tenantId, batch.batch);
        }
        return tenantId;
      };
      const summaries = [
        getVisitorFunnelSummary(db as any, mk('journey-store@test.example', 'Journey Store', 'ecommerce'), 30),
        getVisitorFunnelSummary(db as any, mk('journey-clinic@test.example', 'Journey Clinic', 'clinic'), 30),
        getVisitorFunnelSummary(db as any, mk('journey-saas@test.example', 'Journey SaaS', 'saas'), 30),
        getVisitorFunnelSummary(db as any, mk('journey-unknown@test.example', 'Journey Unknown'), 30),
      ];
      for (const summary of summaries) {
        const journeys = summary.topJourneys;
        // Exit pages name the real final pages…
        expect(summary.exitPages.map((p) => p.path)).toEqual(
          expect.arrayContaining(['/final-a', '/final-b']));
        // …so each long journey must end on its own final page,
        // with the omitted middle marked, never silently cut at
        // page 8 and never merged across divergent exits.
        expect(journeys).toContainEqual({
          journey: '/page-1 → /page-2 → /page-3 → /page-4 → /page-5 → /page-6 → … → /final-a',
          sessions: 1,
        });
        expect(journeys).toContainEqual({
          journey: '/page-1 → /page-2 → /page-3 → /page-4 → /page-5 → /page-6 → … → /final-b',
          sessions: 1,
        });
        expect(journeys.map((j) => j.journey)).not.toContain(shared.join(' → '));
        // A journey inside the cap is shown whole, no marker added.
        expect(journeys).toContainEqual({ journey: '/ → /about', sessions: 1 });
      }
    } finally {
      db.close();
    }
  });
});
