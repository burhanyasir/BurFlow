import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

/**
 * dash0353 — read side must derive page type from the stored path,
 * not trust the stored pageType (sup2232 residual).
 *
 * sup2232 made INGEST classify from the sanitized path, so new rows
 * are correct. But rows stored before that fix — a pre-dash1553
 * cached widget labelling /السلة 'other', a tampered client
 * labelling /cart 'home' or /services 'cart' — stay in
 * analytics_events for the whole 30-90 day dashboard window, and
 * every read-side per-kind gate (ownSignalFilter totals / stages /
 * sources / daily / comparison, topPaths, dwell, entry / exit /
 * journey) still keys off the stored pageType. So a clinic owner
 * still sees commerce visits as own-page visits (and loses a real
 * own page labelled 'cart') until those rows age out — the exact
 * leak sup2232 closed at ingest, persisting on the read side, the
 * same shape fe0353 fixed for stored token paths. The stored path
 * is the only source of page type the widget ever had, so deriving
 * from it on read loses nothing and fixes legacy rows in place.
 */
function seed() {
  const db = createDatabase(':memory:');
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
    return tenantId;
  };
  const clinicId = mk('dash0353-clinic@test.example', 'Dash0353 Clinic', 'clinic');
  const storeId = mk('dash0353-store@test.example', 'Dash0353 Store', 'ecommerce');

  let n = 0;
  const legacy = (
    tenantId: string, event: string, props: Record<string, unknown>,
  ) => {
    n += 1;
    db.prepare(
      'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
    ).run(
      `dash0353-${n}`, tenantId, event, JSON.stringify(props),
      new Date(Date.now() - (100 - n) * 1000).toISOString(),
    );
  };
  // Identical pre-sup2232 stored rows on both tenants: commerce
  // pages labelled neutral, the own page labelled commerce, an
  // Arabic cart decoded and percent-encoded, a matrix-param cart,
  // and a legacy row with no pageType at all.
  for (const tenantId of [clinicId, storeId]) {
    legacy(tenantId, 'visitor_page_view', { path: '/services', pageType: 'cart', source: 'google', sessionHash: 'sess-a', seq: 1 });
    legacy(tenantId, 'visitor_page_view', { path: '/cart', pageType: 'home', source: 'facebook', sessionHash: 'sess-a', seq: 2 });
    legacy(tenantId, 'visitor_page_view', { path: '/checkout', pageType: 'other', sessionHash: 'sess-a', seq: 3 });
    legacy(tenantId, 'visitor_page_exit', { path: '/cart', pageType: 'home', dwellBucket: '60-180s', sessionHash: 'sess-a', seq: 4 });
    legacy(tenantId, 'visitor_page_exit', { path: '/services', pageType: 'cart', dwellBucket: '<10s', sessionHash: 'sess-a', seq: 6 });
    legacy(tenantId, 'visitor_page_view', { path: '/السلة', pageType: 'other', source: 'tiktok', sessionHash: 'sess-b', seq: 1 });
    legacy(tenantId, 'visitor_page_exit', { path: '/السلة', pageType: 'other', dwellBucket: '30-60s', sessionHash: 'sess-b', seq: 2 });
    legacy(tenantId, 'visitor_page_view', { path: encodeURI('/السلة'), pageType: 'other', source: 'tiktok', sessionHash: 'sess-c', seq: 1 });
    legacy(tenantId, 'visitor_page_view', { path: '/cart;jsessionid=9f2ac41bd807e6a35c19f04d72be881a', pageType: 'home', source: 'facebook', sessionHash: 'sess-d', seq: 1 });
    legacy(tenantId, 'visitor_page_view', { path: '/about', source: 'direct', sessionHash: 'sess-e', seq: 1 });
  }
  return { db, clinicId, storeId };
}

