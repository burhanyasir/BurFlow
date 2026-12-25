import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// MatBinding1853 — live probe 18:53 PKT 2026-12-25 (PR #228
// 6e901b7): "cooling mat ki price kya hai aur shipping free hai
// ya charges hain?" answered shipping correctly, but the price
// facet dumped a bundle description — "Description: Christmas
// Sale: A$109.95 (A$129.90 bought separately) What's included:
// 1 x Cat Water Fountain and 1 x Cat Litter Trapping Mat." —
// because the bundle/card merely contains the shared word
// "Mat" while the cooling mat's own record carried no price
// in the retrieved knowledge. Class: a named-product price
// ask binds only a record whose title/product IS that
// product (title covers the named words); a bundle or other
// product sharing one word never binds, and when the exact
// product's price is not listed the facet is honest
// not-listed, never the bundle price. Core generic, chip and
// typed parity.

const BUNDLE_STRUCT = '[Cat Water Fountain + Litter Mat Bundle — WagBreeze Australia] Product: Cat Water Fountain + Litter Mat Bundle\nPrice: AUD 109.95\nDescription: Christmas Sale: A$109.95 (A$129.90 bought separately) What\'s included: 1 x Cat Water Fountain and 1 x Cat Litter Trapping Mat.\nURL: https://wagbreeze-au.myshopify.com/products/cat-bundle';
const BUNDLE_DESC = '[Cat Comfort Bundle — WagBreeze Australia] Description: Christmas Sale: A$109.95 (A$129.90 bought separately) What\'s included: 1 x Cat Water Fountain and 1 x Cat Litter Trapping Mat.';
const MAT_STRUCT = '[XL Pet Cooling Mat — WagBreeze Australia] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat';
const MAT_NOPRICE = '[XL Pet Cooling Mat — WagBreeze Australia] Product: XL Pet Cooling Mat\nDescription: A cooling mat that helps pets stay cool in summer.\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat';
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';

// Second tenant shape (home store, GBP): desk lamp vs a bundle
// whose description includes a floor lamp — shared word "lamp".
const LAMP_BUNDLE = '[Home Office Bundle] Product: Home Office Bundle\nPrice: GBP 120.00\nDescription: Sale: £120.00 (£150.00 bought separately) What\'s included: 1 x Office Chair and 1 x Floor Lamp.';
const LAMP_STRUCT = '[Brass Desk Lamp] Product: Brass Desk Lamp\nPrice: GBP 45.00\nVariant: Default | Price: GBP 45.00 | Availability: In stock';
const LAMP_NOPRICE = '[Brass Desk Lamp] Product: Brass Desk Lamp\nDescription: A brass desk lamp for reading and work.';
const LAMP_SHIP = '[Shipping] Shipping is free on all orders. Orders dispatched within 2-3 business days.';

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, company = 'WagBreeze') {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: {
      companyName: company, businessType: 'E-commerce',
      domain: 'wagbreeze-au.myshopify.com',
    },
  } as any);
  return out.responseText as string;
}
const Q = 'cooling mat ki price kya hai aur shipping free hai ya charges hain?';

