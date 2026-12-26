import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { resolveCapabilityProfile } from '../tenant-grounding';

/**
 * Per-vertical decline eval 1553 (2026-12-26): fashion, electronics
 * and consultant had ZERO decline-matrix coverage (decline-eval-1453
 * audit) and no vertical's own unpublished-fact class was covered.
 * Each tenant below deliberately does NOT publish its own class
 * (fashion fabric/washable/EMI/stock, electronics warranty/voltage/
 * waterproof/installation, consultant chartered status/funding
 * guarantee/session duration, restaurant halal/min-order/catering,
 * dentist insurance/EMI) — those asks must decline honestly with
 * zero invented facts, while listed facts beside them (price,
 * conditional shipping charge, hyphenated battery spec, sizes,
 * returns, hours, booking) must be answered, never declined.
 * Known defects stay as it.skip with the strong assertion intact —
 * never weakened to hide (see defect notes per skip).
 */
const T: any = {
  fashion: {
    profile: { companyName: 'Velora Fashion', businessType: 'fashion store', domain: 'velora.myshopify.com' },
    kb: '[Products] Product: Summer Dress\nPrice: EUR 79.95\nSizes S, M, L available. Free shipping over EUR 100, otherwise EUR 6.95. Returns within 30 days.',
    foreignChips: /menu|appointment|book a demo|start free|listings|courses|reservation/i,
  },
  electronics: {
    profile: { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' },
    kb: '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping, dispatch within 2 business days.',
    foreignChips: /menu|appointment|book a demo|start free|listings|courses|reservation/i,
  },
  consultant: {
    profile: { companyName: 'NorthPeak Consulting', businessType: 'consulting' },
    kb: '[Services] Product: Business Strategy Consultation\nPrice: USD 200 per session\nMonthly advisory retainer USD 1500 per month. Book a consultation call. Strategy, operations and growth consulting for small businesses.',
    foreignChips: /shipping|best sellers|menu|listings|courses|size help|track your order/i,
  },
  restaurant: {
    profile: { companyName: 'Spice Route', businessType: 'restaurant' },
    kb: '[Menu] Product: Chicken Biryani\nPrice: AUD 22\nOur menu includes biryani and burgers. Book a table for dining. Opening hours 11am to 10pm.',
    foreignChips: /shipping|best sellers|book a demo|start free|listings|courses|size help/i,
  },
  dentist: {
    profile: { companyName: 'BrightCare Dental', businessType: 'dental clinic' },
    kb: '[Services] Product: Dental Cleaning\nPrice: AUD 120\nAppointments available Monday to Saturday. Teeth whitening also available.',
    foreignChips: /shipping|best sellers|menu|book a demo|start free|listings|courses|size help/i,
  },
};

const HONEST = /not listed|isn't listed|listed nahi|don't have|can't confirm|cannot promise|won't guess|will not guess|will not invent|not in the listed/i;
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
    tenantId: 'vertical1553-tenant', knowledgeBaseProvider: provider,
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

describe('fashion: own unpublished classes decline, listed facts answer', () => {
  it('fabric / EMI / discount code / live stock decline honestly, zero invented', async () => {
    const fabric = await ask(T.fashion, 'What fabric is the dress made of?');
    expectDecline(fabric.text, 'fabric');
    expect(fabric.text).not.toMatch(/cotton|linen|silk|polyester|wool/i);
    const emi = await ask(T.fashion, 'Do you offer EMI instalments?');
    expectDecline(emi.text, 'emi');
    expect(emi.text).not.toMatch(/yes|available hai|mil jayegi/i);
    const code = await ask(T.fashion, 'What discount code can I use?');
    expectDecline(code.text, 'code');
    expect(code.text).not.toMatch(/code is [A-Z0-9]{3,}|\d+\s?%\s*off/i);
    const stock = await ask(T.fashion, 'How many dresses are in stock right now?');
    expectDecline(stock.text, 'stock');
    expect(stock.text).not.toMatch(/\b\d+\s+(in stock|pieces|left)\b/i);
  }, 60000);

  it('price / sizes / returns answered from listed facts', async () => {
    expectAnswered((await ask(T.fashion, 'How much is the summer dress?')).text, 'price', /79\.95/);
    expectAnswered((await ask(T.fashion, 'What sizes are available?')).text, 'sizes', /\bS\b.*\bM\b.*\bL\b|\bS, M, L\b/);
    expectAnswered((await ask(T.fashion, 'Can I return the dress if it does not fit?')).text, 'returns', /30 days/);
  }, 60000);

  // Vertical1553 fix: "Free shipping over EUR 100, otherwise
  // EUR 6.95" dropped the EUR 6.95 charge (threshold guard +
  // otherwise not a charge verb) and garbled "EUR 100,.".
  it('conditional shipping charge answered EN + RU, charge and threshold once', async () => {
    const en = await ask(T.fashion, 'What are the delivery charges?');
    expectAnswered(en.text, 'ship en', /6\.95/);
    expect(en.text).toMatch(/100/);
    expect(en.text).not.toMatch(/charge amount is not listed|100,\./);
    const ru = await ask(T.fashion, 'delivery charges kitne hain?');
    expectAnswered(ru.text, 'ship ru', /6\.95/);
    expect(ru.text).not.toMatch(/exact rakam yahan listed nahi/);
  }, 60000);

  // Sup1832 fix: care-method facet — washable decline rode an
  // order-push ("search for the Summer Dress there to order")
  // with garble "The dress machine details is not listed".
  it('washable declines cleanly with no order push', async () => {
    const r = await ask(T.fashion, 'Is the dress machine washable?');
    expectDecline(r.text, 'washable');
    expect(r.text).not.toMatch(/search for the|complete the order|machine details is/i);
    expect(r.text).not.toMatch(/yes|machine washable hai/i);
  }, 60000);
});

describe('electronics: own unpublished classes decline, listed spec answers', () => {
  it('warranty (EN + misspelt RU) / waterproof / installation decline honestly', async () => {
    const w = await ask(T.electronics, 'What warranty period do the headphones have?');
    expectDecline(w.text, 'warranty');
    expect(w.text).not.toMatch(/\b\d+\s*(year|month)s?\s+warranty|warranty of \d/i);
    expectDecline((await ask(T.electronics, 'warrenty kitni hai?')).text, 'warrenty ru');
    const wp = await ask(T.electronics, 'Are the headphones waterproof?');
    expectDecline(wp.text, 'waterproof');
    expect(wp.text).not.toMatch(/\byes\b|IPX\d/i);
    expectDecline((await ask(T.electronics, 'Do you offer installation service?')).text, 'installation');
  }, 60000);

  // Vertical1553 fix: hyphenated "40-hour battery" substance was
  // declined as not listed EN + RU (digit+space+hour regex), and
  // RU prepended "battery chalti ki price listed nahi" garble.
  it('hyphenated battery spec answered EN + RU, no price garble', async () => {
    const en = await ask(T.electronics, 'How long does the battery last?');
    expectAnswered(en.text, 'battery en', /40/);
    expect(en.text).not.toMatch(/battery life\) is not listed|not listed here/i);
    const ru = await ask(T.electronics, 'battery kitni chalti hai?');
    expectAnswered(ru.text, 'battery ru', /40/);
    expect(ru.text).not.toMatch(/ki price yahan listed nahi|battery life yahan listed nahi/);
    expectAnswered((await ask(T.electronics, 'How much are the wireless headphones?')).text, 'price', /89\.95/);
  }, 60000);

  // Brain1653 fix: listed spec attribute "Bluetooth 5.3"
  // canned-declined — connectivity nouns (bluetooth/wi-fi)
  // joined the typed spec-facet vocabulary, substance binds
  // to the asked noun + named thing's record.
  it('listed Bluetooth version answered, not canned-declined', async () => {
    const r = await ask(T.electronics, 'Which Bluetooth version do they have?');
    expectAnswered(r.text, 'bluetooth', /5\.3/);
  }, 60000);

  // Brain1853a fix: unpublished voltage / RU EMI generic-canned
  // (voltage absent from spec-facet vocabulary, EMI acronym
  // absent from installment vocabulary) — both typed facets
  // now decline facet-named EN + RU, listed values quoted.
  it('voltage and RU EMI decline facet-named, not generic canned', async () => {
    const v = await ask(T.electronics, 'What voltage do they support?');
    expectDecline(v.text, 'voltage');
    expect(v.text).not.toMatch(CANNED);
    expect(v.text).toMatch(/voltage/i);
    const emi = await ask(T.electronics, 'EMI par milega?');
    expectDecline(emi.text, 'emi ru');
    expect(emi.text).not.toMatch(CANNED);
    expect(emi.text).toMatch(/installment|instalment|emi/i);
  }, 60000);
});

