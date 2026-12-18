import { describe, it, expect } from 'vitest';
import { buildQuantityAnswer, ensureQuantityTotal, extractProductCards, parseRequestedQuantity } from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';
import { stripPageBoilerplate } from '../tenant-grounding';

// Live hunt 2026-12-18 18:53 PKT: negation routing, cheapest-combo
// quantity, return-policy boilerplate, Roman Urdu declines and
// multi-turn quantity follow-up all failed on typed free text.

const WAG_KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Dog Cooling Vest Harness — Reflective] Product: Dog Cooling Vest Harness — Reflective',
  'Price: AUD 59.95 - AUD 119.90',
  'Variant: Yellow / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: Yellow / 2-Pack | Price: AUD 119.90 | Availability: In stock',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
  '[Refund policy — WagBreeze Australia] Refund policy — WagBreeze Australia Skip to content '
    + 'Home Shop Cooling Collection About Contact Search Account Cart (0) Menu '
    + '🎄 Christmas Sale ends 20 Dec — prices go back up after 11:59pm AEDT Refund policy '
    + 'Wrong-size exchange If you ordered the wrong size, you can request an exchange within '
    + '30 days of delivery. You pay the return postage, and we will send the replacement free '
    + 'of charge. Faulty or damaged items If your item arrives faulty or damaged, send us a '
    + 'photo and we will offer a refund or replacement. Change of mind We do not offer '
    + 'change-of-mind refunds, except as required by Australian consumer law. '
    + 'Sign up for our newsletter for offers and updates. We use cookies to improve your '
    + 'experience. Accept all cookies. © 2026 WagBreeze Australia. Powered by Shopify.',
  '[Shipping Policy — WagBreeze Australia] Shipping is free Australia-wide. Orders are '
    + 'usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n');

const HOME_KB = [
  '[Pricing] Skip to content Home Features Pricing Blog Contact Sign in Get started '
    + 'Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month '
    + 'Join our newsletter. We use cookies. Accept cookies. © 2026 BurFlow. All rights reserved.',
  '[Features] BurFlow is an AI sales agent. It scans your website and answers visitor '
    + 'questions from your content. Lead capture and analytics are included. Book a demo.',
].join('\n\n');

function providerFor(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}

async function ask(message: string, kb = WAG_KB, turns: any[] = [], profile?: any) {
  const memory: any = {
    turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: kb === HOME_KB ? 'burflow-home' : 'wagbreeze-tenant',
    knowledgeBaseProvider: providerFor(kb),
    businessProfile: profile || (kb === HOME_KB
      ? { companyName: 'BurFlow', businessType: 'SaaS', domain: 'bur-flow.vercel.app' }
      : { companyName: 'WagBreeze', businessType: 'E-commerce', domain: 'wagbreeze-au.myshopify.com' }),
  } as any);
  return out.responseText as string;
}

describe('quantity cheapest combo (unit)', () => {
  const cards = extractProductCards(WAG_KB, 96);
  it.each([
    ['three vests total?', '159.90'],
    ['How much for 3 vests?', '159.90'],
    ['4 vests total?', '199.90'],
    ['five vests total?', '259.85'],
  ])('%s surfaces cheapest combo %s, not singles total', (msg, total) => {
    const a = buildQuantityAnswer(msg, cards)!;
    expect(a).toContain(total);
    expect(a).not.toMatch(/179\.85 in total|239\.80|299\.75/);
  });
  it('combo also under requirePack (pack is used)', () => {
    const a = buildQuantityAnswer('three vests total?', cards, 'en', [], { requirePack: true })!;
    expect(a).toContain('159.90');
  });
  it('roman urdu teen combo in roman urdu', () => {
    const a = buildQuantityAnswer('teen vest kitne ke?', cards, 'roman-urdu')!;
    expect(a).toContain('159.90');
    expect(a).toMatch(/total/i);
    expect(a).not.toContain('179.85 hoga');
  });
  it('two vests unchanged A$99.95', () => {
    expect(buildQuantityAnswer('two vests total?', cards)).toContain('99.95');
    expect(buildQuantityAnswer('do vest kitne ke?', cards, 'roman-urdu')).toContain('99.95');
  });
  it('ensureQuantityTotal replaces a singles-total answer with combo', () => {
    const live = 'Three × the Dog Cooling Vest would be A$179.85 in total (3 × A$59.95).';
    const fixed = ensureQuantityTotal(live, 'three vests total?', cards);
    expect(fixed).toContain('159.90');
  });
  it('bare follow-up quantities parse', () => {
    expect(parseRequestedQuantity('What about three?')).toBe(3);
    expect(parseRequestedQuantity('And for two?')).toBe(2);
  });
});