describe('mat-binding 1853 named price binds title identity only', () => {
  it('guard: priced cooling mat binds its own price beside bundle', async () => {
    const text = await ask(Q, [BUNDLE_STRUCT, MAT_STRUCT, SHIP].join('\n\n'));
    console.log('PRICED =>', text);
    expect(text).toContain('64.95');
    expect(text).toMatch(/free/i);
    expect(text).not.toContain('109.95');
    expect(text).not.toContain('129.90');
    expect(text).not.toMatch(/Litter Trapping/);
  });

  it('exact live probe: cooling mat price unlisted, bundle never dumps', async () => {
    const text = await ask(Q, [BUNDLE_STRUCT, MAT_NOPRICE, SHIP].join('\n\n'));
    console.log('LIVE =>', text);
    expect(text).toMatch(/free/i);
    expect(text).toMatch(/listed nahi|not listed/i);
    expect(text).not.toContain('109.95');
    expect(text).not.toContain('129.90');
    expect(text).not.toMatch(/Litter Trapping|Description: Christmas/);
  });

  it('cooling mat absent, description-only bundle never dumps', async () => {
    const text = await ask(Q, [BUNDLE_DESC, SHIP].join('\n\n'));
    console.log('ABSENT =>', text);
    expect(text).toMatch(/free/i);
    expect(text).toMatch(/listed nahi|not listed/i);
    expect(text).not.toContain('109.95');
    expect(text).not.toMatch(/Litter Trapping|Description: Christmas/);
  });

  it('EN chip-shape compound: honest not-listed, no bundle price', async () => {
    const text = await ask(
      'What is the cooling mat price, and is shipping free or are there charges?',
      [BUNDLE_STRUCT, MAT_NOPRICE, SHIP].join('\n\n'));
    console.log('EN =>', text);
    expect(text).toMatch(/free/i);
    expect(text).toMatch(/not listed/i);
    expect(text).not.toContain('109.95');
    expect(text).not.toMatch(/Litter Trapping/);
  });

  it('single typed ask: bundle price never presented as cooling mat price', async () => {
    const text = await ask(
      'cooling mat ki price kya hai?',
      [BUNDLE_STRUCT, MAT_NOPRICE, SHIP].join('\n\n'));
    console.log('SINGLE =>', text);
    expect(text).not.toContain('109.95');
    expect(text).not.toMatch(/Litter Mat Bundle ki listed price/);
  });

  it('single EN chip ask: no bundle bind when mat absent', async () => {
    const text = await ask(
      'What is the cooling mat price?',
      [BUNDLE_STRUCT, SHIP].join('\n\n'));
    console.log('CHIP =>', text);
    expect(text).not.toContain('109.95');
  });

  it('completer unit: honest segment, no description dump', () => {
    const kb = [BUNDLE_STRUCT, MAT_NOPRICE, SHIP].join('\n\n');
    const c: any = compoundTwoQuestionCompletion(
      Q, kb, 'roman-urdu' as any, 'Australia mein shipping free hai.');
    const text = `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;
    console.log('COMPLETER =>', text);
    expect(text).toMatch(/listed nahi/);
    expect(text).not.toContain('109.95');
    expect(text).not.toMatch(/Description: Christmas|Litter Trapping/);
  });

  it('guard: bundle explicitly asked still binds bundle price', async () => {
    const text = await ask(
      'cat bundle ki price kya hai aur shipping free hai?',
      [BUNDLE_STRUCT, MAT_STRUCT, SHIP].join('\n\n'));
    console.log('BUNDLE-ASK =>', text);
    expect(text).toContain('109.95');
    expect(text).toMatch(/free/i);
  });

  it('second tenant: priced desk lamp binds own price beside bundle', async () => {
    const text = await ask(
      'desk lamp ki price kya hai aur shipping free hai ya charges hain?',
      [LAMP_BUNDLE, LAMP_STRUCT, LAMP_SHIP].join('\n\n'), 'HomeStore');
    console.log('LAMP-PRICED =>', text);
    expect(text).toContain('45');
    expect(text).toMatch(/free/i);
    expect(text).not.toContain('120');
    expect(text).not.toMatch(/Floor Lamp/);
  });

  it('second tenant: desk lamp price unlisted, bundle lamp never binds', async () => {
    const text = await ask(
      'desk lamp ki price kya hai aur shipping free hai ya charges hain?',
      [LAMP_BUNDLE, LAMP_NOPRICE, LAMP_SHIP].join('\n\n'), 'HomeStore');
    console.log('LAMP-UNLISTED =>', text);
    expect(text).toMatch(/free/i);
    expect(text).toMatch(/listed nahi|not listed/i);
    expect(text).not.toContain('120');
    expect(text).not.toMatch(/Floor Lamp|Office Chair/);
  });
});
