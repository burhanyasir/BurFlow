import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import {
  createDatabase, UserRepository, TenantRepository, ApiKeyRepository,
  RefreshTokenRepository, ConversationRepository, MessageRepository,
  UsageRepository, LeadRepository, LeadService, type CatalogueRow,
} from '@conversation-engine/saas-core';
import { publicChatAuth } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createAuthRoutes } from '../routes/auth';
import { createChatRoutes } from '../routes/chat';
import { validateOrderEvent, recordOrderEvent } from '../services/order-feed';
import { getActionInbox } from '../services/action-inbox';
import {
  advanceQuiz, assignRoundRobin, detectOrderAction, detectQuizIntent,
  detectRecommendIntent, hashSessionKey, loadEligibleAssignees,
  lookupOrder, orderStatusReply, parseBudgetCents, pickRoundRobin,
  recommendFromCatalogue, recordOrderActionRequest, zeroPartyProfile,
} from '../services/commerce-booking-features';

/**
 * Slice E competitor parity: Gorgias order actions, Rep catalogue
 * recommendations, Octane quiz/zero-party, Drift round-robin routing.
 * Grounded-only: no invented order state, products, prices or
 * availability; store signals never leak to booking types and back.
 */

function row(partial: Partial<CatalogueRow>): CatalogueRow {
  return {
    id: partial.id || Math.random().toString(36).slice(2),
    tenantId: 't1', productId: 'p', title: 'Product', form: 'single',
    units: 1, variant: null, priceCents: 5000, currency: 'AUD',
    compareAtCents: null, sourceUrl: null, sourceHash: 'h',
    observedAt: '2026-12-30T00:00:00.000Z', validUntil: null,
    approvedByOwner: false, status: 'active', ...partial,
  } as CatalogueRow;
}

describe('Gorgias order-action detection', () => {
  it('detects status / cancel / refund with order id + contact', () => {
    expect(detectOrderAction('Where is my order #1234?'))
      .toMatchObject({ action: 'status', orderId: '1234' });
    expect(detectOrderAction('Please cancel my order 9876, email a@b.example'))
      .toMatchObject({ action: 'cancel_request', orderId: '9876', contact: 'a@b.example' });
    expect(detectOrderAction('I want a refund for order #5555'))
      .toMatchObject({ action: 'refund_request', orderId: '5555' });
    expect(detectOrderAction('Track my order')).toMatchObject({ action: 'status' });
  });

  it('never hijacks buying intent or policy FAQs', () => {
    expect(detectOrderAction('I want to order the vest')).toBeNull();
    expect(detectOrderAction('How do I place an order?')).toBeNull();
    expect(detectOrderAction('What is your cancellation policy?')).toBeNull();
    expect(detectOrderAction('What is your refund policy?')).toBeNull();
    expect(detectOrderAction('How much is shipping?')).toBeNull();
  });
});

describe('Rep catalogue recommendations', () => {
  const rows = [
    row({ productId: 'vest', title: 'Dog Cooling Vest', priceCents: 5995 }),
    row({ productId: 'vest', title: 'Dog Cooling Vest 2-Pack', form: 'pack2', units: 2, priceCents: 9995 }),
    row({ productId: 'mat', title: 'Cooling Mat', priceCents: 3995 }),
    row({ productId: 'ghost', title: 'Cooling Ghost', priceCents: 100, status: 'conflict' }),
    row({ productId: 'old', title: 'Cooling Old', priceCents: 100, status: 'stale' }),
    row({ productId: 'expired', title: 'Cooling Expired', priceCents: 100, validUntil: '2020-01-01T00:00:00.000Z' }),
  ];

  it('only active catalogue rows, one per product, real prices', () => {
    const recs = recommendFromCatalogue(rows, { query: 'cooling for my dog' });
    expect(recs.map((r) => r.productId)).toEqual(['vest', 'mat']);
    expect(recs[0].price).toBe('A$59.95');
    expect(recs[0].reason).toContain('cooling');
  });

  it('budget is a hard cap and no-match returns empty, never invented', () => {
    expect(recommendFromCatalogue(rows, { query: 'cooling', budgetCents: 4000 })
      .map((r) => r.productId)).toEqual(['mat']);
    expect(recommendFromCatalogue(rows, { query: 'submarine telescope' })).toEqual([]);
    expect(parseBudgetCents('under $50 please')).toBe(5000);
    expect(parseBudgetCents('budget 50-100')).toBe(10000);
  });

  it('recommend intent is explicit only', () => {
    expect(detectRecommendIntent('Can you recommend something for a puppy?')).toBe(true);
    expect(detectRecommendIntent('What is the price of the vest?')).toBe(false);
    expect(detectRecommendIntent('Where is my order?')).toBe(false);
  });
});

