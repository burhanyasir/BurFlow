import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import {
  advanceBooking, detectBookingIntent, storeBookingBlockedReply,
} from '../services/booking';
import { createChatRoutes } from '../routes/chat';
import {
  resolveCapabilityProfile, canonicalBusinessType,
} from '@conversation-engine/conversation-orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(async () => ({
    response: 'pipeline answer', strategy: 'answer', mood: 'neutral',
    trustScore: 0, buyingIntentScore: 0, stage: 'discovery',
    composition: {}, policy: {}, latencyMs: 1, quickReplies: [],
    uiState: { state: 'idle' }, cta: null, suggestedOptions: [],
  })),
  getState: vi.fn(),
}));

// Phase 1 fix 1: explicit "book an appointment" still opened a real
// appointment flow on the live WagBreeze pet-store tenant after
// PR #91. Root cause: the chat booking intercept classified the raw
// stored profile alone (business_type ecommerce, stale businessType
// salon, no stored domain, no knowledge) as salon services, while
// the widget/brain resolved the same tenant with knowledge as a pet
// store. The store=none kind map was never reached. These tests pin
// the exact live shape at the chat-route level, not just the kind map.
const NOW = new Date('2026-12-17T09:00:00.000Z');
const WAG_RAW_PROFILE = {
  companyName: 'WagBreeze', business_type: 'ecommerce', businessType: 'salon',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const WAG_KB = 'Dog cooling vest A$59.95. Cat water fountain A$49.95. '
  + 'Add to cart. Free shipping Australia-wide. Returns within 30 days. '
  + 'Grooming brush for dogs. Size chart for the vest.';

describe('classification: WagBreeze shape can never resolve to services', () => {
  it('raw profile + pet knowledge is the pet store, no booking', () => {
    const cap = resolveCapabilityProfile(WAG_RAW_PROFILE, WAG_KB);
    expect(cap.vertical).toBe('pet');
    expect(cap.booking).toBe(false);
    expect(canonicalBusinessType(WAG_RAW_PROFILE, WAG_KB)).toBe('pet');
  });

  it('raw profile with NO domain and NO knowledge still cannot flip to salon', () => {
    // The exact pre-fix chat-intercept inputs.
    const cap = resolveCapabilityProfile(WAG_RAW_PROFILE);
    expect(cap.vertical).toBe('ecommerce');
    expect(cap.booking).toBe(false);
    expect(canonicalBusinessType(WAG_RAW_PROFILE)).toBe('ecommerce');
  });

  it('a real salon (primary declaration + services knowledge) still books', () => {
    const cap = resolveCapabilityProfile(
      { business_type: 'salon', industry: 'ecommerce' },
      'Hair salon and spa. Haircut, massage and facial services. Book an appointment. Our services and quote prices.',
    );
    expect(cap.vertical).toBe('services');
    expect(cap.booking).toBe(true);
  });

  it('pet store catalogue words (grooming/booking) do not enable booking', () => {
    const cap = resolveCapabilityProfile(
      { business_type: 'pet' },
      `${WAG_KB} Booking your order is easy. Dog grooming shampoo and cat treats.`,
    );
    expect(cap.vertical).toBe('pet');
    expect(cap.ordering).toBe(true);
    expect(cap.booking).toBe(false);
  });

  it('pet services tenants still book appointments', () => {
    for (const type of ['dog training', 'pet grooming', 'dog walker']) {
      const cap = resolveCapabilityProfile({ business_type: type });
      expect(cap.vertical, type).toBe('pet');
      expect(cap.booking, type).toBe(true);
    }
  });
});

describe('store intercept: explicit booking is redirected, never opened', () => {
  const phrases = [
    'book an appointment', 'Book a demo', 'Reserve a table',
    'Can I book an appointment?', 'I would like to book please',
    'Schedule a viewing', 'Book counselling',
  ];
  it('pet/ecommerce/beauty/home explicit requests get the store redirect', () => {
    for (const type of ['pet', 'ecommerce', 'beauty', 'home', 'retail store']) {
      for (const phrase of phrases) {
        expect(storeBookingBlockedReply(phrase, type), `${type}: ${phrase}`)
          .toMatch(/Booking requests aren't taken here/);
        expect(advanceBooking(null, phrase, { now: NOW, businessType: type }),
          `${type}: ${phrase}`).toBeNull();
      }
    }
  });

  it('questions about booking and negations stay with the normal path', () => {
    for (const phrase of [
      'Do you offer appointments?', 'How do I book?', 'I do not want to book anything',
    ]) {
      expect(storeBookingBlockedReply(phrase, 'pet'), phrase).toBeNull();
    }
  });

  it('booking verticals still book: dentist/clinic/consultant/SaaS/restaurant', () => {
    const cases: Array<[string, string, string]> = [
      ['Book an appointment', 'dental clinic', 'appointment'],
      ['Book an appointment', 'clinic', 'appointment'],
      ['Book a consultation', 'consulting', 'appointment'],
      ['Book a demo', 'saas', 'demo'],
      ['Reserve a table for 4', 'restaurant', 'table'],
    ];
    for (const [phrase, type, kind] of cases) {
      expect(storeBookingBlockedReply(phrase, type), `${type}: ${phrase}`).toBeNull();
      expect(detectBookingIntent(phrase, type), `${type}: ${phrase}`).toEqual({ kind });
      expect(advanceBooking(null, phrase, { now: NOW, businessType: type })?.draft.kind,
        `${type}: ${phrase}`).toBe(kind);
    }
  });
});

describe('chat route: explicit booking on the WagBreeze tenant shape', () => {
  let server: http.Server | undefined;
  let port = 0;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function start(configs: Record<string, any>, knowledge: Record<string, string>) {
    const conversationRepo = {
      findBySession: () => null,
      create: (_t: string, s: string) => ({ id: `conv_${s}`, messageCount: 0 }),
      incrementMessageCount: () => {},
    };
    const messageRepo = { create: () => {}, listOperatorAfter: () => [] };
    const usageRepo = {
      getOrCreate: () => ({ costUsd: 0 }), incrementMessages: () => {},
      incrementTokens: () => {}, incrementCost: () => {}, incrementUsage: () => {},
    };
    const kbProvider: any = {
      getTopicResponse: () => null,
      getAvailableTopics: () => [],
      getBusinessKnowledge: (tenantId: string) => knowledge[tenantId] || '',
      hasOwnKnowledge: (tenantId: string) => !!knowledge[tenantId],
    };
    const widgetConfigRepo: any = { get: (tenantId: string) => configs[tenantId] || null };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = req.headers['x-test-tenant'];
      next();
    });
    app.use('/api/chat', createChatRoutes(
      conversationRepo as any, messageRepo as any, usageRepo as any,
      kbProvider, undefined, undefined, undefined, widgetConfigRepo,
    ));
    server = app.listen(0);
    port = (server.address() as any).port;
  }

  function chat(tenant: string, message: string, sessionId: string) {
    return new Promise<{ status: number; json: any }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/chat', method: 'POST',
          headers: { 'content-type': 'application/json', 'x-test-tenant': tenant },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(raw || '{}') }));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ message, sessionId }));
    });
  }

  it('WagBreeze raw profile + knowledge: appointment/demo/table all blocked', async () => {
    start(
      { 'wag-live': { companyName: 'WagBreeze', businessProfile: { ...WAG_RAW_PROFILE } } },
      { 'wag-live': WAG_KB },
    );
    for (const [i, phrase] of ['book an appointment', 'book a demo', 'reserve a table'].entries()) {
      const res = await chat('wag-live', phrase, `wag-${i}`);
      expect(res.status, phrase).toBe(200);
      expect(res.json.strategy, phrase).toBe('booking_not_available');
      expect(res.json.booking, phrase).toBeUndefined();
      expect(res.json.cta, phrase).toBeNull();
      expect(res.json.response, phrase).toMatch(/Booking requests aren't taken here/);
      expect(res.json.response, phrase).toMatch(/products, prices, shipping and returns/);
      expect(res.json.response, phrase).not.toMatch(/what name|doctor|insurance/i);
      expect(res.json.suggestedOptions.join(' '), phrase).toMatch(/products/i);
    }
  });

  it('WagBreeze raw profile with no knowledge in hand: still blocked', async () => {
    start(
      { 'wag-nokb': { companyName: 'WagBreeze', businessProfile: { ...WAG_RAW_PROFILE } } },
      {},
    );
    const res = await chat('wag-nokb', 'book an appointment', 'wag-nokb-1');
    expect(res.json.strategy).toBe('booking_not_available');
    expect(res.json.booking).toBeUndefined();
  });

  it('clinic and SaaS tenants still open their booking flow in chat', async () => {
    start(
      {
        'clinic-1': { companyName: 'Bright Dental', businessProfile: { business_type: 'dental clinic' } },
        'saas-1': { companyName: 'BurFlow', businessProfile: { business_type: 'ecommerce', industry: 'SaaS' } },
        'rest-1': { companyName: 'Bistro', businessProfile: { business_type: 'restaurant' } },
      },
      {
        'clinic-1': 'Dental clinic. Dentist, teeth whitening and implants. Patients and treatment.',
        'saas-1': 'Pricing plans Free $0 Starter $29 Pro $49 per month. Dashboard integrations api. Book a demo.',
        'rest-1': 'Restaurant menu and chef dishes. Make a reservation. Dining and takeaway.',
      },
    );
    const clinic = await chat('clinic-1', 'book an appointment', 'clinic-s1');
    expect(clinic.json.strategy).toBe('booking_request');
    expect(clinic.json.booking.kind).toBe('appointment');
    const saas = await chat('saas-1', 'book a demo', 'saas-s1');
    expect(saas.json.strategy).toBe('booking_request');
    expect(saas.json.booking.kind).toBe('demo');
    const rest = await chat('rest-1', 'reserve a table', 'rest-s1');
    expect(rest.json.strategy).toBe('booking_request');
    expect(rest.json.booking.kind).toBe('table');
  });
});
