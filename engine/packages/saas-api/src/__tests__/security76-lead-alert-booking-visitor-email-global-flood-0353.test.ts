/**
 * security76 (team6 hunt 0353): lead-alert email and booking-decision
 * visitor email have NO flood ceiling at all.
 *
 * Lead alerts: dispatchLeadAlerts / dispatchLeadNotifications mail the
 * tenant-configured notificationEmail + alertEmails (up to 20) on every
 * captured lead / handoff, with no per-recipient, per-tenant or global
 * bound. Workspaces are mintable at the 120/15min account-creation
 * ceiling (security71/72); an attacker points a minted tenant's
 * notificationEmail/alertEmails at victim inboxes and generates leads
 * on their own widget (distinct fake visitors, rotating IPs — the
 * handoff trigger's 30/min per-tenant budget, security63, multiplies
 * per minted tenant). Result: unbounded mail to arbitrary addresses
 * from BurFlow's domain — victim inbox flood + Resend quota /
 * sender-reputation burn. security73/74/75 closed this class for
 * auth/invite/demo-visitor mail; the lead-alert channel was left out,
 * and unlike those channels it does not even have a per-recipient
 * bound underneath.
 *
 * Booking decisions: staff PATCH /bookings/:id emails the visitor on
 * confirm/decline/cancel/reschedule/decline-reason change. The booking
 * email is visitor-supplied, so the tenant owner names a victim, then
 * flip-flops confirmed<->requested (or churns declineReason while
 * staying declined) — one email per flip, bounded only by the global
 * 100/min per-IP limiter, which rotating IPs bypass. No per-recipient
 * or global ceiling.
 *
 * Fix (global-ceiling pattern of security73/74/75, completed with the
 * missing per-recipient layer): separate budgets per channel so
 * neither flood locks out the other, claimed synchronously only when a
 * real send is about to happen (suppressed/no-recipient/no-email
 * dispatches consume nothing), claimed slot not refunded on provider
 * failure. Bound the SENDS, never the capture/decision: leads still
 * capture (Slack/webhook still fire) and booking decisions still
 * persist past the ceiling; only the email stops, recorded honestly
 * as rate_limited on the booking.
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
import { dispatchLeadAlerts, dispatchLeadNotifications } from '../services/lead-notifier';
import * as emailModule from '../services/email';
import { setEmailProvider, ConsoleEmailProvider } from '../services/email';

const LEAD_GLOBAL_CAP: number =
  (emailModule as any).LEAD_ALERT_EMAIL_GLOBAL_MAX_PER_WINDOW ?? 240;
const LEAD_PER_RECIPIENT_CAP: number =
  (emailModule as any).LEAD_ALERT_EMAIL_PER_RECIPIENT_MAX_PER_HOUR ?? 30;
const BOOKING_PER_RECIPIENT_CAP: number =
  (emailModule as any).BOOKING_VISITOR_EMAIL_PER_RECIPIENT_MAX_PER_HOUR ?? 10;

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
let leadSeq = 0;
function makeLead(overrides: any = {}): any {
  leadSeq += 1;
  return {
    id: `lead-${leadSeq}`,
    tenantId: 'tenant-attacker',
    sessionId: `sess-${leadSeq}`,
    name: 'Fake Visitor',
    email: `visitor${leadSeq}@synthetic.example`,
    qualificationStatus: 'sales_qualified',
    leadScore: 90,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function fakeMailer() {
  const sent: string[][] = [];
  return {
    sent,
    mailer: {
      isConfigured: true,
      sendLeadAlert: async (recipients: string[]) => { sent.push([...recipients]); },
    } as any,
  };
}

describe('security76 lead-alert email flood', () => {
  it('suppressed / recipient-less dispatches consume nothing; a legit alert still sends', async () => {
    const { mailer, sent } = fakeMailer();
    for (let i = 0; i < 50; i++) {
      // Below threshold, email toggle off, and no recipients at all:
      // none of these may burn budget and lock out real owners.
      dispatchLeadAlerts(mailer, {
        config: { notificationEmail: 'victim@synthetic.example', notifyThreshold: 'sales_qualified_only' },
        lead: makeLead({ qualificationStatus: 'unqualified' }),
      });
      dispatchLeadAlerts(mailer, {
        config: { notificationEmail: 'victim@synthetic.example', emailLeadAlerts: false },
        lead: makeLead(),
      });
      dispatchLeadAlerts(mailer, { config: {}, lead: makeLead() });
    }
    const dispatched = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'legit-owner@synthetic.example' },
      lead: makeLead(),
    });
    await tick();
    expect(dispatched).toBe(1);
    expect(sent).toEqual([['legit-owner@synthetic.example']]);
  });

  it('victim inbox flood stops at the per-recipient cap; Slack still fires past it', async () => {
    const { mailer, sent } = fakeMailer();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: { get: () => null }, text: async () => 'ok',
    });
    const attempts = LEAD_PER_RECIPIENT_CAP + 10;
    let lastDispatched = -1;
    for (let i = 0; i < attempts; i++) {
      lastDispatched = dispatchLeadAlerts(mailer, {
        config: {
          notificationEmail: 'victim@synthetic.example',
          slackWebhookUrl: 'https://hooks.slack.com/leads',
        },
        lead: makeLead(),
        webhookOpts: {
          fetchImpl: fetchMock as any,
          lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        },
      });
    }
    await tick(60);
    // Email to the one victim is capped; the lead alert's other
    // channel keeps working (capture/alerting is not the bound).
    expect(sent).toHaveLength(LEAD_PER_RECIPIENT_CAP);
    expect(sent.every((r) => r.length === 1 && r[0] === 'victim@synthetic.example')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(attempts);
    expect(lastDispatched).toBe(1); // Slack only, no email dispatched
  });

  it('fallback dispatchLeadNotifications path is capped the same way', async () => {
    const providerSent: any[] = [];
    setEmailProvider({ send: async (p: any) => { providerSent.push(p); return true; } });
    try {
      const attempts = LEAD_PER_RECIPIENT_CAP + 5;
      for (let i = 0; i < attempts; i++) {
        dispatchLeadNotifications(
          { notificationEmail: 'victim2@synthetic.example' }, makeLead());
      }
      await tick(60);
      expect(providerSent).toHaveLength(LEAD_PER_RECIPIENT_CAP);
      expect(providerSent.every((p) => p.to === 'victim2@synthetic.example')).toBe(true);
    } finally {
      setEmailProvider(new ConsoleEmailProvider());
    }
  });

  it('distinct-recipient flood across minted tenants stops at the global ceiling (per-recipient counted, all-or-nothing)', async () => {
    const { mailer, sent } = fakeMailer();
    // Budget already claimed above: 1 legit + per-recipient cap x2.
    const alreadyClaimed = 1 + LEAD_PER_RECIPIENT_CAP * 2;
    const listSize = 21; // notificationEmail + 20 alertEmails (widget cap)
    const listsThatFit = Math.floor((LEAD_GLOBAL_CAP - alreadyClaimed) / listSize);
    let listSeq = 0;
    const dispatchList = () => {
      listSeq += 1;
      const recipients = Array.from(
        { length: listSize }, (_, i) => `r${listSeq}-${i}@synthetic.example`);
      return dispatchLeadAlerts(mailer, {
        config: {
          notificationEmail: recipients[0],
          alertEmails: recipients.slice(1).join(','),
        },
        lead: makeLead(),
      });
    };
    for (let i = 0; i < listsThatFit; i++) {
      expect(dispatchList()).toBe(listSize);
    }
    // Next full list does not fit in the remaining global budget:
    // refused whole rather than mailing an arbitrary subset.
    expect(dispatchList()).toBe(0);
    await tick(60);
    expect(sent).toHaveLength(listsThatFit);
    expect(sent.every((r) => r.length === listSize)).toBe(true);
    // A single-recipient legit alert still fits in what remains.
    const dispatched = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'still-legit@synthetic.example' },
      lead: makeLead(),
    });
    await tick();
    expect(dispatched).toBe(1);
    expect(sent[sent.length - 1]).toEqual(['still-legit@synthetic.example']);
  });
});

describe('security76 booking-decision visitor email flood', () => {
  const TEST_DB = join(__dirname, '__test_security76_booking__.db');
  const JWT_SECRET = 'security76-test-secret';
  let db: any;
  let leadRepo: LeadRepository;
  let tenantRepo: TenantRepository;
  let app: express.Express;
  let token: string;
  let tenantId: string;
  const providerSent: any[] = [];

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

  const futureDate = () => new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const seedBooking = (id: string, email: string | null) => {
    const bk = {
      id, kind: 'appointment', status: 'requested', name: 'Visitor', email,
      date: futureDate(), time: '15:00', timezone: 'Asia/Karachi', reminders: [],
    };
    return leadRepo.create({
      tenantId, sessionId: `sess-${id}`, email, name: 'Visitor',
      leadScore: 80, buyingIntent: 'high', source: 'chat',
      metadata: { consent: true, booking: bk, bookingRequests: [bk] },
    } as any);
  };

  beforeAll(async () => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    leadRepo = new LeadRepository(db);
    tenantRepo = new TenantRepository(db);
    app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRoutes(
      new UserRepository(db), tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
    app.use('/api/leads', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
      createLeadRoutes(leadRepo, undefined, undefined, undefined, tenantRepo));
    setEmailProvider({ send: async (p: any) => { providerSent.push(p); return true; } });
    const a = await request('POST', '/api/auth/signup', {
      email: 'sec76-owner@test.example', password: 'password123',
      name: 'Owner', companyName: 'Sec76 Clinic',
    });
    token = a.body.token;
    tenantId = a.body.tenant.id;
    providerSent.length = 0; // signup verification mail is another channel
  });

  afterAll(() => {
    setEmailProvider(new ConsoleEmailProvider());
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('confirm/reopen flip-flop + decline-reason churn stops emailing the victim; decisions still persist', async () => {
    seedBooking('booking_sec76_victim', 'booking-victim@synthetic.example');
    const confirms = BOOKING_PER_RECIPIENT_CAP + 5;
    let last: any = null;
    for (let i = 0; i < confirms; i++) {
      last = await request('PATCH', '/api/leads/bookings/booking_sec76_victim',
        { status: 'confirmed' }, token);
      expect(last.status).toBe(200);
      expect(last.body.booking.status).toBe('confirmed');
      const reopen = await request('PATCH', '/api/leads/bookings/booking_sec76_victim',
        { status: 'requested' }, token);
      expect(reopen.status).toBe(200);
      expect(reopen.body.booking.status).toBe('requested');
    }
    // Decline-reason churn while staying declined also emails per flip.
    for (let i = 0; i < 5; i++) {
      last = await request('PATCH', '/api/leads/bookings/booking_sec76_victim',
        { status: 'declined', declineReason: `reason-${i}` }, token);
      expect(last.status).toBe(200);
      expect(last.body.booking.status).toBe('declined');
    }
    const toVictim = providerSent.filter((p) => p.to === 'booking-victim@synthetic.example');
    expect(toVictim).toHaveLength(BOOKING_PER_RECIPIENT_CAP);
    // Past the ceiling the decision persists and the outcome says so
    // honestly instead of claiming the visitor was emailed.
    expect(last.body.booking.visitorNotification).toMatchObject({
      status: 'rate_limited', forStatus: 'declined',
    });
    const stored: any = leadRepo.searchLeads(tenantId, { page: 1, limit: 10 }).leads
      .find((l: any) => l.email === 'booking-victim@synthetic.example');
    expect(stored.metadata.booking.status).toBe('declined');
  });

  it('a different visitor still gets their decision email (no global lockout from one flood)', async () => {
    seedBooking('booking_sec76_legit', 'booking-legit@synthetic.example');
    const res = await request('PATCH', '/api/leads/bookings/booking_sec76_legit',
      { status: 'confirmed' }, token);
    expect(res.status).toBe(200);
    expect(res.body.booking.visitorNotification).toMatchObject({ status: 'sent' });
    expect(providerSent.filter((p) => p.to === 'booking-legit@synthetic.example'))
      .toHaveLength(1);
  });

  it('booking visitor budget has a global ceiling across distinct recipients', async () => {
    vi.resetModules();
    const fresh: any = await import('../services/email');
    expect(typeof fresh.tryConsumeBookingVisitorEmail).toBe('function');
    const cap = fresh.BOOKING_VISITOR_EMAIL_GLOBAL_MAX_PER_WINDOW;
    let allowed = 0;
    for (let i = 0; i < cap + 10; i++) {
      if (fresh.tryConsumeBookingVisitorEmail(`distinct${i}@synthetic.example`)) allowed += 1;
    }
    expect(allowed).toBe(cap);
  });
});
