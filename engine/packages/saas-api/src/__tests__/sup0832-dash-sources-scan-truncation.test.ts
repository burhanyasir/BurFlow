import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * sup0832 DASHBOARD — visitor-source list truncation honesty.
 *
 * The named order-feed + sequential/journeys 20,000 scans already
 * ship total > scanned with scanned/total in this base (sup0832 /
 * hunt0953), so this is the next candidate from the hunt0753-dash
 * queue: the source mix behind "Where visitors came from".
 *
 * getVisitorFunnelSummary groups page views by stored source
 * bucket and returns only the top 20 groups (LIMIT 20), with each
 * sharePct divided by ALL page-view sessions. Ingest allowlists
 * source buckets today, but legacy/tampered stored rows can carry
 * arbitrary source strings, so past 20 groups the list silently
 * dropped the rest: shown shares summed below 100% under a
 * heading that reads as the whole mix, with no truncated flag and
 * no scanned/total for the owner (or the shared note) to name.
 *
 * Fix class mirrors sup1032 (topPaths): count the exact grouped
 * predicate — own-signal gate included, so a booking/SaaS
 * tenant's gated commerce page views are in neither scanned nor
 * total and their source strings never leak — ship
 * sourcesTruncated/ScannedGroups/TotalGroups with truncated only
 * when total > scanned (exactly 20 groups is complete, no flag),
 * and name the coverage in the shared visitorTruncationNote;
 * legacy payloads without numbers stay honest without inventing
 * any, complete data is silent.
 */
function mkTenant(db: any, email: string, businessType = 'ecommerce') {
  const owner = new UserRepository(db).create({ email, password: 'password123', name: 'Sup 0832' });
  const tenantId = new TenantRepository(db).create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

function seedSources(
  db: any, tenantId: string, count: number, at: string,
  prefix: string, path = '/',
) {
  const insert = db.prepare(
    'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      insert.run(
        `${prefix}-${i}`, tenantId, 'visitor_page_view',
        JSON.stringify({
          sessionHash: `${prefix}-session-${i}`,
          path, pageType: path === '/' ? 'home' : 'product',
          source: `${prefix}-source-${i}`, seq: 1,
        }),
        at,
      );
    }
  });
  tx();
}

describe('visitor source list truncation honesty (sup0832-dash)', () => {
  it('exactly 20 source groups: nothing was cut, so no truncation flag and the note stays silent', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'sup0832-src-exact@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      seedSources(db, tenantId, 20, at, 'exact');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.sources).toHaveLength(20);
      expect(summary.sourcesTruncated).toBe(false);
      expect(summary.sourcesScannedGroups).toBe(20);
      expect(summary.sourcesTotalGroups).toBe(20);
      expect((visitorCore as any).visitorTruncationNote(summary)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('past the cap: truncated with scanned/total, shown shares named as partial', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'sup0832-src-over@test.example');
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      seedSources(db, tenantId, 25, at, 'over');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      expect(summary.sources).toHaveLength(20);
      expect(summary.sourcesTruncated).toBe(true);
      expect(summary.sourcesScannedGroups).toBe(20);
      expect(summary.sourcesTotalGroups).toBe(25);
      const note = (visitorCore as any).visitorTruncationNote(summary);
      expect(note).toContain('20');
      expect(note).toContain('25');
      expect(note.toLowerCase()).toContain('source');
    } finally {
      db.close();
    }
  });

  it('total follows the exact predicate: clinic commerce sources are in neither scanned nor total', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const at = new Date(now.getTime() - 86_400_000).toISOString();
      const oldAt = new Date(now.getTime() - 60 * 86_400_000).toISOString();

      // Clinic: 20 own-page source groups + 5 commerce-page groups.
      // The commerce groups are a store signal: gated out before
      // the cap, so the own list is complete and unflagged, and no
      // commerce source string or count leaks into the coverage.
      const clinicId = mkTenant(db, 'sup0832-src-clinic@test.example', 'clinic');
      seedSources(db, clinicId, 20, at, 'clinic-own');
      seedSources(db, clinicId, 5, at, 'clinic-shop', '/shop');
      seedSources(db, clinicId, 3, oldAt, 'clinic-old');
      const clinic: any = getVisitorFunnelSummary(db as any, clinicId, 30, now);
      expect(clinic.sources).toHaveLength(20);
      expect(clinic.sources.some((s: any) => s.source.startsWith('clinic-shop'))).toBe(false);
      expect(clinic.sourcesTruncated).toBe(false);
      expect(clinic.sourcesScannedGroups).toBe(20);
      expect(clinic.sourcesTotalGroups).toBe(20);

      // Store guard: the same shape counts every group, so the
      // cap really does cut and the flag is honest there.
      const storeId = mkTenant(db, 'sup0832-src-store@test.example', 'ecommerce');
      seedSources(db, storeId, 20, at, 'store-own');
      seedSources(db, storeId, 5, at, 'store-shop', '/shop');
      const store: any = getVisitorFunnelSummary(db as any, storeId, 30, now);
      expect(store.sourcesTruncated).toBe(true);
      expect(store.sourcesScannedGroups).toBe(20);
      expect(store.sourcesTotalGroups).toBe(25);
    } finally {
      db.close();
    }
  });

  it('shared owner note: sources coverage named, legacy invents nothing, silent when complete', () => {
    const note = (visitorCore as any).visitorTruncationNote;
    expect(typeof note).toBe('function');

    const named = note({
      sourcesTruncated: true, sourcesScannedGroups: 20, sourcesTotalGroups: 37,
    });
    expect(named).toContain('20');
    expect(named).toContain('37');
    expect(named.toLowerCase()).toContain('source');

    const legacy = note({ sourcesTruncated: true });
    expect(legacy).toBeTruthy();
    expect(legacy).not.toMatch(/\d/);

    expect(note({
      sourcesTruncated: false, sourcesScannedGroups: 20, sourcesTotalGroups: 20,
    })).toBeNull();
  });
});
