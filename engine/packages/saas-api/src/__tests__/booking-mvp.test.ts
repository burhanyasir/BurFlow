import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository, LeadRepository, LeadService,
} from '@conversation-engine/saas-core';
import { authMiddleware, publicChatAuth } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createChatRoutes } from '../routes/chat';
import { createLeadRoutes } from '../routes/leads';
import { advanceBooking, detectBookingIntent, detectEmergency } from '../services/booking';

const NOW = new Date('2026-12-15T09:00:00.000Z'); // a Tuesday

function runFlow(messages: string[], businessType?: string) {
  let draft: any = null;
  const turns: any[] = [];
  for (const message of messages) {
    const turn = advanceBooking(draft, message, { now: NOW, businessType });
    expect(turn, `expected booking turn for: ${message}`).toBeTruthy();
    turns.push(turn);
    draft = turn!.cancelled || turn!.complete ? null : turn!.draft;
    if (turn!.complete) draft = turn!.draft;
  }
  return turns;
}

describe('booking intent detection', () => {
  it('detects demo, appointment and table actions', () => {
    expect(detectBookingIntent('I want to book a demo')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('Can I book an appointment?')).toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('Please reserve a table for 4')).toEqual({ kind: 'table' });
    expect(detectBookingIntent('Book a demo')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('Schedule a call')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('I want a demo')).toEqual({ kind: 'demo' });
  });

  it('infers the kind from the tenant business type for generic requests', () => {
    expect(detectBookingIntent('I would like to book please', 'SaaS software')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('I would like to book please', 'Dental clinic')).toEqual({ kind: 'appointment' });
    expect(detectBookingIntent('I would like to book please', 'Restaurant')).toEqual({ kind: 'table' });
    // Store verticals map to no booking kind at all (1726 batch B).
    expect(detectBookingIntent('I would like to book please', 'E-commerce store')).toBeNull();
  });

  it('does not hijack questions about booking or unrelated questions', () => {
    expect(detectBookingIntent('Do you offer appointments?')).toBeNull();
    // How-to-book naming a kind IS the booking action (live
    // 2026-12-19: it dumped a KB line / canned-declined instead of
    // opening the request flow); bare "how do I book?" stays FAQ.
    expect(detectBookingIntent('How do I book a demo?')).toEqual({ kind: 'demo' });
    expect(detectBookingIntent('How do I book?')).toBeNull();
    expect(detectBookingIntent('What are your opening hours?')).toBeNull();
    expect(detectBookingIntent('How much is the cooling vest?')).toBeNull();
    expect(advanceBooking(null, 'What is the price?', { now: NOW })).toBeNull();
  });
});