describe('Octane quiz / zero-party', () => {
  it('store quiz asks goal/budget/preference and stores verbatim answers', () => {
    let turn = advanceQuiz(null, 'Take the quiz', 'store');
    expect(turn!.reply).toContain('shopping for');
    turn = advanceQuiz(turn!.draft, 'Cooling vest for my dog', 'store');
    expect(turn!.suggestedOptions).toContain('Under 50');
    turn = advanceQuiz(turn!.draft, '50-100', 'store');
    turn = advanceQuiz(turn!.draft, 'skip', 'store');
    expect(turn!.complete).toBe(true);
    expect(zeroPartyProfile(turn!.draft)).toMatchObject({
      source: 'quiz', kind: 'store',
      answers: { goal: 'Cooling vest for my dog', budget: '50-100' },
    });
  });

  it('booking and SaaS quizzes ask their own questions, never store ones', () => {
    const booking = advanceQuiz(null, 'help me choose', 'booking');
    expect(booking!.reply).toContain('help with');
    expect(booking!.reply).not.toContain('shopping');
    const saas = advanceQuiz(null, 'quiz please', 'saas');
    const step2 = advanceQuiz(saas!.draft, 'More sales', 'saas');
    expect(step2!.reply).toContain('team');
    expect(detectQuizIntent('What are your opening hours?')).toBe(false);
  });

  it('cancel stops and a topic switch escapes instead of swallowing it', () => {
    const start = advanceQuiz(null, 'quiz', 'store')!;
    expect(advanceQuiz(start.draft, 'cancel', 'store')!.cancelled).toBe(true);
    const start2 = advanceQuiz(null, 'quiz', 'store')!;
    expect(advanceQuiz(start2.draft, 'Actually what is the shipping price please', 'store')!.escaped)
      .toBe(true);
  });
});

describe('Drift round-robin routing', () => {
  const members = [
    { userId: 'owner', name: 'Owner', role: 'owner' },
    { userId: 'agent', name: 'Agent', role: 'support_agent' },
    { userId: 'viewer', name: 'Viewer', role: 'viewer' },
  ];

  it('least-loaded wins, viewers never assigned, ties rotate', () => {
    expect(pickRoundRobin(members, new Map())!.userId).toBe('owner');
    expect(pickRoundRobin(members, new Map(), 'owner')!.userId).toBe('agent');
    expect(pickRoundRobin(members, new Map([['owner', 3], ['agent', 1]]))!.userId).toBe('agent');
    expect(pickRoundRobin([{ userId: 'v', name: 'V', role: 'viewer' }], new Map())).toBeNull();
  });
});

// ─── Chat-route integration ─────────────────────────────────────

const JWT_SECRET = 'comp-e-test-secret';
const TEST_DB = join(process.cwd(), 'comp-commerce-booking-dec30.test.db');
let db: any;
let app: any;
let token: string;
let tenantId: string;
let leadRepo: LeadRepository;