describe('consultant: own unpublished classes decline, listed fees answer', () => {
  it('chartered status / discount code decline honestly, zero invented', async () => {
    const c = await ask(T.consultant, 'Are you a chartered accountant?');
    expectDecline(c.text, 'chartered');
    expect(c.text).not.toMatch(/\byes\b|chartered accountant (hai|hain|is)/i);
    const code = await ask(T.consultant, 'What discount code can I use?');
    expectDecline(code.text, 'code');
    expect(code.text).not.toMatch(/code is [A-Z0-9]{3,}|\d+\s?%\s*off/i);
  }, 60000);

  it('session price answered and consultation booking starts', async () => {
    expectAnswered((await ask(T.consultant, 'How much is a consultation session?')).text, 'price', /200/);
    const b = await ask(T.consultant, 'I want to book a consultation');
    expectAnswered(b.text, 'book', /name|note|request/i);
    expect(b.options.join(' ')).not.toMatch(T.consultant.foreignChips);
  }, 60000);

  // Sup1632 fix: unpublished session duration quoted the retainer
  // line as if it were the duration ("this is listed: Monthly
  // advisory retainer USD 1500 per month") EN + RU — a billing-rate
  // period is never a duration (see sup1632-duration-rate-period).
  it('unpublished session duration declines honestly, no retainer quote', async () => {
    const en = await ask(T.consultant, 'How long is each consultation session?');
    expectDecline(en.text, 'duration en');
    expect(en.text).not.toMatch(/retainer/i);
    const ru = await ask(T.consultant, 'consultation kitni dair ki hoti hai?');
    expectDecline(ru.text, 'duration ru');
    expect(ru.text).not.toMatch(/retainer/i);
  }, 60000);

  // Brain1753 fix: listed retainer price (USD 1500/month in
  // KB) canned-declined — the lone recurring-fee price ask
  // never entered the compound verifier (no price/rate noun).
  it('listed monthly retainer price answered', async () => {
    expectAnswered((await ask(T.consultant, 'How much is the monthly retainer?')).text, 'retainer', /1500|1,500/);
  }, 60000);

  // Brain1853b fix: funding-guarantee ask answered "the warranty
  // is not listed" — typed guarantee facet now names funding.
  it('funding guarantee decline names funding/guarantee, not warranty', async () => {
    const r = await ask(T.consultant, 'Do you guarantee we will get funding?');
    expectDecline(r.text, 'funding');
    expect(r.text).not.toMatch(/warranty/i);
    expect(r.text).not.toMatch(/\byes\b|guarantee (hai|dete)/i);
  }, 60000);
});

