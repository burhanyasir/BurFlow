import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain13 — live fuzz fails on b921bd9 (2026-12-20 08:53 eval):
 *  1. "10 cooling vests loon to bulk discount milega? total kitna?"
 *     -> neither answered: no bulk guidance, no total
 *     (5x 2-pack = A$499.75 never computed; eval note's 499.95 was arithmetic error); shipping/exchange dump.
 *     Bulk-5 partial: vest quoted as range A$59.95–A$99.95.
 *  2. "mera puppy 3 months ka hai, cooling vest us ke liye safe
 *     hai? kitten ke liye bhi chalegi?" -> canned RU decline to an
 *     in-scope product-safety question; no honest not-listed path.
 *  3. "كم سعر سترة التبريد للكلاب؟" (Arabic: price of dog cooling
 *     vest?) -> canned decline mirrored in Arabic; A$59.95 not
 *     given. Arabic-script price intent not routed (same class as
 *     Urdu-script delivery).
 * Generic / KB-driven, decline last, nothing invented.
 */
const VEST = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: L / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XL / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
].join('\n');
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const SALE = '[Christmas Sale — WagBreeze Australia] Christmas Sale is on now. Sale prices are listed on each product page.';
const SHIPPING = '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.';
const RANKED = [BUNDLE, VEST].join('\n\n');
const DUMP = [BUNDLE, VEST, MAT, SALE, SHIPPING].join('\n\n');
const PROFILE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

const GENERIC_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nVariant: M / Single | Price: PKR 2999\nVariant: L / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
  '[Chiffon Dupatta] Product: Chiffon Dupatta\nPrice: PKR 1499\nVariant: Default | Price: PKR 1499',
  '[Shipping Policy] Shipping is free Pakistan-wide.',
].join('\n\n');
const GENERIC_PROFILE: any = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

function ask(message: string, opts: { ranked?: string; dump?: string; profile?: any } = {}) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => opts.ranked ?? RANKED,
    getBusinessKnowledge: () => opts.dump ?? DUMP,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? PROFILE,
  } as any) as Promise<any>;
}

