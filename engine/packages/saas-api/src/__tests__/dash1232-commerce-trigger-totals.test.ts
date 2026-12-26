import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * Commerce trigger totals (sup1232): dash1632 gated commerce
 * signals out of a known booking/SaaS tenant's totals, but the
 * page-type gate covered only page_view/page_exit. The widget's
 * hesitation signal fires only on product/cart/checkout/pricing
 * pages ("hesitation only matters where a buying decision
 * happens") and exit_intent fires on the current page — on a
 * stray /shop or /cart page of a clinic/SaaS site both are store
 * signals, and neither has a panel row that could explain them.
 * A commerce-only session (viewed /shop, hesitated there, moved
 * to leave) therefore still inflated the clinic's totalSessions,
 * daily visitors chart, comparison totals and the
 * hesitation/exit_intent stages, while page views, entry/exit/
 * top pages and dwell all read zero — visitors no visible
 * surface can explain, the exact dash1632 failure on the two
 * trigger types it missed.
 *
 * Guards: hesitation/exit_intent on the tenant's own pages
 * (pricing, services) still count; neutral signals on a commerce
 * page (proactive prompt shown, widget opened) still count, as
 * dash1632 documented; store/unknown kinds keep everything.
 */
describe('commerce trigger totals server gate (sup1232)', () => {
  function setup(email: string, businessType?: string) {
    const db = createDatabase(':memory:');
    const users = new UserRepository(db);
    const tenants = new TenantRepository(db);
    const owner = users.create({ email, password: 'password123', name: 'Owner' });
    const tenantId = tenants.create({ name: 'Co', ownerId: owner.id }).id;
    if (businessType) {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
         VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
      ).run(tenantId, businessType, now, now);
    }
    const send = (sessionKey: string, events: any[]) => {
      const validated = validateVisitorBatch(
        { consent: 'not_denied', sessionKey, events }, tenantId,
      );
      expect(validated.ok).toBe(true);
      if (!validated.ok) throw new Error(validated.error);
      return recordVisitorEvents(db as any, tenantId, validated.batch);
    };
    // Commerce-only session: stray shop/cart pages only, with the
    // two trigger signals the widget fires there.
    send('sess_commerce_triggers', [
      { type: 'page_view', path: '/shop', seq: 1 },
      { type: 'hesitation', path: '/shop', dwellMs: 30_000, seq: 2 },
      { type: 'page_view', path: '/cart', seq: 3 },
      { type: 'exit_intent', path: '/cart', dwellMs: 45_000, seq: 4 },
    ]);
    // Own visitor: hesitation on pricing and exit intent on
    // services are this tenant's own signals.
    send('sess_own_triggers', [
      { type: 'page_view', path: '/pricing', source: 'google', seq: 1 },
      { type: 'hesitation', path: '/pricing', dwellMs: 30_000, seq: 2 },
      { type: 'page_view', path: '/services', seq: 3 },
      { type: 'exit_intent', path: '/services', dwellMs: 20_000, seq: 4 },
    ]);
    // Neutral signals on a commerce page: a help prompt shown and
    // the chat opened there are explained by their own rows.
    send('sess_neutral_commerce', [
      { type: 'page_view', path: '/shop', seq: 1 },
      { type: 'proactive_shown', path: '/shop', trigger: 'hesitation', variant: 'a', seq: 2 },
      { type: 'widget_open', path: '/shop', seq: 3 },
    ]);
    return { db, tenantId };
  }

  it('clinic/SaaS: commerce-page hesitation/exit_intent do not inflate totals; own triggers and neutral signals still count', () => {
    for (const [email, kind] of [
      ['trig-clinic@test.example', 'clinic'],
      ['trig-saas@test.example', 'saas'],
    ] as const) {
      const { db, tenantId } = setup(email, kind);
      try {
        const summary = getVisitorFunnelSummary(db as any, tenantId, 30, new Date(), { compare: true });
        const stage = (type: string) => summary.stages.find((x) => x.type === type);
        // Only the own visitor + the neutral-signal session.
        expect(summary.totalSessions).toBe(2);
        expect(summary.comparison?.current.totalSessions).toBe(2);
        const today = summary.dailySessions[summary.dailySessions.length - 1];
        expect(today).toMatchObject({ sessions: 2, pageViews: 2 });
        // Trigger stages count own pages only (pricing/services).
        expect(stage('hesitation')).toMatchObject({ events: 1, sessions: 1 });
        expect(stage('exit_intent')).toMatchObject({ events: 1, sessions: 1 });
        expect(summary.comparison?.stageDeltas.find((d) => d.type === 'hesitation')?.sessionsDelta).toBe(1);
        // Neutral signals on the commerce page are untouched.
        expect(stage('proactive_shown')).toMatchObject({ events: 1, sessions: 1 });
        expect(stage('widget_open')).toMatchObject({ events: 1, sessions: 1 });
        expect(summary.proactive.shown).toBe(1);
      } finally {
        db.close();
      }
    }
  });

  it('store/unknown: commerce-page triggers keep counting (recorded-data rescue)', () => {
    for (const [email, kind] of [
      ['trig-store@test.example', 'ecommerce'],
      ['trig-unknown@test.example', undefined],
    ] as const) {
      const { db, tenantId } = setup(email, kind);
      try {
        const summary = getVisitorFunnelSummary(db as any, tenantId, 30, new Date(), { compare: true });
        const stage = (type: string) => summary.stages.find((x) => x.type === type);
        expect(summary.totalSessions).toBe(3);
        expect(stage('hesitation')).toMatchObject({ events: 2, sessions: 2 });
        expect(stage('exit_intent')).toMatchObject({ events: 2, sessions: 2 });
      } finally {
        db.close();
      }
    }
  });
});
