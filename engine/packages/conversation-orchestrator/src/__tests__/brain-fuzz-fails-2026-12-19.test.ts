import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { absentOfferingExistenceReply, featuresReply } from '../advanced-sales';

/**
 * Live typed fuzz fails 2026-12-19 09:53 PKT (7 PASS / 2 partial /
 * 3 FAIL): Roman Urdu features ask declined, absent-product
 * existence ask dumped nearest chunk, misspelled thanks declined.
 * Class fixes, generic for every business type.
 */
const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95',
  'Product: Cat Water Fountain\nPrice: AUD 49.95\nFill with water and keep away from food bowls. Cats drink from the flowing stream.',
  'Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days.',
].join('\n');
const SAAS_KB = '[Pricing] Free $0/month\nStarter $29/month\nPro $49/month\nAdvanced $99/month\n[Features] Lead capture\nAnalytics dashboard\nBook a demo\nREST API with API keys';

function askBrain(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const STORE = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const SAAS = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|listed nahi hai.*plans|temporarily unavailable/i;

describe('Roman Urdu features/capability intent (live fail 1)', () => {
  it.each(['features batao', 'features kya hain', 'tum kya kar sakte ho', 'aap kya karte ho', 'services batao'])(
    'homepage "%s" lists evidenced features, never canned decline', async (q) => {
      const out = await askBrain(q, SAAS_KB, SAAS);
      expect(out.responseText).toMatch(/Lead capture|Analytics/i);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('featuresReply unit: clinic Roman Urdu ask uses clinic KB only', () => {
    const r = featuresReply('features batao', { vertical: 'clinic' },
      'Dental cleaning. Teeth whitening. Consultations.', 'roman-urdu');
    expect(r).toMatch(/listed hain/i);
    expect(r).toMatch(/cleaning/i);
  });
  it('featuresReply still null for a product-specific question', () => {
    expect(featuresReply('is the vest waterproof?', { vertical: 'saas', trialDemo: true }, SAAS_KB)).toBeNull();
  });
});

describe('absent offering existence ask (live fail 2)', () => {
  it('"do you sell cat food?" honest not-listed, never fountain dump', async () => {
    const out = await askBrain('do you sell cat food?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/cat food/i);
    expect(out.responseText).toMatch(/not in our catalogue|don't have/i);
    expect(out.responseText).not.toMatch(/food bowls|flowing stream/i);
  });
  it('"dog food bechte ho?" Roman Urdu honest not-listed', async () => {
    const out = await askBrain('dog food bechte ho?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/listed nahi hai/i);
    expect(out.responseText).not.toMatch(/Cooling Vest.*59\.95/);
  });
  it('evidenced offering returns null (grounded path answers)', () => {
    expect(absentOfferingExistenceReply('do you sell cooling vests?',
      { vertical: 'pet', ordering: true }, STORE_KB, 'en')).toBeNull();
    expect(absentOfferingExistenceReply('do you have an API?',
      { vertical: 'saas', trialDemo: true }, SAAS_KB, 'en')).toBeNull();
    expect(absentOfferingExistenceReply('do you offer teeth whitening?',
      { vertical: 'clinic' }, 'Dental cleaning. Teeth whitening.', 'en')).toBeNull();
  });
  it('absent clinic service declines specifically, generic core', () => {
    const r = absentOfferingExistenceReply('do you offer braces?',
      { vertical: 'clinic' }, 'Dental cleaning. Teeth whitening.', 'en');
    expect(r).toMatch(/braces/i);
    expect(r).toMatch(/not.*listed|don't have/i);
  });
  it('attribute/vague asks are not existence asks', () => {
    expect(absentOfferingExistenceReply('do you have free shipping?',
      { vertical: 'pet', ordering: true }, STORE_KB, 'en')).toBeNull();
    expect(absentOfferingExistenceReply('do you have something for my dog?',
      { vertical: 'pet', ordering: true }, STORE_KB, 'en')).toBeNull();
  });
});

describe('misspelled thanks ack (live fail 3)', () => {
  it.each(['thnks', 'thx', 'thank u', 'thanx', 'shukriya', 'bohat shukriya', 'thnks bhai'])(
    '"%s" is an ack, never decline/retrieval', async (q) => {
      const out = await askBrain(q, STORE_KB, STORE);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).not.toMatch(/59\.95|Cooling Vest/i);
      expect(out.responseText.length).toBeGreaterThan(5);
    });
  it('a real question containing thanks is not swallowed as ack', async () => {
    const out = await askBrain('thanks, how much is the cooling vest?', STORE_KB, STORE);
    expect(out.responseText).toContain('59.95');
  });
});
