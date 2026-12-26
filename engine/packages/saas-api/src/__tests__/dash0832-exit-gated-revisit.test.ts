import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * Exit page, gated-revisit twin (dash0832): dash1832 made a later
 * commerce page VIEW suppress a clinic/SaaS session's exit, so the
 * previous page is not reported as the leaving page and the stray
 * commerce page does not leak. But the widget de-dupes page_view
 * per path within a tab session (seenPageViews), so a visitor who
 * returns to a stray /shop page they already saw emits only its
 * page_exit — no second page_view for the suppression check to
 * see. The session then read as leaving from the previous own
 * page (/services) when it actually left from the gated shop
 * page. A gated exit later than the own exit candidate must
 * suppress it exactly like a gated view does; a later own exit
 * still counts, and a store keeps its real shop exit.
 */
describe('visitor exit page gated revisit (dash0832)', () => {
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
  const gatedRevisitJourney = [
    { type: 'page_view', path: '/shop', seq: 1 },
    { type: 'page_exit', path: '/shop', dwellMs: 10_000, seq: 2 },
    { type: 'page_view', path: '/services', seq: 3 },
    { type: 'page_exit', path: '/services', dwellMs: 20_000, seq: 4 },
    { type: 'page_exit', path: '/shop', dwellMs: 30_000, seq: 5 },
  ];

  it('clinic: leaving from a gated page on a deduped revisit reports no exit page', () => {
    const { db, tenantId, send } = setup('clinic-revisit@test.example', 'clinic');
    try {
      send('sess_clinic_gated_revisit', gatedRevisitJourney);
      // Control: a clinic session that really leaves from its own
      // page still counts — suppression is per-session, not blanket.
      send('sess_clinic_own_exit', [
        { type: 'page_view', path: '/services', seq: 1 },
        { type: 'page_exit', path: '/services', dwellMs: 20_000, seq: 2 },
      ]);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      // Only the control session: /services once, never the gated
      // session promoted onto /services, never /shop itself.
      expect(summary.exitPages).toEqual([
        { path: '/services', pageType: 'other', sessions: 1 },
      ]);
    } finally {
      db.close();
    }
  });

  it('clinic: a later own exit after the gated exit still counts', () => {
    const { db, tenantId, send } = setup('clinic-return@test.example', 'clinic');
    try {
      send('sess_clinic_returns', [
        ...gatedRevisitJourney,
        { type: 'page_view', path: '/pricing', seq: 6 },
        { type: 'page_exit', path: '/pricing', dwellMs: 15_000, seq: 7 },
      ]);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.exitPages).toEqual([
        { path: '/pricing', pageType: 'pricing', sessions: 1 },
      ]);
    } finally {
      db.close();
    }
  });

  it('store: the same journey keeps its real shop exit', () => {
    const { db, tenantId, send } = setup('store-revisit@test.example', 'ecommerce');
    try {
      send('sess_store_revisit', gatedRevisitJourney);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.exitPages).toEqual([
        { path: '/shop', pageType: 'product', sessions: 1 },
      ]);
    } finally {
      db.close();
    }
  });
});
