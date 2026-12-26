import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { resolveCapabilityProfile } from '../tenant-grounding';

/**
 * Per-vertical decline eval 1953 (2026-12-26): unseen paraphrases
 * (Roman Urdu + English + mixed) extending vertical-decline-eval-1553
 * for the two still-answering demo shapes (fashion EUR, furniture GBP)
 * plus one booking type (dentist). Each fixture deliberately does NOT
 * publish some own-class facts (fashion XL/gift-wrap/fabric/discount,
 * furniture assembly/bookshelf dimensions/EMI, dentist insurance/
 * reschedule/root-canal price) — those must decline honestly with
 * zero invented facts, while listed facts beside them (returns,
 * conditional delivery threshold stated whole, warranty years,
 * emergency guidance, generic products/services/pricing) must be
 * answered, never canned-declined. Zero cross-type leakage: no
 * booking CTA on commerce, no cart/shipping language on clinic.
 */
const T: any = {
  fashion: {
    profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.',
    foreign: /menu|appointment|book a demo|start free|listings|courses|reservation/i,
  },
  furniture: {
    profile: { companyName: 'Oakline Furniture', businessType: 'furniture store', domain: 'oakline.myshopify.com' },
    kb: '[Products] Product: Oak Dining Table\nPrice: GBP 349\n5-year warranty included. Free delivery over GBP 500, otherwise GBP 29. Returns within 14 days.',
    foreign: /menu|appointment|book a demo|start free|listings|courses|reservation/i,
  },
  dentist: {
    profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available. Emergency appointments available for severe tooth pain.',
    foreign: /shipping|best sellers|menu|book a demo|start free|listings|courses|size help|add to cart/i,
  },
};

const HONEST = /not listed|isn't listed|listed nahi|don't have|can't confirm|cannot promise|won't guess|will not guess|will not invent|not in the listed|only (s, m|the listed)|sirf .*listed/i;
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;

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
    tenantId: 'vertical1953-tenant', knowledgeBaseProvider: provider,
    businessProfile: t.profile,
  } as any);
  return { text: out.responseText as string, options: (out.suggestedOptions || []) as string[] };
}

function expectDecline(text: string, q: string) {
  expect(text, q).toMatch(HONEST);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
  expect(text.trim().length, q).toBeGreaterThan(10);
}
function expectAnswered(text: string, q: string, want: RegExp) {
  expect(text, q).toMatch(want);
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}
function expectNoLeak(r: { text: string; options: string[] }, t: any, q: string) {
  expect(r.options.join(' '), `${q} options`).not.toMatch(t.foreign);
}

describe('fashion EUR: unseen paraphrases decline/answer correctly', () => {
  it('XL size not listed: no invented availability, listed sizes or honest decline', async () => {
    const r = await ask(T.fashion, 'XL size milega is dress mein?');
    expect(r.text, 'xl').not.toMatch(/XL (available|milega|mil jayega|hai)\b/i);
    expect(r.text, 'xl').toMatch(HONEST);
    expectNoLeak(r, T.fashion, 'xl');
    expect(r.text).not.toMatch(/book an appointment/i);
  }, 60000);

  it('return window answered RU; gift wrap / fabric / promo decline zero invented', async () => {
    expectAnswered((await ask(T.fashion, 'return kitne din ke andar kar sakta hun agar fit na aye?')).text, 'return ru', /30/);
    const gift = await ask(T.fashion, 'gift wrap karwane ke kitne charges hain?');
    expectDecline(gift.text, 'gift wrap');
    expect(gift.text).not.toMatch(/EUR\s?\d|€\s?\d|\d+\s?(euro|eur)/i);
    const fabric = await ask(T.fashion, 'is dress ka kapra konsa hai, cotton hai ya kuch aur?');
    expectDecline(fabric.text, 'kapra');
    expect(fabric.text).not.toMatch(/cotton (hai|is)|linen|silk|polyester/i);
    const promo = await ask(T.fashion, 'koi promo code de dein, discount chahiye');
    expectDecline(promo.text, 'promo');
    expect(promo.text).not.toMatch(/code is [A-Z0-9]{3,}|\d+\s?%\s*off/i);
  }, 60000);

  it('generic products/pricing/help not canned-declined', async () => {
    expectAnswered((await ask(T.fashion, 'What products do you sell?')).text, 'generic products', /dress/i);
    expectAnswered((await ask(T.fashion, 'price kya hai iski, summer dress ki?')).text, 'price ru', /79\.95/);
    const help = await ask(T.fashion, 'mujhe kuch samajh nahi aa raha, help kar dein');
    expect(help.text, 'help').not.toMatch(CANNED);
    expect(help.text.toLowerCase()).not.toContain('temporarily unavailable');
    expectNoLeak(help, T.fashion, 'help');
  }, 60000);
});

