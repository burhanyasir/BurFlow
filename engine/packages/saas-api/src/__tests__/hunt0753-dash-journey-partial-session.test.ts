import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * hunt0753 DASHBOARD — journey-scan partial sessions under the
 * 20,000-event cap (candidate (a) from integrate-0653).
 *
 * hunt0953 made the bounded journey scan honest about coverage
 * (scanned/total + owner note), but the counts themselves still
 * fabricated: the scan keeps the NEWEST 20,000 page_view/page_exit
 * events, so a session that started before the cut and continued
 * after it entered entryPages/topJourneys from its first SCANNED
 * view — a mid-journey page presented as the landing page and a
 * truncated journey presented as the whole journey. The owner note
 * only said counts "may be lower", which does not cover a landing
 * page the visitor never landed on. Visitor page-from/to is the
 * main product surface, so a partial session must contribute to
 * none of entry/exit/journeys (counts read lower, as the note
 * says) while complete scanned sessions keep counting exactly.
 */
function mkTenant(db: any, email: string, businessType = 'ecommerce') {
  const owner = new UserRepository(db).create({ email, password: 'password123', name: 'Hunt 0753' });
  const tenantId = new TenantRepository(db).create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

function seedEvent(db: any, tenantId: string, id: string, event: string, props: any, at: string) {
  db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, tenantId, event, JSON.stringify(props), at);
}

function seedFiller(db: any, tenantId: string, count: number, at: string, idPrefix = 'm-filler') {
  const insert = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      insert.run(
        `${idPrefix}-${String(i).padStart(6, '0')}`, tenantId, 'visitor_page_view',
        JSON.stringify({ sessionHash: 'filler-session', path: '/filler', pageType: 'other', seq: i + 1 }),
        at,
      );
    }
  });
  tx();
}

const paths = (rows: any[]) => rows.map((r) => r.path);

