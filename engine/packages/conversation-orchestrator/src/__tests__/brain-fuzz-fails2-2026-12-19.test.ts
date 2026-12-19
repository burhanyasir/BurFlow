import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { absentOfferingExistenceReply, featuresReply } from '../advanced-sales';

/**
 * Live typed probe 2026-12-19 13:53 PKT, second fuzz batch:
 * "thanks a lot" canned decline, "features kya kya hain?" canned
 * decline, "cat food milta hai?" generic decline. Checked against
 * local commit 4489a68 (first fuzz batch, not yet shipped) before
 * fixing — see report for which already passed there. Class fixes,
 * generic for every business type.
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
const CANNED = /don't have that in the details|temporarily unavailable/i;

describe('thanks ack variants (live fail 3)', () => {
  it.each(['thanks a lot', 'thank you so much', 'bohat shukriya', 'thanks a lot bhai', 'thank you very much'])(
    '"%s" is an ack, never decline/retrieval', async (q) => {
      const out = await askBrain(q, STORE_KB, STORE);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).not.toMatch(/59\.95|Cooling Vest/i);
      expect(out.responseText).toMatch(/welcome|of course|ji bilkul/i);
    });
  it('a real question containing thanks is not swallowed as ack', async () => {
    const out = await askBrain('thank you so much, how much is the cooling vest?', STORE_KB, STORE);
    expect(out.responseText).toContain('59.95');
  });
});

describe('features repeated-kya Roman Urdu (live fail 4)', () => {
  it.each(['features kya kya hain?', 'kya kya features hain?', 'services kya kya hain?', 'features kya kya hain batao'])(
    'homepage "%s" lists evidenced features, never canned decline', async (q) => {
      const out = await askBrain(q, SAAS_KB, SAAS);
      expect(out.responseText).toMatch(/Lead capture|Analytics/i);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('featuresReply unit: repeated kya, clinic KB only', () => {
    const r = featuresReply('features kya kya hain?', { vertical: 'clinic' },
      'Dental cleaning. Teeth whitening. Consultations.', 'roman-urdu');
    expect(r).toMatch(/listed hain/i);
    expect(r).toMatch(/cleaning/i);
  });
});

describe('absent offering Roman Urdu milta hai (live fail 5)', () => {
  it.each(['cat food milta hai?', 'cat food milti hai?', 'kya cat food milta hai?', 'cat food milta hai kya?', 'dog food milta hai?'])(
    '"%s" specific Roman Urdu not-listed, never fountain dump', async (q) => {
      const out = await askBrain(q, STORE_KB, STORE);
      expect(out.responseText).toMatch(/^(cat|dog) food yahan listed nahi hai/i);
      expect(out.responseText).not.toMatch(/fountain|food bowls|flowing stream/i);
      expect(out.responseText).not.toMatch(CANNED);
    });
  it('evidenced offering in Roman Urdu is not declined as absent', () => {
    expect(absentOfferingExistenceReply('cooling vest milta hai?',
      { vertical: 'pet', ordering: true }, STORE_KB, 'roman-urdu')).toBeNull();
  });
  it('absent clinic service, Roman Urdu, generic core', () => {
    const r = absentOfferingExistenceReply('braces milte hain?',
      { vertical: 'clinic' }, 'Dental cleaning. Teeth whitening.', 'roman-urdu');
    // "milte hain" is a paraphrase of the milta-hai existence ask.
    expect(r).toMatch(/braces/i);
    expect(r).toMatch(/listed nahi hai/i);
  });
});
