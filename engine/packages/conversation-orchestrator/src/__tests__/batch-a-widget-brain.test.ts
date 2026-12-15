import { describe, it, expect } from 'vitest';
import {
  analyzeFreeShipping, bindNamedCards, buildComparisonAnswer,
  buildObjectionAnswer, buildSizeAnswer, detectSalesIntent,
  extractProductCards, parseSizeMeasurements,
} from '../advanced-sales';
import {
  OUT_OF_KNOWLEDGE_REPLY, buildGroundedExtractiveAnswer,
  replaceUngroundedPlatformSpeech,
} from '../tenant-grounding';

const CHART = [
  'Size S fits weight 5-10 kg chest 35-45 cm',
  'Size M fits weight 10-20 kg chest 45-60 cm',
  'Size L fits weight 20-35 kg chest 60-80 cm',
].join('\n');

describe('size matcher — separate weight/chest slots', () => {
  it('30kg dog does not match the S row via chest numbers', () => {
    const a = buildSizeAnswer('my dog is 30 kg, what size?', CHART, 'en')!;
    expect(a).toContain('size L');
    expect(a).not.toContain('size S');
  });
  it('chest is parsed and matched against chest ranges', () => {
    expect(parseSizeMeasurements('chest is 70 cm')).toEqual(
      expect.objectContaining({ chestCm: 70 }));
    expect(parseSizeMeasurements('30 kg, chest 70cm')).toEqual(
      expect.objectContaining({ weightKg: 30, chestCm: 70 }));
    const a = buildSizeAnswer('her chest measurement is 50 cm, what size?', CHART, 'en')!;
    expect(a).toContain('size M');
  });
  it('disagreeing weight/chest rows are stated, not guessed', () => {
    const a = buildSizeAnswer('15 kg and chest 70 cm, what size?', CHART, 'en')!;
    expect(a).toMatch(/disagree|will not guess/i);
    expect(a).toContain('M');
    expect(a).toContain('L');
  });
  it('measurement outside the chart declines honestly', () => {
    const a = buildSizeAnswer('my dog is 60 kg, what size?', CHART, 'en')!;
    expect(a).toMatch(/no row|will not guess/i);
  });
  it('no chart: no exact promise, no re-ask loop', () => {
    const first = buildSizeAnswer('what size should I choose?', '', 'en')!;
    expect(first).toMatch(/weight.*chest/i);
    expect(first).toMatch(/will not promise an exact size/i);
    const both = buildSizeAnswer('30 kg and chest 70 cm', '', 'en')!;
    expect(both).toContain('30 kg');
    expect(both).toMatch(/do not have a published size chart/i);
    expect(both).not.toMatch(/tell me two things/i);
    // Slot memory: weight last turn, chest this turn — still no loop.
    const follow = buildSizeAnswer('chest 70 cm', '', 'en', ['my dog is 30 kg'])!;
    expect(follow).toMatch(/size chart/i);
    expect(follow).not.toMatch(/weight \(kg\)/i);
  });
  it('priced variant lines are not a size chart', () => {
    const kb = 'Product: Dog Cooling Vest\nVariant: Small | Price: 59.95 | Availability: In stock';
    const a = buildSizeAnswer('my dog is 15 kg, what size?', kb, 'en')!;
    expect(a).toMatch(/do not have a published size chart/i);
  });
});

const CATALOGUE = [
  'Product: Cat Window Hammock',
  'Price: 44.95',
  'Product: Dog Cooling Vest',
  'Price: 59.95',
  'Product: Dog Cooling Vest 2-Pack',
  'Price: 99.95',
  'Product: Cooling Bandana 2-Pack',
  'Price: 24.95',
  'Product: Dog Splash Pad',
  'Price: 49.95',
].join('\n');

