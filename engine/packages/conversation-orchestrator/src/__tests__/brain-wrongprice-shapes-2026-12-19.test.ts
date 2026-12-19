import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { extractProductCards } from '../advanced-sales';

/**
 * Wrong-price shapes verified at ship time (batch 5 rebase):
 * 1. "well, how much is the cooling vest?" quoted A$99.95 live —
 *    binds the single A$59.95 (also locked in residuals tests).
 * 2. "garmi mein vest safe hai?" quoted a $0.00 bundle live and
 *    canned-declined locally: the heat-safety shape had no pet
 *    word, and a $0.00 crawl-artifact bundle price extracted as a
 *    real card price. Both root causes fixed generically: a bare
 *    $0.00 product price never extracts (a $0/month free plan
 *    still does), and heat + cooling product + safety ask gets
 *    the grounded listed option in the visitor's language.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nSoak in water, wring out, then put it on your dog. Helps keep your dog cool on hot days.',
  'Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nTwo cooling vests.',
  'Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVest plus bandana bundle.',
  '[Cart] Shop the featured range Subtotal $0.00 Taxes and shipping calculated at checkout.',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
].join('\n');
const ZERO_BUNDLE_KB = [
  'Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 0.00\nVest plus bandana bundle for hot days.',
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nSoak in water, wring out, then put it on your dog.',
  'Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nTwo cooling vests.',
].join('\n');
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function askBrain(message: string, kb: string, relevant?: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => relevant ?? kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' } } as any) as Promise<any>;
}

describe('wrong-price shape 1: filler + vest price', () => {
  it.each([STORE_KB, ZERO_BUNDLE_KB])(
    '"well, how much is the cooling vest?" binds A$59.95, no $0.00 card',
    async (kb) => {
      const out = await askBrain('well, how much is the cooling vest?', kb);
      expect(out.responseText).toMatch(/59\.95/);
      expect(out.responseText).not.toMatch(/99\.95|\$0\.00/);
      for (const card of out.productCards ?? []) {
        expect(card.price ?? '').not.toMatch(/0\.00/);
      }
    });
});

describe('wrong-price shape 2: heat + vest safety ask', () => {
  it.each([STORE_KB, ZERO_BUNDLE_KB])(
    '"garmi mein vest safe hai?" grounded Roman Urdu, single price, no bundle/$0.00',
    async (kb) => {
      const out = await askBrain('garmi mein vest safe hai?', kb);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/Cooling Vest/);
      expect(out.responseText).toMatch(/59\.95/);
      expect(out.responseText).not.toMatch(/99\.95|74\.90|\$0\.00|bundle/i);
      expect(out.responseText).toMatch(/\b(hai|garmi|mein)\b/i);
    });
  it('bundle-only ranked pool still answers from the dump single', async () => {
    const ranked = 'Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\n[Cart] Subtotal $0.00';
    const out = await askBrain('garmi mein vest safe hai?', STORE_KB, ranked);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/74\.90|\$0\.00/);
  });
  it('English heat-safety ask answered in English', async () => {
    const out = await askBrain('is the cooling vest safe in the heat?', STORE_KB);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/garmi|hai/i);
  });
});

describe('zero-price artifact guard (generic)', () => {
  it('bare $0.00 product price never extracts; $0/month free plan does', () => {
    const cards = extractProductCards(ZERO_BUNDLE_KB, 96);
    const bundle = cards.find((c) => /bundle/i.test(c.title));
    expect(bundle?.price).toBeUndefined();
    expect(cards.find((c) => /Wet, Wring/.test(c.title))?.price).toMatch(/59\.95/);
    const plan = extractProductCards(
      'Product: Free Plan\nPrice: $0/month\nProduct: Starter Plan\nPrice: $29/month', 96);
    expect(plan.find((c) => /Free/.test(c.title))?.price).toMatch(/\$0\.00\/month/);
  });
  it('prose $0.00 mention never becomes a priced card', () => {
    const cards = extractProductCards(
      'The Featured Bundle is $0.00 today. The Cooling Vest is A$59.95.', 96);
    for (const card of cards) expect(card.price ?? '').not.toMatch(/\$0\.00(?!\s*\/)/);
  });
});
