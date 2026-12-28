import { describe, it, expect } from 'vitest';
import express from 'express';
import {
  createDatabase, AsyncSqliteDatabase, LeadRepository, ConversationRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { runReminderDispatchForTenant } from '../services/reminder-dispatch';
import { createLeadRoutes } from '../routes/leads';

// Sup 1632 (Team 3 LATENCY): sup1432 named residual — after the lead
// scan rode the pool, reminder dispatch still wrote every claim,
// outcome and stand-down/expire patch through the SYNC
// mergeLeadMetadata CAS (read + CAS update + re-read on the
// Atomics.wait bridge, up to 3 attempts each), per due reminder, on
// the 5-min scheduler tick for every tenant + staff manual run.
// Prod wires asyncDb; there was no async CAS twin.
//
// Fix shape: LeadRepository.mergeLeadMetadataAsync (verbatim CAS
// twin on asyncDb get/run), optional awaited mergeLeadMetadataAsync
// seam on ReminderDispatchDeps driving claim/outcome/patch merges
// with the identical mutate guards; absent seam = exact sync merge.
// Both callers (index.ts scheduler, routes/leads.ts manual run) pass
// the seam only when the pool is complete (asyncDb get+run +
// mergeLeadMetadataAsync). A seam error propagates (manual run 500,
// scheduler per-tenant catch) — never a sync retry, and a failed
// claim merge means nothing is sent. listTenantIds and reply-to/name
// lookups stay sync — named residuals, not claimed here.

const NOW = new Date('2026-12-19T10:30:00.000Z');

const reminder = (over: Record<string, unknown> = {}) => ({
  id: 'b1:reminder:1440', bookingId: 'b1', offsetMinutes: 1440,
  dueLocal: '2026-12-19T10:00', dueAtUtc: '2026-12-19T10:00:00.000Z',
  timezone: 'Asia/Karachi', channel: 'email', recipient: 'ali@example.com',
  status: 'queued', delivery: 'not_sent', createdAt: '2026-12-18T10:00:00.000Z',
  ...over,
});

const leadWith = (id: string, tenantId: string, metadata: Record<string, unknown>) => ({
  id, tenantId, email: 'ali@example.com', name: 'Ali', metadata,
});

const dueLead = (id: string, tenantId: string) => leadWith(id, tenantId, {
  consent: true,
  bookingRequests: [{
    id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
    email: 'ali@example.com', date: '2026-12-20', time: '10:00',
    timezone: 'Asia/Karachi', reminders: [reminder()],
  }],
});

/** Store-backed repo counting sync merges; async seam mirrors CAS. */
function mergeRepo(leads: any[]) {
  const store = new Map<string, any>(leads.map((l) => [l.id, structuredClone(l)]));
  const counts = { syncMerge: 0, asyncMerge: 0, syncScan: 0 };
  const applyMerge = (id: string, tenantId: string, mutate: any) => {
    const lead = store.get(id);
    if (!lead || lead.tenantId !== tenantId) return { lead: null, applied: false };
    const next = mutate(structuredClone(lead.metadata || {}));
    if (next === null) return { lead: structuredClone(lead), applied: false };
    lead.metadata = structuredClone(next);
    return { lead: structuredClone(lead), applied: true };
  };
  return {
    store, counts,
    findById: (id: string) => {
      const lead = store.get(id);
      return lead ? structuredClone(lead) : null;
    },
    searchLeads: (tenantId: string) => {
      counts.syncScan += 1;
      const mine = [...store.values()].filter((l) => l.tenantId === tenantId);
      return { leads: structuredClone(mine), total: mine.length };
    },
    searchLeadsAsyncSeam: async (tenantId: string) => {
      const mine = [...store.values()].filter((l) => l.tenantId === tenantId);
      return { leads: structuredClone(mine), total: mine.length };
    },
    mergeLeadMetadata: (id: string, tenantId: string, mutate: any) => {
      counts.syncMerge += 1;
      return applyMerge(id, tenantId, mutate);
    },
    mergeLeadMetadataAsyncSeam: async (id: string, tenantId: string, mutate: any) => {
      counts.asyncMerge += 1;
      return applyMerge(id, tenantId, mutate);
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}

const baseDeps = (repo: any, sent: any[] = []) => ({
  leadRepo: repo as any,
  emailConfigured: true,
  now: () => NOW,
  send: async (p: any) => { sent.push(p); return true; },
});

const storedReminder = (repo: any, id: string) =>
  repo.store.get(id).metadata.bookingRequests[0].reminders[0];

describe('sup1632 reminder claim/outcome merges ride the async pool', () => {
  it('pool seam: claim + outcome merges async only, sent exact, other tenant untouched', async () => {
    const repo = mergeRepo([dueLead('due-1', 'big'), dueLead('due-other', 'other')]);
    const sent: any[] = [];
    const result = await runReminderDispatchForTenant({
      ...baseDeps(repo, sent),
      searchLeadsAsync: repo.searchLeadsAsyncSeam,
      mergeLeadMetadataAsync: repo.mergeLeadMetadataAsyncSeam,
    } as any, 'big');
    expect(repo.counts.syncMerge).toBe(0);
    expect(repo.counts.asyncMerge).toBe(2); // claim, then outcome
    expect(result.sent).toBe(1);
    expect(sent).toHaveLength(1);
    const entry = storedReminder(repo, 'due-1');
    expect(entry.status).toBe('sent');
    expect(entry.claimedAt).toBeUndefined();
    expect(entry.attempts).toBe(1);
    expect(storedReminder(repo, 'due-other').status).toBe('queued');
  });

  it('pool seam: stand-down/expire patches async only, counts exact, nothing sent', async () => {
    const optedOut = leadWith('opt-1', 'big', {
      optOut: true,
      bookingRequests: [{
        id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
        email: 'ali@example.com', date: '2026-12-20', time: '10:00',
        timezone: 'Asia/Karachi', reminders: [reminder()],
      }],
    });
    const expired = leadWith('exp-1', 'big', {
      consent: true,
      bookingRequests: [{
        id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
        email: 'ali@example.com', date: '2026-12-18', time: '10:00',
        timezone: 'Asia/Karachi',
        reminders: [reminder({ dueAtUtc: '2026-12-17T10:00:00.000Z' })],
      }],
    });
    const repo = mergeRepo([optedOut, expired]);
    const sent: any[] = [];
    const result = await runReminderDispatchForTenant({
      ...baseDeps(repo, sent),
      searchLeadsAsync: repo.searchLeadsAsyncSeam,
      mergeLeadMetadataAsync: repo.mergeLeadMetadataAsyncSeam,
    } as any, 'big');
    expect(repo.counts.syncMerge).toBe(0);
    expect(repo.counts.asyncMerge).toBe(2); // one patch merge per lead
    expect(result.skippedOptOut).toBe(1);
    expect(result.expired).toBe(1);
    expect(result.sent).toBe(0);
    expect(sent).toHaveLength(0);
    expect(storedReminder(repo, 'opt-1').status).toBe('cancelled');
    expect(storedReminder(repo, 'exp-1').status).toBe('expired');
  });

  it('no seam: exact sync fallback, identical outcome', async () => {
    const repo = mergeRepo([dueLead('due-1', 'big')]);
    const sent: any[] = [];
    const result = await runReminderDispatchForTenant(baseDeps(repo, sent) as any, 'big');
    expect(repo.counts.syncMerge).toBe(2);
    expect(repo.counts.asyncMerge).toBe(0);
    expect(result.sent).toBe(1);
    expect(storedReminder(repo, 'due-1').status).toBe('sent');
  });

  it('seam error on claim: propagates, nothing sent, no sync retry, entry still queued', async () => {
    const repo = mergeRepo([dueLead('due-1', 'big')]);
    const sent: any[] = [];
    await expect(runReminderDispatchForTenant({
      ...baseDeps(repo, sent),
      searchLeadsAsync: repo.searchLeadsAsyncSeam,
      mergeLeadMetadataAsync: async () => { throw new Error('pool down'); },
    } as any, 'big')).rejects.toThrow('pool down');
    expect(repo.counts.syncMerge).toBe(0);
    expect(sent).toHaveLength(0);
    expect(storedReminder(repo, 'due-1').status).toBe('queued');
  });
});

describe('sup1632 mergeLeadMetadataAsync CAS twin (real DB)', () => {
  function harness() {
    const db = createDatabase(':memory:');
    const now = new Date().toISOString();
    db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('user-1632', 'lat1632@test.com', 'x', 'Lat 1632', now, now);
    for (const id of ['tenant-1632', 'tenant-1632-other']) {
      db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, id, id, 'user-1632', now, now);
    }
    const leadRepo = new LeadRepository(db);
    const lead = leadRepo.create({
      tenantId: 'tenant-1632', sessionId: 'lat1632-session',
      email: 'lead1632@lead.com', name: 'Lead',
      qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
      source: 'api', metadata: { consent: true, marker: 'orig' },
    } as any);
    return { db, leadRepo, lead, asyncDb: new AsyncSqliteDatabase(db as any) };
  }

  it('applies, guard-abort and foreign tenant match sync semantics', async () => {
    const { leadRepo, lead, asyncDb } = harness();
    const applied = await (leadRepo as any).mergeLeadMetadataAsync(
      asyncDb, lead.id, 'tenant-1632',
      (m: any) => ({ ...m, marker: 'async' }));
    expect(applied.applied).toBe(true);
    expect(applied.lead.metadata.marker).toBe('async');
    expect(applied.lead.metadata.consent).toBe(true);

    const aborted = await (leadRepo as any).mergeLeadMetadataAsync(
      asyncDb, lead.id, 'tenant-1632', () => null);
    expect(aborted.applied).toBe(false);
    expect(aborted.lead.metadata.marker).toBe('async');

    const foreign = await (leadRepo as any).mergeLeadMetadataAsync(
      asyncDb, lead.id, 'tenant-1632-other',
      (m: any) => ({ ...m, marker: 'foreign' }));
    expect(foreign).toEqual({ lead: null, applied: false });
    expect(leadRepo.findById(lead.id, 'tenant-1632')!.metadata.marker).toBe('async');
  });

  it('lost CAS race re-reads and re-runs mutate on fresh state', async () => {
    const { leadRepo, lead, asyncDb } = harness();
    let calls = 0;
    const result = await (leadRepo as any).mergeLeadMetadataAsync(
      asyncDb, lead.id, 'tenant-1632',
      (m: any) => {
        calls += 1;
        if (calls === 1) {
          // Concurrent writer lands between our read and CAS write.
          leadRepo.mergeLeadMetadata(lead.id, 'tenant-1632',
            (fresh: any) => ({ ...fresh, concurrent: true }));
        }
        return { ...m, marker: `attempt-${calls}` };
      });
    expect(calls).toBe(2);
    expect(result.applied).toBe(true);
    // Fresh concurrent field preserved, not clobbered by stale copy.
    expect(result.lead.metadata.concurrent).toBe(true);
    expect(result.lead.metadata.marker).toBe('attempt-2');
  });
});

// Manual-run route wiring: opted-out due reminder forces a patch
// merge without needing a configured email provider.
let seq = 0;
async function call(app: express.Express, path: string) {
  const server = app.listen(0);
  try {
    const port = (server.address() as any).port;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { server.close(); }
}

function buildRouteHarness(opts: { asyncPool?: boolean; partialPool?: boolean }) {
  seq += 1;
  const TENANT = `tenant-1632-${seq}`;
  const db = createDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`user-1632-${seq}`, `lat1632-${seq}@test.com`, 'x', 'Lat 1632', now, now);
  db.prepare('INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(TENANT, TENANT, `lat-1632-${seq}`, `user-1632-${seq}`, now, now);
  const leadRepo = new LeadRepository(db);
  const dueAtUtc = new Date(Date.now() - 30 * 60_000).toISOString();
  leadRepo.create({
    tenantId: TENANT, sessionId: `lat1632-session-${seq}`,
    email: `lead1632-${seq}@lead.com`, name: 'Lead',
    qualificationStatus: 'sales_qualified', leadScore: 80, buyingIntent: 'high',
    source: 'api',
    metadata: {
      optOut: true,
      bookingRequests: [{
        id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Lead',
        email: `lead1632-${seq}@lead.com`, date: '2026-12-20', time: '10:00',
        timezone: 'Asia/Karachi',
        reminders: [reminder({ dueAtUtc, recipient: `lead1632-${seq}@lead.com` })],
      }],
    },
  } as any);

  const counts = { syncMerge: 0, poolLeadWrites: 0 };
  const origMerge = leadRepo.mergeLeadMetadata.bind(leadRepo);
  (leadRepo as any).mergeLeadMetadata = (...args: any[]) => {
    counts.syncMerge += 1;
    return (origMerge as any)(...args);
  };
  const asyncDb = new AsyncSqliteDatabase(db as any);
  const origRun = (asyncDb as any).run.bind(asyncDb);
  (asyncDb as any).run = async (sql: string, params?: unknown[]) => {
    if (typeof sql === 'string' && /UPDATE\s+leads/i.test(sql)) counts.poolLeadWrites += 1;
    return origRun(sql, params);
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { sub: `user-1632-${seq}`, email: `lat1632-${seq}@test.com`, name: 'Lat', role: 'admin', tenantId: TENANT };
    req.tenantId = TENANT;
    next();
  });
  app.use('/api/leads', createLeadRoutes(
    leadRepo, new WebhookRepository(db), new WebhookDeliveryRepository(db),
    new ConversationRepository(db), undefined, db,
    opts.partialPool ? ({} as any) : opts.asyncPool ? asyncDb : undefined,
  ));
  return { app, counts, leadRepo, TENANT };
}

describe('sup1632 manual reminder run merge wiring', () => {
  it('pool: patch merge via pool, zero sync merges, stand-down counted', async () => {
    const h = buildRouteHarness({ asyncPool: true });
    const res = await call(h.app, '/api/leads/bookings/reminders/run');
    expect(res.status).toBe(200);
    expect(res.body.skippedOptOut).toBe(1);
    expect(h.counts.syncMerge).toBe(0);
    expect(h.counts.poolLeadWrites).toBeGreaterThan(0);
  });

  it('no pool / partial pool: exact sync merge fallback, same count', async () => {
    for (const opts of [{}, { partialPool: true }]) {
      const h = buildRouteHarness(opts);
      const res = await call(h.app, '/api/leads/bookings/reminders/run');
      expect(res.status).toBe(200);
      expect(res.body.skippedOptOut).toBe(1);
      expect(h.counts.syncMerge).toBeGreaterThan(0);
      expect(h.counts.poolLeadWrites).toBe(0);
    }
  });
});
