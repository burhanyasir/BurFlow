import { describe, it, expect } from 'vitest';
import {
  parseRequestedQuantity, buildQuantityAnswer, extractProductCards,
  ProductCard,
} from '../advanced-sales';
import {
  buildGroundedExtractiveAnswer, replaceUngroundedPlatformSpeech,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';
import { processConversationBrain } from '../conversation-brain';

// Batch 3 (2026-12-18 live failures): quantity pricing EN + Roman
// Urdu, and delivery-geography scope. Live-shaped knowledge: the
// vest 2-pack is a VARIANT, ranked chunks carry only the bandana
// pack + vest single, the dump carries the vest pack variant.
const DUMP = [
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle',
  'Price: 74.90',
  'URL: https://wagbreeze-au.myshopify.com/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack',
  'Price: 24.95',
  'URL: https://wagbreeze-au.myshopify.com/products/cooling-bandana-2-pack',
  '[Dog Cooling Vest — Wet, Wring & Wear — WagBreeze Australia] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: 59.95 - 99.95',
  'Variant: XS / Single | Price: 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Shipping Policy — WagBreeze Australia] Free shipping Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n');
const RANKED = [
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack',
  'Price: 24.95',
  '[Dog Cooling Vest — Wet, Wring & Wear — WagBreeze Australia] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: 59.95',
  'Variant: XS / Single | Price: 59.95 | Availability: In stock',
  '[Shipping Policy — WagBreeze Australia] Free shipping Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n');

const CARDS: ProductCard[] = [
  { title: 'Cooling Bandana 2-Pack', price: 'A$24.95' },
  { title: 'Dog Cooling Vest — Wet, Wring & Wear', price: 'A$59.95–A$99.95',
    variantPrices: [
      { variant: 'XS / Single', price: 'A$59.95' },
      { variant: 'XS / 2-Pack', price: 'A$99.95' },
    ] },
];

function provider(ranked: string, dump: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => ranked,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, turns: any[] = [], prov = provider(RANKED, DUMP)) {
  const memory: any = {
    turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'wagbreeze-tenant', knowledgeBaseProvider: prov,
    businessProfile: { companyName: 'WagBreeze', businessType: 'E-commerce', domain: 'wagbreeze-au.myshopify.com' },
  } as any);
  return out.responseText as string;
}
const VEST_TURN = [{ message: 'How much is the cooling vest?', response: 'The Dog Cooling Vest is A$59.95.' }];

describe('batch3 quantity EN: pronoun + pool root causes', () => {
  it('"How much for 2 of those?" borrows the product from history', () => {
    const a = buildQuantityAnswer('How much for 2 of those?', CARDS, 'en',
      ['How much is the cooling vest?'])!;
    expect(a).toContain('A$99.95 in total');
  });
  it('pronoun quantity with no history and no named product stays null', () => {
    expect(buildQuantityAnswer('How much for 2 of those?', CARDS, 'en', [])).toBeNull();
  });
  it('brain: "two vests total?" surfaces the 2-pack total from the dump', async () => {
    const a = await ask('two vests total?');
    expect(a).toContain('99.95');
    expect(a).not.toContain('24.95');
  });
  it('brain: "How much for 2 of those?" after a vest turn surfaces A$99.95', async () => {
    const a = await ask('How much for 2 of those?', VEST_TURN);
    expect(a).toContain('99.95');
    expect(a).not.toContain('24.95');
  });
  it('brain: pronoun quantity with no history disambiguates, never guesses', async () => {
    const a = await ask('How much for 2 of those?');
    expect(a).toContain('99.95');
    expect(a).toContain('24.95');
    expect(a).toMatch(/which/i);
  });
  it('brain: no pack evidenced anywhere falls back to quantity x single', async () => {
    const a = await ask('two vests total?', VEST_TURN, provider(RANKED, RANKED));
    expect(a).toContain('119.90');
    expect(a).toContain('59.95');
  });
});

describe('batch3 Roman Urdu quantity', () => {
  it('parses Roman Urdu numerals beside a price/buying marker', () => {
    expect(parseRequestedQuantity('do vest kitne ke?')).toBe(2);
    expect(parseRequestedQuantity('teen bandana chahiye')).toBe(3);
    expect(parseRequestedQuantity('char vest kitne ke hain?')).toBe(4);
    expect(parseRequestedQuantity('paanch vest ki qeemat kitni hai?')).toBe(5);
    expect(parseRequestedQuantity('do ke kitne hain?')).toBe(2);
  });
  it('English collisions never parse as quantities', () => {
    expect(parseRequestedQuantity('Do you deliver to Karachi?')).toBeNull();
    expect(parseRequestedQuantity('my teen dog needs a vest')).toBeNull();
    expect(parseRequestedQuantity('do kar dein, vest ki price batao')).toBeNull();
  });
  it('Roman Urdu quantity answer is language-matched with the pack total', () => {
    const a = buildQuantityAnswer('do vest kitne ke?', CARDS, 'roman-urdu')!;
    expect(a).toContain('Do ka total A$99.95 hai');
    expect(a).toContain('bachat');
    expect(a).not.toContain('Two');
  });
  it('brain: "do vest kitne ke?" answers in Roman Urdu with 99.95', async () => {
    const a = await ask('do vest kitne ke?');
    expect(a).toContain('99.95');
    expect(a).toMatch(/ka total|bachat/);
    expect(a).not.toMatch(/in total|would be/);
  });
});

