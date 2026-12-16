import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import type { ConversationIntelligenceMemory } from '../conversation-intelligence-types';

// Exact live sequence that failed after PR25/26: price -> size ->
// objection -> shipping -> Roman Urdu price, one session, real-shaped
// chunks (bundle record + sizing fragment included on purpose).
const KNOWLEDGE = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest | Image: https://cdn.example.com/vest.jpg',
  '[Cooling Vest + Bandana Bundle] The Cooling Vest + Cooling Bandana Bundle is A$74.90.',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack | Price: AUD 99.95 | URL: https://wagbreeze-au.myshopify.com/products/vest-2-pack',
  '[Sizing — WagBreeze Australia] If your dog falls between sizes, choose the larger size. A vest that is too tight will not be comfortable.',
  '[Shipping] Free shipping Australia-wide — no shipping charge at checkout. Estimated delivery is 7-17 days after dispatch. Orders are usually dispatched within 1-3 business days.',
  '[Returns] Wrong-size exchange is available within 30 days of delivery.',
].join('\n');

const provider: any = {
  hasOwnKnowledge: () => true,
  getRelevantKnowledge: async () => KNOWLEDGE,
  getBusinessKnowledge: () => KNOWLEDGE,
  getAvailableTopics: () => [],
  getTopicResponse: () => null,
  resolveTopic: () => null,
};

describe('live sequence regression', () => {
  it('price, size, objection, shipping, roman urdu in one session', async () => {
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    } as ConversationIntelligenceMemory;
    const ask = async (message: string) => {
      const out: any = await processConversationBrain({
        message, responseText: '', legacyMemory: memory,
        tenantId: 'wagbreeze-tenant', knowledgeBaseProvider: provider,
        businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce' },
      } as any);
      memory.turns.push({ message, response: out.responseText });
      return out;
    };

    const price = await ask('How much is the cooling vest?');
    expect(price.responseText).toContain('59.95');
    expect(price.responseText).not.toContain('74.90');
    expect(price.productCards?.length).toBeGreaterThan(0);
    expect(price.productCards[0].price).toContain('59.95');

    const size = await ask('What size for my dog?');
    expect(size.responseText).toMatch(/weight/i);
    expect(size.responseText).toMatch(/chest/i);
    expect(size.responseText).not.toContain('74.90');

    const objection = await ask("That's too expensive");
    expect(objection.responseText).not.toMatch(/between sizes|hot pavement/i);
    expect(objection.responseText).toMatch(/free|exchange|2-pack|discount|offer/i);

    const shipping = await ask('How much is shipping and how long does delivery take?');
    expect(shipping.responseText).toMatch(/free shipping/i);
    expect(shipping.responseText).toContain('7-17');

    const urdu = await ask('vest ki price kitni hai');
    expect(urdu.responseText).toContain('59.95');
    expect(urdu.responseText).toMatch(/hai|qeemat|price hai/i);
    expect(urdu.responseText).not.toMatch(/^Dog Cooling Vest.*Price:/);

    const chipSets = [price, size, objection, shipping].map(
      (o) => (o.suggestedOptions || []).join('|'),
    );
    expect(new Set(chipSets).size).toBeGreaterThan(1);
    expect(chipSets.join(' ')).not.toContain('Check a price');
  });
});

import { buildGroundedExtractiveAnswer } from '../tenant-grounding';
import { buildObjectionAnswer, extractCitations, extractProductCards } from '../advanced-sales';

describe('shipping + roman urdu multi-intent + objection sale', () => {
  const K = [
    '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | Compare-at price: AUD 84.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
    '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.',
    '[Shipping] Orders are usually dispatched within 1-3 business days.',
    '[Shipping] Estimated delivery is 7-17 days after dispatch. Tracking is provided.',
    '[Lick Mat] Product: Lick Mat Slow Feeder Bundle | Price: AUD 24.95 | URL: https://wagbreeze-au.myshopify.com/products/lick-mat-slow-feeder-bundle',
  ].join('\n');

  it('english shipping carries free + dispatch + 7-17 delivery', () => {
    const a = buildGroundedExtractiveAnswer('How much is shipping and how long does delivery take?', K, 'en')!;
    expect(a).toMatch(/free shipping/i);
    expect(a).toContain('1-3');
    expect(a).toContain('7-17');
  });

  it('roman urdu price+shipping answers both, fully roman urdu', () => {
    const a = buildGroundedExtractiveAnswer(
      'Mujhe apne kutte ke liye cooling vest chahiye. Iski qeemat kitni hai aur shipping kab milegi?', K, 'roman-urdu')!;
    expect(a).toContain('59.95');
    expect(a).toMatch(/shipping free hai/);
    expect(a).toContain('7-17');
    expect(a).not.toMatch(/Estimated delivery|Tracking provided|no shipping charge at checkout\.$/);
  });

  it('objection mentions verified compare-at sale', () => {
    const cards = extractProductCards(K);
    const a = buildObjectionAnswer("That's too expensive", K, cards, 'en')!;
    expect(a).toMatch(/on sale at .*59\.95.*84\.95/);
  });

  it('shipping citation never cites an unrelated product page', () => {
    const cites = extractCitations(K, [], 'How much is shipping?');
    expect(cites.every((c) => !c.url.includes('lick-mat'))).toBe(true);
  });
});

