import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Burhan live typed retest 2026-12-19 ~17:07 PKT (store tenant):
 * "rat" / "rates" / "value of product" / "which one you recommend"
 * all got the canned decline. Price synonyms (rates/rate/value/
 * charges) and bare recommendation asks are in-scope for every
 * business type: answer from the tenant's own listed prices/plans
 * or a grounded clarifier, never the canned decline, never an
 * invented price or ranking.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nSoak in water, wring out, then put it on your dog.',
  'Product: Cat Water Fountain\nPrice: AUD 49.95\nFill with water and keep away from food bowls.',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
  '[Privacy] We recommend that you do not share your username or password with anyone.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBook a demo';

function askBrain(message: string, kb: string, profile: any, turns: any[] = []) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('rates / value price synonyms (Burhan live fail)', () => {
  it.each(['rates', 'rate?', 'value of product', 'price value', 'charges batao', 'rates batao'])(
    'store "%s" lists grounded prices, never canned decline', async (q) => {
      const out = await askBrain(q, STORE_KB, STORE);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/59\.95|49\.95/);
      expect(out.responseText).not.toMatch(/\$29|\$49\/month|Starter|Advanced/);
    });

  it.each(['rates', 'rate?', 'value of product', 'cost kitna hai'])(
    'homepage "%s" lists grounded plan prices, never canned decline', async (q) => {
      const out = await askBrain(q, SAAS_KB, SAAS);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(/\$29|\$49|\$99/);
      expect(out.responseText).not.toMatch(/59\.95|cooling vest/i);
    });

  it('"rat" alone is a short clarifier, not a canned decline', async () => {
    const out = await askBrain('rat', STORE_KB, STORE);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/rates|price/i);
    expect(out.responseText).toMatch(/\?/);
  });

  it('"rat" after a price turn reads as rates', async () => {
    const out = await askBrain('rat', STORE_KB, STORE, [
      { message: 'vest price?', response: 'The Dog Cooling Vest is A$59.95.' },
    ]);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95|49\.95/);
  });
});

describe('bare recommendation asks (Burhan live fail)', () => {
  it.each(['which one you recommend', 'which product is best', 'suggest one'])(
    'store "%s" grounded clarifier/recommendation, never canned decline or privacy chunk', async (q) => {
      const out = await askBrain(q, STORE_KB, STORE);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).not.toMatch(/username|password/i);
      expect(out.responseText).toMatch(/dog|cat|recommend|best fit|shopping/i);
    });

  it.each(['recommend karo', 'best wala batao'])(
    'store "%s" Roman Urdu grounded reply, never canned decline', async (q) => {
      const out = await askBrain(q, STORE_KB, STORE);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).not.toMatch(/username|password/i);
      expect(out.responseText).toMatch(/\b(kar|bata|dein|chahein|liye|kya)\b/i);
    });

  it.each(['which one you recommend', 'which product is best', 'suggest one', 'recommend karo', 'best wala batao'])(
    'homepage "%s" grounded plan recommendation, never canned decline or tool chunk', async (q) => {
      const out = await askBrain(q, SAAS_KB, SAAS);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).not.toMatch(/AI Prompt Generator|Professional, Friendly/i);
      expect(out.responseText).toMatch(/plan|Pro|Starter|Advanced/i);
      expect(out.responseText).not.toMatch(/59\.95|cooling vest/i);
    });
});
