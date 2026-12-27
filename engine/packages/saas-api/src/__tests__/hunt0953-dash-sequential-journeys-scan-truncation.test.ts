import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * hunt0953 DASHBOARD — sequential/journeys 20,000-event scan
 * truncation honesty (the remaining twin of dash0753's recorded
 * scan and sup0832's order-feed scans).
 *
 * getVisitorFunnelSummary runs two more bounded scans — the
 * journey scan (newest 20,000 page_view/page_exit events behind
 * entry/exit/top-journeys) and the sequential scan (newest 20,000
 * funnel-step events behind the sequential + engagement funnels) —
 * but only shipped booleans derived from `rows.length >= 20000`.
 * Exactly 20,000 events, nothing cut, therefore flagged truncated
 * on either scan, and past the cap the shared owner note could
 * only say counts "cover only the newest visitor activity" with
 * no scanned/total and no way to tell which surface was partial.
 *
 * Fix class mirrors dash0753/sup0832: each scan counts its exact
 * predicate, truncated is total > scanned, the summary (and the
 * engagement funnel, which repeats the sequential flag) ships
 * scanned/total, and the shared visitorTruncationNote names each
 * scan's coverage separately; legacy payloads without numbers
 * stay honest without inventing any, complete data is silent.
 */
function mkTenant(db: any, email: string, businessType = 'ecommerce') {
  const owner = new UserRepository(db).create({ email, password: 'password123', name: 'Hunt 0953' });
  const tenantId = new TenantRepository(db).create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

function seedPageViews(db: any, tenantId: string, count: number, at: string, prefix: string) {
  const insert = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      insert.run(
        `${prefix}-${i}`, tenantId, 'visitor_page_view',
        JSON.stringify({ sessionHash: 'hunt0953-session', path: '/', pageType: 'home', seq: i + 1 }),
        at,
      );
    }
  });
  tx();
}

function seedEvent(db: any, tenantId: string, id: string, event: string, props: any, at: string) {
  db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, tenantId, event, JSON.stringify(props), at);
}

