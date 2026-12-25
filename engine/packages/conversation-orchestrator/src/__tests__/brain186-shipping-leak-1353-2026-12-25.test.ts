import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { analyzeFreeShipping, freeShippingSentence, shippingChargeOf } from '../advanced-sales';

/**
 * Brain186 (live probe 2026-12-25 13:53 PKT, commit 9b3c8b0):
 * 1. ELEC tenant (USD 6.99 flat / free over USD 100) typed
 *    "shipping free kab hoti hai?" -> decline + "Australia mein
 *    shipping free hai" — cross-tenant WagBreeze line.
 * 2. WAG tenant (free shipping Australia-wide) typed
 *    "shiping charges kitne hain?" -> "Shipping charge A$34.95
 *    hai — kuch orders par free shipping listed hai" — A$34.95
 *    is a product price beside a free-shipping perk on a crawl
 *    line, not a shipping charge.
 * Class fix core-generic: shipping facts come only from the
 * tenant's own KB via analyzeFreeShipping/freeShippingSentence
 * (scope/threshold/charge as listed); no hardcoded Australia
 * fallback; a product price beside a free-shipping mention is
 * never the charge.
 */
const ELEC_KB = [
  '[VoltEdge] VoltEdge — electronics store. Demo store, not a real shop.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: USD 149.99',
  '[Shipping policy] We ship within the US. Shipping is USD 6.99 flat. Free shipping on orders over USD 100. All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
// Real WagBreeze crawl shape: product price + free-shipping perk
// on ONE line with no full stop between (brain17 fixture line).
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Cat Window Hammock page] Cat Window Hammock Order now Add to cart Christmas Sale ends in days hours minutes seconds Pairs well with Lick Mat + Slow Feeder Bundle A$34.95 Free shipping — no shipping charge at checkout · Tracking provided Returns follow our returns policy',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking provided after dispatch. Wrong-size exchange within 30 days.',
].join('\n\n');
const FASH_KB = [
  '[Modehaus] Modehaus — European fashion store. Demo store, not a real shop.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
  '[Shipping policy] We ship within Europe. Shipping is EUR 4.95. Free shipping on orders over EUR 75. Delivery takes 3-5 working days. Size exchange within 30 days.',
].join('\n\n');
const ELEC: any = { companyName: 'VoltEdge', business_type: 'electronics', businessType: 'electronics', industry: 'E-commerce', description: 'Electronics store.' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'Modehaus', business_type: 'fashion', businessType: 'fashion', industry: 'E-commerce', description: 'European fashion store.' };
function ask(message: string, kb: string, profile: any, history: Array<[string, string]> = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: history.map(([m, r], i) => ({ message: m, response: r, polarity: 0, frustration: 0.1, urgency: 0.1, timestamp: Date.now() - (history.length - i) * 1000 })), persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain186 unit: product price beside free-shipping perk is not a charge', () => {
  it('crawl line: Bundle A$34.95 Free shipping -> no charge, unconditional free', () => {
    const kb = 'Pairs well with Lick Mat + Slow Feeder Bundle A$34.95 Free shipping — no shipping charge at checkout · Tracking provided';
    expect(shippingChargeOf(kb)).toBeUndefined();
    const fact = analyzeFreeShipping(`${kb}\nShipping is free Australia-wide.`);
    expect(fact.kind).toBe('unconditional');
    expect(fact.charge).toBeUndefined();
  });
  it('price then "shipping is free" -> no charge', () => {
    expect(shippingChargeOf('Dog Cooling Vest A$59.95 — shipping is free Australia-wide.')).toBeUndefined();
    expect(analyzeFreeShipping('Dog Cooling Vest A$59.95 — shipping is free Australia-wide.').kind).toBe('unconditional');
  });
  it('"Free shipping on the vest, price is A$59.95" -> no charge', () => {
    expect(shippingChargeOf('Free shipping on the vest, price is A$59.95.')).toBeUndefined();
  });
  it('genuine charges still extracted (compact + split + money-first)', () => {
    expect(shippingChargeOf('US shipping: USD 6.99 flat rate, free shipping over USD 100.')?.charge).toMatch(/6\.99/);
    expect(shippingChargeOf('Shipping is EUR 4.95. Free shipping over EUR 75.')?.charge).toMatch(/4\.95/);
    expect(shippingChargeOf('EUR 4.95 shipping, free over EUR 75.')?.charge).toMatch(/4\.95/);
    expect(shippingChargeOf('UK delivery is GBP 29.')?.charge).toMatch(/29/);
    const fact = analyzeFreeShipping('US shipping: USD 6.99 flat rate, free shipping over USD 100.');
    expect(fact.kind).toBe('conditional');
    expect(fact.threshold).toMatch(/100/);
  });
  it('WAG KB fact: unconditional, scope Australia, no A$34.95 charge', () => {
    const fact = analyzeFreeShipping(WAG_KB);
    expect(fact.kind).toBe('unconditional');
    expect(fact.charge).toBeUndefined();
    expect(freeShippingSentence(fact, 'roman-urdu')).toMatch(/Australia/);
    expect(freeShippingSentence(fact, 'roman-urdu')).not.toMatch(/34\.95/);
  });
});

