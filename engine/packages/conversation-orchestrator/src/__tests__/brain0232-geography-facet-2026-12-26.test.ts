import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

// Live probe 2026-12-26 00:23 PKT (PR #230 709ea4c), typed FAIL:
// WAG "vest Australia se bahar Pakistan deliver ho sakta hai kya?"
//   -> dispatch/delivery timing only; the destination-country
//      facet vanished, implying delivery is possible.
// Class: a named-destination delivery ask in Roman-Urdu word
// order ("<place> deliver ho sakta hai", "se bahar <place>
// deliver") was not recognised as a ship-to ask, so the
// geography composer (listed scope decides, honest outside)
// never ran and a timing-only handler answered instead.
// Typed destination record, core/generic every tenant: named
// place + delivery verb (either order) = destination facet;
// answer from the tenant's own listed shipping scope, honest
// not-listed outside it, never timing-only, never invented.

const WAG_STRUCTURED = [
  '[WagBreeze] WagBreeze pet store, dog and cat supplies, prices in Australian dollars.\n\n[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: A$59.95',
  '[Shipping policy] Free shipping Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched. Wrong-size exchange within 30 days.',
].join('\n\n');
// Scanner shape: single-line scraped page records.
const WAG_SCANNER = [
  '[WagBreeze Australia | Pet Store] WagBreeze pet store shop dog cat supplies Australia-wide shipping',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear] Dog Cooling Vest A$59.95 A$77.86 Sale Free shipping Australia-wide. Dispatch within 1-3 business days, estimated delivery 7-17 days after dispatch.',
  '[Shipping] Free shipping Australia-wide on all orders. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided.',
].join('\n\n');
const FASH = `[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.`;
const ELEC = `[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Delivery takes 2-4 business days. We ship to US addresses only.`;
const NOSCOPE = [
  '[Ceramic Mug] Product: Ceramic Mug\nPrice: GBP 12.00',
  '[Delivery] Delivery takes 2-3 days. Delivery fee is GBP 3.95.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, profile: any) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb), businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const W = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' };
const F = { companyName: 'DEMO Modehaus', businessType: 'fashion', industry: 'E-commerce' };
const E = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const G = { companyName: 'DEMO MugShop', businessType: 'retail', industry: 'E-commerce' };

describe('brain0232 geography facet: named destination, RU word order', () => {
  it('exact live WAG structured: Pakistan honest outside Australia scope, not timing-only', async () => {
    const a = await ask('vest Australia se bahar Pakistan deliver ho sakta hai kya?', WAG_STRUCTURED, W);
    expect(a).toMatch(/Pakistan/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).toMatch(/Australia/i);
  });
  it('exact live WAG scanner shape: same honest geography', async () => {
    const a = await ask('vest Australia se bahar Pakistan deliver ho sakta hai kya?', WAG_SCANNER, W);
    expect(a).toMatch(/Pakistan/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).toMatch(/Australia/i);
  });
  it('RU destination-first: "Pakistan delivery hoti hai kya?"', async () => {
    const a = await ask('Pakistan delivery hoti hai kya?', WAG_STRUCTURED, W);
    expect(a).toMatch(/Pakistan/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('generic FASH EU-only: Pakistan deliver ho sakta hai?', async () => {
    const a = await ask('denim jacket Pakistan deliver ho sakta hai kya?', FASH, F);
    expect(a).toMatch(/Pakistan/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('generic ELEC US-only EN: "Can you deliver to Canada?"', async () => {
    const a = await ask('Can you deliver to Canada?', ELEC, E);
    expect(a).toMatch(/Canada/i);
    expect(a).toMatch(/not listed|listed nahi/i);
  });
  it('in-scope guard WAG: Australia deliver ho sakta hai -> yes/scope, no false decline', async () => {
    const a = await ask('vest Australia deliver ho sakta hai kya?', WAG_STRUCTURED, W);
    expect(a).toMatch(/Australia/i);
    expect(a).not.toMatch(/Australia tak delivery yahan listed nahi/i);
  });
  it('no-scope tenant guard: named place honest, no invented scope', async () => {
    const a = await ask('mug Pakistan deliver ho sakta hai kya?', NOSCOPE, G);
    expect(a).toMatch(/Pakistan/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toMatch(/Australia/i);
  });
  it('timing guard: plain days ask still gets listed windows', async () => {
    const a = await ask('delivery kitne din mein ho jati hai?', WAG_STRUCTURED, W);
    expect(a).toMatch(/7-17|7–17/);
  });
});