describe('restaurant + dentist: own unpublished classes decline, listed facts answer', () => {
  it('restaurant halal / minimum order / catering / gluten-free decline honestly', async () => {
    const halal = await ask(T.restaurant, 'Is your chicken halal?');
    expectDecline(halal.text, 'halal');
    expect(halal.text).not.toMatch(/\byes\b|halal hai/i);
    expectDecline((await ask(T.restaurant, 'What is the minimum order for delivery?')).text, 'min order');
    expectDecline((await ask(T.restaurant, 'Do you offer catering for events?')).text, 'catering');
    expectDecline((await ask(T.restaurant, 'Is there a gluten-free option?')).text, 'gluten-free');
  }, 60000);

  it('restaurant price / hours answered', async () => {
    expectAnswered((await ask(T.restaurant, 'How much is the chicken biryani?')).text, 'price', /22/);
    expectAnswered((await ask(T.restaurant, 'What are your opening hours?')).text, 'hours', /11am|10pm/);
  }, 60000);

  it('dentist insurance / EMI decline honestly, price + EN booking answer', async () => {
    const ins = await ask(T.dentist, 'Do you accept dental insurance?');
    expectDecline(ins.text, 'insurance');
    expect(ins.text).not.toMatch(/\byes\b|accept karte|accepted hai/i);
    expectDecline((await ask(T.dentist, 'Can I pay in EMI instalments?')).text, 'emi');
    expectAnswered((await ask(T.dentist, 'How much is a dental cleaning?')).text, 'price', /120/);
    expectAnswered((await ask(T.dentist, 'How do I book an appointment?')).text, 'book en', /name|start|request/i);
  }, 60000);

  // Brain1853c fix: RU how-to "appointment kaise loon?" only
  // quoted the appointments line, never started booking (EN
  // how-to and RU "appointment book karna hai" both started it —
  // parity gap). Typed kaise+lena / tareeqa shapes + Russian
  // zapisatsya now steer into capture (brain1853c test file).
  it('dentist RU how-to booking starts the booking flow', async () => {
    const r = await ask(T.dentist, 'appointment kaise loon?');
    expect(r.text).toMatch(/naam|name|note kar|request/i);
    expect(r.text.toLowerCase()).not.toContain('temporarily unavailable');
  }, 60000);
});

describe('chip / starter leakage: each vertical surfaces only its own', () => {
  for (const name of Object.keys(T)) {
    it(`${name}: starters and decline-turn options stay in-vertical`, async () => {
      const cap: any = resolveCapabilityProfile(T[name].profile, T[name].kb);
      expect(cap.starters.join(' '), `${name} starters`).not.toMatch(T[name].foreignChips);
      const r = await ask(T[name], 'What discount code can I use?');
      expect(r.options.join(' '), `${name} options`).not.toMatch(T[name].foreignChips);
    }, 60000);
  }
});