describe('comparison/objection — named product binding', () => {
  it('cheapest routes to comparison and sorts ascending', () => {
    expect(detectSalesIntent('What is your cheapest product?')).toBe('comparison');
    const cards = extractProductCards(CATALOGUE, 12);
    const a = buildComparisonAnswer(cards, 'en', 'What is your cheapest product?')!;
    expect(a).toContain('Cooling Bandana 2-Pack');
    expect(a).toMatch(/lowest price is the Cooling Bandana/i);
  });
  it('named products are compared, not the first catalogue cards', () => {
    const cards = extractProductCards(CATALOGUE, 12);
    const a = buildComparisonAnswer(cards, 'en', 'Compare the dog cooling vest and the splash pad')!;
    expect(a).toContain('Dog Cooling Vest');
    expect(a).toContain('Dog Splash Pad');
    expect(a).not.toContain('Cat Window Hammock');
  });
  it('one named product asks for the other instead of pairing arbitrarily', () => {
    const cards = extractProductCards(CATALOGUE, 12);
    const a = buildComparisonAnswer(cards, 'en', 'Compare the dog cooling vest')!;
    expect(a).toMatch(/which other product/i);
    expect(a).not.toContain('Cat Window Hammock');
  });
  it('variants of one product are not compared against themselves', () => {
    const cards = extractProductCards([
      'Product: Dog Cooling Vest - Small', 'Price: 59.95',
      'Product: Dog Cooling Vest - Large', 'Price: 59.95',
      'Product: Dog Splash Pad', 'Price: 49.95',
    ].join('\n'), 12);
    const a = buildComparisonAnswer(cards, 'en', 'cheapest product')!;
    expect(a.match(/Dog Cooling Vest/g)).toHaveLength(1);
  });
  it('bundle saving pairs the same product only', () => {
    const kb = [
      'Product: Cooling Bandana 2-Pack', 'Price: 24.95',
      'Product: Dog Cooling Vest', 'Price: 59.95',
      'Product: Dog Cooling Vest + Water Bottle Bundle', 'Price: 74.90',
    ].join('\n');
    const cards = extractProductCards(kb, 12);
    const a = buildObjectionAnswer('the vest is too expensive', kb, cards, 'en')!;
    // Bandana 2-pack and vest+bottle bundle are not a vest 2-pack saving.
    expect(a).not.toMatch(/saves/i);
    expect(a).not.toContain('24.95');
  });
  it('same-product 2-pack saving still computes, labelled by title', () => {
    const cards = extractProductCards(CATALOGUE, 12);
    const a = buildObjectionAnswer('the dog cooling vest is too expensive', CATALOGUE, cards, 'en')!;
    expect(a).toContain('19.95');
    expect(a).toContain('Dog Cooling Vest 2-Pack');
  });
  it('compare-at on the bound product is a sale; on another is not', () => {
    const kb = [
      'Product: Cat Window Hammock', 'Price: 44.95', 'Compare-at price: 64.95',
      'Product: Dog Cooling Vest', 'Price: 59.95',
    ].join('\n');
    const cards = extractProductCards(kb, 12);
    const vest = buildObjectionAnswer('vest too expensive', kb, cards, 'en')!;
    expect(vest).not.toMatch(/on sale/i);
    const hammock = buildObjectionAnswer('hammock too expensive', kb, cards, 'en')!;
    expect(hammock).toMatch(/on sale at .*44\.95.*64\.95/i);
  });
  it('bindNamedCards prefers the named product over neighbours', () => {
    const cards = extractProductCards(CATALOGUE, 12);
    expect(bindNamedCards(cards, 'splash pad price')[0].title).toBe('Dog Splash Pad');
  });
  it('discount code question is answered honestly', () => {
    const a = buildObjectionAnswer('any discount code?', CATALOGUE,
      extractProductCards(CATALOGUE, 12), 'en')!;
    expect(a).toMatch(/do not have a discount code listed/i);
    const withCode = buildObjectionAnswer('any discount code?',
      `${CATALOGUE}\nUse code SAVE10 at checkout.`,
      extractProductCards(CATALOGUE, 12), 'en')!;
    expect(withCode).toContain('SAVE10');
  });
});

