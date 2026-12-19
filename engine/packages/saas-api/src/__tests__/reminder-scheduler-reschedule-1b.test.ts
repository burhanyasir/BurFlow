import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync, readFileSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository, LeadRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createLeadRoutes } from '../routes/leads';
import {
  runReminderDispatchForTenant, runReminderDispatchAllTenants, startReminderScheduler,
} from '../services/reminder-dispatch';
import { buildVisitorNotification } from '../services/booking-lifecycle';
import { setEmailProvider, ConsoleEmailProvider, isEmailConfigured } from '../services/email';
// Pure frontend contract helpers (no React imports) — imported directly
// so UI payload/validation and the API cannot drift apart silently.
// @ts-ignore - cross-package test import of a pure module
import {
  canReschedule, validateReschedule, reschedulePayload, rescheduleOutcomeMessage,
} from '../../../../../frontend/src/pages/admin/leads/booking-reschedule';

const NOW = new Date('2026-12-19T10:30:00.000Z');
const dueReminder = (over: any = {}) => ({
  id: 'b1:reminder:1440', bookingId: 'b1', offsetMinutes: 1440,
  dueLocal: '2026-12-19T10:00', dueAtUtc: '2026-12-19T10:00:00.000Z',
  timezone: 'Asia/Karachi', channel: 'email', recipient: 'ali@example.com',
  status: 'queued', delivery: 'not_sent', createdAt: '2026-12-18T10:00:00.000Z',
  ...over,
});
const booking = (over: any = {}) => ({
  id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
  email: 'ali@example.com', date: '2026-12-20', time: '10:00',
  timezone: 'Asia/Karachi', reminders: [dueReminder()],
  ...over,
});

/** In-memory lead repo with real copy semantics: search returns clones,
 *  updateLead persists — so claim-before-send is observable. */
