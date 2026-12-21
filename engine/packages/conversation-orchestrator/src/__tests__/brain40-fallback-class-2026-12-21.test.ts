import { describe, expect, it } from 'vitest';
import { processConversationBrain, arithmeticReply } from '../conversation-brain';

/**
 * Brain40 — fallback class (Burhan live 2026-12-21 11:32 PKT):
 * typed "2+2" and "Right" showed the unavailable bubble; random
 * typed probes must get a helpful answer or an honest decline with
 * a next step, never unavailable/canned. Generic core, both a SaaS
 * tenant and a store tenant, chip-style and typed free-text.
 */
const T: Record<string, any> = {
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas software' },
    kb: `[Plans] Product: Starter Plan\nPrice: USD 29\n[Plans] Product: Pro Plan\nPrice: USD 49\nBook a demo. Free trial available.` },
  store: { profile: { companyName: 'PetHub', businessType: 'ecommerce', domain: 'pethub.myshopify.com' },
    kb: `[Products] Product: Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. 30-day returns.` },
};
const UNAVAILABLE = /temporarily unavailable|could not get an answer/i;
async function ask(v: string, message: string, turns: any[] = []) {
  const t = T[v];
  const provider: any = { hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.kb, getBusinessKnowledge: () => t.kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '',
    legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider,
    businessProfile: t.profile } as any);
  return out.responseText as string;
}

describe('brain40 fallback class', () => {
  it('arithmetic answers deterministically on both tenants', async () => {
    for (const v of ['saas', 'store']) {
      expect(await ask(v, '2+2')).toMatch(/2 \+ 2 = 4/);
      expect(await ask(v, 'what is 15 x 3?')).toMatch(/= 45/);
      expect(await ask(v, '(10+5)/3')).toMatch(/= 5/);
      expect(await ask(v, '100-37')).toMatch(/= 63/);
      const div0 = await ask(v, '5/0');
      expect(div0).toMatch(/divide by zero/);
      expect(div0).not.toMatch(UNAVAILABLE);
    }
    expect(arithmeticReply('21-12-2026')).toBeNull(); // date, not maths
    expect(arithmeticReply('price kya hai')).toBeNull();
    expect(arithmeticReply('2 vest ka total')).toBeNull();
  });

  it('acknowledgement and greeting never unavailable, both tenants', async () => {
    for (const v of ['saas', 'store']) {
      const right = await ask(v, 'Right');
      expect(right).toMatch(/Got it/);
      expect(right).not.toMatch(UNAVAILABLE);
      expect(await ask(v, 'exactly')).toMatch(/Got it/);
      expect(await ask(v, 'hello')).toMatch(/Great to meet you|help you/);
      expect(await ask(v, 'thanks')).toMatch(/welcome/i);
      expect(await ask(v, 'shukriya')).toMatch(/khushi|Ji bilkul/);
    }
  });

  it('random/general probes get honest decline with next step, never unavailable', async () => {
    for (const v of ['saas', 'store']) {
      for (const q of ['what is the capital of France?', 'asdf qwerty', 'who won the match yesterday']) {
        const r = await ask(v, q);
        expect(r).not.toMatch(UNAVAILABLE);
        expect(r.length).toBeGreaterThan(20);
      }
    }
  });

  it('chip-style probes still answer from KB', async () => {
    expect(await ask('saas', 'What are your prices?')).toMatch(/29|49/);
    expect(await ask('store', 'What is the price of the cooling vest?')).toMatch(/59\.95/);
  });
});