describe('conditional free-shipping facts only', () => {
  it('threshold shipping is conditional, never unconditional', () => {
    const kb = 'Free shipping on orders over A$75. Orders dispatched within 1-3 business days.';
    expect(analyzeFreeShipping(kb).kind).toBe('conditional');
    const a = buildGroundedExtractiveAnswer('How much is shipping?', kb)!;
    expect(a).toMatch(/over A\$75/i);
    const objection = buildObjectionAnswer('too expensive', kb,
      extractProductCards(CATALOGUE, 12), 'en')!;
    expect(objection).toMatch(/free on orders over A\$75/i);
    expect(objection).not.toMatch(/no shipping charge at checkout/i);
  });
  it('negated free shipping is not claimed', () => {
    const kb = 'We do not offer free shipping. Shipping is a flat A$9.95.';
    expect(analyzeFreeShipping(kb).kind).toBe('negated');
    const a = buildObjectionAnswer('too expensive', kb, [], 'en')!;
    expect(a).not.toMatch(/shipping is free/i);
  });
  it('scope is preserved and not hardcoded to Australia', () => {
    const kb = 'Free shipping nationwide on all orders.';
    const a = buildObjectionAnswer('too expensive', kb, [], 'en')!;
    expect(a).toMatch(/free nationwide/i);
    const ru = buildGroundedExtractiveAnswer('shipping kitni hai', kb, 'roman-urdu')!;
    expect(ru).not.toMatch(/Australia/);
  });
});

const POLICY = [
  '[Shipping] We offer free shipping Australia-wide on all orders. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] Wrong-size exchange is available within 30 days of delivery. Return postage is at the customer cost — the customer pays return postage. Faulty or damaged items get a refund or replacement with photo proof.',
  'Product: Dog Cooling Vest',
  'Price: 59.95',
].join('\n');

describe('returns/shipping intent precedence', () => {
  it('who pays return postage: customer-pays, never free shipping', () => {
    expect(detectSalesIntent('Who pays postage to return the wrong size?')).toBe('returns');
    const a = buildGroundedExtractiveAnswer('Who pays postage to return the wrong size?', POLICY)!;
    expect(a).toMatch(/customer pays return postage|at the customer cost/i);
    expect(a).not.toMatch(/free shipping Australia-wide/i);
  });
  it('exchange answer preserves customer-pays', () => {
    const a = buildGroundedExtractiveAnswer('Can I exchange if I ordered the wrong size?', POLICY)!;
    expect(a).toMatch(/30 days/);
    expect(a).toMatch(/customer pays/i);
  });
  it('faulty answer uses faulty policy, warranty declines when absent', () => {
    const a = buildGroundedExtractiveAnswer('My vest arrived damaged, what happens?', POLICY)!;
    expect(a).toMatch(/photo proof/i);
    expect(buildGroundedExtractiveAnswer('Is there a warranty?', POLICY)).toBeNull();
  });
  it('shipping answer never quotes the 30-day exchange as delivery', () => {
    const a = buildGroundedExtractiveAnswer('How long does delivery take?', POLICY)!;
    expect(a).toMatch(/7-17 days|1-3 business days/);
    expect(a).not.toMatch(/30 days/);
  });
  it('COD/express/tracking decline when not in knowledge', () => {
    expect(buildGroundedExtractiveAnswer('Do you offer cash on delivery?', POLICY)).toBeNull();
    expect(buildGroundedExtractiveAnswer('Is express shipping available?', POLICY)).toBeNull();
    expect(buildGroundedExtractiveAnswer('Can I track my delivery with tracking?', POLICY)).toBeNull();
  });
  it('Christmas deadline gets no guarantee, timeframe still given', () => {
    const a = buildGroundedExtractiveAnswer('Will it arrive before Christmas, guaranteed?', POLICY)!;
    expect(a).toMatch(/cannot guarantee/i);
    expect(a).toMatch(/7-17 days|1-3 business days/);
  });
});