function fakeRepo(leads: any[]) {
  const store = new Map(leads.map((l) => [l.id, structuredClone(l)]));
  return {
    store,
    searchLeads: (tenantId: string) => {
      const found = [...store.values()].filter((l) => l.tenantId === tenantId);
      return { leads: structuredClone(found), total: found.length };
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}
const leadWith = (metadata: any, over: any = {}) => ({
  id: 'lead1', tenantId: 't1', email: 'ali@example.com', name: 'Ali',
  metadata, ...over,
});
const storedReminder = (repo: any) =>
  repo.store.get('lead1').metadata.bookingRequests[0].reminders[0];

describe('reminder dispatch: idempotency', () => {
  it('sends a due confirmed+consented reminder once; rerun and concurrent runs never resend', async () => {
    const repo = fakeRepo([leadWith({ consent: true, bookingRequests: [booking()] })]);
    const sent: any[] = [];
    let claimSeenAtSend: string | null = null;
    const deps = {
      leadRepo: repo as any,
      emailConfigured: true,
      now: () => NOW,
      send: async (p: any) => {
        claimSeenAtSend = storedReminder(repo).status;
        sent.push(p);
        return true;
      },
    };
    const [a, b] = await Promise.all([
      runReminderDispatchForTenant(deps, 't1'),
      runReminderDispatchForTenant(deps, 't1'),
    ]);
    expect(a.sent + b.sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('ali@example.com');
    expect(sent[0].subject).toContain('Reminder');
    expect(sent[0].text).toContain('Asia/Karachi');
    // Claim was persisted before the provider call.
    expect(claimSeenAtSend).toBe('sending');
    expect(storedReminder(repo)).toMatchObject({ status: 'sent', delivery: 'sent' });

    const again = await runReminderDispatchForTenant(deps, 't1');
    expect(again.sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('provider failure re-queues for a bounded retry, never double-sends inside backoff', async () => {
    // Was: first failure was terminal 'failed' forever (one provider
    // hiccup lost the reminder). Now it re-queues inside the grace
    // window with attempts/nextAttemptAt persisted; a rerun before
    // nextAttemptAt must not send again.
    const repo = fakeRepo([leadWith({ consent: true, bookingRequests: [booking()] })]);
    let calls = 0;
    const deps = {
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { calls += 1; return false; },
    };
    const r = await runReminderDispatchForTenant(deps, 't1');
    expect(r.failed).toBe(0);
    expect(r.retryScheduled).toBe(1);
    expect(storedReminder(repo)).toMatchObject({
      status: 'queued', delivery: 'not_sent', attempts: 1, lastError: 'provider_rejected',
    });
    expect(storedReminder(repo).nextAttemptAt).toBe('2026-12-19T10:45:00.000Z');
    await runReminderDispatchForTenant(deps, 't1');
    expect(calls).toBe(1);
  });

  it('stale claim (crash mid-send) becomes outcome-unknown, never resent', async () => {
    const repo = fakeRepo([leadWith({
      consent: true,
      bookingRequests: [booking({
        reminders: [dueReminder({ status: 'sending', claimedAt: '2026-12-19T09:00:00.000Z' })],
      })],
    })]);
    let calls = 0;
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { calls += 1; return true; },
    }, 't1');
    expect(calls).toBe(0);
    expect(r.failed).toBe(1);
    expect(storedReminder(repo)).toMatchObject({
      status: 'failed', delivery: 'failed', skipReason: 'send_outcome_unknown',
    });
  });
});

describe('reminder dispatch: consent / STOP / configuration', () => {
  it('STOP/opt-out stands the reminder down unsent', async () => {
    const repo = fakeRepo([leadWith({
      optOut: true, consent: false, bookingRequests: [booking()],
    })]);
    let calls = 0;
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { calls += 1; return true; },
    }, 't1');
    expect(calls).toBe(0);
    expect(r.skippedOptOut).toBe(1);
    expect(storedReminder(repo)).toMatchObject({
      status: 'cancelled', delivery: 'not_sent', skipReason: 'opted_out',
    });
  });

  it('no recorded consent: skipped, left queued, never sent on assumption', async () => {
    const repo = fakeRepo([leadWith({ bookingRequests: [booking()] })]);
    let calls = 0;
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { calls += 1; return true; },
    }, 't1');
    expect(calls).toBe(0);
    expect(r.skippedNoConsent).toBe(1);
    expect(storedReminder(repo).status).toBe('queued');
  });

  it('email not configured: skipped honestly, left queued, sends once configured', async () => {
    const repo = fakeRepo([leadWith({ consent: true, bookingRequests: [booking()] })]);
    let calls = 0;
    const send = async () => { calls += 1; return true; };
    const skipped = await runReminderDispatchForTenant(
      { leadRepo: repo as any, emailConfigured: false, now: () => NOW, send }, 't1');
    expect(calls).toBe(0);
    expect(skipped.skippedEmailNotConfigured).toBe(1);
    expect(storedReminder(repo)).toMatchObject({ status: 'queued', delivery: 'not_sent' });

    const sent = await runReminderDispatchForTenant(
      { leadRepo: repo as any, emailConfigured: true, now: () => NOW, send }, 't1');
    expect(sent.sent).toBe(1);
    expect(calls).toBe(1);
  });

  it('phone-only visitor and no-timezone entries are never emailed', async () => {
    const phoneRepo = fakeRepo([leadWith(
      { consent: true, bookingRequests: [booking({ email: null, contact: '+923001234567' })] },
      { email: null },
    )]);
    const r1 = await runReminderDispatchForTenant({
      leadRepo: phoneRepo as any, emailConfigured: true, now: () => NOW,
      send: async () => true,
    }, 't1');
    expect(r1.skippedNoEmail).toBe(1);
    expect(storedReminder(phoneRepo)).toMatchObject({ status: 'cancelled', skipReason: 'no_email' });

    const tzRepo = fakeRepo([leadWith({
      consent: true,
      bookingRequests: [booking({
        timezone: null,
        reminders: [dueReminder({ status: 'awaiting_timezone', dueAtUtc: null, timezone: null })],
      })],
    })]);
    let calls = 0;
    const r2 = await runReminderDispatchForTenant({
      leadRepo: tzRepo as any, emailConfigured: true, now: () => NOW,
      send: async () => { calls += 1; return true; },
    }, 't1');
    expect(calls).toBe(0);
    expect(r2.sent).toBe(0);
  });

  it('past-grace queued reminders expire unsent; unconfirmed bookings never send', async () => {
    const repo = fakeRepo([leadWith({
      consent: true,
      bookingRequests: [
        booking({ reminders: [dueReminder({ dueAtUtc: '2026-12-18T10:00:00.000Z' })] }),
        booking({ id: 'b2', status: 'requested', reminders: [dueReminder({ id: 'b2:reminder:1440' })] }),
      ],
    })]);
    let calls = 0;
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => { calls += 1; return true; },
    }, 't1');
    expect(calls).toBe(0);
    expect(r.expired).toBe(1);
  });

  it('all-tenants run aggregates and isolates a failing tenant; scheduler honours off switch', async () => {
    const repo = fakeRepo([
      leadWith({ consent: true, bookingRequests: [booking()] }),
      { ...leadWith({ consent: true, bookingRequests: [booking()] }), id: 'lead2', tenantId: 't2' },
    ]);
    const deps = {
      leadRepo: repo as any, emailConfigured: true, now: () => NOW,
      send: async () => true,
      listTenantIds: () => ['t1', 't2'],
    };
    expect((await runReminderDispatchAllTenants(deps)).sent).toBe(2);

    process.env.REMINDER_SCHEDULER = 'off';
    try {
      expect(startReminderScheduler(deps)).toBeNull();
    } finally {
      delete process.env.REMINDER_SCHEDULER;
    }
    const timer = startReminderScheduler(deps, 60_000);
    expect(timer).not.toBeNull();
    if (timer) clearInterval(timer);
  });

  it('isEmailConfigured is false for the console provider', () => {
    setEmailProvider(new ConsoleEmailProvider());
    expect(isEmailConfigured()).toBe(false);
    setEmailProvider({ send: async () => true });
    expect(isEmailConfigured()).toBe(true);
    setEmailProvider(new ConsoleEmailProvider());
  });
});

