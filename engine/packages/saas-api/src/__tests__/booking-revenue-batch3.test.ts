import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
import {
  buildIcsCalendar, buildReminders, escapeIcsText, foldIcsLine, zonedTimeToUtc,
} from '../services/booking-calendar';
import { buildRevenueAttribution, validateRevenueInput } from '../services/revenue-attribution';

const NOW = new Date('2026-12-16T07:00:00.000Z');
const base = {
  id: 'booking_1', kind: 'demo', name: 'Ayesha Khan', email: 'ayesha@acme.example',
  date: '2027-01-20', time: '15:00', service: 'Sales agent, store; phase 1',
};

describe('ICS export', () => {
  it('requested is tentative and labelled not confirmed; floating time without timezone', () => {
    const { ics, included } = buildIcsCalendar([{ ...base, status: 'requested' }], { now: NOW });
    expect(included).toBe(1);
    expect(ics).toContain('STATUS:TENTATIVE');
    expect(ics).toContain('not confirmed');
    expect(ics).toContain('DTSTART:20270120T150000\r\n');
    expect(ics).not.toContain('TZID');
    expect(ics.replace(/\r\n /g, '')).toContain('floating local time');
    expect(ics).toContain('TRIGGER:-PT24H');
    expect(ics).toContain('TRIGGER:-PT1H');
    expect(ics.endsWith('\r\n')).toBe(true);
  });

  it('confirmed with timezone carries TZID; declined cancels and drops alarms', () => {
    const confirmed = buildIcsCalendar(
      [{ ...base, status: 'confirmed', timezone: 'Asia/Karachi' }], { now: NOW }).ics;
    expect(confirmed).toContain('STATUS:CONFIRMED');
    expect(confirmed).toContain('DTSTART;TZID=Asia/Karachi:20270120T150000');
    expect(confirmed).toContain('DTEND;TZID=Asia/Karachi:20270120T160000');
    const declined = buildIcsCalendar([{ ...base, status: 'declined' }], { now: NOW }).ics;
    expect(declined).toContain('STATUS:CANCELLED');
    expect(declined).not.toContain('VALARM');
  });

  it('escapes text, folds long lines to 75 octets, skips unschedulable bookings', () => {
    expect(escapeIcsText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    const folded = foldIcsLine(`DESCRIPTION:${'x'.repeat(200)}`);
    for (const line of folded.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    const { included, skipped } = buildIcsCalendar(
      [{ ...base, status: 'confirmed' }, { id: 'b2', status: 'confirmed', date: null, time: null }],
      { now: NOW });
    expect({ included, skipped }).toEqual({ included: 1, skipped: 1 });
  });

  it('converts zoned wall time to UTC across DST rules', () => {
    // Karachi is UTC+5 year-round; New York in January is UTC-5.
    expect(zonedTimeToUtc('2027-01-20', '15:00', 'Asia/Karachi')?.toISOString()).toBe('2027-01-20T10:00:00.000Z');
    expect(zonedTimeToUtc('2027-01-20', '15:00', 'America/New_York')?.toISOString()).toBe('2027-01-20T20:00:00.000Z');
    expect(zonedTimeToUtc('2027-07-20', '15:00', 'America/New_York')?.toISOString()).toBe('2027-07-20T19:00:00.000Z');
    expect(zonedTimeToUtc('2027-01-20', '15:00', 'Not/AZone')).toBeNull();
  });
});

describe('reminder queue', () => {
  it('confirmed without timezone awaits timezone and invents no UTC due time', () => {
    const reminders = buildReminders({ ...base, status: 'confirmed' }, NOW);
    expect(reminders.map((r) => r.offsetMinutes)).toEqual([1440, 60]);
    expect(reminders[0]).toMatchObject({
      status: 'awaiting_timezone', delivery: 'not_sent', dueAtUtc: null,
      dueLocal: '2027-01-19T15:00', channel: 'email', recipient: 'ayesha@acme.example',
    });
  });

  it('confirmed with timezone queues real UTC due times; decline cancels', () => {
    const queued = buildReminders({ ...base, status: 'confirmed', timezone: 'Asia/Karachi' }, NOW);
    expect(queued[0]).toMatchObject({ status: 'queued', dueAtUtc: '2027-01-19T10:00:00.000Z' });
    expect(queued[1].dueAtUtc).toBe('2027-01-20T09:00:00.000Z');
    const cancelled = buildReminders({ ...base, status: 'declined', timezone: 'Asia/Karachi' }, NOW);
    expect(cancelled.every((r) => r.status === 'cancelled' && r.delivery === 'not_sent')).toBe(true);
  });
});

describe('revenue attribution', () => {
  it('validates revenue input', () => {
    expect(validateRevenueInput({ amount: 1200.555, currency: 'usd' }))
      .toEqual({ revenue: { amount: 1200.56, currency: 'USD' } });
    expect(validateRevenueInput({ amount: 0, currency: 'USD' })).toHaveProperty('error');
    expect(validateRevenueInput({ amount: -5, currency: 'USD' })).toHaveProperty('error');
    expect(validateRevenueInput({ amount: 10, currency: 'dollars' })).toHaveProperty('error');
    expect(validateRevenueInput('1200')).toHaveProperty('error');
  });

  it('counts only recorded revenue, never sums currencies, and shows no invented ROI', () => {
    const leads: any[] = [
      { id: 'l1', source: 'widget', qualificationStatus: 'sales_qualified', createdAt: '2027-01-05T00:00:00Z',
        metadata: { revenue: { amount: 1000, currency: 'USD', source: 'manual', recordedAt: '2027-01-06T00:00:00Z' } } },
      { id: 'l2', source: 'widget', qualificationStatus: 'unqualified', createdAt: '2027-01-07T00:00:00Z',
        metadata: { revenue: { amount: 500, currency: 'USD', source: 'webhook', recordedAt: '2027-01-08T00:00:00Z' } } },
      { id: 'l3', source: 'api', qualificationStatus: 'sales_qualified', createdAt: '2027-01-09T00:00:00Z',
        metadata: { revenue: { amount: 200, currency: 'AUD', recordedAt: '2027-01-10T00:00:00Z' } } },
      { id: 'l4', source: 'widget', qualificationStatus: 'unqualified', createdAt: '2027-01-11T00:00:00Z', metadata: {} },
      // Malformed stored revenue must not count.
      { id: 'l5', source: 'widget', qualificationStatus: 'unqualified', createdAt: '2027-01-12T00:00:00Z',
        metadata: { revenue: { amount: 'lots', currency: 'USD' } } },
    ];
    const report = buildRevenueAttribution(leads, [
      { status: 'confirmed' }, { status: 'declined' }, { status: 'requested' },
    ]);
    expect(report.currencies).toEqual([
      { currency: 'USD', assistedRevenue: 1500, recordedDeals: 2, averageDeal: 750, largestDeal: 1000 },
      { currency: 'AUD', assistedRevenue: 200, recordedDeals: 1, averageDeal: 200, largestDeal: 200 },
    ]);
    expect(report.funnel).toMatchObject({
      leads: 5, salesQualified: 2, recordedDeals: 3, revenueCoveragePct: 60, bookingConfirmPct: 50,
    });
    expect(report.roi).toBeNull();
    expect(report.roiNote).toContain('not estimated');
    expect(report.bySource.find((s) => s.source === 'widget'))
      .toMatchObject({ leads: 4, recordedDeals: 2, assistedRevenueByCurrency: [{ currency: 'USD', amount: 1500 }] });
  });

  it('empty tenant reports zeroes and null percentages, not fabricated numbers', () => {
    const report = buildRevenueAttribution([], []);
    expect(report.currencies).toEqual([]);
    expect(report.funnel).toMatchObject({ leads: 0, recordedDeals: 0, revenueCoveragePct: null, bookingConfirmPct: null });
  });
});

// ─── API wiring ───────────────────────────────────────────────
const TEST_DB = join(__dirname, '__test_booking_revenue_batch3__.db');
const JWT_SECRET = 'batch3-test-secret';
let db: any; let leadRepo: LeadRepository; let app: express.Express;
let tokenA: string; let tenantA: string; let tokenB: string; let leadIdA: string;

async function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Promise<{ status: number; body: any; headers: any; text: string }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* ics text */ }
          resolve({ status: res.statusCode, body: parsed, headers: res.headers, text: data });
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
  app.use('/api/auth', createAuthRoutes(new UserRepository(db), tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  app.use('/api/leads', authMiddleware(JWT_SECRET), requireTenant(tenantRepo), createLeadRoutes(leadRepo));

  const a = await request('POST', '/api/auth/signup', {
    email: 'batch3-a@test.example', password: 'password123', name: 'Owner A', companyName: 'SaaS Co',
  });
  tokenA = a.body.token; tenantA = a.body.tenant.id;
  const b = await request('POST', '/api/auth/signup', {
    email: 'batch3-b@test.example', password: 'password123', name: 'Owner B', companyName: 'Clinic Co',
  });
  tokenB = b.body.token;

  const lead = leadRepo.create({
    tenantId: tenantA, sessionId: 'batch3-session', email: 'ayesha@acme.example', name: 'Ayesha Khan',
    leadScore: 80, buyingIntent: 'high', source: 'chat',
    metadata: {
      booking: { ...base, status: 'requested' },
      bookingRequests: [{ ...base, status: 'requested' }],
    },
  } as any);
  leadIdA = lead.id;
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('booking calendar + revenue API', () => {
  it('confirm with timezone queues reminders and exports a confirmed ICS', async () => {
    const badTz = await request('PATCH', '/api/leads/bookings/booking_1',
      { status: 'confirmed', timezone: 'Mars/Olympus' }, tokenA);
    expect(badTz.status).toBe(400);

    const confirmed = await request('PATCH', '/api/leads/bookings/booking_1',
      { status: 'confirmed', timezone: 'Asia/Karachi' }, tokenA);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.booking.timezone).toBe('Asia/Karachi');
    expect(confirmed.body.booking.reminders).toHaveLength(2);
    expect(confirmed.body.booking.reminders[0]).toMatchObject({
      status: 'queued', delivery: 'not_sent', dueAtUtc: '2027-01-19T10:00:00.000Z',
    });

    const queue = await request('GET', '/api/leads/bookings/reminders', undefined, tokenA);
    expect(queue.body.total).toBe(2);
    expect(queue.body.deliveryNote).toContain('Email reminders for confirmed bookings are sent automatically');

    const ics = await request('GET', '/api/leads/bookings/booking_1/calendar.ics', undefined, tokenA);
    expect(ics.status).toBe(200);
    expect(ics.headers['content-type']).toContain('text/calendar');
    expect(ics.headers['cache-control']).toContain('no-store');
    expect(ics.text).toContain('STATUS:CONFIRMED');
    expect(ics.text).toContain('DTSTART;TZID=Asia/Karachi:20270120T150000');

    const all = await request('GET', '/api/leads/bookings/calendar.ics', undefined, tokenA);
    expect(all.headers['x-calendar-events']).toBe('1');

    // Tenant isolation + auth on every new surface.
    expect((await request('GET', '/api/leads/bookings/booking_1/calendar.ics', undefined, tokenB)).status).toBe(404);
    expect((await request('GET', '/api/leads/bookings/reminders', undefined, tokenB)).body.total).toBe(0);
    expect((await request('GET', '/api/leads/bookings/calendar.ics')).status).toBe(401);
  });

  it('declining stands the reminder queue down', async () => {
    const declined = await request('PATCH', '/api/leads/bookings/booking_1', { status: 'declined' }, tokenA);
    expect(declined.body.booking.reminders.every((r: any) => r.status === 'cancelled')).toBe(true);
    const queue = await request('GET', '/api/leads/bookings/reminders', undefined, tokenA);
    expect(queue.body.total).toBe(0);
    const ics = await request('GET', '/api/leads/bookings/calendar.ics?status=all', undefined, tokenA);
    expect(ics.text).toContain('STATUS:CANCELLED');
    // Restore for the revenue test's booking counts.
    await request('PATCH', '/api/leads/bookings/booking_1', { status: 'confirmed' }, tokenA);
  });

  it('records revenue on a lead and reports assisted revenue honestly', async () => {
    const bad = await request('PATCH', `/api/leads/${leadIdA}`, { revenue: { amount: -1, currency: 'USD' } }, tokenA);
    expect(bad.status).toBe(400);

    const saved = await request('PATCH', `/api/leads/${leadIdA}`,
      { revenue: { amount: 2500, currency: 'aud' } }, tokenA);
    expect(saved.status).toBe(200);
    expect(saved.body.lead.metadata.revenue).toMatchObject({ amount: 2500, currency: 'AUD', source: 'manual' });

    const report = await request('GET', '/api/leads/revenue-attribution', undefined, tokenA);
    expect(report.status).toBe(200);
    expect(report.body.currencies).toEqual([
      { currency: 'AUD', assistedRevenue: 2500, recordedDeals: 1, averageDeal: 2500, largestDeal: 2500 },
    ]);
    expect(report.body.funnel).toMatchObject({ leads: 1, recordedDeals: 1, revenueCoveragePct: 100 });
    expect(report.body.funnel.bookings.confirmed).toBe(1);
    expect(report.body.roi).toBeNull();

    const other = await request('GET', '/api/leads/revenue-attribution', undefined, tokenB);
    expect(other.body.currencies).toEqual([]);
    expect((await request('GET', '/api/leads/revenue-attribution')).status).toBe(401);
    expect((await request('GET', '/api/leads/revenue-attribution?startDate=soon', undefined, tokenA)).status).toBe(400);
  });

  it('webhook revenue is validated and stamped as webhook-sourced', async () => {
    const bad = await request('POST', '/api/leads/webhook',
      { email: 'x@y.example', revenue: { amount: 'lots', currency: 'USD' } }, tokenA);
    expect(bad.status).toBe(400);
    const ok = await request('POST', '/api/leads/webhook',
      { email: 'buyer@store.example', name: 'Buyer', revenue: { amount: 99.95, currency: 'AUD' } }, tokenA);
    expect(ok.status).toBe(200);
    expect(ok.body.lead.metadata.revenue).toMatchObject({ amount: 99.95, currency: 'AUD', source: 'webhook' });
    const report = await request('GET', '/api/leads/revenue-attribution', undefined, tokenA);
    expect(report.body.currencies[0]).toMatchObject({ currency: 'AUD', assistedRevenue: 2599.95, recordedDeals: 2 });
  });
});
