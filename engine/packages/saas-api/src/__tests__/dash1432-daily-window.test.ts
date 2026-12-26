import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash1432 — daily visitors chart dropped the window's first
 * partial day.
 *
 * The funnel window is rolling (`now - days`), so it spans
 * days+1 UTC calendar dates: the first date contributes only the
 * hours after `since`. totalSessions, the page_view stage and the
 * comparison all counted that partial day, but dailySessions was
 * built from the last `days` calendar dates only — a visitor on
 * the first partial day inflated every total while appearing on
 * no chart day, and the chart's page views never summed to the
 * page_view stage in the same panel.
 */
describe('daily visitors chart window (dash1432)', () => {
  const NOW = new Date('2026-12-26T14:32:48.000Z');

  const seed = (
    db: any,
    tenantId: string,
    sessionKey: string,
    path: string,
    at: string,
  ) => {
    const batch = validateVisitorBatch({
      consent: 'not_denied',
      sessionKey,
      events: [{ type: 'page_view', path, seq: 1 }],
    }, tenantId);
    expect(batch.ok).toBe(true);
    if (batch.ok) recordVisitorEvents(db, tenantId, batch.batch, new Date(at));
  };

  it('chart includes the first partial day so it reconciles with totals', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'daily-store@test.example', password: 'password123', name: 'Daily Store' });
      const tenantId = tenants.create({ name: 'Daily Store', ownerId: owner.id }).id;

      // Inside the rolling 30-day window, on its first partial UTC
      // day (since = 2026-11-26T14:32:48Z).
      seed(db, tenantId, 'sess_daily_first', '/', '2026-11-26T20:00:00.000Z');
      // Today.
      seed(db, tenantId, 'sess_daily_today', '/', '2026-12-26T10:00:00.000Z');
      // Same first date but before `since`: outside every surface.
      seed(db, tenantId, 'sess_daily_before', '/', '2026-11-26T10:00:00.000Z');
      // Previous equal-length window only.
      seed(db, tenantId, 'sess_daily_prev', '/', '2026-10-27T20:00:00.000Z');

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, NOW, { compare: true });
      expect(summary.totalSessions).toBe(2);
      expect(summary.stages.find((s) => s.type === 'page_view'))
        .toMatchObject({ events: 2, sessions: 2 });
      // Previous window holds the 2026-10-27 session and the
      // 2026-11-26 morning session that predates `since`.
      expect(summary.comparison?.previous.totalSessions).toBe(2);

      // The chart covers every UTC date the rolling window touches,
      // first partial day included, zero-filled between.
      expect(summary.dailySessions).toHaveLength(31);
      expect(summary.dailySessions[0])
        .toEqual({ date: '2026-11-26', sessions: 1, pageViews: 1 });
      expect(summary.dailySessions[summary.dailySessions.length - 1])
        .toEqual({ date: '2026-12-26', sessions: 1, pageViews: 1 });
      expect(summary.dailySessions.reduce((sum, d) => sum + d.pageViews, 0)).toBe(2);
    } finally {
      db.close();
    }
  });

  it('clinic chart still excludes commerce page views on the first partial day', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'daily-clinic@test.example', password: 'password123', name: 'Daily Clinic' });
      const tenantId = tenants.create({ name: 'Daily Clinic', ownerId: owner.id }).id;
      const now = NOW.toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', 'clinic', ?, ?)`,
      ).run(tenantId, now, now);

      seed(db, tenantId, 'sess_daily_own', '/services', '2026-11-26T20:00:00.000Z');
      // Commerce-only session on the same partial day: gated out of
      // totals and chart alike (dash1632), never chart-visible.
      seed(db, tenantId, 'sess_daily_cart', '/cart', '2026-11-26T21:00:00.000Z');
      seed(db, tenantId, 'sess_daily_today2', '/', '2026-12-26T10:00:00.000Z');

      const summary = getVisitorFunnelSummary(db as any, tenantId, 30, NOW);
      expect(summary.totalSessions).toBe(2);
      expect(summary.dailySessions).toHaveLength(31);
      expect(summary.dailySessions[0])
        .toEqual({ date: '2026-11-26', sessions: 1, pageViews: 1 });
      expect(summary.dailySessions.reduce((sum, d) => sum + d.pageViews, 0)).toBe(2);
    } finally {
      db.close();
    }
  });
});