describe('sequential/journeys scan truncation honesty (hunt0953)', () => {
  it('exactly 20,000 page views: nothing was cut, so neither scan flags truncated', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0953-exact@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      seedPageViews(db, tenantId, 20_000, at, 'exact');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.sequentialTruncated).toBe(false);
      expect(summary.sequentialScannedEvents).toBe(20_000);
      expect(summary.sequentialTotalEvents).toBe(20_000);
      expect(summary.journeysTruncated).toBe(false);
      expect(summary.journeysScannedEvents).toBe(20_000);
      expect(summary.journeysTotalEvents).toBe(20_000);
      expect(summary.engagementFunnel.sequentialTruncated).toBe(false);
      expect(summary.engagementFunnel.sequentialScannedEvents).toBe(20_000);
      expect(summary.engagementFunnel.sequentialTotalEvents).toBe(20_000);
      // Complete data: the shared owner note stays silent.
      expect((visitorCore as any).visitorTruncationNote(summary)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('past the cap: both scans truncated with scanned/total', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0953-over@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      seedPageViews(db, tenantId, 20_001, at, 'over');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.sequentialTruncated).toBe(true);
      expect(summary.sequentialScannedEvents).toBe(20_000);
      expect(summary.sequentialTotalEvents).toBe(20_001);
      expect(summary.journeysTruncated).toBe(true);
      expect(summary.journeysScannedEvents).toBe(20_000);
      expect(summary.journeysTotalEvents).toBe(20_001);
      expect(summary.engagementFunnel.sequentialTruncated).toBe(true);
      expect(summary.engagementFunnel.sequentialScannedEvents).toBe(20_000);
      expect(summary.engagementFunnel.sequentialTotalEvents).toBe(20_001);
    } finally {
      db.close();
    }
  });

  it('scan totals follow each exact predicate, incl. the booking/SaaS own-signal gate on the sequential scan only', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0953-clinic@test.example', 'clinic');
      const otherId = mkTenant(db, 'hunt0953-other@test.example', 'clinic');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      const oldAt = new Date(now.getTime() - 60 * 86_400_000).toISOString();
      const own = { sessionHash: 's1', path: '/services', pageType: 'other', seq: 1 };
      // Journey scan (page_view/page_exit, no own-signal gate — the
      // commerce leg is marked '…' in code): 2 own views + 2 own
      // exits + 1 commerce view = 5.
      seedEvent(db, tenantId, 'j-view-1', 'visitor_page_view', own, at);
      seedEvent(db, tenantId, 'j-view-2', 'visitor_page_view', { ...own, seq: 3 }, at);
      seedEvent(db, tenantId, 'j-exit-1', 'visitor_page_exit', { ...own, seq: 2 }, at);
      seedEvent(db, tenantId, 'j-exit-2', 'visitor_page_exit', { ...own, seq: 4 }, at);
      seedEvent(db, tenantId, 'j-shop', 'visitor_page_view',
        { sessionHash: 's1', path: '/shop', pageType: 'product', seq: 5 }, at);
      // Sequential scan (funnel steps, own-signal gate for a clinic):
      // 2 own views + widget_open + message_sent = 4. The commerce
      // view and the product_view are gated out before the cap, and
      // page exits are not funnel steps.
      seedEvent(db, tenantId, 's-open', 'visitor_widget_open', { sessionHash: 's1', seq: 6 }, at);
      seedEvent(db, tenantId, 's-msg', 'visitor_message_sent', { sessionHash: 's1', seq: 7 }, at);
      seedEvent(db, tenantId, 's-product', 'visitor_product_view',
        { sessionHash: 's1', path: '/shop', pageType: 'product', seq: 8 }, at);
      // In neither scan: another tenant, pre-window, non-step event.
      seedEvent(db, otherId, 'x-other', 'visitor_page_view', own, at);
      seedEvent(db, tenantId, 'x-old', 'visitor_page_view', own, oldAt);
      seedEvent(db, tenantId, 'x-hesitation', 'visitor_hesitation', { sessionHash: 's1', seq: 9 }, at);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.journeysTruncated).toBe(false);
      expect(summary.journeysScannedEvents).toBe(5);
      expect(summary.journeysTotalEvents).toBe(5);
      expect(summary.sequentialTruncated).toBe(false);
      expect(summary.sequentialScannedEvents).toBe(4);
      expect(summary.sequentialTotalEvents).toBe(4);
      expect(summary.engagementFunnel.sequentialScannedEvents).toBe(4);
      expect(summary.engagementFunnel.sequentialTotalEvents).toBe(4);
    } finally {
      db.close();
    }
  });

  it('shared owner note: each scan named with its own scanned/total, legacy invents nothing, silent when complete', () => {
    const note = (visitorCore as any).visitorTruncationNote;
    expect(typeof note).toBe('function');

    const sequential = note({
      sequentialTruncated: true, sequentialScannedEvents: 20_000, sequentialTotalEvents: 25_001,
    });
    expect(sequential).toContain('20,000');
    expect(sequential).toContain('25,001');
    expect(sequential.toLowerCase()).toContain('step');

    const journeys = note({
      journeysTruncated: true, journeysScannedEvents: 20_000, journeysTotalEvents: 31_000,
    });
    expect(journeys).toContain('20,000');
    expect(journeys).toContain('31,000');
    expect(journeys.toLowerCase()).toContain('journey');

    // Both cut: both coverages named, neither swallowed by the other.
    const both = note({
      sequentialTruncated: true, sequentialScannedEvents: 20_000, sequentialTotalEvents: 25_001,
      journeysTruncated: true, journeysScannedEvents: 20_000, journeysTotalEvents: 31_000,
    });
    expect(both).toContain('25,001');
    expect(both).toContain('31,000');

    // Engagement-funnel copy of the sequential numbers is honoured
    // when the top-level fields are absent.
    const viaFunnel = note({
      engagementFunnel: {
        sequentialTruncated: true, sequentialScannedEvents: 20_000, sequentialTotalEvents: 22_500,
      },
    });
    expect(viaFunnel).toContain('20,000');
    expect(viaFunnel).toContain('22,500');

    // Legacy payloads without numbers: still honest, invent nothing.
    for (const legacy of [note({ sequentialTruncated: true }), note({ journeysTruncated: true })]) {
      expect(legacy).toBeTruthy();
      expect(legacy).not.toMatch(/\d/);
    }

    expect(note({
      sequentialTruncated: false, sequentialScannedEvents: 20_000, sequentialTotalEvents: 20_000,
      journeysTruncated: false, journeysScannedEvents: 20_000, journeysTotalEvents: 20_000,
    })).toBeNull();
  });
});