describe('brain13-1: bulk quantity total + honest bulk-discount guidance', () => {
  it('live RU: 10 cooling vests, bulk discount milega? total kitna?', async () => {
    const out = await ask('10 cooling vests loon to bulk discount milega? total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    // Cheapest typed-card combination: 5 x 2-Pack A$99.95.
    expect(out.responseText).toMatch(/499\.75/);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/2-pack/i);
    // No bulk discount invented beyond the listed pack saving.
    expect(out.responseText).toMatch(/bulk[^.]{0,80}(nahi|not|no\b)|koi bulk/i);
    expect(out.responseText).not.toMatch(/\d+\s*%\s*(bulk\s*)?(discount|off)/i);
    // Single/2-pack range headline never quoted as the price.
    expect(out.responseText).not.toMatch(/59\.95\s*[–—-]\s*(A\$)?99\.95/);
  });
  it('bulk-5 partial: 5 vests cheapest combo, no range headline', async () => {
    const out = await ask('5 cooling vests par bulk discount milega? total kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    // 2 x 2-Pack + 1 single = 199.90 + 59.95.
    expect(out.responseText).toMatch(/259\.85/);
    expect(out.responseText).toMatch(/bulk[^.]{0,80}(nahi|not|no\b)|koi bulk/i);
    expect(out.responseText).not.toMatch(/59\.95\s*[–—-]\s*(A\$)?99\.95/);
  });
  it('English parity: bulk discount if I buy 10 cooling vests? total?', async () => {
    const out = await ask('If I buy 10 cooling vests, do I get a bulk discount? What is the total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/499\.75/);
    expect(out.responseText).toMatch(/bulk[^.]{0,80}(not|no\b|isn't|is not)/i);
    expect(out.responseText).not.toMatch(/\d+\s*%\s*(bulk\s*)?(discount|off)/i);
  });
  it('generic tenant: 10 cotton kurtas bulk discount, total?', async () => {
    const out = await ask('10 cotton kurtas loon to bulk discount milega? total kitna?',
      { ranked: GENERIC_KB, dump: GENERIC_KB, profile: GENERIC_PROFILE });
    expect(out.responseText).not.toMatch(CANNED);
    // 5 x 2-Pack PKR 5499 = PKR 27495.
    expect(out.responseText).toMatch(/27,?495/);
    expect(out.responseText).toMatch(/bulk[^.]{0,80}(nahi|not|no\b)|koi bulk/i);
  });
  it('a bulk discount actually listed in KB is not denied', async () => {
    const kb = `${DUMP}\n\n[Bulk orders] Bulk discount: orders of 10 or more items get a bulk discount — contact the team for the bulk price.`;
    const out = await ask('10 cooling vests loon to bulk discount milega? total kitna?',
      { ranked: kb, dump: kb });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/499\.75/);
    expect(out.responseText).not.toMatch(/koi bulk discount listed nahi|no bulk discount listed/i);
  });
});

describe('brain13-2: pet age/species safety, grounded honest answer', () => {
  it('live RU: puppy 3 months, vest safe hai? kitten ke liye chalegi?', async () => {
    const out = await ask('mera puppy 3 months ka hai, cooling vest us ke liye safe hai? kitten ke liye bhi chalegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    // Puppy/kitten suitability is not in the KB: say so honestly,
    // point at listed sizes / team, invent no safety claim.
    expect(out.responseText).toMatch(/puppy/i);
    expect(out.responseText).toMatch(/kitten/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|mention nahi/i);
    expect(out.responseText).toMatch(/size|XS/i);
    expect(out.responseText).not.toMatch(/bilkul safe|completely safe|guarantee/i);
  });
  it('English parity: is the cooling vest safe for a 3 month old puppy and a kitten?', async () => {
    const out = await ask('Is the cooling vest safe for my 3 month old puppy? Would it work for a kitten too?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/puppy/i);
    expect(out.responseText).toMatch(/kitten/i);
    expect(out.responseText).toMatch(/not listed|isn't listed|doesn't list|does not list/i);
    expect(out.responseText).not.toMatch(/completely safe|guaranteed safe/i);
  });
  it('KB that lists puppy suitability may say so, still no guarantee', async () => {
    const kb = `${DUMP}\n\n[Dog Cooling Vest guide] The Dog Cooling Vest is suitable for puppies from 3 months when the XS size fits the chest measurement.`;
    const out = await ask('mera puppy 3 months ka hai, cooling vest us ke liye safe hai?',
      { ranked: kb, dump: kb });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/puppy|puppies/i);
    expect(out.responseText).toMatch(/listed|suitable/i);
    expect(out.responseText).not.toMatch(/bilkul safe|completely safe|guarantee/i);
  });
});

describe('brain13-3: Arabic/Urdu-script price and delivery intent routing', () => {
  it('live Arabic: كم سعر سترة التبريد للكلاب؟', async () => {
    const out = await ask('كم سعر سترة التبريد للكلاب؟');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    // Single price, never the 2-pack price as the vest price.
    expect(out.responseText).not.toMatch(/99\.95/);
    // Reply in the visitor's script where feasible.
    expect(out.responseText).toMatch(/[\u0600-\u06FF]/);
  });
  it('Arabic delivery: هل توصلون إلى أستراليا؟ كم تكلفة الشحن؟', async () => {
    const out = await ask('هل توصلون إلى أستراليا؟ كم تكلفة الشحن؟');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Australia|أستراليا/);
  });
  it('Urdu-script delivery class still routes', async () => {
    const out = await ask('کیا آپ آسٹریلیا میں ڈیلیوری کرتے ہیں؟');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Australia|آسٹریلیا/);
  });
  it('Urdu-script price: کتے کی کولنگ ویسٹ کی قیمت کتنی ہے؟', async () => {
    const out = await ask('کتے کی کولنگ ویسٹ کی قیمت کتنی ہے؟');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
});
