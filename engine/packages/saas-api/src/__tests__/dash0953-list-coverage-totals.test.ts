import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash0953 — entry/exit/journey presentation-cut honesty (API half).
 *
 * The summary ships only the top 10 entry pages, top 10 exit pages,
 * top 10 most-viewed pages and top 8 journeys, and the dashboard
 * slices again to 5/3 (journeys 4/3) under headings that read as
 * the complete list. Sources already ship sourcesTotalGroups so
 * the panel can say "top N of M"; these four lists shipped no
 * total at all, so no honest coverage note was even possible.
 *
 * Fix: ship entryPagesTotal / exitPagesTotal / topJourneysTotal /
 * topPathsTotal — distinct counts after the same per-kind commerce
 * gate the lists themselves use, so a clinic's gated cart/checkout
 * pages are in neither the list nor its total (no count leak).
 */
function mkTenant(db: any, email: string, businessType = 'ecommerce') {
  const owner = new UserRepository(db).create({ email, password: 'password123', name: 'Dash 0953' });
  const tenantId = new TenantRepository(db).create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

function seedSessions(db: any, tenantId: string, paths: string[], prefix: string) {
  paths.forEach((path, i) => {
    const validated = validateVisitorBatch(
      {
        consent: 'not_denied',
        sessionKey: `${prefix}_sess_${i}`,
        events: [
          { type: 'page_view', path, seq: 1 },
          { type: 'page_exit', path, dwellMs: 20_000, seq: 2 },
        ],
      },
      tenantId,
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error(validated.error);
    recordVisitorEvents(db as any, tenantId, validated.batch);
  });
}

const topics = (n: number) => Array.from({ length: n }, (_, i) => `/topic-${i}`);

describe('visitor list coverage totals (dash0953)', () => {
  it('past the presentation caps: shipped lists stay capped, totals name the real distinct counts', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'dash0953-store@test.example');
      seedSessions(db, tenantId, topics(12), 'store');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.entryPages).toHaveLength(10);
      expect(summary.entryPagesTotal).toBe(12);
      expect(summary.exitPages).toHaveLength(10);
      expect(summary.exitPagesTotal).toBe(12);
      expect(summary.topPaths).toHaveLength(10);
      expect(summary.topPathsTotal).toBe(12);
      expect(summary.topJourneys).toHaveLength(8);
      expect(summary.topJourneysTotal).toBe(12);
    } finally {
      db.close();
    }
  });

  it('complete lists: totals equal the shipped lengths, nothing implied cut', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'dash0953-small@test.example');
      seedSessions(db, tenantId, topics(3), 'small');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.entryPagesTotal).toBe(3);
      expect(summary.exitPagesTotal).toBe(3);
      expect(summary.topPathsTotal).toBe(3);
      expect(summary.topJourneysTotal).toBe(3);
    } finally {
      db.close();
    }
  });

  it('per-kind gate: clinic totals exclude gated commerce pages, lists name none', () => {
    const db = createDatabase(':memory:');
    try {
      const tenantId = mkTenant(db, 'dash0953-clinic@test.example', 'clinic');
      seedSessions(db, tenantId, [...topics(12), '/cart', '/checkout', '/products/vest'], 'clinic');
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.entryPagesTotal).toBe(12);
      expect(summary.exitPagesTotal).toBe(12);
      expect(summary.topPathsTotal).toBe(12);
      expect(summary.topJourneysTotal).toBe(12);
      const named = JSON.stringify([
        summary.entryPages, summary.exitPages, summary.topPaths, summary.topJourneys,
      ]);
      expect(named).not.toContain('/cart');
      expect(named).not.toContain('/checkout');
      expect(named).not.toContain('/products/vest');
    } finally {
      db.close();
    }
  });
});