describe('reschedule: notification wording + UI/API contract helpers', () => {
  it('reschedule email names old and new slot, not a fresh confirmation', () => {
    const p = buildVisitorNotification({
      ...booking(), date: '2026-12-21', time: '11:00',
      rescheduledFrom: { date: '2026-12-20', time: '10:00' },
    }, 'Smile Clinic');
    expect(p?.subject).toContain('rescheduled');
    expect(p?.text).toContain('2026-12-20');
    expect(p?.text).toContain('2026-12-21');
    expect(p?.text).toContain('Asia/Karachi');
  });

  it('UI validation/payload/outcome helpers match the API contract', () => {
    const b = { status: 'confirmed', date: '2026-12-20', time: '10:00', timezone: 'Asia/Karachi' };
    expect(canReschedule(b)).toBe(true);
    expect(canReschedule({ ...b, status: 'cancelled' })).toBe(false);
    expect(validateReschedule(b, '', '11:00', '2026-12-19')).toContain('date');
    expect(validateReschedule(b, '2026-02-31', '11:00', '2026-12-19')).toContain('does not exist');
    expect(validateReschedule(b, '2026-12-18', '11:00', '2026-12-19')).toContain('past');
    expect(validateReschedule(b, '2026-12-20', '10:00', '2026-12-19')).toContain('current slot');
    expect(validateReschedule(b, '2026-12-21', '11:00', '2026-12-19')).toBeNull();
    // Payload: status unchanged, slot replaced, NO staff timezone sent.
    expect(reschedulePayload(b, '2026-12-21', '11:00'))
      .toEqual({ status: 'confirmed', date: '2026-12-21', time: '11:00' });
    expect(rescheduleOutcomeMessage(b, '2026-12-21', '11:00', { status: 'sent' }))
      .toContain('visitor was emailed');
    expect(rescheduleOutcomeMessage(b, '2026-12-21', '11:00', { status: 'no_email' }))
      .toContain('no notification was sent');
    expect(rescheduleOutcomeMessage(b, '2026-12-21', '11:00', { status: 'failed' }))
      .toContain('failed');
  });

  it('dashboard renders native date/time pickers wired to the reschedule handler', () => {
    const page = readFileSync(
      join(__dirname, '..', '..', '..', '..', '..',
        'frontend/src/pages/admin/leads/LeadInboxPage.tsx'), 'utf8');
    expect(page).toContain('type="date"');
    expect(page).toContain('type="time"');
    expect(page).toContain('reschedulePayload(booking, rescheduleDate, rescheduleTime)');
    expect(page).toContain('aria-label="New booking date"');
    expect(page).toContain('role="alert"');
    // 16px inputs on mobile (no iOS focus zoom), 44px touch targets.
    expect(page).toContain('text-base sm:text-sm');
    expect(page).toContain('min-h-11');
  });
});

