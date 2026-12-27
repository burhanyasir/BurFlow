import { describe, it, expect } from 'vitest';
import {
  runReminderDispatchForTenant, runReminderDispatchAllTenants,
} from '../services/reminder-dispatch';

// hunt0653 Team2 dashboard: reminder dispatch scans leads paged to the
// shared 50k bound (searchAllLeads, 50 pages x 1000, newest-first), but
// unlike every dashboard list surface fixed in hunt0453/0553 the dispatch
// result carries no truncated/scanned/total. Past 50k leads the oldest
// confirmed bookings' due reminders are silently never sent, while the
// manual-run response (POST /leads/bookings/reminders/run) and the
// scheduler tick log report counts that pose as the whole tenant.
const NOW = new Date('2026-12-19T10:30:00.000Z');

const dueLead = (id: string, tenantId: string) => ({
  id, tenantId, email: 'ali@example.com', name: 'Ali',
  metadata: {
    consent: true,
    bookingRequests: [{
      id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
      email: 'ali@example.com', date: '2026-12-20', time: '10:00',
      timezone: 'Asia/Karachi',
      reminders: [{
        id: 'b1:reminder:1440', bookingId: 'b1', offsetMinutes: 1440,
        dueLocal: '2026-12-19T10:00', dueAtUtc: '2026-12-19T10:00:00.000Z',
        timezone: 'Asia/Karachi', channel: 'email', recipient: 'ali@example.com',
        status: 'queued', delivery: 'not_sent', createdAt: '2026-12-18T10:00:00.000Z',
      }],
    }],
  },
});

/** Paged repo, newest-first: filler leads first, `tail` leads last
 *  (the oldest, past the scan bound when filler reaches 50k). */
function pagedRepo(tenants: Record<string, { filler: number; tail: any[] }>) {
  const store = new Map<string, any>();
  for (const t of Object.values(tenants)) {
    for (const l of t.tail) store.set(l.id, structuredClone(l));
  }
  return {
    store,
    // Real LeadRepository has findById; without it the claim merge
    // falls back to a page-1 search and never finds a deep lead.
    findById: (id: string) => {
      const lead = store.get(id);
      return lead ? structuredClone(lead) : null;
    },
    searchLeads: (tenantId: string, params: Record<string, unknown>) => {
      const spec = tenants[tenantId] || { filler: 0, tail: [] };
      const total = spec.filler + spec.tail.length;
      const page = Number(params.page) || 1;
      const limit = Number(params.limit) || 1000;
      const start = (page - 1) * limit;
      const leads: any[] = [];
      for (let i = start; i < Math.min(start + limit, total); i++) {
        leads.push(i < spec.filler
          ? { id: `${tenantId}-filler-${i}`, tenantId, email: null, name: null, metadata: {} }
          : structuredClone(spec.tail[i - spec.filler]));
      }
      return { leads, total };
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}

const deps = (repo: any, sent: any[] = []) => ({
  leadRepo: repo as any,
  emailConfigured: true,
  now: () => NOW,
  send: async (p: any) => { sent.push(p); return true; },
});

describe('reminder dispatch scan-cap honesty (hunt0653)', () => {
  it('past 50k leads the skipped oldest reminder is reported truncated, not silent', async () => {
    const repo = pagedRepo({ big: { filler: 50_000, tail: [dueLead('oldest', 'big')] } });
    const sent: any[] = [];
    const r: any = await runReminderDispatchForTenant(deps(repo, sent), 'big');
    // The bound still applies (no unbounded scan) ...
    expect(sent).toHaveLength(0);
    expect(r.sent).toBe(0);
    // ... but the result must say the scan was partial, with numbers.
    expect(r.truncated).toBe(true);
    expect(r.scannedLeads).toBe(50_000);
    expect(r.totalLeads).toBe(50_001);
  });

  it('small tenant: exact coverage, truncated false, reminder still sends', async () => {
    const repo = pagedRepo({ small: { filler: 3, tail: [dueLead('lead1', 'small')] } });
    const sent: any[] = [];
    const r: any = await runReminderDispatchForTenant(deps(repo, sent), 'small');
    expect(r.sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(r.truncated).toBe(false);
    expect(r.scannedLeads).toBe(4);
    expect(r.totalLeads).toBe(4);
  });

  it('exactly at the 50k bound is complete, not a false truncation alarm', async () => {
    const repo = pagedRepo({ edge: { filler: 49_999, tail: [dueLead('last-in', 'edge')] } });
    const r: any = await runReminderDispatchForTenant(deps(repo), 'edge');
    expect(r.sent).toBe(1);
    expect(r.truncated).toBe(false);
    expect(r.scannedLeads).toBe(50_000);
    expect(r.totalLeads).toBe(50_000);
  });

  it('all-tenants aggregate ORs truncated and sums scanned/total', async () => {
    const repo = pagedRepo({
      big: { filler: 50_000, tail: [dueLead('oldest', 'big')] },
      small: { filler: 0, tail: [dueLead('lead1', 'small')] },
    });
    const r: any = await runReminderDispatchAllTenants({
      ...deps(repo), listTenantIds: () => ['big', 'small'],
    });
    expect(r.sent).toBe(1);
    expect(r.truncated).toBe(true);
    expect(r.scannedLeads).toBe(50_001);
    expect(r.totalLeads).toBe(50_002);
  });
});