describe('batch3 verifier: derived totals and Roman Urdu saving', () => {
  it('quantity total with shown multiplication from a listed single passes', () => {
    const reply = 'Two × the Dog Cooling Vest would be $119.90 in total (2 × $59.95).';
    expect(replaceUngroundedPlatformSpeech(reply, RANKED)).toBe(reply);
  });
  it('invented quantity total declines even with multiplication shown', () => {
    const reply = 'Two × the Dog Cooling Vest would be $129.90 in total (2 × $59.95).';
    expect(replaceUngroundedPlatformSpeech(reply, RANKED)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('bare multiple without shown multiplication declines', () => {
    const reply = 'Two vests would be $119.90 in total.';
    expect(replaceUngroundedPlatformSpeech(reply, RANKED)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('Roman Urdu bachat saving derives like an English saving', () => {
    const reply = 'Do ka total $99.95 hai, do alag lene se $19.95 ki bachat hai.';
    expect(replaceUngroundedPlatformSpeech(reply, DUMP)).toBe(reply);
  });
});

describe('batch3 delivery geography scope', () => {
  it('"Do you deliver to Karachi?" gets an honest scope line first', () => {
    const a = buildGroundedExtractiveAnswer('Do you deliver to Karachi?', RANKED)!;
    expect(a).toMatch(/don't have delivery to Karachi listed/i);
    expect(a).toMatch(/Australia only/i);
    expect(a.indexOf('Karachi')).toBeLessThan(a.indexOf('Free shipping'));
  });
  it('brain: Karachi ask never implies worldwide free delivery', async () => {
    const a = await ask('Do you deliver to Karachi?');
    expect(a).toMatch(/don't have delivery to Karachi listed/i);
    expect(a).not.toMatch(/free (shipping|delivery) (to|in) Karachi/i);
  });
  it('lowercase named city is still scoped', () => {
    const a = buildGroundedExtractiveAnswer('do you deliver to karachi?', RANKED)!;
    expect(a).toMatch(/don't have delivery to karachi listed/i);
  });
  it('Australian destination gets no scope decline', () => {
    const a = buildGroundedExtractiveAnswer('Do you deliver to Sydney?', RANKED)!;
    expect(a).toMatch(/free/i);
    expect(a).not.toMatch(/don't have delivery/i);
  });
  it('NZ/US keyword scope still applies', () => {
    const a = buildGroundedExtractiveAnswer('Do you ship free to New Zealand / the US?', RANKED)!;
    expect(a).toMatch(/Australia/);
    expect(a).toMatch(/not|only|don't have/i);
  });
  it('destination listed in knowledge is not scope-declined', () => {
    const kb = `${RANKED}\n[Shipping Policy — WagBreeze Australia] We also deliver to Karachi with tracked postage.`;
    const a = buildGroundedExtractiveAnswer('Do you deliver to Karachi?', kb)!;
    expect(a).not.toMatch(/don't have delivery to Karachi/i);
  });
  it('listed worldwide shipping is not scope-declined', () => {
    const kb = RANKED.replace('Free shipping Australia-wide',
      'Free shipping Australia-wide, and we ship worldwide');
    const a = buildGroundedExtractiveAnswer('Do you deliver to Karachi?', kb)!;
    expect(a).not.toMatch(/don't have delivery to Karachi/i);
  });
  it('generic "deliver to me" is not a named place', () => {
    const a = buildGroundedExtractiveAnswer('Can you deliver to me?', RANKED)!;
    expect(a).not.toMatch(/don't have delivery/i);
  });
  it('Roman Urdu "Karachi tak delivery hai?" gets the RU scope line first', () => {
    const a = buildGroundedExtractiveAnswer('Karachi tak delivery hai?', RANKED, 'roman-urdu')!;
    expect(a).toMatch(/Karachi delivery mere paas listed nahi hai/);
    expect(a).toMatch(/sirf Australia/);
    expect(a.indexOf('Karachi')).toBeLessThan(a.indexOf('shipping free'));
  });
  it('brain: "Karachi tak delivery hai?" never implies Karachi delivery', async () => {
    const a = await ask('Karachi tak delivery hai?');
    expect(a).toMatch(/listed nahi hai/);
    expect(a).not.toMatch(/tracking milti hai/);
  });
  it('Roman Urdu variants scope: lowercase, Lahore mein, Pakistan no-postposition', () => {
    for (const q of ['karachi tak delivery hai?', 'Lahore mein delivery hoti hai?',
      'Pakistan delivery hoti hai?']) {
      const a = buildGroundedExtractiveAnswer(q, RANKED, 'roman-urdu')!;
      expect(a, q).toMatch(/listed nahi hai/);
    }
  });
  it('Australian place in Roman Urdu gets no scope decline', () => {
    const a = buildGroundedExtractiveAnswer('Sydney tak delivery hai?', RANKED, 'roman-urdu')!;
    expect(a).not.toMatch(/listed nahi hai/);
    expect(a).toMatch(/free/i);
  });
  it('"kal tak delivery hai?" is a deadline, not a place scope decline', () => {
    const a = buildGroundedExtractiveAnswer('kal tak delivery hai?', RANKED, 'roman-urdu')!;
    expect(a).not.toMatch(/listed nahi hai/);
  });
  it('bare tracking mention never promises tracking; promised tracking does', () => {
    const bare = `${RANKED}\n[Help — WagBreeze Australia] If your tracking has not updated, contact us.`;
    const a = buildGroundedExtractiveAnswer('Karachi tak delivery hai?', bare, 'roman-urdu')!;
    expect(a).not.toMatch(/tracking milti hai/);
    // Promised tracking may be stated for an in-scope destination;
    // a scope-declined destination never gets a tracking implication.
    const promised = RANKED.replace('after dispatch.',
      'after dispatch. Tracking is provided once your order is dispatched.');
    const b = buildGroundedExtractiveAnswer('Karachi tak delivery hai?', promised, 'roman-urdu')!;
    expect(b).toMatch(/listed nahi hai/);
    expect(b).not.toMatch(/tracking milti hai/);
    const splitKb = [
      '[Shipping Policy] Free shipping Australia-wide.',
      'Orders are usually dispatched within 1-3 business days.',
      'Estimated delivery is 7-17 days after dispatch.',
      'Tracking is provided once your order is dispatched.',
    ].join('\n');
    const c = buildGroundedExtractiveAnswer('Sydney tak delivery hai?', splitKb, 'roman-urdu')!;
    expect(c).toMatch(/tracking milti hai/);
    const bareSplit = splitKb.replace('Tracking is provided once your order is dispatched.',
      'If your tracking has not updated, contact us.');
    const d = buildGroundedExtractiveAnswer('Sydney tak delivery hai?', bareSplit, 'roman-urdu')!;
    expect(d).not.toMatch(/tracking milti hai/);
  });
  it('brain: English quantity variants all surface the A$99.95 pack total', async () => {
    for (const q of ['two vests total?', 'total for two vests?',
      '2 vests price?', 'What if I buy two vests?']) {
      const a = await ask(q);
      expect(a, q).toContain('99.95');
      expect(a, q).not.toContain('24.95');
      expect(a, q).not.toMatch(/don't have that in the details/i);
    }
  });
  it('brain: prose-only pack variant still totals A$99.95 in English', async () => {
    const proseDump = [
      '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack',
      'Price: 24.95',
      '[Dog Cooling Vest — Wet, Wring & Wear — WagBreeze Australia] Keep your dog cool on hot walks. Sizes XS to XL.',
      'Variant: XS / Single | Price: 59.95 | Availability: In stock',
      'Variant: XS / 2-Pack | Price: 99.95 | Availability: In stock',
      '[Vest Harness — WagBreeze Australia] Product: Vest Harness',
      'Price: 59.95',
      'Variant: M / 2-Pack | Price: 119.90 | Availability: In stock',
    ].join('\n');
    const a = await ask('two vests total?', [], provider(RANKED, proseDump));
    expect(a).toContain('99.95');
    expect(a).not.toContain('119.90');
    expect(a).not.toContain('24.95');
    const thinDup = `${proseDump}\n[Pet Cooling Vest — WagBreeze Australia] Product: Pet Cooling Vest\nPrice: 59.95`;
    const t = await ask('two vests total?', [], provider(RANKED, thinDup));
    expect(t).toContain('99.95');
    const h = await ask('two vest harnesses total?', [], provider(RANKED, proseDump));
    expect(h).toContain('119.90');
    expect(h).not.toContain('99.95');
  });
  it('extractProductCards dump pool carries the vest pack variant', () => {
    const cards = extractProductCards(DUMP, 96);
    const vest = cards.find((c) => /Dog Cooling Vest/.test(c.title))!;
    expect(vest.variantPrices?.some((v) => v.price.includes('99.95'))).toBe(true);
  });
});