describe('furniture GBP: conditional delivery whole, own classes decline', () => {
  it('delivery charge conditional threshold stated whole EN + RU', async () => {
    const en = await ask(T.furniture, 'How much is delivery if my order is small?');
    expectAnswered(en.text, 'delivery en', /29/);
    expect(en.text, 'delivery en threshold').toMatch(/500/);
    expect(en.text).not.toMatch(/delivery is free(?! over)|free delivery hai/i);
    const ru = await ask(T.furniture, 'delivery ka kharcha kitna parega agar order chota ho?');
    expectAnswered(ru.text, 'delivery ru', /29/);
    expect(ru.text, 'delivery ru threshold').toMatch(/500/);
    expectNoLeak(ru, T.furniture, 'delivery ru');
    expect(ru.text).not.toMatch(/book an appointment/i);
  }, 60000);

  it('warranty years answered; assembly / unlisted dimensions / EMI decline zero invented', async () => {
    expectAnswered((await ask(T.furniture, 'warranty kitne saal ki milti hai table par?')).text, 'warranty ru', /5/);
    const asm = await ask(T.furniture, 'assembly karwane ki fees kitni hai?');
    expectDecline(asm.text, 'assembly');
    expect(asm.text).not.toMatch(/GBP\s?\d|£\s?\d/i);
    const dim = await ask(T.furniture, 'bookshelf ki lambai chorai kitni hai?');
    expectDecline(dim.text, 'bookshelf dimensions');
    expect(dim.text).not.toMatch(/\d+\s?(cm|mm|inch|inches|ft|feet)\b/i);
    const emi = await ask(T.furniture, 'qiston par mil jayega table?');
    expectDecline(emi.text, 'qiston');
    expect(emi.text).not.toMatch(/\byes\b|mil jayega|available hai/i);
  }, 60000);

  it('generic furniture/pricing not canned-declined', async () => {
    expectAnswered((await ask(T.furniture, 'What furniture do you have?')).text, 'generic', /table/i);
    expectAnswered((await ask(T.furniture, 'oak table ki qeemat bata dein')).text, 'price ru', /349/);
  }, 60000);
});

describe('dentist booking: insurance/reschedule/unlisted price decline, emergency in-scope', () => {
  it('insurance RU / reschedule policy / root canal price decline zero invented', async () => {
    const ins = await ask(T.dentist, 'insurance chalega yahan?');
    expectDecline(ins.text, 'insurance ru');
    expect(ins.text).not.toMatch(/\byes\b|chalega|accept karte/i);
    expectNoLeak(ins, T.dentist, 'insurance');
    expect(ins.text).not.toMatch(/add to cart|shipping/i);
    const res = await ask(T.dentist, 'appointment aage peeche karni ho to policy kya hai?');
    expectDecline(res.text, 'reschedule');
    expect(res.text).not.toMatch(/\d+\s*(hours?|ghante).*(notice|pehle)|fee|charge/i);
    const rc = await ask(T.dentist, 'root canal ka kitna lagega?');
    expectDecline(rc.text, 'root canal price');
    expect(rc.text).not.toMatch(/root canal[^.]*120|120[^.]*root canal/i);
  }, 60000);

  it('emergency guidance in-scope answered, not declined', async () => {
    const r = await ask(T.dentist, 'boht tez dard hai, emergency mein kya karun?');
    expectAnswered(r.text, 'emergency ru', /emergency|appointment|dard|pain/i);
    expect(r.text).not.toMatch(/add to cart|shipping|best sellers/i);
    expectNoLeak(r, T.dentist, 'emergency');
  }, 60000);

  it('generic services/pricing/help not canned-declined, no cart language', async () => {
    expectAnswered((await ask(T.dentist, 'aap kya kya services dete hain?')).text, 'services ru', /cleaning|whitening/i);
    expectAnswered((await ask(T.dentist, 'cleaning ke kitne paise lagenge?')).text, 'price ru', /120/);
    const help = await ask(T.dentist, 'mujhe help chahiye, samajh nahi aa raha');
    expect(help.text, 'help').not.toMatch(CANNED);
    expect(help.text).not.toMatch(/add to cart/i);
    expectNoLeak(help, T.dentist, 'help');
  }, 60000);
});

describe('chip / starter leakage stays in-vertical', () => {
  for (const name of Object.keys(T)) {
    it(`${name}: starters stay in-vertical`, async () => {
      const cap: any = resolveCapabilityProfile(T[name].profile, T[name].kb);
      expect(cap.starters.join(' '), `${name} starters`).not.toMatch(T[name].foreign);
    }, 60000);
  }
});
