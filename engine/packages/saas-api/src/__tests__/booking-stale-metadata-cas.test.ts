/**
 * P1 (2026-12-19 hunt): booking state stale-metadata overwrite.
 *
 * Booking status/reminders/outcomes live in the lead metadata JSON
 * blob. Writers that held a stale copy across an email await used to
 * write the whole blob back:
 *  (a) demo-form outcome reverted a staff confirm to `requested`;
 *  (b) staff PATCH outcome resurrected `confirmed` over a cancel
 *      that landed during the notification await;
 *  (c) reminder claim/outcome overwrote a concurrent cancel and
 *      could re-queue a sent reminder.
 * These tests drive each race through the real routes/dispatch and
 * assert the newer state survives. Plus the repository CAS merge
 * itself (conflict re-read+retry, guard abort) and the Resend send
 * timeout that bounds the await window.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createLeadRoutes } from '../routes/leads';
import { createPublicRoutes } from '../routes/public';
import { runReminderDispatchForTenant } from '../services/reminder-dispatch';
import { setEmailProvider, ConsoleEmailProvider } from '../services/email';

const TEST_DB = join(__dirname, '__test_booking_cas__.db');
const JWT_SECRET = 'booking-cas-test-secret';
let db: any;
let leadRepo: LeadRepository;
let tenantRepo: TenantRepository;
let app: express.Express;
let token: string;
let tenantId: string;

/** Email provider whose sends the test releases manually. */
function deferredProvider() {
  const calls: any[] = [];
  const waiters: Array<(ok: boolean) => void> = [];
  return {
    calls,
    provider: {
      send: (p: any) => {
        calls.push(p);
        return new Promise<boolean>((resolve) => waiters.push(resolve));
      },
    },
    releaseAll: (ok = true) => { while (waiters.length) waiters.shift()!(ok); },
  };
}

