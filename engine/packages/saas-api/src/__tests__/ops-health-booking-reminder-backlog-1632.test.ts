import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  runReminderDispatchForTenant, runReminderDispatchAllTenants,
  bookingReminderBacklog, resetBookingReminderBacklog,
} from '../services/reminder-dispatch';
import {
  markBackgroundJob, markBackgroundJobBacklogProbe,
  backgroundJobStatuses, resetBackgroundJobStatuses,
} from '../utils/background-jobs';

// Team7 OPS 1632: bookingReminders/autopilot queue-backlog twins,
// verify-first. Autopilot has NO drain queue: queueDueFollowups only
// queues follow-ups for owner approval (status queued, approval
// required to send) — queued age is owner inaction, a backlog probe
// would false-degrade. Booking reminders DO have a due queue
// (queued entries in lead metadata, dueAtUtc + 2h grace, 5min tick),
// but no table/index: a health-time probe would scan every tenant's
// leads (50k bound each) on an unauthenticated endpoint. The tick
// already scans, so it records a last-tick backlog snapshot instead:
// due reminders still queued after the tick for system-side reasons
// (email not configured / flood ceiling / provider retry), oldest
// due-since. No-consent/opt-out/no-email stay excluded — by-design
// terminal skips that sit queued until expiry on every healthy
// tenant. Threshold 60m = half the 2h grace: monitor can act before
// the reminder expires unsent. Counts/ages only, outside
// readiness/allHealthy (ops-0453), disabled never named.
const NOW = new Date('2026-12-28T12:00:00.000Z');
const MIN = 60_000;

let seq = 0;
function dueLead(dueAgoMin: number, meta: Record<string, any> = {}) {
  seq += 1;
  const email = `visitor${seq}@example.com`;
  const dueAtUtc = new Date(NOW.getTime() - dueAgoMin * MIN).toISOString();
  return {
    id: `lead-${seq}`, tenantId: 't1', email, name: 'Visitor',
    metadata: {
      consent: true,
      bookingRequests: [{
        id: `b${seq}`, kind: 'appointment', status: 'confirmed', name: 'Visitor',
        email, date: '2026-12-29', time: '12:00', timezone: 'Asia/Karachi',
        reminders: [{
          id: `b${seq}:reminder:1440`, bookingId: `b${seq}`, offsetMinutes: 1440,
          dueAtUtc, timezone: 'Asia/Karachi', channel: 'email', recipient: email,
          status: 'queued', delivery: 'not_sent',
          createdAt: new Date(NOW.getTime() - 24 * 60 * MIN).toISOString(),
        }],
      }],
      ...meta,
    },
  };
}