function request(method: string, path: string, body?: any, authToken?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
      });
      r.on('error', reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

const KB = [
  'Product: Dog Cooling Vest',
  'Variant: M | Price: A$59.95',
  'URL: https://store.example/vest',
  '',
  'Product: Cooling Mat',
  'Price: A$39.95',
].join('\n');

beforeAll(async () => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  leadRepo = new LeadRepository(db);
  const leadService = new LeadService(leadRepo);
  const kbStub = { getBusinessKnowledge: () => KB };

  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  app.use('/api/chat', publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo), requireTenant(tenantRepo),
    createChatRoutes(new ConversationRepository(db), new MessageRepository(db), new UsageRepository(db),
      kbStub as any, { leadService, leadRepo, featureDb: db }));

  const a = await request('POST', '/api/auth/signup', {
    email: 'owner@comp-e.example', password: 'password123', name: 'Owner One', companyName: 'Store Co',
  });
  token = a.body.token; tenantId = a.body.tenant.id;

  // Second eligible team member for round-robin.
  const b = await request('POST', '/api/auth/signup', {
    email: 'agent@comp-e.example', password: 'password123', name: 'Agent Two', companyName: 'Other Co',
  });
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, joined_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('tm-1', tenantId, b.body.user.id, 'agent@comp-e.example', 'Agent Two', 'support_agent', 'owner', now, now, now);
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('chat: order actions behind chat', () => {
  it('verified (session-linked) order status is grounded, no invented tracking', async () => {
    const sessionId = 'order-verified-session';
    const event = validateOrderEvent({
      orderId: '1234', amount: 59.95, currency: 'AUD', itemCount: 1, sessionKey: sessionId,
    }, tenantId);
    expect(event.ok).toBe(true);
    if (event.ok) recordOrderEvent(db, tenantId, event.event);
    expect(lookupOrder(db, tenantId, '1234')).toMatchObject({ found: true, status: 'paid' });
    expect(hashSessionKey(tenantId, sessionId)).toBeTruthy();

    const res = await request('POST', '/api/chat',
      { message: 'Where is my order #1234?', sessionId }, token);
    expect(res.body.strategy).toBe('order_status');
    expect(res.body.response).toContain('paid');
    expect(res.body.response).toContain('A$59.95');
    expect(res.body.response).toContain("don't have carrier tracking");
    expect(res.body.response).not.toMatch(/tracking number|auspost|dhl/i);
  });

  it('unverified status ask discloses nothing and lands in the owner inbox', async () => {
    const sessionId = 'order-unverified-session';
    const res = await request('POST', '/api/chat',
      { message: 'Where is my order #1234? My email is stranger@example.com', sessionId }, token);
    expect(res.body.strategy).toBe('order_action');
    expect(res.body.response).not.toContain('A$59.95');
    expect(res.body.response).toContain('verify');
    const lead = leadRepo.findBySession(tenantId, sessionId);
    expect((lead?.metadata as any)?.orderRequests).toHaveLength(1);
    expect((lead?.metadata as any)?.orderRequests[0]).toMatchObject({
      action: 'status', orderId: '1234', status: 'requested', orderFoundInFeed: true,
    });
    const inbox = getActionInbox(db, tenantId);
    expect(inbox.counts.order).toBeGreaterThanOrEqual(1);
    expect(inbox.items.some((i: any) => i.kind === 'order')).toBe(true);
  });

  it('cancel is a request behind chat, never claimed cancelled', async () => {
    const sessionId = 'order-cancel-session';
    let res = await request('POST', '/api/chat',
      { message: 'Please cancel my order', sessionId }, token);
    expect(res.body.orderAction).toMatchObject({ action: 'cancel_request', status: 'awaiting_order_id' });
    res = await request('POST', '/api/chat', { message: '#1234', sessionId }, token);
    expect(res.body.orderAction.status).toBe('awaiting_contact');
    res = await request('POST', '/api/chat', { message: 'buyer@example.com', sessionId }, token);
    expect(res.body.orderAction).toMatchObject({ action: 'cancel_request', status: 'requested' });
    expect(res.body.response).toContain('not confirmed yet');
    expect(res.body.response).not.toMatch(/has been cancelled|is cancelled/i);
    // Analytics record carries the hash only, never the raw id/contact.
    const rows = db.prepare(
      "SELECT properties FROM analytics_events WHERE tenant_id = ? AND event = 'order_action_request'",
    ).all(tenantId) as any[];
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(rows)).not.toContain('buyer@example.com');
    expect(recordOrderActionRequest).toBeTypeOf('function');
    expect(orderStatusReply('9', { found: true, status: 'paid' })).toContain('Order 9');
  });
});