describe('brain186 live phrasings: no cross-tenant Australia line, no invented charge', () => {
  it('ELEC RU "shipping free kab hoti hai?" -> USD 6.99 + free over USD 100, no Australia, no decline', async () => {
    const out = await ask('shipping free kab hoti hai?', ELEC_KB, ELEC);
    console.log('ELEC RU =>', out.responseText);
    expect(out.responseText).toMatch(/6\.99/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).not.toMatch(/Australia/i);
    expect(out.responseText).not.toMatch(/don't have that|won't guess/i);
  });
  it('ELEC EN "when is shipping free?" -> USD 6.99 + USD 100, no Australia', async () => {
    const out = await ask('when is shipping free?', ELEC_KB, ELEC);
    console.log('ELEC EN =>', out.responseText);
    expect(out.responseText).toMatch(/6\.99/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).not.toMatch(/Australia/i);
  });
  it('FASH RU "shipping free kab hoti hai?" -> EUR 4.95 + EUR 75, no Australia', async () => {
    const out = await ask('shipping free kab hoti hai?', FASH_KB, FASH);
    console.log('FASH RU =>', out.responseText);
    expect(out.responseText).toMatch(/4\.95/);
    expect(out.responseText).toMatch(/75/);
    expect(out.responseText).not.toMatch(/Australia/i);
  });
  it('FASH EN "when is shipping free?" -> EUR 4.95 + EUR 75, no Australia', async () => {
    const out = await ask('when is shipping free?', FASH_KB, FASH);
    console.log('FASH EN =>', out.responseText);
    expect(out.responseText).toMatch(/4\.95/);
    expect(out.responseText).toMatch(/75/);
    expect(out.responseText).not.toMatch(/Australia/i);
  });
  it('WAG RU "shiping charges kitne hain?" -> free, no A$34.95 charge', async () => {
    const out = await ask('shiping charges kitne hain?', WAG_KB, WAG);
    console.log('WAG RU =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/34\.95/);
    expect(out.responseText).not.toMatch(/kuch orders par free shipping/i);
  });
  it('WAG EN "how much is shipping?" -> free, no A$34.95 charge', async () => {
    const out = await ask('how much is shipping?', WAG_KB, WAG);
    console.log('WAG EN =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/34\.95/);
  });
});

describe('brain186 hardcoded-Australia sites stay tenant-generic (ELEC conditional KB)', () => {
  const cases: Array<[string, string]> = [
    ['combine two orders', 'can I combine two orders into one parcel?'],
    ['combine RU', 'do alag orders ko ek parcel mein combine kar sakte hain?'],
    ['subscription', 'is there a subscription auto-ship every month?'],
    ['subscription RU', 'subscription par har mahine auto-ship ho sakta hai?'],
    ['PO Box', 'do you deliver to a PO Box?'],
    ['PO Box RU', 'PO Box par delivery ho jati hai?'],
    ['gift packing RU', 'headphones gift karna hai, special packing hogi?'],
  ];
  for (const [name, msg] of cases) {
    it(`${name}: no Australia, no unconditional-free claim`, async () => {
      const out = await ask(msg, ELEC_KB, ELEC);
      console.log(`ELEC ${name} =>`, out.responseText);
      expect(out.responseText).not.toMatch(/Australia/i);
      for (const sentence of out.responseText.split(/(?<=[.!])\s+/)) {
        if (/free (shipping|delivery)|shipping is free|shipping free hai/i.test(sentence)) {
          expect(sentence, `unconditional free claim: "${sentence}"`)
            .toMatch(/over|above|zyada|orders? of|minimum|eligible|qualifying|6\.99/i);
        }
      }
    });
  }
  it('subscription on "Shipping is free over USD 100" KB: no Australia/tracking invention', async () => {
    const kb = ELEC_KB.replace('Free shipping on orders over USD 100.', 'Shipping is free on orders over USD 100.');
    const out = await ask('subscription par har mahine auto-ship ho sakta hai?', kb, ELEC);
    console.log('ELEC subscription2 =>', out.responseText);
    expect(out.responseText).not.toMatch(/Australia/i);
    expect(out.responseText).not.toMatch(/tracking milti hai/i);
  });
  it('size correction on FASH conditional KB: no Australia free claim', async () => {
    const out = await ask('nahi large kar do, total kitna hoga?', FASH_KB, FASH, [
      ['denim jacket medium chahiye, price batao?', 'Denim Jacket ki price EUR 79.95 hai.'],
    ]);
    console.log('FASH size =>', out.responseText);
    expect(out.responseText).not.toMatch(/Australia/i);
  });
  it('WAG combine still says Australia free (own KB scope)', async () => {
    const out = await ask('do alag orders ko ek parcel mein combine kar sakte hain?', WAG_KB, WAG);
    console.log('WAG combine =>', out.responseText);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/34\.95/);
  });
});
