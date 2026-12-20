import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository, LeadRepository, LeadService,
  extractContactDetails,
} from '@conversation-engine/saas-core';
import { authMiddleware, publicChatAuth } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createChatRoutes } from '../routes/chat';
import { createLeadRoutes } from '../routes/leads';
import { createPublicRoutes } from '../routes/public';
import { advanceBooking } from '../services/booking';

const NOW = new Date('2026-12-17T12:53:00.000Z'); // Thursday

function run(messages: string[], options: { businessType?: string; timezone?: string; now?: Date } = {}) {
  let draft: any = null;
  const turns: any[] = [];
  for (const message of messages) {
    const turn = advanceBooking(draft, message, { now: options.now || NOW, businessType: options.businessType, timezone: options.timezone });
    turns.push(turn);
    draft = turn && !turn.complete && !turn.cancelled && !turn.escaped ? turn.draft : null;
  }
  return turns;
}

describe('booking slot capture vs new-intent escape (batch I)', () => {
  it('bare service answers (sales/pricing/support/agent) complete instead of escaping', () => {
    for (const focus of ['sales', 'pricing', 'support', 'agent']) {
      const turns = run(['Book a demo', 'Ali Khan', 'ali@example.com', 'tomorrow', '3pm', focus]);
      expect(turns.at(-1).escaped, focus).toBeUndefined();
      expect(turns.at(-1).complete, focus).toBe(true);
      expect(turns.at(-1).draft.service).toBe(focus);
    }
  });

  it('bare topic words still escape at the name step', () => {
    const turns = run(['Book a demo', 'pricing please']);
    expect(turns.at(-1).escaped).toBe(true);
  });

  it('questions mid-flow escape instead of becoming the name or service', () => {
    for (const q of ['Where is the clinic?', 'Which courses are available?', 'Can I pay by card?', 'Tell me about your company', 'I have a question']) {
      const turns = run(['Book a demo', q]);
      expect(turns.at(-1).escaped, q).toBe(true);
      expect(turns.at(-1).draft.name, q).toBeUndefined();
    }
    const atService = run(['Book a demo', 'Ali', 'ali@example.com', 'tomorrow', '3pm', 'How long does it take?']);
    expect(atService.at(-1).escaped).toBe(true);
    expect(atService.at(-1).draft.service).toBeUndefined();
  });

  it('question-shaped answers carrying a field value still count as answers', () => {
    const turns = run(['Book a demo', 'Ali', 'ali@example.com', 'Can we do tomorrow at 3pm?', 'sales demo']);
    expect(turns.at(-1).complete).toBe(true);
    expect(turns.at(-1).draft).toMatchObject({ date: '2026-12-18', time: '15:00' });
  });

  it('party size: word numbers parse, zero re-prompts, never completes', () => {
    const two = run(['Reserve a table for two tomorrow 7pm', 'Ali', 'ali@example.com']);
    expect(two.at(-1).complete).toBe(true);
    expect(two.at(-1).draft).toMatchObject({ partySize: 2, service: 'Table for 2' });

    const zero = run(['Reserve a table for 0 people tomorrow 7pm', 'Ali', 'ali@example.com']);
    expect(zero.at(-1).complete).toBe(false);
    expect(zero.at(-1).draft.awaiting).toBe('service');
    expect(zero.at(-1).draft.partySize).toBeUndefined();

    const zeroAnswer = run(['Reserve a table tomorrow 7pm', 'Ali', 'ali@example.com', '0']);
    expect(zeroAnswer.at(-1).complete).toBe(false);
    expect(zeroAnswer.at(-1).draft.awaiting).toBe('service');
  });

  it('"skip" is not a service/focus answer', () => {
    const turns = run(['Book a demo', 'Ali', 'ali@example.com', 'tomorrow', '3pm', 'skip']);
    expect(turns.at(-1).complete).toBe(false);
    expect(turns.at(-1).draft.awaiting).toBe('service');
  });

  it('far-future dates are rejected as typos', () => {
    const turns = run(['Book a demo', 'Ali', 'ali@example.com', '9999-12-31']);
    expect(turns.at(-1).invalidField).toBe('date');
    expect(turns.at(-1).draft.date).toBeUndefined();
  });

  it('midnight and dotted pm times parse', () => {
    const turns = run(['Book a demo', 'Ali', 'ali@example.com', 'tomorrow', '3.30pm', 'sales demo']);
    expect(turns.at(-1).draft.time).toBe('15:30');
    const mid = run(['Book a demo', 'Ali', 'ali@example.com', 'tomorrow', 'midnight', 'sales demo']);
    expect(mid.at(-1).draft.time).toBe('00:00');
  });

  it('today/tomorrow resolve in the visitor timezone, not server UTC', () => {
    // 2026-12-17T20:30Z is already 2026-12-18 01:30 in Karachi.
    const now = new Date('2026-12-17T20:30:00.000Z');
    const turns = run(['Book a demo', 'Ali', 'ali@example.com', 'tomorrow', '3pm', 'sales demo'],
      { now, timezone: 'Asia/Karachi' });
    expect(turns.at(-1).draft.date).toBe('2026-12-19');
    expect(turns.at(-1).draft.timezone).toBe('Asia/Karachi');
  });

  it('a slot already past in the visitor timezone re-prompts for time', () => {
    // 12:53 UTC = 17:53 Karachi; today 3pm Karachi has passed.
    const turns = run(['Book a demo', 'Ali', 'ali@example.com', 'today', '3pm'],
      { timezone: 'Asia/Karachi' });
    expect(turns.at(-1).complete).toBe(false);
    expect(turns.at(-1).invalidField).toBe('time');
    expect(turns.at(-1).draft.time).toBeUndefined();
    // Without a timezone the wall-clock reading is ambiguous: no guess.
    const noTz = run(['Book a demo', 'Ali', 'ali@example.com', 'today', '9am', 'sales demo']);
    expect(noTz.at(-1).complete).toBe(true);
  });
});

