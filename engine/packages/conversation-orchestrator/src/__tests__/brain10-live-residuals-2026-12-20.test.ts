import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { subscriptionCancelReply, normalizeUrduScript } from '../advanced-sales';
import { resolveDisplayBusinessName } from '../tenant-grounding';

/**
 * Brain10 — live residuals on b921bd9 not fixed by Brain9
 * (2026-12-20): COD "$0.00" scrape leak, Roman Urdu multi-item
 * total dropping the mat, Urdu-script delivery decline, typo
 * price decline, identity naming workspace "gg", trial/cancel
 * Roman Urdu decline on the homepage tenant. All fixes generic /
 * tenant-KB driven, chip+typed parity, decline last.
 */
const STORE_KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Shipping Policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Cart — WagBreeze Australia] Cart subtotal $0.00 AUD — taxes, shipping and payment calculated at checkout.',
  '[Payment — WagBreeze Australia] We accept Visa, Mastercard and PayPal at checkout.',
].join('\n\n');
const SAAS_KB = [
  '[Pricing — BurFlow] Free $0/month. Starter $29/month. Pro $49/month. Advanced $99/month. Start free, no credit card required.',
  '[FAQ — BurFlow] You can cancel anytime from your dashboard billing settings. There is no lock-in contract.',
  '[Features — BurFlow] Lead capture, analytics dashboard, booking, REST API.',
].join('\n\n');
const SAAS_NO_CANCEL_KB = [
  '[Pricing — BurFlow] Free $0/month. Starter $29/month. Pro $49/month.',
  '[Features — BurFlow] Lead capture, analytics dashboard, booking.',
].join('\n\n');
const PK_STORE_KB = [
  '[Cotton Kurta] Product: Cotton Kurta\nPrice: USD 29.99\nVariant: M / Single | Price: USD 29.99',
  '[Chiffon Dupatta] Product: Chiffon Dupatta\nPrice: USD 14.99\nVariant: Default | Price: USD 14.99',
  '[Shipping Policy] Shipping is free Pakistan-wide. We accept bank transfer and cash on delivery.',
].join('\n\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
// Live shape: widget companyName provisioned from workspace slug.
const STORE = { companyName: 'gg', businessType: 'Pet store e-commerce', domain: 'wagbreeze-au.myshopify.com', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS = { companyName: 'gg', businessType: 'SaaS', domain: 'bur-flow.vercel.app', description: 'BurFlow — AI sales agent for websites.' };
const PK_STORE = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain10-1: COD answer never surfaces the $0.00 scrape chunk', () => {
  it.each(['Do you accept cash on delivery?', 'cash on delivery available hai?'])(
    '%s -> honest not-listed + real listed methods, no $0.00', async (q) => {
      const out = await ask(q, STORE_KB, STORE);
      expect(out.responseText).not.toMatch(/0\.00|subtotal|cart/i);
      expect(out.responseText).toMatch(/Visa/);
      expect(out.responseText).toMatch(/not listed|listed nahi/i);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('generic: COD actually listed is claimed from KB only', async () => {
    const out = await ask('cash on delivery available hai?', PK_STORE_KB, PK_STORE);
    expect(out.responseText).toMatch(/cash on delivery/i);
    expect(out.responseText).toMatch(/listed hai/i);
    expect(out.responseText).not.toMatch(/0\.00/);
  });
});

describe('brain10-2: multi-item total binds every named item', () => {
  it('"2 vest aur 1 cooling mat ka total kia hoga?" both items + equation', async () => {
    const out = await ask('2 vest aur 1 cooling mat ka total kia hoga?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/Cooling Vest/);
    expect(out.responseText).toMatch(/Cooling Mat/);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/164\.90/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('English parity: "2 vests and 1 cooling mat total?"', async () => {
    const out = await ask('How much for 2 vests and 1 cooling mat in total?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/164\.90/);
    expect(out.responseText).toMatch(/Cooling Mat/);
  });
  it('generic other store: kurta + dupatta singles total', async () => {
    const out = await ask('1 cotton kurta aur 2 chiffon dupatta ka total kia hoga?', PK_STORE_KB, PK_STORE);
    expect(out.responseText).toMatch(/Kurta/);
    expect(out.responseText).toMatch(/Dupatta/);
    expect(out.responseText).toMatch(/59\.97/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it.each(['1 vest aur 1 cooling mat ka total kia hoga?', 'ek vest aur ek cooling mat ka total?'])(
    'one-plus-one multi-item total: %s', async (q) => {
      const out = await ask(q, STORE_KB, STORE);
      expect(out.responseText).toMatch(/124\.90/);
      expect(out.responseText).toMatch(/Cooling Mat/);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('3 vests use cheapest listed forms (2-Pack + single), not 3 singles', async () => {
    const out = await ask('3 vest aur 1 cooling mat ka total kia hoga?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/224\.85/);
    expect(out.responseText).not.toMatch(/244\.80/);
  });
  it('unbindable second item never yields a partial total', async () => {
    const out = await ask('2 vest aur 1 spaceship ka total kia hoga?', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(/164\.90/);
    expect(out.responseText).not.toMatch(/Total A\$99\.95/);
  });
});

describe('brain10-3: Urdu-script asks route, not canned-decline', () => {
  it('normalization maps intent words to routing equivalents', () => {
    expect(normalizeUrduScript('کیا آپ آسٹریلیا میں ڈیلیوری کرتے ہیں؟'))
      .toBe('kya aap Australia mein delivery karte hain?');
    expect(normalizeUrduScript('How much is the vest?')).toBe('How much is the vest?');
  });
  it('Urdu-script Australia delivery: explicit yes, RU mirror', async () => {
    const out = await ask('کیا آپ آسٹریلیا میں ڈیلیوری کرتے ہیں؟', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Ji haan/);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/shipping free/i);
  });
  it('Urdu-script Karachi delivery: honest Australia-only scope', async () => {
    const out = await ask('کیا آپ کراچی میں ڈیلیوری کرتے ہیں؟', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Karachi/);
    expect(out.responseText).toMatch(/sirf Australia/);
  });
});

describe('brain10-4: typo price ask resolves to the named product', () => {
  it('"hwo muchh is teh coling vestt??" -> single A$59.95, never pack', async () => {
    const out = await ask('hwo muchh is teh coling vestt??', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('typo binds head-noun product over same-words sibling at another price', async () => {
    const kb = STORE_KB + '\n\n[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness\nPrice: AUD 44.95\nVariant: Yellow | Price: AUD 44.95';
    const out = await ask('hwo muchh is teh coling vestt??', kb, STORE);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/44\.95|99\.95/);
  });
  it('generic other store typo: kurta', async () => {
    const out = await ask('hwo muchh is teh coton kurtaa??', PK_STORE_KB, PK_STORE);
    expect(out.responseText).toMatch(/29\.99/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain10-5: identity uses the business name, not workspace slug', () => {
  it.each([
    [STORE_KB, STORE, 'WagBreeze'],
    [SAAS_KB, SAAS, 'BurFlow'],
  ] as const)('identity names the business, never "gg" (%s)', async (kb, prof, name) => {
    const out = await ask('Are you a human or an AI?', kb, prof);
    expect(out.responseText).toContain(name);
    expect(out.responseText).not.toMatch(/\bgg\b/);
    expect(out.responseText).toMatch(/not a human/i);
  });
  it('Roman Urdu identity mirrored with business name', async () => {
    const out = await ask('aap insan hain ya AI hain?', STORE_KB, STORE);
    expect(out.responseText).toContain('WagBreeze');
    expect(out.responseText).not.toMatch(/\bgg\b/);
  });
  it('real companyName kept; short evidenced brand kept', () => {
    expect(resolveDisplayBusinessName({ companyName: 'Kurta Co' }, PK_STORE_KB)).toBe('Kurta Co');
    expect(resolveDisplayBusinessName({ companyName: 'HP' }, '[HP Store] HP laptops and printers.')).toBe('HP');
    expect(resolveDisplayBusinessName({ companyName: 'gg-371d34' }, STORE_KB)).toMatch(/WagBreeze/);
  });
});

describe('brain10-6: trial/cancel Roman Urdu on SaaS tenant', () => {
  it('"trial ke baad cancel kar sakta hun?" grounded KB cancel terms, RU mirror', async () => {
    const out = await ask('trial ke baad cancel kar sakta hun?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cancel anytime/i);
    expect(out.responseText).toMatch(/\b(hai|listed|bata dein)\b/i);
  });
  it('English parity: "Can I cancel after the trial?"', async () => {
    const out = await ask('Can I cancel after the trial?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cancel anytime/i);
  });
  it('no cancel terms in KB: specific honest decline, nothing invented', async () => {
    const out = await ask('trial ke baad cancel kar sakta hun?', SAAS_NO_CANCEL_KB, SAAS);
    expect(out.responseText).not.toMatch(/cancel anytime/i);
    expect(out.responseText).toMatch(/listed nahi hai/);
    expect(out.responseText).toMatch(/team se connect/);
  });
  it('booking/order cancels are not subscription cancels', () => {
    const cap = { vertical: 'saas', trialDemo: true };
    expect(subscriptionCancelReply('cancel my booking', cap, SAAS_KB, 'en')).toBeNull();
    expect(subscriptionCancelReply('cancel my order', cap, SAAS_KB, 'en')).toBeNull();
    expect(subscriptionCancelReply('trial ke baad cancel kar sakta hun?',
      { vertical: 'pet', ordering: true }, STORE_KB, 'roman-urdu')).toBeNull();
  });
});
