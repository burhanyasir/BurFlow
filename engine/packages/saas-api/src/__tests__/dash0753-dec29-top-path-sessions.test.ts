import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

/**
 * dash0753-dec29 — topPaths "visits" double-counts one visitor whose
 * views merge into one page from several raw groups.
 *
 * topPaths groups by the RAW stored (path, pageType), then merges
 * groups that redact/derive to the same page (fe0353 token variants,
 * dash0353 stored-pageType variants) by SUMMING each group's
 * COUNT(DISTINCT sessionHash). That sum is exact only when the
 * variants belong to different visitors. One visitor who opened two
 * reset/magic links in one session (/reset/<hex1>, /reset/<hex2>
 * stored pre-fe0353), or viewed /services before and after the
 * widget update that fixed its stored pageType, is counted as two
 * visits to the merged page — the owner view renders
 * "2 views · 2 visits" for a single visit, and the page's visits
 * can exceed totalSessions itself. Views stay exact; sessions must
 * be the distinct union across the merged groups.
 */
function seed() {
  const db = createDatabase(':memory:');
  const users = new UserRepository(db);
  const tenants = new TenantRepository(db);
  const mk = (email: string, businessType: string) => {
    const owner = users.create({ email, password: 'password123', name: email });
    const tenantId = tenants.create({ name: email, ownerId: owner.id }).id;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
       VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
    ).run(tenantId, businessType, now, now);
    return tenantId;
  };
  let n = 0;
  const view = (tenantId: string, props: Record<string, unknown>) => {
    n += 1;
    db.prepare(
      'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
    ).run(
      `dash0753dec29-${n}`, tenantId, 'visitor_page_view',
      JSON.stringify(props),
      new Date(Date.now() - (1000 - n) * 1000).toISOString(),
    );
  };
  return { db, mk, view };
}

const HEX1 = '9f2ac41bd807e6a35c19f04d72be881a';
const HEX2 = '51bd09e27ac44f10b8d63e90aa17c2f4';

describe('dash0753-dec29 topPaths merged-page sessions are distinct visitors', () => {
  it('one visitor, two token variants of one page: 2 views, 1 visit', () => {
    const { db, mk, view } = seed();
    try {
      const storeId = mk('dash0753dec29-a@test.example', 'ecommerce');
      view(storeId, { path: `/reset/${HEX1}`, pageType: 'other', sessionHash: 'sess-a', seq: 1 });
      view(storeId, { path: `/reset/${HEX2}`, pageType: 'other', sessionHash: 'sess-a', seq: 2 });
      const summary = getVisitorFunnelSummary(db as any, storeId, 30);
      expect(summary.totalSessions).toBe(1);
      const reset = summary.topPaths.find((p) => p.path === '/reset/:redacted');
      expect(reset?.views).toBe(2);
      expect(reset?.sessions).toBe(1);
    } finally {
      db.close();
    }
  });

  it('one visitor, same page stored under two pageTypes: 1 visit', () => {
    const { db, mk, view } = seed();
    try {
      const storeId = mk('dash0753dec29-b@test.example', 'ecommerce');
      view(storeId, { path: '/services', pageType: 'cart', sessionHash: 'sess-a', seq: 1 });
      view(storeId, { path: '/services', pageType: 'other', sessionHash: 'sess-a', seq: 2 });
      const summary = getVisitorFunnelSummary(db as any, storeId, 30);
      const services = summary.topPaths.find((p) => p.path === '/services');
      expect(services?.views).toBe(2);
      expect(services?.sessions).toBe(1);
    } finally {
      db.close();
    }
  });

  it('overlap plus a second visitor: union, not sum', () => {
    const { db, mk, view } = seed();
    try {
      const storeId = mk('dash0753dec29-c@test.example', 'ecommerce');
      view(storeId, { path: `/reset/${HEX1}`, pageType: 'other', sessionHash: 'sess-a', seq: 1 });
      view(storeId, { path: `/reset/${HEX2}`, pageType: 'other', sessionHash: 'sess-a', seq: 2 });
      view(storeId, { path: `/reset/${HEX1}`, pageType: 'other', sessionHash: 'sess-b', seq: 1 });
      const summary = getVisitorFunnelSummary(db as any, storeId, 30);
      const reset = summary.topPaths.find((p) => p.path === '/reset/:redacted');
      expect(reset?.views).toBe(3);
      expect(reset?.sessions).toBe(2);
    } finally {
      db.close();
    }
  });

  it('plain page: distinct visitors exact, hashless legacy view adds no visit', () => {
    const { db, mk, view } = seed();
    try {
      const storeId = mk('dash0753dec29-d@test.example', 'ecommerce');
      view(storeId, { path: '/pricing', pageType: 'pricing', sessionHash: 'sess-a', seq: 1 });
      view(storeId, { path: '/pricing', pageType: 'pricing', sessionHash: 'sess-b', seq: 1 });
      view(storeId, { path: '/pricing', pageType: 'pricing', sessionHash: 'sess-b', seq: 2 });
      view(storeId, { path: '/pricing', pageType: 'pricing', seq: 1 });
      const summary = getVisitorFunnelSummary(db as any, storeId, 30);
      const pricing = summary.topPaths.find((p) => p.path === '/pricing');
      expect(pricing?.views).toBe(4);
      expect(pricing?.sessions).toBe(2);
    } finally {
      db.close();
    }
  });

  it('clinic gate unchanged: merged commerce page never surfaces', () => {
    const { db, mk, view } = seed();
    try {
      const clinicId = mk('dash0753dec29-e@test.example', 'clinic');
      view(clinicId, { path: '/cart', pageType: 'home', sessionHash: 'sess-a', seq: 1 });
      view(clinicId, { path: '/services', pageType: 'cart', sessionHash: 'sess-a', seq: 2 });
      view(clinicId, { path: '/services', pageType: 'other', sessionHash: 'sess-a', seq: 3 });
      const summary = getVisitorFunnelSummary(db as any, clinicId, 30);
      expect(summary.topPaths.map((p) => p.path)).toEqual(['/services']);
      expect(summary.topPaths[0]?.sessions).toBe(1);
    } finally {
      db.close();
    }
  });
});
