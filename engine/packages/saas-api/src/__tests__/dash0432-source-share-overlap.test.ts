import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  validateVisitorBatch, recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

/**
 * dash0432 — source sharePct must not present a >100% "where they
 * came from" mix. A session whose page views carry more than one
 * source bucket (a legacy/pre-source view reads 'unknown' beside a
 * later 'google' view in the same hashed session; a stored source
 * key lost mid-session re-derives a second bucket) is counted once
 * per bucket, while the share denominator is distinct page-view
 * sessions — so the displayed shares summed past 100% (50+50+50
 * for two visitors) under a heading that reads as a partition.
 * Counts stay exact; the share is null when buckets overlap, the
 * same honesty rule the funnel stages already use instead of a
 * >100% conversion. A clean single-source-per-session mix keeps
 * its exact shares.
 */
describe('source share overlap honesty (dash0432)', () => {
  it('multi-source session: counts exact, sharePct null on every type; clean mix keeps shares', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const mk = (email: string, name: string, businessType: string | undefined, batches: any[]) => {
        const owner = users.create({ email, password: 'password123', name });
        const tenantId = tenants.create({ name, ownerId: owner.id }).id;
        if (businessType) {
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
             VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
          ).run(tenantId, businessType, now, now);
        }
        for (const b of batches) {
          const batch = validateVisitorBatch({ consent: 'not_denied', ...b }, tenantId);
          expect(batch.ok).toBe(true);
          if (batch.ok) recordVisitorEvents(db as any, tenantId, batch.batch);
        }
        return getVisitorFunnelSummary(db as any, tenantId, 30, new Date());
      };
      // Two visitors; visitor A carries google + unknown (second
      // view has no source bucket), visitor B instagram. Own pages
      // only, so the per-type commerce gate changes nothing.
      const overlap = [
        {
          sessionKey: 'sess_src_a',
          events: [
            { type: 'page_view', path: '/', source: 'google', seq: 1 },
            { type: 'page_view', path: '/services', seq: 2 },
          ],
        },
        {
          sessionKey: 'sess_src_b',
          events: [
            { type: 'page_view', path: '/', source: 'instagram', seq: 1 },
          ],
        },
      ];
      const kinds: [string, string | undefined][] = [
        ['store', 'ecommerce'], ['clinic', 'clinic'],
        ['saas', 'saas'], ['unknown', undefined],
      ];
      for (const [label, businessType] of kinds) {
        const summary = mk(
          `src-${label}@test.example`, `Source ${label}`, businessType, overlap,
        );
        // Two page-view sessions, three source attributions.
        expect(summary.stages.find((s) => s.type === 'page_view')?.sessions).toBe(2);
        expect(summary.sources.map((s) => s.source).sort())
          .toEqual(['google', 'instagram', 'unknown']);
        for (const source of summary.sources) {
          expect(source.sessions).toBe(1);
          expect(source.pageViews).toBe(1);
          // Not 50% each (sum 150%): no share is claimed.
          expect(source.sharePct).toBeNull();
        }
      }

      // Guard: one source per session keeps exact reconciling shares.
      const clean = mk('src-clean@test.example', 'Source Clean', 'ecommerce', [
        {
          sessionKey: 'sess_src_c',
          events: [{ type: 'page_view', path: '/', source: 'google', seq: 1 }],
        },
        {
          sessionKey: 'sess_src_d',
          events: [{ type: 'page_view', path: '/', source: 'instagram', seq: 1 }],
        },
      ]);
      expect(clean.sources.map((s) => [s.source, s.sharePct]).sort())
        .toEqual([['google', 50], ['instagram', 50]]);
    } finally {
      db.close();
    }
  });
});
