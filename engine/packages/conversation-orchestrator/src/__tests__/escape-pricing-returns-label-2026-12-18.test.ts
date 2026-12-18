import { describe, it, expect } from 'vitest';
import {
  isIntentChangeToPricing, isReturnPolicyAsk, buildPackDisambiguationAnswer,
  ProductCard,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';
import { buildGroundedExtractiveAnswer } from '../tenant-grounding';

// Residuals 2026-12-18 19:53 PKT: (1) booking-escape pricing reply
// still ended "shall I book a demo?"; (2) "Returns & exchanges"
// chip label gave partial policy + privacy-chunk tail; (3) bare
// 2-of-those clarification list omitted the vest 2-pack.

const HOME_KB = [
  '[Pricing] Skip to content Home Features Pricing Blog Contact Sign in Get started '
    + 'Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month '
    + 'Join our newsletter. We use cookies. Accept cookies. © 2026 BurFlow. All rights reserved.',
  '[Features] BurFlow is an AI sales agent. It scans your website and answers visitor '
    + 'questions from your content. Lead capture and analytics are included. Book a demo.',
].join('\n\n');

// No photo-proof line in this KB on purpose: the composer must not
// invent it.
const WAG_KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Refund policy — WagBreeze Australia] Refund policy Wrong-size exchange '
    + 'If you ordered the wrong size, you can request an exchange within 30 days of delivery. '
    + 'You pay the return postage, and we will send the replacement free of charge. '
    + 'Faulty or damaged items If your item arrives faulty or damaged, we will offer a '
    + 'refund or replacement. Change of mind We do not offer change-of-mind refunds, '
    + 'except as required by Australian consumer law.',
  '[Privacy policy — WagBreeze Australia] Transaction information including the items '
    + 'you view, put in your cart, or purchase, and device information about your browser. '
    + 'We collect personal information when you place an order.',
].join('\n');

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

async function ask(message: string, kb: string, turns: any[] = []) {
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
    businessProfile: kb === HOME_KB
      ? { companyName: 'BurFlow', businessType: 'SaaS', domain: 'bur-flow.vercel.app' }
      : { companyName: 'WagBreeze', businessType: 'E-commerce', domain: 'wagbreeze-au.myshopify.com' },
  } as any);
  return out.responseText as string;
}

const DEMO_TURN = [{ message: 'book a demo', response: 'Sure — what is your name?' }];

describe('intent-change-to-pricing suppresses demo re-offer (unit)', () => {
  it.each([
    'actually just pricing',
    'wait, pricing instead',
    'pricing batao',
    'no, just the price',
    'just pricing please',
  ])('%s', (msg) => {
    expect(isIntentChangeToPricing(msg, ['book a demo'])).toBe(true);
  });
  it('bare pricing right after a booking ask counts as escape', () => {
    expect(isIntentChangeToPricing('pricing', ['book a demo'])).toBe(true);
    expect(isIntentChangeToPricing('What are your pricing plans?', ['book a demo'])).toBe(true);
  });
  it('plain pricing ask with no booking context does not suppress', () => {
    expect(isIntentChangeToPricing('What are your pricing plans?', [])).toBe(false);
    expect(isIntentChangeToPricing('pricing', ['hello'])).toBe(false);
  });
  it('fresh booking ask in same message wins', () => {
    expect(isIntentChangeToPricing('actually book a demo, pricing later', [])).toBe(false);
  });
});

describe('brain: booking escape pricing never re-offers demo', () => {
  it.each([
    'actually just pricing',
    'wait, pricing instead',
    'pricing batao',
  ])('book a demo -> "%s" answers pricing, no demo offer', async (msg) => {
    const a = await ask(msg, HOME_KB, DEMO_TURN);
    expect(a).toContain('$49');
    expect(a).not.toMatch(/book a demo/i);
  });
  it('plain pricing ask still may offer demo (unchanged)', async () => {
    const a = await ask('What are your pricing plans?', HOME_KB);
    expect(a).toContain('$49');
  });
});

describe('returns label routes to complete policy composer', () => {
  it.each([
    'Returns & exchanges',
    'Returns and exchanges',
    'Returns',
    'Exchanges & refunds',
    'tell me about returns & exchanges',
    'What about returns?',
  ])('isReturnPolicyAsk: %s', (msg) => {
    expect(isReturnPolicyAsk(msg)).toBe(true);
  });
  it('combined price/shipping asks stay multi-intent', () => {
    expect(isReturnPolicyAsk('returns & exchanges and shipping cost?')).toBe(false);
    expect(isReturnPolicyAsk('vest price and return policy?')).toBe(false);
  });
  it('brain: "Returns & exchanges" gives complete policy, no privacy tail, no invented photo', async () => {
    const a = await ask('Returns & exchanges', WAG_KB);
    expect(a).toMatch(/30 days/);
    expect(a).toMatch(/return postage/i);
    expect(a).toMatch(/replacement free/i);
    expect(a).toMatch(/faulty or damaged/i);
    expect(a).not.toMatch(/transaction information|put in your cart|personal information/i);
    expect(a).not.toMatch(/photo/i);
  });
  it('brain: "What is your return policy?" unchanged complete', async () => {
    const a = await ask('What is your return policy?', WAG_KB);
    expect(a).toMatch(/30 days/);
    expect(a).not.toMatch(/transaction information/i);
  });
  it('extractive: privacy-chunk tail stripped from non-legal answers', () => {
    const a = buildGroundedExtractiveAnswer('exchange wrong size', WAG_KB) || '';
    expect(a).not.toMatch(/transaction information|put in your cart/i);
  });
});

describe('pack clarification list includes vest 2-pack', () => {
  const pack = (title: string, price: string): ProductCard =>
    ({ title, price, variantPrices: [{ variant: 'XS / 2-Pack', price }] });
  it('more than four pack options: vest still listed', () => {
    const cards: ProductCard[] = [
      pack('Cooling Bandana', 'A$24.95'),
      pack('Cooling Mat', 'A$39.95'),
      pack('Cat Fountain', 'A$49.95'),
      pack('Dog Hammock', 'A$54.95'),
      pack('Dog Cooling Vest — Wet, Wring & Wear', 'A$99.95'),
    ];
    const a = buildPackDisambiguationAnswer('How much for 2 of those?', cards)!;
    expect(a).toContain('99.95');
    expect(a).toMatch(/vest/i);
    expect(a).toMatch(/which/i);
  });
  it('unpriced-pack sibling first does not hide priced pack form', () => {
    const cards: ProductCard[] = [
      { title: 'Dog Cooling Vest — Wet, Wring & Wear', price: 'A$59.95',
        variantPrices: [{ variant: 'XS / Single', price: 'A$59.95' }] },
      pack('Cooling Bandana', 'A$24.95'),
      pack('Dog Cooling Vest — Wet, Wring & Wear', 'A$99.95'),
    ];
    const a = buildPackDisambiguationAnswer('How much for 2 of those?', cards)!;
    expect(a).toContain('99.95');
    expect(a).toContain('24.95');
  });
});
