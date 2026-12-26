import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1853c (2026-12-26): RU (Roman Urdu) how-to-book asks without
 * the English "book" verb never entered the booking flow —
 * vertical1553 skipped defect "appointment kaise loon?" only quoted
 * the appointments KB line, "appointment lene ka tareeqa kya hai?"
 * and consultant "session book karne ka tareeqa kya hai?" got a
 * feature line / generic canned, while EN "How do I book?" and RU
 * "appointment book karna hai" both started capture. Russian
 * "как записаться / как забронировать" canned-declined in English.
 * Negated "table book nahi karna, sirf menu batao" falsely OPENED
 * booking. Typed how-to intent (kaise + lena verbs, tareeqa/process
 * shapes, Russian zapisatsya/zabronirovat) now steers into the
 * capture-not-confirm flow in the visitor's language, first slot =
 * name, zero invented slots/prices; negated and info-only shapes
 * never open booking.
 */
const T: any = {
  fashion: {
    profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Returns within 30 days.',
  },
  consultant: {
    profile: { companyName: 'NorthPeak Consulting', businessType: 'consulting' },
    kb: '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Book a consultation call. Strategy, operations and growth consulting for small businesses.',
  },
  restaurant: {
    profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.',
  },
  dentist: {
    profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available.',
  },
};
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const OPENS = /naam bata|apna naam|your name|имя/i;

async function ask(t: any, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'brain1853c-tenant', knowledgeBaseProvider: provider,
    businessProfile: t.profile,
  } as any);
  return out.responseText as string;
}
function expectOpens(text: string, q: string) {
  expect(text, q).toMatch(OPENS);
  expect(text, q).toMatch(/request|заявк/i);
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
  // Capture-not-confirm, zero invented slot/price.
  expect(text, q).toMatch(/confirm|подтверд/i);
  expect(text, q).not.toMatch(/AUD|USD|EUR|\b\d{1,2}\s*(am|pm|baje)\b/i);
}
function expectNotOpens(text: string, q: string) {
  expect(text, q).not.toMatch(OPENS);
  expect(text, q).not.toMatch(/request (start|note) kar|note kar deta/i);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('RU how-to booking entry parity (dentist + consultant + restaurant)', () => {
  it('dentist RU how-to shapes start booking in RU, name first', async () => {
    for (const q of [
      'appointment kaise loon?',
      'appointment kaise le sakta hoon?',
      'appointment lene ka tareeqa kya hai?',
      'appointment ka process kya hai?',
    ]) {
      const text = await ask(T.dentist, q);
      expectOpens(text, q);
      expect(text, q).toMatch(/naam/i);
    }
  }, 60000);

  it('consultant + restaurant RU how-to shapes start booking', async () => {
    for (const [t, q] of [
      [T.consultant, 'session book karne ka tareeqa kya hai?'],
      [T.consultant, 'consultation kaise loon?'],
      [T.restaurant, 'table kaise milegi?'],
      [T.restaurant, 'reservation ka tareeqa kya hai?'],
    ] as const) {
      const text = await ask(t, q);
      expectOpens(text, q);
      expect(text, q).toMatch(/naam/i);
    }
  }, 60000);

  it('EN how-to and RU direct intent still start booking', async () => {
    expectOpens(await ask(T.dentist, 'How do I book an appointment?'), 'en howto');
    expectOpens(await ask(T.dentist, 'appointment book karna hai'), 'ru direct');
    expectOpens(await ask(T.restaurant, 'table kaise book karoon?'), 'ru book verb');
  }, 60000);

  it('Russian how-to + direct booking start booking in Russian', async () => {
    for (const [t, q] of [
      [T.dentist, 'как записаться на приём?'],
      [T.dentist, 'хочу записаться к врачу'],
      [T.restaurant, 'как забронировать столик?'],
    ] as const) {
      const text = await ask(t, q);
      expectOpens(text, q);
      expect(text, q).toMatch(/имя/);
      expect(text, q).not.toMatch(/don't have|your name/i);
    }
  }, 60000);
});

describe('negated / info-only / store shapes never falsely open booking', () => {
  it('negated RU + Russian asks do not open booking', async () => {
    expectNotOpens(await ask(T.restaurant, 'table book nahi karna, sirf menu batao'), 'neg table');
    expectNotOpens(await ask(T.dentist, 'mujhe appointment nahi chahiye'), 'neg appointment');
    expectNotOpens(await ask(T.dentist, 'appointment nahi lena, sirf price batao'), 'neg lena');
    expectNotOpens(await ask(T.dentist, 'не хочу записываться, только цена'), 'neg russian');
  }, 60000);

  it('info-only shapes do not open booking', async () => {
    expectNotOpens(await ask(T.dentist, 'kya appointment lena zaroori hai?'), 'zaroori');
    expectNotOpens(await ask(T.consultant, 'consultation kaise hoti hai?'), 'kaise hoti');
  }, 60000);

  it('store takes no booking for RU how-to', async () => {
    const text = await ask(T.fashion, 'appointment kaise loon?');
    expectNotOpens(text, 'store');
    expect(text).toMatch(/store|booking nahi/i);
  }, 60000);
});