describe('brain: negation routing', () => {
  it('store: negated booking, vest price answered', async () => {
    const a = await ask("I don't want to book anything, just tell me vest price");
    expect(a).toContain('59.95');
    expect(a).not.toMatch(/don't have that|booking requests aren't/i);
  });
  it('store: no demo, return policy answered clean', async () => {
    const a = await ask("No demo please, what's your return policy?");
    expect(a).toMatch(/30 days/);
    expect(a).not.toMatch(/booking requests aren't|Skip to content|Christmas Sale/i);
  });
  it('homepage: negated demo, pricing without re-offering demo', async () => {
    const a = await ask("I don't want a demo, just pricing", HOME_KB);
    expect(a).toContain('$29');
    expect(a).not.toMatch(/book a demo|shall I book/i);
  });
});

describe('brain: quantity combo + multi-turn', () => {
  it.each(['three vests total?', 'How much for 3 vests?', 'teen vest kitne ke?'])(
    '%s -> 159.90', async (msg) => {
      const a = await ask(msg);
      expect(a).toContain('159.90');
      expect(a).not.toMatch(/179\.85 in total|179\.85 hoga/);
    });
  it('4 vests -> 199.90', async () => {
    const a = await ask('4 vests total?');
    expect(a).toContain('199.90');
    expect(a).not.toContain('239.80');
  });
  it('5 vests -> 259.85 (two 2-Packs + single), 3 vests exact wording', async () => {
    const five = await ask('5 vests total?');
    expect(five).toContain('259.85');
    expect(five).not.toContain('299.75');
    const three = await ask('3 vests total?');
    expect(three).toContain('159.90');
    expect(three).toMatch(/99\.95/);
    expect(three).toMatch(/59\.95/);
  });
  it('two vests still 99.95, do vest roman urdu', async () => {
    expect(await ask('two vests total?')).toContain('99.95');
    const ru = await ask('do vest kitne ke?');
    expect(ru).toContain('99.95');
    expect(ru).toMatch(/total|hoga|hai/i);
  });
  it('"What about three?" after vest price/two answers combo', async () => {
    const a = await ask('What about three?', WAG_KB, [
      { message: 'How much is the cooling vest?', response: 'The Dog Cooling Vest — Wet, Wring & Wear is A$59.95.' },
      { message: 'And for two?', response: 'Two would be A$99.95 in total.' },
    ]);
    expect(a).toContain('159.90');
    expect(a).not.toMatch(/don't have that/i);
  });
});

describe('brain: return policy clean', () => {
  it.each(['What is your return policy?', 'Wrong size exchange?'])(
    '%s has no page boilerplate', async (msg) => {
      const a = await ask(msg);
      expect(a).toMatch(/30 days/);
      expect(a).not.toMatch(/Skip to content|Christmas Sale|prices go back up/i);
    });
  it('general return policy is complete: exchange, postage, replacement, faulty photo', async () => {
    const a = await ask('What is your return policy?');
    expect(a).toMatch(/30 days/);
    expect(a).toMatch(/return postage/i);
    expect(a).toMatch(/replacement free/i);
    expect(a).toMatch(/faulty or damaged/i);
    expect(a).toMatch(/photo/i);
    expect(a).not.toMatch(/Skip to content|Christmas Sale|newsletter|cookies|Powered by|Cart \(0\)|Cooling Collection/i);
  });
  it('stripPageBoilerplate removes nav/footer/cookie/newsletter chrome, keeps facts', () => {
    const cleaned = stripPageBoilerplate(
      'Skip to content Home Shop About Contact Search Account Cart (0) Menu '
      + 'Exchanges are within 30 days of delivery. You pay the return postage. '
      + 'Sign up for our newsletter for offers. We use cookies to improve your experience. '
      + 'Accept all cookies. © 2026 WagBreeze Australia. Powered by Shopify.');
    expect(cleaned).toContain('30 days');
    expect(cleaned).toContain('return postage');
    expect(cleaned).not.toMatch(/Skip to|Cart|Menu|newsletter|cookies|Powered by|©/i);
  });
  it('homepage pricing answer carries no page chrome either', async () => {
    const a = await ask('What are your pricing plans?', HOME_KB);
    expect(a).toContain('$49');
    expect(a).not.toMatch(/Skip to content|newsletter|cookies|All rights reserved|Sign in Get started/i);
  });
});

describe('brain: roman urdu', () => {
  it('vest ki price kya hai? answers price in roman urdu', async () => {
    const a = await ask('vest ki price kya hai?');
    expect(a).toContain('59.95');
    expect(a).toMatch(/hai|qeemat|price/i);
    expect(a).not.toMatch(/don't have that/i);
  });
  it('Discount code hai koi? declines in roman urdu, no invented code', async () => {
    const a = await ask('Discount code hai koi?');
    expect(a).toMatch(/nahi|koi|listed nahi|nahi hai/i);
    expect(a).not.toMatch(/I don't have that in the details/);
  });
  it('homepage data country declines in roman urdu', async () => {
    const a = await ask('Data kis country mein store hota hai?', HOME_KB);
    expect(a).toMatch(/nahi|listed|maloom|confirm/i);
    expect(a).not.toMatch(/I don't have that in the details/);
  });
});

describe('brain: gate A regression spot checks', () => {
  it('Well is not a dump', async () => {
    const a = await ask('Well');
    expect(a.length).toBeLessThan(200);
    expect(a).not.toContain('59.95');
  });
  it('Karachi delivery honest', async () => {
    const a = await ask('Do you deliver to Karachi?');
    expect(a).not.toMatch(/temporarily unavailable/i);
    expect(a.length).toBeGreaterThan(10);
  });
  it('vet endorsement declines', async () => {
    const a = await ask('Which vets endorse your cooling vest?');
    expect(a).toMatch(/vet/i);
    expect(a).not.toContain('99.95');
  });
  it('homepage pricing/analytics/human takeover/widget answer', async () => {
    expect(await ask('What are your pricing plans?', HOME_KB)).toContain('$49');
    expect(await ask('Do you have analytics?', HOME_KB)).not.toMatch(/temporarily unavailable/i);
    expect(await ask('Can a human take over the chat?', HOME_KB)).not.toMatch(/temporarily unavailable/i);
    expect(await ask('How does the widget work?', HOME_KB)).not.toMatch(/temporarily unavailable/i);
  });
});