describe('multi-intent ranked shipping only, price in dump', () => {
  it('answers price + shipping, verifier corpus updated', async () => {
    const SHIP = '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.\n[Shipping] Orders are usually dispatched within 1-3 business days.\n[Shipping] Estimated delivery is 7-17 days after dispatch.';
    const DUMP = SHIP + '\n[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest';
    const p: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => SHIP, getBusinessKnowledge: () => DUMP, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const out: any = await processConversationBrain({ message: 'Mujhe apne kutte ke liye cooling vest chahiye. Iski qeemat kitni hai aur shipping kab milegi?', responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: p, businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce' } } as any);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).toMatch(/shipping free hai/);
    expect(out.responseText).toContain('7-17');
    expect(out.productCards?.length).toBeGreaterThan(0);
  });
});

describe('multi-intent dump empty, second retrieval', () => {
  it('price half via ranked retrieval', async () => {
    const SHIP = '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.\n[Shipping] Orders are usually dispatched within 1-3 business days.\n[Shipping] Estimated delivery is 7-17 days after dispatch.';
    const PRICE = '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest';
    const p: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async (q: string) => q.includes('price') ? PRICE : SHIP, getBusinessKnowledge: () => '', getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const out: any = await processConversationBrain({ message: 'Mujhe apne kutte ke liye cooling vest chahiye. Iski qeemat kitni hai aur shipping kab milegi?', responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: p, businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce' } } as any);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).toMatch(/shipping free hai/);
    expect(out.productCards?.length).toBeGreaterThan(0);
  });
});

describe('live misses: 2-pack vs bundle, objection verified sale', () => {
  const K2 = [
    '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
    '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Compare-at price: AUD 84.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
    '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle | Price: AUD 74.90 | Compare-at price: AUD 84.90 | URL: https://wagbreeze-au.myshopify.com/products/bundle',
    '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack | Price: AUD 99.95 | URL: https://wagbreeze-au.myshopify.com/products/vest-2-pack',
    '[Cat Window Hammock] Product: Cat Window Hammock | Price: AUD 44.95 | Compare-at price: AUD 69.95 | URL: https://wagbreeze-au.myshopify.com/products/cat-hammock',
    '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.',
    '[Returns] Wrong-size exchange is available within 30 days of delivery.',
  ].join('\n');

  it('cooling vest 2-pack quotes 99.95, never the bundle', () => {
    const a = buildGroundedExtractiveAnswer('How much is the cooling vest 2-pack?', K2, 'en')!;
    expect(a).toContain('99.95');
    expect(a).not.toContain('74.90');
  });

  it('card merge keeps compare-at so objection quotes verified vest sale', () => {
    const cards = extractProductCards(K2, 12);
    const vest = cards.find((c) => /Wet, Wring/.test(c.title))!;
    expect(vest.compareAtPrice).toContain('84.95');
    const a = buildObjectionAnswer("That's too expensive", K2, cards, 'en', ['How much is the dog cooling vest?'])!;
    expect(a).toMatch(/on sale at .*59\.95.*84\.95/);
    expect(a).not.toContain('Cat Window Hammock');
  });

  it('citations skip platform privacy boilerplate', () => {
    const cites = extractCitations(K2 + '\nhttps://privacy.shopify.com/en', [], "That's too expensive");
    expect(cites.every((c) => !c.url.includes('privacy.shopify'))).toBe(true);
  });

  it("citations keep the tenant's own myshopify storefront domain", () => {
    const knowledge = [
      'Shipping policy https://wagbreeze-au.myshopify.com/pages/shipping-policy',
      'Platform https://privacy.shopify.com/en https://www.shopify.com/pricing',
    ].join('\n');
    const cites = extractCitations(knowledge, [], 'How much is shipping?');
    expect(cites.map((c) => c.url)).toContain('https://wagbreeze-au.myshopify.com/pages/shipping-policy');
    expect(cites.every((c) => !c.url.includes('privacy.shopify') && !c.url.includes('www.shopify.com'))).toBe(true);
  });
});

describe('live miss round 2: name/amount coherence', () => {
  it('bandana title never quoted with bundle amount for vest 2-pack', () => {
    const K3 = [
      '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack | Price: AUD 24.95 | Pairs with the dog cooling vest bundle A$74.90',
      '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95',
      '[Dog Cooling Vest] Variant: 2-Pack | Price: AUD 99.95',
      '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle | Price: AUD 74.90',
    ].join('\n');
    const a = buildGroundedExtractiveAnswer('How much is the 2-pack? How much is the dog cooling vest?', K3, 'en')!;
    expect(a).toContain('99.95');
    expect(a).not.toContain('Bandana');
    expect(a).not.toContain('74.90');
  });
});

import { detectSalesIntent } from '../advanced-sales';
import { resolveFollowUpQuery } from '../tenant-grounding';

describe('overnight: roman keemat spelling + objection product binding', () => {
  const POLICY = [
    '[Shipping] Free shipping Australia-wide — no shipping charge at checkout.',
    '[Shipping] Orders are usually dispatched within 1-3 business days.',
    '[Shipping] Estimated delivery is 7-17 days after dispatch. Tracking is provided.',
    '[Returns] Wrong-size exchange is available within 30 days of delivery. Return postage is at your cost.',
  ].join('\n');
  const VEST = '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest';

  it('keemat spelling still answers price + shipping, both halves', () => {
    const a = buildGroundedExtractiveAnswer(
      'Cooling vest ki keemat kitni hai aur shipping kab milegi?', `${VEST}\n${POLICY}`, 'roman-urdu')!;
    expect(a).toContain('59.95');
    expect(a).toMatch(/shipping free hai/);
    expect(a).toContain('7-17');
  });

  it('mehenga spelling is an objection', () => {
    expect(detectSalesIntent('bohat mehenga hai')).toBe('objection');
    const cards = extractProductCards(`${VEST}\n${POLICY}`, 12);
    const a = buildObjectionAnswer('bohat mehenga hai', `${VEST}\n${POLICY}`, cards, 'roman-urdu',
      ['How much is the dog cooling vest?'])!;
    expect(a).toMatch(/Samajh sakta hoon/);
  });

  it('objection follow-up borrows the history product for retrieval', () => {
    const q = resolveFollowUpQuery("That's too expensive", ['How much is the dog cooling vest?']);
    expect(q).toContain('dog cooling vest');
    const named = resolveFollowUpQuery('cooling vest bohat mehnga hai', ['How much is the cat hammock?']);
    expect(named).not.toContain('hammock');
  });

  it('wrong-product pool never quotes another product sale for a vest objection', () => {
    const pool = [
      '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack | Price: AUD 24.95 | Compare-at price: AUD 39.95',
      '[Paw Cleaner Cup] Product: Paw Cleaner Cup | Price: AUD 24.95 | Compare-at price: AUD 34.95',
      POLICY,
    ].join('\n');
    const a = buildObjectionAnswer("That's too expensive", pool,
      extractProductCards(pool, 12), 'en', ['How much is the dog cooling vest?'])!;
    expect(a).not.toContain('Bandana');
    expect(a).not.toContain('24.95');
    expect(a).toMatch(/exchange within 30 days/);
  });

  it('one shared category word does not bind a neighbour in a tiny pool', () => {
    const pool = [
      '[Dog Car Hammock] Product: Dog Car Hammock & Waterproof Seat Cover | Price: AUD 79.95 | Compare-at price: AUD 109.95',
      POLICY,
    ].join('\n');
    const a = buildObjectionAnswer('Bohat mehnga hai', pool,
      extractProductCards(pool, 12), 'roman-urdu', ['How much is the dog cooling vest?'])!;
    expect(a).not.toContain('Car Hammock');
    expect(a).not.toContain('79.95');
  });

  it('vest descriptor suffix still pairs with its own 2-pack saving; harness sale is not quoted', () => {
    const kb = [
      VEST,
      '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness — Reflective Quick-Release | Price: AUD 59.95 | Compare-at price: AUD 84.95',
      '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack | Price: AUD 99.95',
      '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle | Price: AUD 74.90 | Compare-at price: AUD 84.90',
      POLICY,
    ].join('\n');
    const a = buildObjectionAnswer("That's too expensive", kb,
      extractProductCards(kb, 12), 'en', ['How much is the dog cooling vest?'])!;
    expect(a).toContain('Dog Cooling Vest 2-Pack');
    expect(a).toContain('99.95');
    expect(a).toContain('19.95');
    expect(a).not.toContain('Harness');
    expect(a).not.toContain('84.95');
  });

  it('brain: objection after vest price retrieves vest pack, not generic sale pool', async () => {
    const queries: string[] = [];
    const p: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async (q: string) => {
        queries.push(q);
        if (/2-pack/i.test(q) && /vest/i.test(q)) {
          return '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack | Price: AUD 99.95';
        }
        if (/vest/i.test(q)) return `${VEST}\n${POLICY}`;
        // Live generic pool: unrelated sale records only.
        return '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack | Price: AUD 24.95 | Compare-at price: AUD 39.95';
      },
      getBusinessKnowledge: () => '',
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const memory: any = { turns: [{ message: 'How much is the dog cooling vest?', response: 'The Dog Cooling Vest — Wet, Wring & Wear is A$59.95.' }], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const out: any = await processConversationBrain({ message: "That's too expensive", responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: p, businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce' } } as any);
    expect(out.responseText).not.toContain('Bandana');
    expect(out.responseText).toContain('99.95');
    expect(out.responseText).toContain('19.95');
  });

  it('brain: keemat multi-intent answers price and shipping with a card', async () => {
    const p: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async () => POLICY,
      getBusinessKnowledge: () => `${VEST}\n${POLICY}`,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const out: any = await processConversationBrain({ message: 'Cooling vest ki keemat kitni hai aur shipping kab milegi?', responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: p, businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce' } } as any);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).toMatch(/shipping free hai/);
    expect(out.productCards?.length).toBeGreaterThan(0);
  });
});
