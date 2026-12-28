import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * sup2232 (Team 2 dashboard, 2026-12-27) — client pageType spoof /
 * stale-widget pageType defeats the per-type commerce gate.
 *
 * The widget derives pageType purely from the path
 * (classifyBehaviorPath in widget/src/behavior.ts — every emit site
 * classifies currentPath; there is no other source of page type).
 * The server twin classifyPageType exists for exactly this, and
 * dash1553 describes it as the classification for "legacy/tampered
 * pageType". But validateVisitorBatch only fell back to it when the
 * client pageType was NOT in the allowlist: a valid-but-wrong value
 * was stored verbatim. A pre-dash1553 cached widget sends
 * pageType:'other' for /السلة or /warenkorb (valid, wrong), and a
 * tampered client can label /cart as 'home'. Every read-side gate
 * (ownSignalFilter totals/stages/sources/daily, topPaths, dwell,
 * entry/exit/journey) keys off the stored pageType, so commerce
 * page views/exits/dwell leaked into a known booking/SaaS owner's
 * dashboard as own-page visits — and symmetrically a real own page
 * labelled 'cart' (/services pageType:'cart') was gated OUT, so the
 * owner lost a real visitor. The server must classify from the
 * sanitized path itself; the client value carries no information
 * the path does not.
 */
describe('sup2232 server-derived pageType (per-type gate cannot be spoofed)', () => {
  it('validateVisitorBatch ignores a valid-but-wrong client pageType', () => {
    const batch = validateVisitorBatch({
      consent: 'not_denied',
      sessionKey: 'sess_spoof_unit',
      events: [
        { type: 'page_view', path: '/cart', pageType: 'home', seq: 1 },
        { type: 'page_view', path: '/checkout', pageType: 'other', seq: 2 },
        { type: 'page_view', path: '/products/vest', pageType: 'pricing', seq: 3 },
        { type: 'page_view', path: '/السلة', pageType: 'other', seq: 4 },
        { type: 'page_view', path: '/warenkorb', pageType: 'other', seq: 5 },
        { type: 'page_view', path: '/services', pageType: 'cart', seq: 6 },
        { type: 'page_view', path: '/pricing', pageType: 'checkout', seq: 7 },
        { type: 'page_view', path: '/', pageType: 'product', seq: 8 },
        { type: 'page_exit', path: '/cart', pageType: 'home', dwellMs: 90_000, seq: 9 },
      ],
    }, 'tenant-spoof-unit');
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.batch.events.map((e) => e.pageType)).toEqual([
      'cart', 'checkout', 'product', 'cart', 'cart',
      'other', 'pricing', 'home', 'cart',
    ]);
  });

  it('clinic dashboard: spoofed commerce pages stay gated, spoofed own page still counts; store keeps commerce; tenants isolated', () => {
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
        return tenantId;
      };
      const clinicId = mk('spoof-clinic@test.example', 'Spoof Clinic', 'clinic');
      const storeId = mk('spoof-store@test.example', 'Spoof Store', 'ecommerce');

      // Same sessionKey on both tenants (tenant-scoped hash proof),
      // same spoofed batch: commerce pages labelled neutral, the
      // tenant's own page labelled commerce.
      const events = [
        { type: 'page_view', path: '/services', pageType: 'cart', source: 'google', seq: 1 },
        { type: 'page_view', path: '/cart', pageType: 'home', source: 'facebook', seq: 2 },
        { type: 'page_view', path: '/checkout', pageType: 'other', seq: 3 },
        { type: 'page_exit', path: '/cart', pageType: 'home', dwellMs: 90_000, seq: 4 },
        { type: 'hesitation', path: '/products/vest', pageType: 'other', seq: 5 },
        { type: 'page_exit', path: '/services', pageType: 'cart', dwellMs: 5_000, seq: 6 },
      ];
      const hashes: string[] = [];
      for (const tenantId of [clinicId, storeId]) {
        const batch = validateVisitorBatch(
          { consent: 'not_denied', sessionKey: 'sess_spoof_same', events }, tenantId,
        );
        expect(batch.ok).toBe(true);
        if (!batch.ok) return;
        hashes.push(batch.batch.sessionHash);
        expect(recordVisitorEvents(db as any, tenantId, batch.batch)).toBe(events.length);
      }
      // Tenant isolation: identical sessionKey hashes differently
      // per tenant, and each summary below reads only its own rows.
      expect(hashes[0]).not.toBe(hashes[1]);

      const clinic = getVisitorFunnelSummary(db as any, clinicId, 30, new Date(), { compare: true });
      // One own session; commerce page views do not inflate totals.
      expect(clinic.totalSessions).toBe(1);
      const clinicStage = (t: string) => clinic.stages.find((s) => s.type === t);
      expect(clinicStage('page_view')?.sessions).toBe(1);
      expect(clinicStage('page_view')?.events).toBe(1);
      expect(clinic.stages.some((s) => ['product_view', 'cart_view', 'add_to_cart', 'checkout_view'].includes(s.type))).toBe(false);
      expect(clinic.sequentialFunnel).toEqual([]);
      expect(clinic.orderFeed).toBeNull();
      // Page from/to + time stayed: only the own page, own dwell.
      expect(clinic.topPaths).toEqual([
        { path: '/services', pageType: 'other', views: 1, sessions: 1 },
      ]);
      expect(clinic.entryPages).toEqual([
        { path: '/services', pageType: 'other', sessions: 1 },
      ]);
      expect(clinic.exitPages).toEqual([
        { path: '/services', pageType: 'other', sessions: 1 },
      ]);
      expect(clinic.topJourneys).toEqual([
        { journey: '/services → … → /services', sessions: 1 },
      ]);
      const dwell = Object.fromEntries(clinic.dwellBuckets.map((d) => [d.bucket, d.exits]));
      expect(dwell['<10s']).toBe(1);
      expect(dwell['60-180s']).toBe(0);
      // Source mix / daily chart see only the own page view.
      expect(clinic.sources).toEqual([
        { source: 'google', sessions: 1, pageViews: 1, sharePct: 100 },
      ]);
      expect(clinic.dailySessions.reduce((n, d) => n + d.pageViews, 0)).toBe(1);
      expect(clinic.comparison?.current.totalSessions).toBe(1);

      const store = getVisitorFunnelSummary(db as any, storeId, 30, new Date(), { compare: true });
      // Store keeps every signal, with server-corrected page types.
      expect(store.totalSessions).toBe(1);
      expect(store.stages.find((s) => s.type === 'page_view')?.events).toBe(3);
      expect(store.topPaths).toContainEqual(
        { path: '/cart', pageType: 'cart', views: 1, sessions: 1 },
      );
      expect(store.topPaths).toContainEqual(
        { path: '/checkout', pageType: 'checkout', views: 1, sessions: 1 },
      );
      expect(store.topPaths).toContainEqual(
        { path: '/services', pageType: 'other', views: 1, sessions: 1 },
      );
      expect(store.entryPages).toEqual([
        { path: '/services', pageType: 'other', sessions: 1 },
      ]);
      const storeDwell = Object.fromEntries(store.dwellBuckets.map((d) => [d.bucket, d.exits]));
      expect(storeDwell['60-180s']).toBe(1);
      expect(storeDwell['<10s']).toBe(1);
      expect(store.dailySessions.reduce((n, d) => n + d.pageViews, 0)).toBe(3);
    } finally {
      (db as any).close?.();
    }
  });
});