describe('dash0353 read-side pageType derivation (legacy stored rows)', () => {
  it('clinic: legacy commerce rows stay gated, legacy own page still counts', () => {
    const { db, clinicId } = seed();
    try {
      const clinic = getVisitorFunnelSummary(db as any, clinicId, 30, new Date(), { compare: true });
      // Only sess-a (own /services) and sess-e (/about) are own visits.
      expect(clinic.totalSessions).toBe(2);
      const stage = (t: string) => clinic.stages.find((s) => s.type === t);
      expect(stage('page_view')?.sessions).toBe(2);
      expect(stage('page_view')?.events).toBe(2);
      expect(clinic.comparison?.current.totalSessions).toBe(2);
      expect(clinic.topPaths).toEqual(expect.arrayContaining([
        { path: '/services', pageType: 'other', views: 1, sessions: 1 },
        { path: '/about', pageType: 'other', views: 1, sessions: 1 },
      ]));
      expect(clinic.topPaths).toHaveLength(2);
      expect(clinic.entryPages).toEqual(expect.arrayContaining([
        { path: '/services', pageType: 'other', sessions: 1 },
        { path: '/about', pageType: 'other', sessions: 1 },
      ]));
      expect(clinic.entryPages).toHaveLength(2);
      expect(clinic.exitPages).toEqual([
        { path: '/services', pageType: 'other', sessions: 1 },
      ]);
      expect(clinic.topJourneys).toEqual(expect.arrayContaining([
        { journey: '/services → … → /services', sessions: 1 },
        { journey: '/about', sessions: 1 },
      ]));
      expect(clinic.topJourneys).toHaveLength(2);
      const dwell = Object.fromEntries(clinic.dwellBuckets.map((d) => [d.bucket, d.exits]));
      expect(dwell['<10s']).toBe(1);
      expect(dwell['30-60s']).toBe(0);
      expect(dwell['60-180s']).toBe(0);
      expect(clinic.sources).toEqual(expect.arrayContaining([
        { source: 'google', sessions: 1, pageViews: 1, sharePct: 50 },
        { source: 'direct', sessions: 1, pageViews: 1, sharePct: 50 },
      ]));
      expect(clinic.sources).toHaveLength(2);
      expect(clinic.dailySessions.reduce((sum, d) => sum + d.pageViews, 0)).toBe(2);
      expect(clinic.dailySessions.reduce((sum, d) => sum + d.sessions, 0)).toBe(2);
    } finally {
      (db as any).close?.();
    }
  });

  it('store: legacy rows keep every signal with path-derived page types', () => {
    const { db, storeId } = seed();
    try {
      const store = getVisitorFunnelSummary(db as any, storeId, 30, new Date(), { compare: true });
      expect(store.totalSessions).toBe(5);
      expect(store.stages.find((s) => s.type === 'page_view')?.events).toBe(7);
      // Matrix-param cart sanitizes to /cart and merges with sess-a's.
      expect(store.topPaths).toContainEqual(
        { path: '/cart', pageType: 'cart', views: 2, sessions: 2 },
      );
      // Decoded + percent-encoded Arabic cart are one page.
      expect(store.topPaths).toContainEqual(
        { path: '/السلة', pageType: 'cart', views: 2, sessions: 2 },
      );
      expect(store.topPaths).toContainEqual(
        { path: '/services', pageType: 'other', views: 1, sessions: 1 },
      );
      expect(store.topPaths).toContainEqual(
        { path: '/checkout', pageType: 'checkout', views: 1, sessions: 1 },
      );
      const dwell = Object.fromEntries(store.dwellBuckets.map((d) => [d.bucket, d.exits]));
      expect(dwell['<10s']).toBe(1);
      expect(dwell['30-60s']).toBe(1);
      expect(dwell['60-180s']).toBe(1);
      expect(store.dailySessions.reduce((sum, d) => sum + d.pageViews, 0)).toBe(7);
    } finally {
      (db as any).close?.();
    }
  });
});
