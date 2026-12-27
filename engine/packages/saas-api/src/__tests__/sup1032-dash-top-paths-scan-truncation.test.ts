import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * sup1032 DASHBOARD — topPaths bounded-aggregate honesty (the
 * remaining bounded scan after dash0753 recorded, sup0832
 * order-feed and hunt0953 sequential/journeys).
 *
 * Crowd-out audit of the remaining cuts:
 * - sources LIMIT 20: ingest allowlists 17 source buckets, plus
 *   'unknown' for pre-source rows, so at most 18 groups can exist
 *   from ingested data and the LIMIT cannot cut. Only legacy
 *   arbitrary stored source strings could pass 20 groups, and the
 *   cut is ordered by sessions, so it drops the tail only while
 *   each shown sharePct still divides by the exact page-view
 *   session total. No wrong number is shown.
 * - entry/exit top-10, journeys top-8 (and the frontend top-5/4/6
 *   display slices): presentation cuts under "First page / Last
 *   page / Common journeys / Most viewed" headings. Every shown
 *   count is exact within the journey scan, whose own truncation
 *   already ships scanned/total (hunt0953). The tail is absent,
 *   never mislabelled.
 * - topPaths LIMIT 1000 is different: it bounds the raw
 *   (path, page_type) GROUP BY *before* read-side redaction merges
 *   token variants into one page (fe0353). Past 1,000 distinct
 *   groups the ranking silently drops the rest, so a page split
 *   across many address variants can show fewer views than it
 *   really got — or miss the top 10 entirely — with no flag at
 *   all. That is a wrong owner-visible number, not a tail cut.
 *
 * Fix mirrors the dash0753/sup0832/hunt0953 class with the shape
 * an aggregate needs: count the exact grouped predicate (kind
 * gate included, so a clinic's gated commerce pages are in
 * neither scanned nor total), truncated is total > scanned,
 * the summary ships scanned/total groups, and the shared
 * visitorTruncationNote names the coverage; legacy payloads
 * without numbers stay honest without inventing any, complete
 * data is silent.
 */
function mkTenant(db: any, email: string, businessType = 'ecommerce') {
  const owner = new UserRepository(db).create({ email, password: 'password123', name: 'Sup 1032' });
  const tenantId = new TenantRepository(db).create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

function seedDistinctPaths(db: any, tenantId: string, count: number, at: string, prefix: string) {
  const insert = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      insert.run(
        `${prefix}-${i}`, tenantId, 'visitor_page_view',
        JSON.stringify({
          sessionHash: `${prefix}-session-${i}`,
          path: `/page-${String(i).padStart(4, '0')}`,
          pageType: 'other',
          seq: 1,
        }),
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

describe('topPaths bounded-aggregate truncation honesty (sup1032)', () => {
  it('exactly 1,000 distinct page groups: nothing was cut, so no truncated flag', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'sup1032-exact@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      seedDistinctPaths(db, tenantId, 1_000, at, 'exact');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.topPathsTruncated).toBe(false);
      expect(summary.topPathsScannedGroups).toBe(1_000);
      expect(summary.topPathsTotalGroups).toBe(1_000);
      expect(summary.topPaths).toHaveLength(10);
      // Complete data: the shared owner note stays silent.
      expect((visitorCore as any).visitorTruncationNote(summary)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('past the cap: truncated with scanned/total groups, note names the coverage', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'sup1032-over@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      seedDistinctPaths(db, tenantId, 1_001, at, 'over');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.topPathsTruncated).toBe(true);
      expect(summary.topPathsScannedGroups).toBe(1_000);
      expect(summary.topPathsTotalGroups).toBe(1_001);
      const note = (visitorCore as any).visitorTruncationNote(summary);
      expect(note).toContain('1,000');
      expect(note).toContain('1,001');
      expect(note.toLowerCase()).toContain('most-viewed');
    } finally {
      db.close();
    }
  });

  it('group total follows the exact predicate, incl. the booking/SaaS commerce gate', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'sup1032-clinic@test.example', 'clinic');
      const otherId = mkTenant(db, 'sup1032-other@test.example', 'clinic');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      const oldAt = new Date(now.getTime() - 60 * 86_400_000).toISOString();
      // Own groups: /services, /about, and / counted twice under
      // two page types (the GROUP BY is path + page_type) = 4.
      seedEvent(db, tenantId, 'own-1', 'visitor_page_view',
        { sessionHash: 's1', path: '/services', pageType: 'other', seq: 1 }, at);
      seedEvent(db, tenantId, 'own-2', 'visitor_page_view',
        { sessionHash: 's2', path: '/about', pageType: 'other', seq: 1 }, at);
      seedEvent(db, tenantId, 'own-3', 'visitor_page_view',
        { sessionHash: 's3', path: '/', pageType: 'home', seq: 1 }, at);
      seedEvent(db, tenantId, 'own-4', 'visitor_page_view',
        { sessionHash: 's4', path: '/', pageType: 'other', seq: 1 }, at);
      // Gated commerce groups: in neither scanned nor total.
      seedEvent(db, tenantId, 'shop-1', 'visitor_page_view',
        { sessionHash: 's5', path: '/products/a', pageType: 'product', seq: 1 }, at);
      seedEvent(db, tenantId, 'shop-2', 'visitor_page_view',
        { sessionHash: 's6', path: '/cart', pageType: 'cart', seq: 1 }, at);
      // In neither: another tenant, pre-window, non-page-view.
      seedEvent(db, otherId, 'x-other', 'visitor_page_view',
        { sessionHash: 's7', path: '/elsewhere', pageType: 'other', seq: 1 }, at);
      seedEvent(db, tenantId, 'x-old', 'visitor_page_view',
        { sessionHash: 's8', path: '/old-page', pageType: 'other', seq: 1 }, oldAt);
      seedEvent(db, tenantId, 'x-exit', 'visitor_page_exit',
        { sessionHash: 's1', path: '/exit-only', pageType: 'other', seq: 2 }, at);

      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.topPathsTruncated).toBe(false);
      expect(summary.topPathsScannedGroups).toBe(4);
      expect(summary.topPathsTotalGroups).toBe(4);
      expect(summary.topPaths.some((p: any) => p.path.startsWith('/products/'))).toBe(false);
    } finally {
      db.close();
    }
  });

  it('shared owner note: legacy payload invents nothing, complete data silent', () => {
    const note = (visitorCore as any).visitorTruncationNote;
    expect(typeof note).toBe('function');

    const legacy = note({ topPathsTruncated: true });
    expect(legacy).toBeTruthy();
    expect(legacy).not.toMatch(/\d/);
    expect(legacy.toLowerCase()).toContain('most-viewed');

    expect(note({
      topPathsTruncated: false, topPathsScannedGroups: 1_000, topPathsTotalGroups: 1_000,
    })).toBeNull();
  });
});
