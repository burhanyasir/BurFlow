import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * Exit page honesty (dash1832): the dashboard labels exitPages
 * "Last page before leaving", but the widget emits page_exit on
 * every SPA route change and tab hide — not only when the visitor
 * leaves the site. A session that moved home -> pricing and is
 * still on pricing was reported as having left from home. An exit
 * only counts when no later page view in the same session follows
 * it; hide/show dwell segments on the same page and an SPA return
 * to an already-seen path (page_view de-duplicated in the widget)
 * still count as leaving from that page.
 */
describe('visitor exit page (dash1832)', () => {
  it('a mid-journey page_exit is not leaving; the final exit is', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'exit@test.example', password: 'password123', name: 'Exit' });
      const tenantId = tenants.create({ name: 'Exit Co', ownerId: owner.id }).id;
      const send = (sessionKey: string, events: any[]) => {
        const validated = validateVisitorBatch(
          { consent: 'not_denied', sessionKey, events }, tenantId,
        );
        expect(validated.ok).toBe(true);
        if (!validated.ok) throw new Error(validated.error);
        return recordVisitorEvents(db as any, tenantId, validated.batch);
      };

      // Still browsing: left home FOR pricing, has not left the site.
      send('sess_still_browsing', [
        { type: 'page_view', path: '/', seq: 1 },
        { type: 'page_exit', path: '/', dwellMs: 20_000, seq: 2 },
        { type: 'page_view', path: '/pricing', seq: 3 },
      ]);
      // Left the site from pricing.
      send('sess_left_pricing', [
        { type: 'page_view', path: '/', seq: 1 },
        { type: 'page_exit', path: '/', dwellMs: 20_000, seq: 2 },
        { type: 'page_view', path: '/pricing', seq: 3 },
        { type: 'page_exit', path: '/pricing', dwellMs: 40_000, seq: 4 },
      ]);
      // Tab hidden then shown again on the same page: two dwell
      // segments, one leaving page.
      send('sess_hide_show', [
        { type: 'page_view', path: '/about', seq: 1 },
        { type: 'page_exit', path: '/about', dwellMs: 15_000, seq: 2 },
        { type: 'page_exit', path: '/about', dwellMs: 25_000, seq: 3 },
      ]);
      // SPA return to an already-seen path: the widget de-dupes
      // the second page_view, but the final exit is from home.
      send('sess_spa_return', [
        { type: 'page_view', path: '/', seq: 1 },
        { type: 'page_exit', path: '/', dwellMs: 10_000, seq: 2 },
        { type: 'page_view', path: '/pricing', seq: 3 },
        { type: 'page_exit', path: '/pricing', dwellMs: 10_000, seq: 4 },
        { type: 'page_exit', path: '/', dwellMs: 30_000, seq: 5 },
      ]);

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.totalSessions).toBe(4);
      // Home appears once (SPA return), never for the session that
      // is still on pricing.
      expect(summary.exitPages).toEqual([
        { path: '/', pageType: 'home', sessions: 1 },
        { path: '/about', pageType: 'other', sessions: 1 },
        { path: '/pricing', pageType: 'pricing', sessions: 1 },
      ]);
      // Entry pages and journeys are untouched.
      expect(summary.entryPages).toContainEqual(
        { path: '/', pageType: 'home', sessions: 3 },
      );
    } finally {
      db.close();
    }
  });

  it('clinic: a later commerce view suppresses the exit without leaking it', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'clinic-exit@test.example', password: 'password123', name: 'Clinic' });
      const tenantId = tenants.create({ name: 'Clinic Co', ownerId: owner.id }).id;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', 'clinic', ?, ?)`,
      ).run(tenantId, now, now);
      const validated = validateVisitorBatch({
        consent: 'not_denied',
        sessionKey: 'sess_clinic_shop',
        events: [
          { type: 'page_view', path: '/services', seq: 1 },
          { type: 'page_exit', path: '/services', dwellMs: 20_000, seq: 2 },
          // Stray commerce page on a clinic: visitor is still
          // browsing, and the shop page must not surface either.
          { type: 'page_view', path: '/shop', seq: 3 },
        ],
      }, tenantId);
      expect(validated.ok).toBe(true);
      if (!validated.ok) throw new Error(validated.error);
      recordVisitorEvents(db as any, tenantId, validated.batch);

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.exitPages).toEqual([]);
    } finally {
      db.close();
    }
  });
});