describe('lead contact extraction (batch I)', () => {
  it('order/reference numbers and ID fragments are not phones', () => {
    expect(extractContactDetails('my order 1234567 has not arrived').phone).toBeUndefined();
    expect(extractContactDetails('the price is 12345678 total').phone).toBeUndefined();
    expect(extractContactDetails('CNIC 35202-1234567-1').phone).toBeUndefined();
  });

  it('real phones still extract', () => {
    expect(extractContactDetails('call me on 555-123-4567').phone).toBe('555-123-4567');
    expect(extractContactDetails('my number is +92 300 1234567').phone).toContain('300');
    expect(extractContactDetails('phone 03001234567').phone).toBe('03001234567');
  });
});

// ─── API: dedup, lifecycle, validation ────────────────────────

const TEST_DB = join(__dirname, '__test_booking_lead_1253__.db');
const JWT_SECRET = 'test-secret-booking-lead-1253';
let db: any;
let leadRepo: LeadRepository;
let app: express.Express;
let token: string;
let tenantId: string;
const notified: any[] = [];

async function request(method: string, path: string, body?: any, authToken?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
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
  app.use('/api/public', createPublicRoutes(leadRepo, tenantRepo));
  app.use('/api/chat', publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo), tenantGuard,
    createChatRoutes(new ConversationRepository(db), new MessageRepository(db), new UsageRepository(db),
      undefined, { leadService, leadRepo, notifyLeadCaptured: (lead: any) => notified.push(lead.id) }));

  const a = await request('POST', '/api/auth/signup', {
    email: 'booking-1253@test.example', password: 'password123', name: 'Owner', companyName: 'SaaS Co',
  });
  token = a.body.token; tenantId = a.body.tenant.id;
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('lead dedup + booking lifecycle (batch I)', () => {
  it('same email in a new session does NOT merge (unverified email is not identity)', () => {
    // Regression (tenant P1, 2026-12-20): email-merge let any visitor
    // overwrite an existing customer's lead by typing their email.
    // A new session now gets its own lead, flagged as an unverified
    // possible duplicate; the original lead is untouched.
    const first = leadRepo.upsertBySession({
      tenantId, sessionId: 'sess-1', email: 'Dup@Example.com', name: 'Dup',
      qualificationStatus: 'unqualified', leadScore: 10, buyingIntent: 'low', source: 'chat',
      metadata: { bookingRequests: [{ id: 'bk_1', status: 'requested' }] },
    });
    const second = leadRepo.upsertBySession({
      tenantId, sessionId: 'sess-2', email: 'dup@example.com',
      qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'chat',
      metadata: { bookingRequests: [{ id: 'bk_2', status: 'requested' }] },
    });
    expect(second.isNew).toBe(true);
    expect(second.lead.id).not.toBe(first.lead.id);
    expect(second.lead.email).toBe('dup@example.com');
    expect(second.lead.sessionId).toBe('sess-2');
    expect((second.lead.metadata as any).unverifiedEmailMatch).toBe(true);
    expect((second.lead.metadata as any).possibleDuplicateOfLeadId).toBe(first.lead.id);
    // No booking history copied across sessions.
    expect((second.lead.metadata as any).bookingRequests.map((r: any) => r.id))
      .toEqual(['bk_2']);
    // Original lead completely untouched.
    const original = leadRepo.findById(first.lead.id)!;
    expect(original.sessionId).toBe('sess-1');
    expect(original.name).toBe('Dup');
    expect(original.leadScore).toBe(10);
    expect((original.metadata as any).bookingRequests.map((r: any) => r.id))
      .toEqual(['bk_1']);
    // Tenant scoping: same email elsewhere is a different lead.
    expect(leadRepo.findByEmail('other-tenant', 'dup@example.com')).toBeNull();
  });

  it('identical re-booking minutes later does not duplicate or re-notify', async () => {
    const date = futureDate(5);
    const flow = async () => {
      await request('POST', '/api/chat', { message: `I want to book a demo on ${date} at 3pm`, sessionId: 'dup-booking-1' }, token);
      await request('POST', '/api/chat', { message: 'Ayesha Khan', sessionId: 'dup-booking-1' }, token);
      await request('POST', '/api/chat', { message: 'ayesha1253@acme.example', sessionId: 'dup-booking-1' }, token);
      return request('POST', '/api/chat', { message: 'sales', sessionId: 'dup-booking-1' }, token);
    };
    const first = await flow();
    expect(first.body.booking.status).toBe('requested');
    const notifyCount = notified.length;

    const again = await flow();
    expect(again.body.response).toContain('already with the team');
    expect(again.body.response).toContain('not a confirmed booking');
    expect(notified.length).toBe(notifyCount);

    const lead = leadRepo.findBySession(tenantId, 'dup-booking-1');
    const requests = (lead?.metadata as any)?.bookingRequests || [];
    expect(requests.filter((r: any) => r.contact === 'ayesha1253@acme.example')).toHaveLength(1);
  });

  it('collecting/cancelled drafts cannot be confirmed; confirm is idempotent', async () => {
    const lead = leadRepo.create({
      tenantId, sessionId: 'lifecycle-1', email: 'life@example.com',
      qualificationStatus: 'sales_qualified', leadScore: 90, buyingIntent: 'high', source: 'chat',
      metadata: {
        booking: { id: 'bk_cancelled', kind: 'demo', status: 'cancelled', date: futureDate(3), time: '15:00' },
        bookingRequests: [
          { id: 'bk_collecting', kind: 'demo', status: 'collecting', date: futureDate(3), time: '15:00' },
          { id: 'bk_open', kind: 'demo', status: 'requested', date: futureDate(3), time: '15:00', contact: 'life@example.com' },
        ],
      },
    });
    expect(lead.id).toBeTruthy();

    const cancelled = await request('PATCH', '/api/leads/bookings/bk_cancelled', { status: 'confirmed' }, token);
    expect(cancelled.status).toBe(404);
    const collecting = await request('PATCH', '/api/leads/bookings/bk_collecting', { status: 'confirmed' }, token);
    expect(collecting.status).toBe(404);

    const confirmed = await request('PATCH', '/api/leads/bookings/bk_open', { status: 'confirmed', timezone: 'Asia/Karachi' }, token);
    expect(confirmed.status).toBe(200);
    const historyLen = (leadRepo.findById(lead.id)?.metadata as any).bookingRequests
      .find((r: any) => r.id === 'bk_open').statusHistory.length;

    const again = await request('PATCH', '/api/leads/bookings/bk_open', { status: 'confirmed', timezone: 'Asia/Karachi' }, token);
    expect(again.status).toBe(200);
    const after = (leadRepo.findById(lead.id)?.metadata as any).bookingRequests
      .find((r: any) => r.id === 'bk_open');
    expect(after.statusHistory).toHaveLength(historyLen);
    expect(after.status).toBe('confirmed');
  });

  it('webhook lead validation + metadata cannot forge a confirmed booking', async () => {
    const forged = await request('POST', '/api/leads/webhook', {
      email: 'Forge@Example.com', name: 'Forge', sessionId: 'forge-1', leadScore: 9999,
      metadata: { bookingRequests: [{ id: 'bk_forged', kind: 'demo', status: 'confirmed', date: futureDate(2), time: '10:00' }] },
    }, token);
    expect(forged.status).toBe(200);
    expect(forged.body.lead.email).toBe('forge@example.com');
    expect(forged.body.lead.leadScore).toBeLessThanOrEqual(100);
    const list = await request('GET', '/api/leads/bookings', undefined, token);
    expect(list.body.bookings.some((b: any) => b.id === 'bk_forged')).toBe(false);

    const badEmail = await request('POST', '/api/leads/webhook', { email: 'not-an-email', sessionId: 'forge-2' }, token);
    expect(badEmail.status).toBe(400);
    const badIntent = await request('POST', '/api/leads/webhook', { email: 'ok@example.com', buyingIntent: 'urgent', sessionId: 'forge-3' }, token);
    expect(badIntent.status).toBe(400);
  });

  it('public demo lead: past/garbage slot rejected, double-submit deduped', async () => {
    const past = await request('POST', '/api/public/leads', {
      source: 'demo', name: 'Past', email: 'past1253@example.com', company: 'Co',
      preferredDate: '2020-01-01', preferredTime: '10:00',
    });
    expect(past.status).toBe(400);
    const garbage = await request('POST', '/api/public/leads', {
      source: 'demo', name: 'Garbage', email: 'garbage1253@example.com', company: 'Co',
      preferredDate: futureDate(4), preferredTime: '25:99',
    });
    expect(garbage.status).toBe(400);

    const payload = {
      source: 'demo', name: 'Double', email: 'Double1253@Example.com', company: 'Co',
      preferredDate: futureDate(4), preferredTime: '10:00',
    };
    const first = await request('POST', '/api/public/leads', payload);
    const second = await request('POST', '/api/public/leads', payload);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.duplicate).toBe(true);
  });
});
