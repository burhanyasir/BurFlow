import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

/**
 * dash0632 — the recorded-stage scan cut the freshest recorded
 * outcome first, and the owner note said the opposite.
 *
 * The booking/purchase recorded counts scan the newest 5000 leads
 * matching (created_at >= since OR updated_at >= since), and the
 * shared owner note (dash0753) tells the owner the counts "cover
 * only the newest 5,000 of N leads active in this period". But the
 * scan ordered by created_at DESC, so it kept the newest-CREATED
 * leads: a sale recorded today on a 60-day-old lead (updateLead
 * bumps updated_at, recordedAt is today — the normal record-a-sale
 * flow) was the first row cut once 5000 in-window leads existed,
 * while leads created early in the window and untouched since kept
 * their scan slots. Bought read 0 on the exact day the owner
 * recorded the sale, under a note claiming newest-active coverage.
 * Same for a booking requested today on an old lead.
 *
 * Fix class: order the bounded scan by activity (updated_at DESC,
 * created_at DESC tie-break) so scanned really is the newest
 * active leads the note names, on every kind (store bought,
 * clinic/SaaS booking, unknown both). Counts, scanned/total and
 * the truncation flag are unchanged in shape.
 */
function mkTenant(db: any, email: string, businessType: string) {
  const users = new UserRepository(db);
  const tenants = new TenantRepository(db);
  const owner = users.create({ email, password: 'password123', name: 'Dash 0632' });
  const tenantId = tenants.create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

/** 5000 filler leads created+updated early in the window, untouched since. */
function seedFillers(db: any, tenantId: string, now: Date) {
  const insert = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, '{}', ?, ?)`,
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < 5000; i += 1) {
      const at = new Date(now.getTime() - 2 * 86_400_000 + i * 1000).toISOString();
      insert.run(`filler-${tenantId}-${i}`, tenantId, `sess-${i}`, `f${i}@example.com`, at, at);
    }
  });
  tx();
}

function seedOldLeadWithFreshOutcome(db: any, tenantId: string, now: Date, metadata: any) {
  const created = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `old-${tenantId}`, tenantId, 'sess-old', 'old@example.com',
    JSON.stringify(metadata), created, now.toISOString(),
  );
}

describe('recorded scan keeps newest-active leads (dash0632)', () => {
  it('store: a sale recorded today on a 60-day-old lead survives the 5000 cap', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0632-store@test.example', 'pet');
      seedFillers(db, tenantId, now);
      seedOldLeadWithFreshOutcome(db, tenantId, now, {
        revenue: { amount: 59.95, currency: 'AUD', recordedAt: now.toISOString() },
      });
      const funnel: any = getVisitorFunnelSummary(db as any, tenantId, 30, now).engagementFunnel;
      expect(funnel.recordedTruncated).toBe(true);
      expect(funnel.recordedScannedLeads).toBe(5000);
      expect(funnel.recordedTotalLeads).toBe(5001);
      expect(funnel.stages.find((s: any) => s.type === 'purchase')?.count).toBe(1);
      // Per-type gate unchanged: a known store gets no booking stage.
      expect(funnel.stages.find((s: any) => s.type === 'booking')).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('clinic: a booking requested today on a 60-day-old lead survives the 5000 cap', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0632-clinic@test.example', 'clinic');
      seedFillers(db, tenantId, now);
      seedOldLeadWithFreshOutcome(db, tenantId, now, {
        bookingRequests: [{
          id: 'bk-fresh', kind: 'appointment', status: 'confirmed',
          requestedAt: now.toISOString(),
        }],
      });
      const funnel: any = getVisitorFunnelSummary(db as any, tenantId, 30, now).engagementFunnel;
      expect(funnel.recordedTruncated).toBe(true);
      expect(funnel.stages.find((s: any) => s.type === 'booking')?.count).toBe(1);
      // Per-type gate unchanged: a clinic gets no purchase stage.
      expect(funnel.stages.find((s: any) => s.type === 'purchase')).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('unknown kind: fresh sale and booking on old leads both survive (recorded-data rescue)', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0632-unknown@test.example', 'generic');
      seedFillers(db, tenantId, now);
      seedOldLeadWithFreshOutcome(db, tenantId, now, {
        revenue: { amount: 59.95, currency: 'AUD', recordedAt: now.toISOString() },
        bookingRequests: [{
          id: 'bk-fresh', kind: 'appointment', status: 'confirmed',
          requestedAt: now.toISOString(),
        }],
      });
      const funnel: any = getVisitorFunnelSummary(db as any, tenantId, 30, now).engagementFunnel;
      expect(funnel.stages.find((s: any) => s.type === 'purchase')?.count).toBe(1);
      expect(funnel.stages.find((s: any) => s.type === 'booking')?.count).toBe(1);
    } finally {
      db.close();
    }
  });

  it('guard: under the cap nothing changes — old-lead outcome counted, no truncation flag', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0632-guard@test.example', 'pet');
      seedOldLeadWithFreshOutcome(db, tenantId, now, {
        revenue: { amount: 59.95, currency: 'AUD', recordedAt: now.toISOString() },
      });
      const funnel: any = getVisitorFunnelSummary(db as any, tenantId, 30, now).engagementFunnel;
      expect(funnel.recordedTruncated).toBe(false);
      expect(funnel.recordedScannedLeads).toBe(1);
      expect(funnel.recordedTotalLeads).toBe(1);
      expect(funnel.stages.find((s: any) => s.type === 'purchase')?.count).toBe(1);
    } finally {
      db.close();
    }
  });
});