function repoOf(leads: any[]) {
  const store = new Map(leads.map((l) => [l.id, structuredClone(l)]));
  return {
    findById: (id: string) => {
      const lead = store.get(id);
      return lead ? structuredClone(lead) : null;
    },
    searchLeads: (tenantId: string, params: Record<string, unknown>) => {
      const mine = [...store.values()].filter((l) => l.tenantId === tenantId);
      const page = Number(params.page) || 1;
      const limit = Number(params.limit) || 1000;
      return {
        leads: mine.slice((page - 1) * limit, page * limit).map((l) => structuredClone(l)),
        total: mine.length,
      };
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}

const deps = (repo: any, over: Record<string, any> = {}) => ({
  leadRepo: repo as any,
  emailConfigured: true,
  now: () => NOW,
  send: async () => true,
  ...over,
});
const tickAll = (repo: any, over: Record<string, any> = {}) =>
  runReminderDispatchAllTenants({ ...deps(repo, over), listTenantIds: () => ['t1'] });

describe('bookingReminders due-backlog snapshot (ops 1632)', () => {
  beforeEach(() => { resetBookingReminderBacklog(); resetBackgroundJobStatuses(); });
  afterEach(() => { resetBookingReminderBacklog(); resetBackgroundJobStatuses(); });

  it('before any tick the probe is unavailable (-1/null), never a fake zero', () => {
    expect(bookingReminderBacklog(NOW.getTime()))
      .toEqual({ dueCount: -1, oldestDueAtMs: null });
  });

  it('email not configured: due 90m unsent is backlog, registry names bookingReminders past 60m', async () => {
    const repo = repoOf([dueLead(90), dueLead(20)]);
    const r = await tickAll(repo, { emailConfigured: false });
    expect(r.skippedEmailNotConfigured).toBe(2);
    expect(bookingReminderBacklog(NOW.getTime())).toEqual({
      dueCount: 2, oldestDueAtMs: NOW.getTime() - 90 * MIN,
    });
    markBackgroundJob('bookingReminders', 'running');
    markBackgroundJobBacklogProbe('bookingReminders', () => bookingReminderBacklog(NOW.getTime()));
    const snap = backgroundJobStatuses(NOW.getTime());
    expect(snap.backlogs.bookingReminders)
      .toEqual({ dueCount: 2, oldestDueAgeMs: 90 * MIN });
    expect(snap.backloggedJobs).toContain('bookingReminders');
    expect(snap.status).toBe('degraded');
  });

  it('due 10m unsent is counted but not backlogged (inside half-grace)', async () => {
    const repo = repoOf([dueLead(10)]);
    await tickAll(repo, { emailConfigured: false });
    markBackgroundJob('bookingReminders', 'running');
    markBackgroundJobBacklogProbe('bookingReminders', () => bookingReminderBacklog(NOW.getTime()));
    const snap = backgroundJobStatuses(NOW.getTime());
    expect(snap.backlogs.bookingReminders)
      .toEqual({ dueCount: 1, oldestDueAgeMs: 10 * MIN });
    expect(snap.backloggedJobs).not.toContain('bookingReminders');
  });

  it('no-consent due 90m is by-design queued, never backlog', async () => {
    const lead = dueLead(90);
    delete (lead.metadata as any).consent;
    const r = await tickAll(repoOf([lead]));
    expect(r.skippedNoConsent).toBe(1);
    expect(bookingReminderBacklog(NOW.getTime()))
      .toEqual({ dueCount: 0, oldestDueAtMs: null });
  });

  it('sent reminder leaves no backlog; provider-failure retry stays counted', async () => {
    const okRepo = repoOf([dueLead(90)]);
    expect((await tickAll(okRepo)).sent).toBe(1);
    expect(bookingReminderBacklog(NOW.getTime()))
      .toEqual({ dueCount: 0, oldestDueAtMs: null });

    const failRepo = repoOf([dueLead(90)]);
    const r = await tickAll(failRepo, { send: async () => false });
    expect(r.retryScheduled).toBe(1);
    expect(bookingReminderBacklog(NOW.getTime())).toEqual({
      dueCount: 1, oldestDueAtMs: NOW.getTime() - 90 * MIN,
    });
  });

  it('snapshot older than 30m reads unavailable, not frozen counts', async () => {
    await tickAll(repoOf([dueLead(90)]), { emailConfigured: false });
    expect(bookingReminderBacklog(NOW.getTime() + 29 * MIN).dueCount).toBe(1);
    expect(bookingReminderBacklog(NOW.getTime() + 31 * MIN))
      .toEqual({ dueCount: -1, oldestDueAtMs: null });
  });

  it('manual per-tenant run never overwrites the all-tenants snapshot', async () => {
    await tickAll(repoOf([dueLead(90)]), { emailConfigured: false });
    await runReminderDispatchForTenant(
      deps(repoOf([dueLead(5)]), { emailConfigured: false }), 't1');
    expect(bookingReminderBacklog(NOW.getTime())).toEqual({
      dueCount: 1, oldestDueAtMs: NOW.getTime() - 90 * MIN,
    });
  });

  it('a tenant tick failure leaves the previous snapshot, never a partial undercount', async () => {
    await tickAll(repoOf([dueLead(90)]), { emailConfigured: false });
    const broken = {
      findById: () => null,
      searchLeads: () => { throw new Error('db down'); },
      updateLead: () => null,
    };
    await runReminderDispatchAllTenants({
      ...deps(broken as any, { emailConfigured: false }),
      listTenantIds: () => ['t1'],
    });
    expect(bookingReminderBacklog(NOW.getTime())).toEqual({
      dueCount: 1, oldestDueAtMs: NOW.getTime() - 90 * MIN,
    });
  });

  it('disabled scheduler is never named backlogged (operator choice)', async () => {
    await tickAll(repoOf([dueLead(90)]), { emailConfigured: false });
    markBackgroundJob('bookingReminders', 'disabled');
    markBackgroundJobBacklogProbe('bookingReminders', () => bookingReminderBacklog(NOW.getTime()));
    const snap = backgroundJobStatuses(NOW.getTime());
    expect(snap.backloggedJobs).not.toContain('bookingReminders');
  });
});
