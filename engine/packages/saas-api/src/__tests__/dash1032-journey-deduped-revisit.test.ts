import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * Common journeys, deduped-revisit twin (dash1032): dash0832 fixed
 * the exit page for a visitor who returns to a page they already
 * saw — the widget de-dupes page_view per path within a tab
 * session (seenPageViews), so the return emits only that page's
 * page_exit. The journey surface still read page_views only, so
 * the same session's journey ended on the previous page
 * (/shop -> /services) while its exit page said /shop: the
 * owner panel contradicted itself on page from/to, the main
 * visitor signal. A sequenced page_exit for a page the session
 * already viewed is evidence of the return leg and must appear
 * in the journey (gated commerce legs stay '…' for clinic/SaaS,
 * never named). Guards: hide/show duplicate exits collapse, an
 * exit for a never-viewed page invents no leg, and a legacy
 * no-seq exit (all events share one order key) fabricates no
 * return leg.
 */
describe('visitor journey deduped revisit (dash1032)', () => {
  function setup(email: string, businessType: string) {
    const db = createDatabase(':memory:');
    const users = new UserRepository(db);
    const tenants = new TenantRepository(db);
    const owner = users.create({ email, password: 'password123', name: 'Owner' });
    const tenantId = tenants.create({ name: 'Co', ownerId: owner.id }).id;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
       VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
    ).run(tenantId, businessType, now, now);
    const send = (sessionKey: string, events: any[]) => {
      const validated = validateVisitorBatch(
        { consent: 'not_denied', sessionKey, events }, tenantId,
      );
      expect(validated.ok).toBe(true);
      if (!validated.ok) throw new Error(validated.error);
      return recordVisitorEvents(db as any, tenantId, validated.batch);
    };
    return { db, tenantId, send };
  }

  // Saw /shop first, moved to /services, returned to /shop (second
  // page_view de-duplicated by the widget) and left from there.
  const revisitJourney = [
    { type: 'page_view', path: '/shop', seq: 1 },
    { type: 'page_exit', path: '/shop', dwellMs: 10_000, seq: 2 },
    { type: 'page_view', path: '/services', seq: 3 },
    { type: 'page_exit', path: '/services', dwellMs: 20_000, seq: 4 },
    { type: 'page_exit', path: '/shop', dwellMs: 30_000, seq: 5 },
  ];

  it('store: journey carries the return leg and agrees with the exit page', () => {
    const { db, tenantId, send } = setup('store-journey@test.example', 'ecommerce');
    try {
      send('sess_store_revisit', revisitJourney);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.topJourneys).toEqual([
        { journey: '/shop → /services → /shop', sessions: 1 },
      ]);
      expect(summary.exitPages).toEqual([
        { path: '/shop', pageType: 'product', sessions: 1 },
      ]);
    } finally {
      db.close();
    }
  });

  it('clinic: gated return leg is marked, never named, journey does not end on the own page', () => {
    const { db, tenantId, send } = setup('clinic-journey@test.example', 'clinic');
    try {
      send('sess_clinic_revisit', revisitJourney);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.topJourneys).toEqual([
        { journey: '… → /services → …', sessions: 1 },
      ]);
      expect(JSON.stringify(summary.topJourneys)).not.toContain('/shop');
    } finally {
      db.close();
    }
  });

  it('guards: hide/show exits collapse, never-viewed and legacy no-seq exits invent no leg', () => {
    const { db, tenantId, send } = setup('store-guards@test.example', 'ecommerce');
    try {
      // Normal journey with a hide/show dwell segment on /cart.
      send('sess_normal', [
        { type: 'page_view', path: '/', seq: 1 },
        { type: 'page_exit', path: '/', dwellMs: 10_000, seq: 2 },
        { type: 'page_view', path: '/cart', seq: 3 },
        { type: 'page_exit', path: '/cart', dwellMs: 5_000, seq: 4 },
        { type: 'page_exit', path: '/cart', dwellMs: 15_000, seq: 5 },
      ]);
      // Exit for a page this session never viewed: no invented leg.
      send('sess_never_viewed_exit', [
        { type: 'page_view', path: '/', seq: 1 },
        { type: 'page_view', path: '/pricing', seq: 2 },
        { type: 'page_exit', path: '/checkout', dwellMs: 45_000, seq: 3 },
        { type: 'page_exit', path: '/pricing', dwellMs: 5_000, seq: 4 },
      ]);
      // Legacy no-seq batch: one shared order key, so the / exit
      // cannot be ordered after the /pricing view — no return leg.
      send('sess_legacy', [
        { type: 'page_view', path: '/' },
        { type: 'page_exit', path: '/', dwellMs: 10_000 },
        { type: 'page_view', path: '/pricing' },
      ]);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      const journeys = summary.topJourneys.map((j) => j.journey);
      expect(journeys).toContain('/ → /cart');
      expect(journeys).toContain('/ → /pricing');
      expect(journeys).not.toContain('/ → /pricing → /checkout');
      expect(journeys).not.toContain('/ → /pricing → /');
      expect(journeys).not.toContain('/ → /cart → /cart');
    } finally {
      db.close();
    }
  });
});