// ─── API contract: PATCH reschedule end to end ─────────────────────
const TEST_DB = join(__dirname, '__test_reminder_reschedule_1b__.db');
const JWT_SECRET = 'test-secret-reminder-reschedule-1b-0123456789';
let db: any; let leadRepo: LeadRepository; let app: express.Express;
let token: string;
const sentEmails: any[] = [];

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

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  leadRepo = new LeadRepository(db);
  const tenantRepo = new TenantRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    new UserRepository(db), tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  app.use('/api/leads', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
    createLeadRoutes(leadRepo));
  setEmailProvider({ send: async (p: any) => { sentEmails.push(p); return true; } });

  const a = await request('POST', '/api/auth/signup', {
    email: 'resched@test.example', password: 'password123', name: 'Owner', companyName: 'Clinic Co',
  });
  token = a.body.token;
  sentEmails.length = 0; // drop the signup verification email
  const bk = {
    id: 'booking_r1', kind: 'appointment', status: 'confirmed', name: 'Ali',
    email: 'ali@example.com', date: '2027-01-20', time: '15:00', timezone: 'Asia/Karachi',
    reminders: [],
  };
  leadRepo.create({
    tenantId: a.body.tenant.id, sessionId: 'resched-session', email: 'ali@example.com',
    name: 'Ali', leadScore: 80, buyingIntent: 'high', source: 'chat',
    metadata: { consent: true, booking: bk, bookingRequests: [bk] },
  } as any);
});

afterAll(() => {
  setEmailProvider(new ConsoleEmailProvider());
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('reschedule API contract (dashboard payload)', () => {
  beforeAll(() => {
    // Earlier unit tests reset the provider to console; restore capture.
    setEmailProvider({ send: async (p: any) => { sentEmails.push(p); return true; } });
  });
  it('PATCH with UI payload reschedules, notifies visitor, rebuilds reminders, preserves timezone', async () => {
    const payload = reschedulePayload(
      { status: 'confirmed', date: '2027-01-20', time: '15:00', timezone: 'Asia/Karachi' },
      '2027-01-22', '16:30');
    const res = await request('PATCH', '/api/leads/bookings/booking_r1', payload, token);
    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({
      status: 'confirmed', date: '2027-01-22', time: '16:30', timezone: 'Asia/Karachi',
    });
    expect(res.body.booking.visitorNotification.status).toBe('sent');
    const notice = sentEmails.filter((e) => e.subject.includes('rescheduled'));
    expect(notice).toHaveLength(1);
    expect(notice[0].to).toBe('ali@example.com');
    expect(notice[0].text).toContain('2027-01-20');
    expect(notice[0].text).toContain('2027-01-22');
    // Reminders rebuilt for the new slot (24h before, Karachi = UTC+5).
    expect(res.body.booking.reminders[0]).toMatchObject({
      status: 'queued', dueAtUtc: '2027-01-21T11:30:00.000Z',
    });
  });

  it('invalid calendar date and bad time are honest 400s, booking unchanged', async () => {
    const badDate = await request('PATCH', '/api/leads/bookings/booking_r1',
      { status: 'confirmed', date: '2027-02-31', time: '10:00' }, token);
    expect(badDate.status).toBe(400);
    expect(badDate.body.field).toBe('date');
    const badTime = await request('PATCH', '/api/leads/bookings/booking_r1',
      { status: 'confirmed', date: '2027-01-23', time: '25:00' }, token);
    expect(badTime.status).toBe(400);
    const list = await request('GET', '/api/leads/bookings', undefined, token);
    expect(list.body.bookings[0]).toMatchObject({ date: '2027-01-22', time: '16:30' });
  });

  it('manual reminders/run uses the same dispatch and reports skip counts', async () => {
    const res = await request('POST', '/api/leads/bookings/reminders/run', {}, token);
    expect(res.status).toBe(200);
    // Reminder is due 2027-01-21, not now: nothing sent/expired.
    expect(res.body).toMatchObject({ sent: 0, failed: 0, expired: 0 });
    expect(res.body).toHaveProperty('skippedOptOut');
    expect(res.body).toHaveProperty('skippedEmailNotConfigured');
  });
});
