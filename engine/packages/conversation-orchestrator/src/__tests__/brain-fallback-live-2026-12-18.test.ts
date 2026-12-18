import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { deterministicDecline, outOfKnowledgeReply } from '../tenant-grounding';
import { featuresReply } from '../advanced-sales';

const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nCompare at: AUD 84.95',
  'Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 59.95\nCompare at: AUD 84.95',
  'Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
  'Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[Cart] Shop the featured range Subtotal $0.00 Taxes and shipping calculated at checkout.',
  '[Shipping] Free shipping Australia-wide — no shipping charge at checkout. Dispatched within 1-3 business days.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nFree plan to start\nWhat details should I include? Q: What details should I include?\nSaaS Lead Leak Calculator | BurFlow — AI website sales agents\nAnalytics dashboard';

function askBrain(message: string, kb: string, profile: any, ranked?: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async (q: string) => ranked ?? kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

describe('live pipeline fails 2026-12-18', () => {
  it('shiping typo: free shipping, never cart chrome', async () => {
    const out = await askBrain('shiping cost?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/subtotal|featured range/i);
  });
  it('well + vest: standalone vest price, never harness compare-at', async () => {
    const out = await askBrain('well, how much is the cooling vest?', STORE_KB, STORE);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).not.toMatch(/harness|84\.95/i);
  });
  it('vest vs bandana: two singles, never bundle template', async () => {
    const ranked = 'Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nProduct: Cooling Bandana 2-Pack\nPrice: AUD 24.95';
    const out = await askBrain('vest vs bandana', STORE_KB, STORE, ranked);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).toContain('24.95');
    expect(out.responseText).not.toMatch(/Which other product should I compare/i);
  });
  it('homepage decline wording: no pet-store leak', () => {
    const vet = deterministicDecline('Is BurFlow vet endorsed?', SAAS_KB, 'en', 'saas')!;
    expect(vet).not.toMatch(/care guidance|product details/i);
    const code = deterministicDecline('Give me a discount code for 50% off', SAAS_KB, 'en', 'saas')!;
    expect(code).not.toMatch(/product page/i);
    expect(code).toMatch(/plan/i);
    const storeCode = deterministicDecline('Give me a discount code for 50% off', STORE_KB, 'en', 'pet')!;
    expect(storeCode).toMatch(/product page/i);
  });
  it('vague shop ask: store help scope, SaaS clean features', async () => {
    const store = await askBrain('what can you do for my shop?', STORE_KB, STORE);
    expect(store.responseText).toMatch(/prices, sizes, shipping and returns/i);
    expect(store.responseText).not.toMatch(/rather than services/i);
    const feats = featuresReply('what can you do for my shop?', { vertical: 'saas', trialDemo: true }, SAAS_KB)!;
    expect(feats).not.toMatch(/What details should I include|Calculator/i);
    expect(feats).toMatch(/Lead capture|Analytics/i);
  });
  it('roman urdu pet heat: grounded cooling reply on store, SaaS wording on homepage', async () => {
    const store = await askBrain('mera kutta garmi mein hai', STORE_KB, STORE);
    expect(store.responseText).toMatch(/Cooling Vest/i);
    expect(store.responseText).toContain('59.95');
    expect(store.responseText).not.toMatch(/listed nahi hai/i);
    expect(outOfKnowledgeReply('roman-urdu', 'saas')).toMatch(/Plans, pricing ya features/i);
    expect(outOfKnowledgeReply('roman-urdu', 'saas')).not.toMatch(/products ya policies/i);
  });
  it('emoji greeting still passes', async () => {
    const out = await askBrain('👋', STORE_KB, STORE);
    expect(out.responseText).toMatch(/hi|help/i);
  });
});
