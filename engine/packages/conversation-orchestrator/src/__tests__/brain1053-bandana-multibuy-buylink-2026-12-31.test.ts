import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1053 (10:53 PKT 2026-12-31 live probe, backend aa53923):
 * 1. WAG "mujhe 2 bandanas aur 1 cooling vest chahiye, total aur
 *    buy link do" -> only vest A$59.95, claimed buy link not
 *    listed, no total. Expected: Cooling Bandana 2-Pack A$24.95
 *    (qty 2 of a pack-named item binds the listed 2-Pack form,
 *    not 2x it, not dropped) + vest A$59.95 = A$84.90 + links.
 * 2. WAG "chihuahua ke liye bandana ka size aur price batao, buy
 *    karna hai" -> price + sizes, NO buy link despite buy intent.
 *    Buy intent on a named product must carry its listed buy
 *    link; no invented breed->size mapping.
 */
const WAG = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately) What\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nPrice: AUD 74.90\nVariant: M | Price: AUD 74.90 | Availability: In stock\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Vest sizes] Dog Cooling Vest sizes: XS, S, M, L, XL. Check the size guide on the product page for the best fit.',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  '[Cooling Bandana sizes] Cooling Bandana sizes: XS, S, M, L, XL. Check the size guide on the product page for the best fit.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

const WAG_P: any = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };

function ask(message: string, kb: string = WAG, profile: any = WAG_P) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('brain1053 qty-2 pack-named item multi-buy', () => {
  it('exact live wording: 2 bandanas + 1 vest = 24.95 + 59.95 = 84.90 + both links', async () => {
    const out = await ask('mujhe 2 bandanas aur 1 cooling vest chahiye, total aur buy link do');
    console.log('2BANDANA+VEST =>', out.responseText);
    expect(out.responseText).toContain('A$84.90');
    expect(out.responseText).toContain('A$24.95');
    expect(out.responseText).toContain('A$59.95');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cooling-bandana');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out.responseText).not.toMatch(/buy link yahan listed nahi|buy link.*not listed/i);
  });
  it('neighbour EN: two bandanas and one cooling vest', async () => {
    const out = await ask('I want 2 bandanas and 1 cooling vest, give me the total and buy links');
    console.log('EN 2BANDANA+VEST =>', out.responseText);
    expect(out.responseText).toContain('A$84.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cooling-bandana');
  });
  it('neighbour qty 4 bandanas = two 2-packs 49.90 + vest = 109.85', async () => {
    const out = await ask('mujhe 4 bandanas aur 1 cooling vest chahiye, total aur buy link do');
    console.log('4BANDANA+VEST =>', out.responseText);
    expect(out.responseText).toContain('A$109.85');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cooling-bandana');
  });
  it('guard 0953: 2 vests + 1 hammock still 169.90', async () => {
    const out = await ask('mujhe 2 cooling vests aur 1 cat hammock khareedna hai, total batao aur buy link do');
    console.log('GUARD 2VEST+HAMMOCK =>', out.responseText);
    expect(out.responseText).toContain('A$169.90');
  });
});

describe('brain1053 buy intent carries listed buy link', () => {
  it('exact live wording: chihuahua bandana size+price+buy -> link, no invented breed size', async () => {
    const out = await ask('chihuahua ke liye bandana ka size aur price batao, buy karna hai');
    console.log('CHIHUAHUA BANDANA =>', out.responseText);
    expect(out.responseText).toContain('A$24.95');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cooling-bandana');
    expect(out.responseText).not.toMatch(/chihuahua ke liye (XS|S)\b|chihuahua.*\bXS\b.*(sahi|best|fit)/i);
  });
  it('neighbour EN: bandana size and price, I want to buy one', async () => {
    const out = await ask('What size and price is the bandana for a chihuahua? I want to buy one');
    console.log('EN CHIHUAHUA BANDANA =>', out.responseText);
    expect(out.responseText).toContain('24.95');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cooling-bandana');
  });
  it('neighbour generic: vest size+price+buy -> vest link, never bandana link', async () => {
    const out = await ask('cooling vest ka size aur price batao, buy karna hai');
    console.log('VEST SIZE+PRICE+BUY =>', out.responseText);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out.responseText).not.toContain('cooling-bandana');
  });
  it('guard: buy intent but KB lists no url -> no invented link', async () => {
    const noUrl = WAG.replace(/URL: https:\/\/[^\n]+/g, '');
    const out = await ask('chihuahua ke liye bandana ka size aur price batao, buy karna hai', noUrl);
    console.log('NO-URL BANDANA =>', out.responseText);
    expect(out.responseText).toContain('24.95');
    expect(out.responseText).not.toMatch(/https?:\/\//);
  });
  it('guard: price-only ask without buy intent still answers price', async () => {
    const out = await ask('bandana ki price kya hai?');
    console.log('BANDANA PRICE =>', out.responseText);
    expect(out.responseText).toContain('24.95');
  });
});
