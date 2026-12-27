import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import * as visitorCore from '../../../../../frontend/src/lib/visitor-insights-core';

/**
 * dash0753 — recorded-stage scan (5000 leads) truncation honesty.
 *
 * The booking/purchase recorded counts come from a bounded scan of
 * the newest 5000 leads active in the window, but the owner surface
 * only got a boolean and rendered "Busy period — these counts may
 * undercount slightly" on both dashboard surfaces. That is not
 * honest at scale (5000 of 100,000 is not "slightly"), it never said
 * how much was scanned out of how much, it implied even the exact
 * lead count was partial, and exactly 5000 leads flagged truncated
 * when nothing was cut. The order-feed cap was also merged into the
 * same boolean, so the owner could not tell which count was partial.
 *
 * Fix class: the summary carries recordedScannedLeads /
 * recordedTotalLeads (total over the exact scan predicate), the
 * flag is total > scanned, order-feed truncation stays on
 * orderFeed.truncated, and one shared frontend note renders
 * scanned/total on both owner surfaces.
 */
const FRONTEND = join(__dirname, '../../../../../frontend/src');

function seedLeads(db: any, tenantId: string, count: number, now: Date, oldestBooking = false) {
  const insert = db.prepare(
    `INSERT INTO leads (id, tenant_id, session_id, email, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      // i=0 is the oldest; the scan is newest-first, so past the cap
      // the oldest leads are the ones that fall off.
      const at = new Date(now.getTime() - (count - i) * 1000).toISOString();
      const metadata = oldestBooking && i === 0
        ? JSON.stringify({
          bookingRequests: [{ id: 'bk-oldest', kind: 'appointment', status: 'confirmed', requestedAt: at }],
        })
        : '{}';
      insert.run(`lead-${tenantId}-${i}`, tenantId, `sess-${i}`, `l${i}@example.com`, metadata, at, at);
    }
  });
  tx();
}

function mkTenant(db: any, email: string, businessType = 'clinic') {
  const users = new UserRepository(db);
  const tenants = new TenantRepository(db);
  const owner = users.create({ email, password: 'password123', name: 'Dash 0753' });
  const tenantId = tenants.create({ name: email, ownerId: owner.id }).id;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, business_type, started_at, updated_at)
     VALUES (?, '[]', '[]', 0, 'in_progress', ?, ?, ?)`,
  ).run(tenantId, businessType, nowIso, nowIso);
  return tenantId;
}

describe('recorded scan truncation honesty (dash0753)', () => {
  it('past the 5000 cap: truncated with scanned/total, lead count stays exact, partial booking count is labelled by the numbers', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0753-over@test.example');
      seedLeads(db, tenantId, 5001, now, true);
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      const funnel = summary.engagementFunnel;
      expect(funnel.recordedTruncated).toBe(true);
      expect(funnel.recordedScannedLeads).toBe(5000);
      expect(funnel.recordedTotalLeads).toBe(5001);
      // Lead stage is a COUNT(*), exact even past the scan cap.
      expect(funnel.stages.find((s: any) => s.type === 'lead')?.count).toBe(5001);
      // The only booking sits on the oldest lead, outside the scan:
      // the count really is partial, which is why scanned/total ship.
      expect(funnel.stages.find((s: any) => s.type === 'booking')?.count).toBe(0);
    } finally {
      db.close();
    }
  });

  it('exactly 5000 leads: nothing was cut, so no truncation flag', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0753-exact@test.example');
      seedLeads(db, tenantId, 5000, now, true);
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      const funnel = summary.engagementFunnel;
      expect(funnel.recordedTruncated).toBe(false);
      expect(funnel.recordedScannedLeads).toBe(5000);
      expect(funnel.recordedTotalLeads).toBe(5000);
      expect(funnel.stages.find((s: any) => s.type === 'booking')?.count).toBe(1);
    } finally {
      db.close();
    }
  });

  it('scan total follows the scan predicate: an old lead updated in-window is in scanned/total but not in the exact lead stage', () => {
    const db = createDatabase(':memory:');
    try {
      const now = new Date();
      const tenantId = mkTenant(db, 'dash0753-predicate@test.example');
      seedLeads(db, tenantId, 3, now);
      const oldCreated = new Date(now.getTime() - 60 * 86_400_000).toISOString();
      db.prepare(
        `INSERT INTO leads (id, tenant_id, session_id, email, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, '{}', ?, ?)`,
      ).run('lead-old-updated', tenantId, 'sess-old', 'old@example.com', oldCreated, now.toISOString());
      // A lead neither created nor updated in-window is in neither.
      db.prepare(
        `INSERT INTO leads (id, tenant_id, session_id, email, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, '{}', ?, ?)`,
      ).run('lead-stale', tenantId, 'sess-stale', 'stale@example.com', oldCreated, oldCreated);
      const summary: any = getVisitorFunnelSummary(db as any, tenantId, 30, now);
      const funnel = summary.engagementFunnel;
      expect(funnel.recordedTruncated).toBe(false);
      expect(funnel.recordedScannedLeads).toBe(4);
      expect(funnel.recordedTotalLeads).toBe(4);
      expect(funnel.stages.find((s: any) => s.type === 'lead')?.count).toBe(3);
    } finally {
      db.close();
    }
  });

  it('shared owner note: scanned/total numbers, no "slightly", order-feed and sequential caps named separately, silent when complete', () => {
    const note = (visitorCore as any).visitorTruncationNote;
    expect(typeof note).toBe('function');

    const recorded = note({
      engagementFunnel: { recordedTruncated: true, recordedScannedLeads: 5000, recordedTotalLeads: 12345 },
    });
    expect(recorded).toContain('5,000');
    expect(recorded).toContain('12,345');
    expect(recorded).not.toContain('slightly');

    // Legacy payload without numbers: still honest, invents nothing.
    const legacy = note({ engagementFunnel: { recordedTruncated: true } });
    expect(legacy).toBeTruthy();
    expect(legacy).not.toContain('slightly');
    expect(legacy).not.toMatch(/\d/);

    const feedOnly = note({
      engagementFunnel: { recordedTruncated: false, recordedScannedLeads: 10, recordedTotalLeads: 10 },
      orderFeed: { truncated: true },
    });
    expect(feedOnly).toBeTruthy();
    expect(feedOnly.toLowerCase()).toContain('order');

    const sequentialOnly = note({ sequentialTruncated: true });
    expect(sequentialOnly).toBeTruthy();
    expect(sequentialOnly).not.toContain('slightly');

    expect(note({
      engagementFunnel: { recordedTruncated: false, recordedScannedLeads: 10, recordedTotalLeads: 10 },
      orderFeed: { truncated: false },
    })).toBeNull();
    expect(note(null)).toBeNull();
    expect(note(undefined)).toBeNull();
  });

  it('both owner surfaces render the shared note; the vague line is gone from both', () => {
    const insights = readFileSync(join(FRONTEND, 'components/dash/VisitorInsights.tsx'), 'utf8');
    const owner = readFileSync(join(FRONTEND, 'pages/admin/owner/OwnerPowers.tsx'), 'utf8');
    for (const src of [insights, owner]) {
      expect(src).toContain('visitorTruncationNote');
      expect(src).not.toContain('undercount slightly');
    }
  });
});