describe('booking flow fixtures', () => {
  it('SaaS demo: collects name, contact, date, time and focus one step at a time', () => {
    const turns = runFlow([
      'I want to book a demo tomorrow at 3pm',
      'Ayesha Khan',
      'ayesha@acme.example',
      'Sales agent for our online store',
    ], 'SaaS software');
    expect(turns[0].reply).toContain('not confirmed until they reply');
    expect(turns[0].draft.awaiting).toBe('name');
    expect(turns[0].draft.date).toBe('2026-12-16');
    expect(turns[0].draft.time).toBe('15:00');
    expect(turns[1].draft.awaiting).toBe('contact');
    expect(turns[2].draft.awaiting).toBe('service');
    const done = turns[3];
    expect(done.complete).toBe(true);
    expect(done.draft).toMatchObject({
      kind: 'demo', name: 'Ayesha Khan', contact: 'ayesha@acme.example',
      date: '2026-12-16', time: '15:00', service: 'Sales agent for our online store',
      status: 'requested',
    });
    expect(done.reply).toContain('not a confirmed booking yet');
    expect(done.reply).not.toMatch(/you(?:'re| are) booked/i);
  });

  it('clinic appointment: all-in-one message with phone contact', () => {
    const turns = runFlow([
      "I would like to book an appointment for teeth cleaning on 2027-01-20 at 10am. I'm Sara Ali and my number is 0300 1234567",
    ], 'Dental clinic');
    expect(turns[0].complete).toBe(true);
    expect(turns[0].draft).toMatchObject({
      kind: 'appointment', name: 'Sara Ali', contact: '0300 1234567',
      date: '2027-01-20', time: '10:00', service: 'teeth cleaning', status: 'requested',
    });
  });

  it('restaurant table: party size counts as the service', () => {
    const turns = runFlow([
      'Please reserve a table for 4 tomorrow at 8pm',
      'Bilal Ahmed',
      'bilal@example.com',
    ], 'Restaurant');
    expect(turns[0].draft).toMatchObject({ kind: 'table', partySize: 4, service: 'Table for 4' });
    expect(turns[2].complete).toBe(true);
    expect(turns[2].draft.time).toBe('20:00');
    expect(turns[2].reply).toContain('not a confirmed booking yet');
  });

  it('generic request asks which kind, then continues', () => {
    const turns = runFlow(['I would like to book please', 'Book an appointment', 'Omar Farooq']);
    expect(turns[0].draft.awaiting).toBe('kind');
    expect(turns[0].suggestedOptions).toEqual(['Book a demo', 'Book an appointment', 'Reserve a table', 'Schedule a viewing', 'Book counselling']);
    expect(turns[1].draft.kind).toBe('appointment');
    expect(turns[2].draft.name).toBe('Omar Farooq');
  });

  it('re-prompts on past dates, bad times and bad contacts instead of storing them', () => {
    const turns = runFlow([
      'I want to book a demo',
      'Ayesha Khan',
      'not-a-contact',
      'ayesha@acme.example',
      '2020-01-01',
      '20 Jan 2027',
      '25:00',
      '3pm',
      'Product demo',
    ]);
    expect(turns[2].invalidField).toBe('contact');
    expect(turns[4].invalidField).toBe('date');
    expect(turns[4].draft.date).toBeUndefined();
    expect(turns[6].invalidField).toBe('time');
    expect(turns[8].complete).toBe(true);
    expect(turns[8].draft.date).toBe('2027-01-20');
  });

  it('cancel drops the draft and sends nothing', () => {
    const turns = runFlow(['I want to book a demo tomorrow', 'cancel']);
    expect(turns[1].cancelled).toBe(true);
    expect(turns[1].reply).toContain('nothing was sent');
  });
});

// ─── API: tenant-scoped storage + owner list ──────────────────

const TEST_DB = join(__dirname, '__test_booking_mvp__.db');
const JWT_SECRET = 'test-booking-secret';
let db: any;
let leadRepo: LeadRepository;
let app: express.Express;
let tokenA: string; let tenantA: string;
let tokenB: string; let tenantB: string;

async function request(method: string, path: string, body?: any, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

function futureDate(days: number): string {
  const date = new Date(); date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const refreshTokenRepo = new RefreshTokenRepository(db);
  leadRepo = new LeadRepository(db);
  const leadService = new LeadService(leadRepo);

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET));
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo));
  app.use('/api/chat', publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo), tenantGuard,
    createChatRoutes(new ConversationRepository(db), new MessageRepository(db), new UsageRepository(db),
      undefined, { leadService, leadRepo }));

  const a = await request('POST', '/api/auth/signup', {
    email: 'booking-a@test.example', password: 'password123', name: 'Owner A', companyName: 'SaaS Co',
  });
  tokenA = a.body.token; tenantA = a.body.tenant.id;
  const b = await request('POST', '/api/auth/signup', {
    email: 'booking-b@test.example', password: 'password123', name: 'Owner B', companyName: 'Clinic Co',
  });
  tokenB = b.body.token; tenantB = b.body.tenant.id;
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('booking API', () => {
  it('widget flow stores a tenant-scoped booking lead and the owner can list it', async () => {
    const sessionId = 'booking-session-a';
    let res = await request('POST', '/api/chat', { message: 'I want to book a demo tomorrow at 3pm', sessionId }, tokenA);
    expect(res.status).toBe(200);
    expect(res.body.strategy).toBe('booking_request');
    expect(res.body.booking.awaiting).toBe('name');
    expect(res.body.response).toContain('not confirmed');

    res = await request('POST', '/api/chat', { message: 'Ayesha Khan', sessionId }, tokenA);
    expect(res.body.booking.awaiting).toBe('contact');
    res = await request('POST', '/api/chat', { message: 'ayesha@acme.example', sessionId }, tokenA);
    expect(res.body.booking.awaiting).toBe('service');
    res = await request('POST', '/api/chat', { message: 'Sales agent for our store', sessionId }, tokenA);
    expect(res.body.booking.status).toBe('requested');
    expect(res.body.response).toContain('not a confirmed booking yet');

    const lead = leadRepo.findBySession(tenantA, sessionId);
    expect(lead?.tenantId).toBe(tenantA);
    expect((lead?.metadata as any)?.booking).toMatchObject({ kind: 'demo', status: 'requested', name: 'Ayesha Khan' });
    expect((lead?.metadata as any)?.bookingRequests).toHaveLength(1);
    // CRM seeded on booking (1726 batch B): qualified, tagged,
    // follow-up due, activity logged — no team edit needed.
    const crm = (lead?.metadata as any)?.crm;
    expect(crm.stage).toBe('qualified');
    expect(crm.tags).toEqual(expect.arrayContaining(['booking', 'booking-demo']));
    expect(crm.nextFollowUpAt).toBeTruthy();
    expect(crm.activity.at(-1).detail).toContain('awaiting team confirmation');
    expect(res.body.booking).toMatchObject({ label: 'Demo request', ctaLabel: 'Book a demo' });
    expect(res.body.cta).toMatchObject({ label: 'Book a demo' });

    const list = await request('GET', '/api/leads/bookings', undefined, tokenA);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.bookings[0]).toMatchObject({
      kind: 'demo', status: 'requested', name: 'Ayesha Khan',
      contact: 'ayesha@acme.example', time: '15:00', service: 'Sales agent for our store',
    });
  });

  it('clinic and restaurant requests stay inside their own tenant', async () => {
    const clinic = await request('POST', '/api/chat', {
      message: `I would like to book an appointment for teeth cleaning on ${futureDate(10)} at 10am. I'm Sara Ali and my number is 0300 1234567`,
      sessionId: 'booking-session-b',
    }, tokenB);
    expect(clinic.body.booking).toMatchObject({ kind: 'appointment', status: 'requested' });

    const table = await request('POST', '/api/chat', {
      message: `Please reserve a table for 4 on ${futureDate(3)} at 8pm. My name is Bilal Ahmed, bilal@example.com`,
      sessionId: 'booking-session-a2',
    }, tokenA);
    expect(table.body.booking).toMatchObject({ kind: 'table', status: 'requested', partySize: 4 });

    const listA = await request('GET', '/api/leads/bookings', undefined, tokenA);
    expect(listA.body.bookings.map((b: any) => b.kind).sort()).toEqual(['demo', 'table']);
    const listB = await request('GET', '/api/leads/bookings', undefined, tokenB);
    expect(listB.body.total).toBe(1);
    expect(listB.body.bookings[0]).toMatchObject({ kind: 'appointment', name: 'Sara Ali' });

    const tablesOnly = await request('GET', '/api/leads/bookings?kind=table', undefined, tokenA);
    expect(tablesOnly.body.total).toBe(1);
  });

  it('owner list requires auth', async () => {
    const res = await request('GET', '/api/leads/bookings');
    expect(res.status).toBe(401);
  });

  it('confirm / decline / reopen persist and the list reflects the lifecycle', async () => {
    const list = await request('GET', '/api/leads/bookings', undefined, tokenA);
    const demo = list.body.bookings.find((b: any) => b.kind === 'demo');
    const table = list.body.bookings.find((b: any) => b.kind === 'table');
    expect(demo.status).toBe('requested');
    expect(table.partySize).toBe(4);

    const confirmed = await request('PATCH', `/api/leads/bookings/${demo.id}`, { status: 'confirmed' }, tokenA);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.booking).toMatchObject({ id: demo.id, status: 'confirmed' });
    expect(confirmed.body.booking.decidedAt).toBeTruthy();

    const declined = await request('PATCH', `/api/leads/bookings/${table.id}`, { status: 'declined' }, tokenA);
    expect(declined.status).toBe(200);
    expect(declined.body.booking.status).toBe('declined');

    const after = await request('GET', '/api/leads/bookings', undefined, tokenA);
    expect(after.body.bookings.find((b: any) => b.id === demo.id).status).toBe('confirmed');
    expect(after.body.bookings.find((b: any) => b.id === table.id).status).toBe('declined');

    const onlyConfirmed = await request('GET', '/api/leads/bookings?status=confirmed', undefined, tokenA);
    expect(onlyConfirmed.body.bookings.map((b: any) => b.id)).toEqual([demo.id]);
    const onlyRequested = await request('GET', '/api/leads/bookings?status=requested', undefined, tokenA);
    expect(onlyRequested.body.total).toBe(0);

    // Persisted on the lead itself, not just echoed back.
    const lead = leadRepo.findBySession(tenantA, 'booking-session-a');
    expect((lead?.metadata as any)?.booking.status).toBe('confirmed');
    expect((lead?.metadata as any)?.bookingRequests[0].status).toBe('confirmed');
    expect((lead?.metadata as any)?.bookingRequests[0].statusHistory.at(-1).status).toBe('confirmed');

    const reopened = await request('PATCH', `/api/leads/bookings/${demo.id}`, { status: 'requested' }, tokenA);
    expect(reopened.status).toBe(200);
    expect(reopened.body.booking).toMatchObject({ status: 'requested', decidedAt: null });
  });

  it('rejects invalid status, other-tenant bookings and unauthenticated writes', async () => {
    const listB = await request('GET', '/api/leads/bookings', undefined, tokenB);
    const foreign = listB.body.bookings[0];

    const invalid = await request('PATCH', `/api/leads/bookings/${foreign.id}`, { status: 'maybe' }, tokenB);
    expect(invalid.status).toBe(400);

    const crossTenant = await request('PATCH', `/api/leads/bookings/${foreign.id}`, { status: 'confirmed' }, tokenA);
    expect(crossTenant.status).toBe(404);

    const missing = await request('PATCH', '/api/leads/bookings/booking_nope_1', { status: 'confirmed' }, tokenA);
    expect(missing.status).toBe(404);

    const unauth = await request('PATCH', `/api/leads/bookings/${foreign.id}`, { status: 'confirmed' });
    expect(unauth.status).toBe(401);

    const badFilter = await request('GET', '/api/leads/bookings?status=maybe', undefined, tokenA);
    expect(badFilter.status).toBe(400);

    // None of the rejected writes changed tenant B's booking.
    const after = await request('GET', '/api/leads/bookings', undefined, tokenB);
    expect(after.body.bookings[0].status).toBe('requested');
  });
});


describe('emergency intercept detection', () => {
  it('flags medical emergencies even inside a booking request', () => {
    expect(detectEmergency('I have chest pain, book me an appointment')).toBe(true);
    expect(detectEmergency('my father is unconscious, need a doctor visit')).toBe(true);
    expect(detectEmergency('severe bleeding, please schedule me')).toBe(true);
  });
  it('does not flag ordinary booking or pricing messages', () => {
    expect(detectEmergency('book me a demo tomorrow')).toBe(false);
    expect(detectEmergency('how much is the cooling vest?')).toBe(false);
  });
});