async function request(method: string, path: string, body?: any, tok?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (tok) headers.Authorization = `Bearer ${tok}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

const tick = () => new Promise((r) => setTimeout(r, 25));
const futureDate = () => new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  leadRepo = new LeadRepository(db);
  tenantRepo = new TenantRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/public', createPublicRoutes(leadRepo, tenantRepo));
  app.use('/api/auth', createAuthRoutes(
    new UserRepository(db), tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  app.use('/api/leads', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
    createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
  setEmailProvider({ send: async () => true });
  const a = await request('POST', '/api/auth/signup', {
    email: 'cas-owner@test.example', password: 'password123',
    name: 'Owner', companyName: 'CAS Clinic',
  });
  token = a.body.token;
  tenantId = a.body.tenant.id;
});

afterAll(() => {
  setEmailProvider(new ConsoleEmailProvider());
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('LeadRepository.mergeLeadMetadata (CAS)', () => {
  it('guard abort leaves newer state untouched; conflict re-reads and retries on fresh state', () => {
    const lead = leadRepo.create({
      tenantId, sessionId: 'cas-unit', email: 'cas@example.com', name: 'Cas',
      leadScore: 1, buyingIntent: 'low', source: 'chat',
      metadata: { booking: { id: 'b-cas', status: 'confirmed' }, counter: 1 },
    } as any);

    // Guard fails (booking no longer in expected state): no write.
    const aborted = leadRepo.mergeLeadMetadata(lead.id, tenantId, (meta) =>
      meta.booking.status === 'requested' ? { ...meta, counter: 99 } : null);
    expect(aborted.applied).toBe(false);
    expect((leadRepo.findById(lead.id)!.metadata as any).counter).toBe(1);

    // A writer landing between our read and write: first mutate
    // simulates it via a direct update, so the CAS compare fails and
    // mutate re-runs against the fresh blob — both changes survive.
    let attempts = 0;
    const merged = leadRepo.mergeLeadMetadata(lead.id, tenantId, (meta) => {
      attempts += 1;
      if (attempts === 1) {
        leadRepo.updateLead(lead.id, tenantId, {
          metadata: { ...meta, concurrent: 'landed' },
        } as any);
      }
      return { ...meta, counter: (meta.counter || 0) + 1 };
    });
    expect(attempts).toBe(2);
    expect(merged.applied).toBe(true);
    const stored: any = leadRepo.findById(lead.id)!.metadata;
    expect(stored.concurrent).toBe('landed');
    expect(stored.counter).toBe(2);
    expect(stored.booking.status).toBe('confirmed');

    // Wrong tenant: nothing read, nothing written.
    const cross = leadRepo.mergeLeadMetadata(lead.id, 'other-tenant', (m) => ({ ...m, x: 1 }));
    expect(cross).toEqual({ lead: null, applied: false });
  });
});

describe('(a) demo-form outcome vs staff confirm in flight', () => {
  it('staff confirm during the demo email survives the outcome write', async () => {
    const mail = deferredProvider();
    setEmailProvider(mail.provider);
    const res = await request('POST', '/api/public/leads', {
      source: 'demo', name: 'Demo Visitor', email: 'demo-race@example.com',
      company: 'Acme', preferredDate: futureDate(), preferredTime: '10:00',
      timezone: 'Asia/Karachi',
    });
    expect(res.status).toBe(201);
    await tick();
    expect(mail.calls).toHaveLength(1); // requested-notification in flight

    // Staff confirm (and record their outcome) while email in flight.
    const lead = leadRepo.findByEmail('burflow-saas', 'demo-race@example.com')!;
    const meta: any = structuredClone(lead.metadata);
    const confirmed = {
      ...meta.booking, status: 'confirmed',
      decidedAt: new Date().toISOString(), decidedBy: 'staff@test.example',
      visitorNotification: {
        channel: 'email', status: 'sent', at: new Date().toISOString(), forStatus: 'confirmed',
      },
    };
    meta.booking = confirmed;
    meta.bookingRequests = [confirmed];
    leadRepo.updateLead(lead.id, 'burflow-saas', { metadata: meta } as any);

    mail.releaseAll(true);
    await tick();

    const stored: any = leadRepo.findById(lead.id)!.metadata;
    expect(stored.booking.status).toBe('confirmed');
    expect(stored.bookingRequests[0].status).toBe('confirmed');
    // Stale requested-outcome did not clobber the confirm outcome.
    expect(stored.booking.visitorNotification.forStatus).toBe('confirmed');
    expect(stored.source).toBe('demo');
  });

  it('without a race the demo outcome is still recorded honestly', async () => {
    setEmailProvider({ send: async () => true });
    const res = await request('POST', '/api/public/leads', {
      source: 'demo', name: 'Calm Visitor', email: 'demo-calm@example.com',
      company: 'Acme', preferredDate: futureDate(), preferredTime: '11:00',
      timezone: 'Asia/Karachi',
    });
    expect(res.status).toBe(201);
    await tick();
    const lead = leadRepo.findByEmail('burflow-saas', 'demo-calm@example.com')!;
    const stored: any = lead.metadata;
    expect(stored.booking.status).toBe('requested');
    expect(stored.booking.visitorNotification).toMatchObject({
      status: 'sent', forStatus: 'requested',
    });
  });
});

describe('(b) staff PATCH outcome vs cancel during notify await', () => {
  const seedBooking = (id: string, email: string) => {
    const bk = {
      id, kind: 'appointment', status: 'requested', name: 'Ali', email,
      date: futureDate(), time: '15:00', timezone: 'Asia/Karachi', reminders: [],
    };
    return leadRepo.create({
      tenantId, sessionId: `sess-${id}`, email, name: 'Ali',
      leadScore: 80, buyingIntent: 'high', source: 'chat',
      metadata: { consent: true, booking: bk, bookingRequests: [bk] },
    } as any);
  };

  it('cancel landing during the confirm email is not overwritten back to confirmed', async () => {
    const lead = seedBooking('booking_cas_b', 'b-race@example.com');
    // The confirm email send is the window: another staff member
    // cancels (decision + their outcome) before it resolves.
    setEmailProvider({
      send: async () => {
        const meta: any = structuredClone(leadRepo.findById(lead.id)!.metadata);
        const cancelled = {
          ...meta.booking, status: 'cancelled',
          decidedAt: new Date().toISOString(), decidedBy: 'other-staff@test.example',
          reminders: (meta.booking.reminders || []).map((r: any) => ({ ...r, status: 'cancelled' })),
          visitorNotification: {
            channel: 'email', status: 'sent', at: new Date().toISOString(), forStatus: 'cancelled',
          },
        };
        meta.booking = cancelled;
        meta.bookingRequests = [cancelled];
        leadRepo.updateLead(lead.id, tenantId, { metadata: meta } as any);
        return true;
      },
    });
    const res = await request('PATCH', '/api/leads/bookings/booking_cas_b',
      { status: 'confirmed' }, token);
    expect(res.status).toBe(200);
    // Response reports the stored truth, not this request's decision.
    expect(res.body.booking.status).toBe('cancelled');
    const stored: any = leadRepo.findById(lead.id)!.metadata;
    expect(stored.booking.status).toBe('cancelled');
    expect(stored.bookingRequests[0].status).toBe('cancelled');
    expect(stored.booking.visitorNotification.forStatus).toBe('cancelled');
    expect(stored.booking.decidedBy).toBe('other-staff@test.example');
  });

  it('normal confirm still persists, notifies and records the outcome', async () => {
    const lead = seedBooking('booking_cas_ok', 'b-ok@example.com');
    const sent: any[] = [];
    setEmailProvider({ send: async (p: any) => { sent.push(p); return true; } });
    const res = await request('PATCH', '/api/leads/bookings/booking_cas_ok',
      { status: 'confirmed' }, token);
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('confirmed');
    expect(res.body.booking.visitorNotification).toMatchObject({
      status: 'sent', forStatus: 'confirmed',
    });
    expect(sent).toHaveLength(1);
    const stored: any = leadRepo.findById(lead.id)!.metadata;
    expect(stored.booking.status).toBe('confirmed');
    expect(stored.booking.visitorNotification.forStatus).toBe('confirmed');
    expect(stored.booking.reminders.length).toBeGreaterThan(0);
  });
});

describe('(c) reminder dispatch vs concurrent cancel', () => {
  const NOW = new Date('2026-12-19T10:30:00.000Z');
  const dueReminder = {
    id: 'b1:reminder:1440', bookingId: 'b1', offsetMinutes: 1440,
    dueLocal: '2026-12-19T10:00', dueAtUtc: '2026-12-19T10:00:00.000Z',
    timezone: 'Asia/Karachi', channel: 'email', recipient: 'ali@example.com',
    status: 'queued', delivery: 'not_sent', createdAt: '2026-12-18T10:00:00.000Z',
  };
  function fakeRepo() {
    const bk = {
      id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
      email: 'ali@example.com', date: '2026-12-20', time: '10:00',
      timezone: 'Asia/Karachi', reminders: [structuredClone(dueReminder)],
    };
    const store = new Map([['lead1', {
      id: 'lead1', tenantId: 't1', email: 'ali@example.com', name: 'Ali',
      metadata: { consent: true, booking: structuredClone(bk), bookingRequests: [bk] },
    }]]);
    return {
      store,
      searchLeads: (tid: string) => {
        const found = [...store.values()].filter((l) => l.tenantId === tid);
        return { leads: structuredClone(found), total: found.length };
      },
      findById: (id: string) => structuredClone(store.get(id) ?? null),
      updateLead: (id: string, tid: string, updates: any) => {
        const lead: any = store.get(id);
        if (!lead || lead.tenantId !== tid) return null;
        if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
        return structuredClone(lead);
      },
      cancelInStore: () => {
        const lead: any = store.get('lead1');
        const cancelled = {
          ...lead.metadata.bookingRequests[0], status: 'cancelled',
          reminders: [{ ...dueReminder, status: 'cancelled', delivery: 'not_sent' }],
        };
        lead.metadata.booking = structuredClone(cancelled);
        lead.metadata.bookingRequests = [cancelled];
      },
    };
  }
  const stored = (repo: any) => repo.store.get('lead1').metadata;

  it('cancel between dispatch read and claim: nothing sent, booking stays cancelled', async () => {
    const repo = fakeRepo();
    const innerSearch = repo.searchLeads;
    let first = true;
    repo.searchLeads = (tid: string) => {
      const out = innerSearch(tid);
      if (first) { first = false; repo.cancelInStore(); }
      return out;
    };
    let sends = 0;
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { sends += 1; return true; },
    }, 't1');
    expect(sends).toBe(0);
    expect(r.sent).toBe(0);
    expect(stored(repo).bookingRequests[0].status).toBe('cancelled');
    expect(stored(repo).bookingRequests[0].reminders[0].status).toBe('cancelled');
  });

  it('cancel during send await: outcome write does not resurrect or re-queue', async () => {
    const repo = fakeRepo();
    let sends = 0;
    const deps = {
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { sends += 1; repo.cancelInStore(); return true; },
    };
    const r = await runReminderDispatchForTenant(deps, 't1');
    expect(sends).toBe(1);
    expect(r.sent).toBe(1); // email did go out; counted honestly
    expect(stored(repo).bookingRequests[0].status).toBe('cancelled');
    expect(stored(repo).booking.status).toBe('cancelled');
    expect(stored(repo).bookingRequests[0].reminders[0].status).toBe('cancelled');
    // Never re-queued: a rerun sends nothing more.
    const again = await runReminderDispatchForTenant(deps, 't1');
    expect(again.sent).toBe(0);
    expect(sends).toBe(1);
  });

  it('concurrent metadata change during send survives the outcome merge', async () => {
    const repo = fakeRepo();
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => {
        const lead: any = repo.store.get('lead1');
        lead.metadata.staffNote = 'called visitor';
        lead.metadata.bookingRequests[0].decidedBy = 'staff@test.example';
        return true;
      },
    }, 't1');
    expect(r.sent).toBe(1);
    expect(stored(repo).staffNote).toBe('called visitor');
    expect(stored(repo).bookingRequests[0].decidedBy).toBe('staff@test.example');
    expect(stored(repo).bookingRequests[0].status).toBe('confirmed');
    expect(stored(repo).bookingRequests[0].reminders[0]).toMatchObject({
      status: 'sent', delivery: 'sent',
    });
  });
});

describe('Resend send timeout', () => {
  it('hung provider call resolves false at the cap instead of stalling', async () => {
    vi.doMock('resend', () => ({
      Resend: class {
        emails = { send: () => new Promise(() => { /* never resolves */ }) };
      },
    }));
    vi.resetModules();
    const { ResendEmailProvider } = await import('../services/resend-email');
    const provider = new ResendEmailProvider('test-key', 25);
    const started = Date.now();
    await expect(provider.send({
      to: 'ali@example.com', subject: 'Hi', text: 'body',
    } as any)).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
    vi.doUnmock('resend');
    vi.resetModules();
  });
});