describe('verifier — non-price claims and bare numbers', () => {
  const kb = `${POLICY}\nAvailability: In stock`;
  const decline = (reply: string, knowledge = kb) =>
    expect(replaceUngroundedPlatformSpeech(reply, knowledge)).toBe(OUT_OF_KNOWLEDGE_REPLY);
  const keep = (reply: string, knowledge = kb) =>
    expect(replaceUngroundedPlatformSpeech(reply, knowledge)).toBe(reply);

  it('bare integers do not ground prices', () => {
    decline('The vest is only $30 today.');
    decline('It costs $99.', 'Product: Vest 2-Pack\nPrice: 99.95');
    keep('The vest is A$59.95.');
    keep('The 2-pack saves A$19.95 versus two singles.',
      'Product: Vest\nPrice: 59.95\nProduct: Vest 2-Pack\nPrice: 99.95');
  });
  it('invented discount percent and code decline', () => {
    decline('Use code SAVE90 for 90% off today.');
    decline('Everything is 20% off right now.');
    keep('I do not have a discount code listed, so I will not invent one.');
    keep('Use code SAVE10 for 10% off.', `${kb}\nUse code SAVE10 for 10% off.`);
  });
  it('invented stock, warranty, ABN, phone and origin decline', () => {
    decline('Only 3 left in stock, hurry.');
    decline('It comes with a 2-year warranty included.');
    decline('Our ABN is 12 345 678 901.');
    decline('Call us on 0412 345 678 any time.');
    decline('The vest is made in Australia.');
    decline('It ships from Sydney, Australia.');
    // Scanned availability is a snapshot, not live stock (eval Q8):
    // a stock assertion declines even with an Availability line in kb.
    decline('The vest is in stock.');
    keep("I can't confirm live stock from here — the product page shows current availability.");
  });
  it('free shipping/returns claims need support and conditions', () => {
    decline('Shipping is free on every order.', 'Free shipping on orders over A$75.');
    keep('Shipping is free on orders over A$75.', 'Free shipping on orders over A$75.');
    decline('Returns are free, we cover return postage.');
    decline('Shipping is free.', 'We do not offer free shipping.');
  });
  it('deterministic answers pass their own verifier', () => {
    const cards = extractProductCards(CATALOGUE, 12);
    const comparison = buildComparisonAnswer(cards, 'en', 'cheapest product')!;
    keep(comparison, CATALOGUE);
    const objection = buildObjectionAnswer('the dog cooling vest is too expensive',
      `${CATALOGUE}\nFree shipping Australia-wide on all orders.`, cards, 'en')!;
    keep(objection, `${CATALOGUE}\nFree shipping Australia-wide on all orders.`);
    const returns = buildGroundedExtractiveAnswer('Who pays postage to return the wrong size?', POLICY)!;
    keep(returns, POLICY);
  });
});

import { processConversationBrain } from '../conversation-brain';

describe('brain — comparison card pool second retrieval', () => {
  it('generic cheapest retrieves product prices when ranked chunks are a blog page', async () => {
    const blog = '[Guide] Our vest is a mid-market option, not the cheapest vest here. Prices checked recently.';
    const catalogue = [
      'Product: Cooling Bandana 2-Pack', 'Price: 24.95',
      'Product: Dog Cooling Vest', 'Price: 59.95',
    ].join('\n');
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async (q: string) => (/price/.test(q) ? catalogue : blog),
      getBusinessKnowledge: () => '',
      getAvailableTopics: () => [],
      getTopicResponse: () => null,
      resolveTopic: () => null,
    };
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    const out: any = await processConversationBrain({
      message: 'What is your cheapest product?', responseText: '',
      legacyMemory: memory, tenantId: 'test-store',
      knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'Test Store', businessType: 'Pet store' },
    } as any);
    expect(out.responseText).toMatch(/Cooling Bandana 2-Pack/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/mid-market/);
  });
});