describe('chat: recommendations + quiz', () => {
  it('recommends only catalogue products with cards', async () => {
    const res = await request('POST', '/api/chat',
      { message: 'Can you recommend a cooling vest for my dog under $70?', sessionId: 'rec-session' }, token);
    expect(res.body.strategy).toBe('recommendation');
    expect(res.body.response).toContain('Dog Cooling Vest');
    expect(res.body.response).toContain('A$59.95');
    expect(res.body.productCards[0]).toMatchObject({ title: 'Dog Cooling Vest', price: 'A$59.95' });
  });

  it('quiz captures zero-party answers and recommends from the catalogue', async () => {
    const sessionId = 'quiz-session';
    let res = await request('POST', '/api/chat', { message: 'Take the quiz', sessionId }, token);
    expect(res.body.strategy).toBe('quiz');
    res = await request('POST', '/api/chat', { message: 'Cooling mat for my puppy', sessionId }, token);
    expect(res.body.quiz.step).toBe(1);
    res = await request('POST', '/api/chat', { message: 'Under 50', sessionId }, token);
    res = await request('POST', '/api/chat', { message: 'skip', sessionId }, token);
    expect(res.body.strategy).toBe('quiz_complete');
    expect(res.body.response).toContain('Cooling Mat');
    expect(res.body.response).toContain('A$39.95');
    const lead = leadRepo.findBySession(tenantId, sessionId);
    expect((lead?.metadata as any)?.zeroParty).toMatchObject({
      source: 'quiz', answers: { goal: 'Cooling mat for my puppy', budget: 'Under 50' },
    });
  });
});

describe('chat: Drift round-robin meeting routing', () => {
  it('assigns completed demo requests across eligible members in rotation', async () => {
    expect(loadEligibleAssignees(db, tenantId).map((m) => m.name))
      .toEqual(['Owner One', 'Agent Two']);
    const first = assignRoundRobin(db, tenantId);
    expect(first?.name).toBe('Owner One');

    const book = async (sessionId: string, email: string, time = '3pm') => {
      await request('POST', '/api/chat', { message: `I want to book a demo tomorrow at ${time}`, sessionId }, token);
      await request('POST', '/api/chat', { message: 'Test Visitor', sessionId }, token);
      await request('POST', '/api/chat', { message: email, sessionId }, token);
      return request('POST', '/api/chat', { message: 'Sales agent setup', sessionId }, token);
    };
    const one = await book('rr-session-1', 'one@example.com');
    expect(one.body.booking.status).toBe('requested');
    expect(one.body.booking.assignedTo?.name).toBeTruthy();
    expect(one.body.response).toContain('assigned this to');
    const two = await book('rr-session-2', 'two@example.com', '4pm');
    expect(two.body.booking.assignedTo?.name).toBeTruthy();
    // Rotation: the two requests do not both land on the same person.
    expect(two.body.booking.assignedTo.userId).not.toBe(one.body.booking.assignedTo.userId);

    const lead = leadRepo.findBySession(tenantId, 'rr-session-1');
    expect((lead?.metadata as any)?.assignment).toMatchObject({ method: 'round_robin' });
    expect((lead?.metadata as any)?.crm?.assignedToUserId)
      .toBe(one.body.booking.assignedTo.userId);
  });
});