describe('journey-scan partial sessions (hunt0753)', () => {
  it('session spanning the 20k cut: no fabricated landing/journey/exit, complete sessions exact', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0753-partial@test.example');
      const t0 = new Date(now.getTime() - 2 * 86_400_000).toISOString();
      const t1 = new Date(now.getTime() - 86_400_000).toISOString();
      const t2 = new Date(now.getTime() - 3_600_000).toISOString();
      // Victim landed on /campaign-landing (oldest event, the one
      // the cap cuts), then viewed and left from /pricing.
      seedEvent(db, tenantId, 'victim-1', 'visitor_page_view',
        { sessionHash: 'victim', path: '/campaign-landing', pageType: 'other', seq: 1 }, t0);
      seedEvent(db, tenantId, 'victim-2', 'visitor_page_view',
        { sessionHash: 'victim', path: '/pricing', pageType: 'pricing', seq: 2 }, t2);
      seedEvent(db, tenantId, 'victim-3', 'visitor_page_exit',
        { sessionHash: 'victim', path: '/pricing', pageType: 'pricing', seq: 3 }, t2);
      // Complete scanned session.
      seedEvent(db, tenantId, 'complete-1', 'visitor_page_view',
        { sessionHash: 'complete', path: '/complete-home', pageType: 'home', seq: 1 }, t2);
      seedEvent(db, tenantId, 'complete-2', 'visitor_page_view',
        { sessionHash: 'complete', path: '/complete-next', pageType: 'other', seq: 2 }, t2);
      seedEvent(db, tenantId, 'complete-3', 'visitor_page_exit',
        { sessionHash: 'complete', path: '/complete-next', pageType: 'other', seq: 3 }, t2);
      // 6 + 19,995 = 20,001 total; newest 20,000 scanned cuts only
      // the victim landing view.
      seedFiller(db, tenantId, 19_995, t1);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.journeysTruncated).toBe(true);
      expect(summary.journeysScannedEvents).toBe(20_000);
      expect(summary.journeysTotalEvents).toBe(20_001);
      // /pricing was never a landing page; the partial session is
      // left out instead of shown from the middle.
      expect(paths(summary.entryPages)).not.toContain('/pricing');
      expect(paths(summary.entryPages)).not.toContain('/campaign-landing');
      expect(paths(summary.entryPages)).toContain('/complete-home');
      expect(paths(summary.entryPages)).toContain('/filler');
      expect(summary.topJourneys.map((j: any) => j.journey)).not.toContain('/pricing');
      expect(summary.topJourneys.some((j: any) => j.journey.includes('/pricing'))).toBe(false);
      expect(summary.topJourneys.map((j: any) => j.journey))
        .toContain('/complete-home → /complete-next');
      expect(paths(summary.exitPages)).not.toContain('/pricing');
      expect(paths(summary.exitPages)).toContain('/complete-next');
      // Owner note names the exclusion, not just lower counts.
      const note = (visitorCore as any).visitorTruncationNote(summary);
      expect(note).toContain('20,000');
      expect(note.toLowerCase()).toContain('left out');
    } finally {
      db.close();
    }
  });

  it('boundary tie: cut event sharing the boundary timestamp still marks its session partial', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0753-tie@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      // Every event shares one timestamp, so the cap boundary falls
      // inside the tie: the victim landing (lowest id) is the one
      // event cut, its /pricing view stays scanned.
      seedEvent(db, tenantId, 'a-victim-landing', 'visitor_page_view',
        { sessionHash: 'victim', path: '/campaign-landing', pageType: 'other', seq: 1 }, at);
      seedEvent(db, tenantId, 'z-victim-pricing', 'visitor_page_view',
        { sessionHash: 'victim', path: '/pricing', pageType: 'pricing', seq: 2 }, at);
      seedEvent(db, tenantId, 'z-complete-home', 'visitor_page_view',
        { sessionHash: 'complete', path: '/complete-home', pageType: 'home', seq: 1 }, at);
      seedFiller(db, tenantId, 19_998, at);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.journeysTruncated).toBe(true);
      expect(summary.journeysScannedEvents).toBe(20_000);
      expect(summary.journeysTotalEvents).toBe(20_001);
      expect(paths(summary.entryPages)).not.toContain('/pricing');
      expect(paths(summary.entryPages)).toContain('/complete-home');
      expect(summary.topJourneys.some((j: any) => j.journey.includes('/pricing'))).toBe(false);
    } finally {
      db.close();
    }
  });

  it('clinic: partial session neither leaks its commerce leg nor promotes its next own page', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0753-clinic@test.example', 'clinic');
      const t0 = new Date(now.getTime() - 2 * 86_400_000).toISOString();
      const t1 = new Date(now.getTime() - 86_400_000).toISOString();
      const t2 = new Date(now.getTime() - 3_600_000).toISOString();
      seedEvent(db, tenantId, 'victim-1', 'visitor_page_view',
        { sessionHash: 'victim', path: '/services', pageType: 'other', seq: 1 }, t0);
      seedEvent(db, tenantId, 'victim-2', 'visitor_page_view',
        { sessionHash: 'victim', path: '/shop', pageType: 'product', seq: 2 }, t2);
      seedEvent(db, tenantId, 'victim-3', 'visitor_page_view',
        { sessionHash: 'victim', path: '/appointment', pageType: 'other', seq: 3 }, t2);
      seedEvent(db, tenantId, 'complete-1', 'visitor_page_view',
        { sessionHash: 'complete', path: '/services', pageType: 'other', seq: 1 }, t2);
      seedFiller(db, tenantId, 19_997, t1);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.journeysTruncated).toBe(true);
      // Only the complete clinic session lands on /services; the
      // partial one adds no /appointment landing and no journey.
      const services = summary.entryPages.find((r: any) => r.path === '/services');
      expect(services?.sessions).toBe(1);
      expect(paths(summary.entryPages)).not.toContain('/appointment');
      expect(paths(summary.entryPages)).not.toContain('/shop');
      expect(summary.topJourneys.some((j: any) => j.journey.includes('/appointment'))).toBe(false);
      expect(summary.topJourneys.some((j: any) => j.journey.includes('/shop'))).toBe(false);
    } finally {
      db.close();
    }
  });

  it('exactly at the cap: nothing cut, the oldest landing still counts', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0753-exact@test.example');
      const t0 = new Date(now.getTime() - 2 * 86_400_000).toISOString();
      const t1 = new Date(now.getTime() - 86_400_000).toISOString();
      const t2 = new Date(now.getTime() - 3_600_000).toISOString();
      seedEvent(db, tenantId, 'victim-1', 'visitor_page_view',
        { sessionHash: 'victim', path: '/campaign-landing', pageType: 'other', seq: 1 }, t0);
      seedEvent(db, tenantId, 'victim-2', 'visitor_page_view',
        { sessionHash: 'victim', path: '/pricing', pageType: 'pricing', seq: 2 }, t2);
      seedFiller(db, tenantId, 19_998, t1);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.journeysTruncated).toBe(false);
      expect(paths(summary.entryPages)).toContain('/campaign-landing');
      expect(summary.topJourneys.map((j: any) => j.journey))
        .toContain('/campaign-landing → /pricing');
    } finally {
      db.close();
    }
  });

  it('under the cap: entry/journey/exit unchanged', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'hunt0753-small@test.example');
      const at = new Date(now.getTime() - 3_600_000).toISOString();
      seedEvent(db, tenantId, 's-1', 'visitor_page_view',
        { sessionHash: 's1', path: '/campaign-landing', pageType: 'other', seq: 1 }, at);
      seedEvent(db, tenantId, 's-2', 'visitor_page_view',
        { sessionHash: 's1', path: '/pricing', pageType: 'pricing', seq: 2 }, at);
      seedEvent(db, tenantId, 's-3', 'visitor_page_exit',
        { sessionHash: 's1', path: '/pricing', pageType: 'pricing', seq: 3 }, at);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.journeysTruncated).toBe(false);
      expect(paths(summary.entryPages)).toEqual(['/campaign-landing']);
      expect(summary.topJourneys).toEqual([{ journey: '/campaign-landing → /pricing', sessions: 1 }]);
      expect(paths(summary.exitPages)).toEqual(['/pricing']);
      expect((visitorCore as any).visitorTruncationNote(summary)).toBeNull();
    } finally {
      db.close();
    }
  });
});
