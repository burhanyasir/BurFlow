import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Sup 0632 Team1 brain (2026-12-28), integrate-0553 next
 * candidate: compound "PayPal + tax filing" dropped the tax
 * half. "Do you accept PayPal and do you do tax filing?"
 * (EN, two-question form, Roman Urdu; pet + consultant +
 * Bitcoin shapes too) answered only the payment half; the
 * reversed order answered both. Root: compoundTwoQuestion-
 * Completion's service-scope clause picker took the FIRST
 * scope-shaped clause — the payment clause ("do you accept
 * PayPal") — whose words are all payment-facet, so the
 * all-payment covered guard closed the scope facet and the
 * real service clause was never examined. Fix is class-level:
 * prefer a scope clause carrying a real (non-payment-facet)
 * service word; all-payment compounds keep the old path.
 */
const T: any = {
  saas: { profile: { companyName: 'BurFlow', businessType: 'saas', domain: 'bur-flow.vercel.app' },
    kb: '[Pricing] BurFlow pricing: Free $0/month, Starter $29/month, Pro $49/month, and Advanced $99/month. All plans are billed monthly, no setup fee, cancel anytime. [Features] AI sales agent for websites, lead capture, analytics dashboard. [Payments] We accept Visa, Mastercard and PayPal. Book a demo.' },
  consultant: { profile: { companyName: 'Apex Advisory', businessType: 'consultant' },
    kb: '[Services] Tax filing and bookkeeping for small businesses. Consultation AUD 150. We accept Visa, Mastercard and PayPal.' },
  pet: { profile: { companyName: 'WagBreeze', businessType: 'pet store', domain: 'wagbreeze.store' },
    kb: '[Products] Product: Dog Cooling Vest\nPrice: AUD 59.95\nFree shipping Australia-wide. Dispatch 1-3 business days. Wrong-size exchange within 30 days.' },
};

async function ask(t: any, message: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => t.kb,
    getBusinessKnowledge: () => t.kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false,
    objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory,
    tenantId: 'sup0632', knowledgeBaseProvider: provider, businessProfile: t.profile } as any);
  return out.responseText as string;
}

describe('sup0632 payment-first compound keeps the service-scope half', () => {
  it('SaaS EN + two-question + RU: PayPal listed AND tax filing honest + steer, no dump', async () => {
    for (const q of ['Do you accept PayPal and do you do tax filing?',
      'Do you accept PayPal? Also, do you do tax filing?']) {
      const a = await ask(T.saas, q);
      expect(a).toContain('We accept Visa, Mastercard and PayPal');
      expect(a).toMatch(/tax filing is not in the listed details/i);
      expect(a).toMatch(/Listed features here are: AI sales agent/);
      expect(a).not.toContain('$29');
      expect(a).not.toMatch(/temporarily unavailable/i);
    }
    const ru = await ask(T.saas, 'PayPal accept karte hain aur tax filing bhi karte hain?');
    expect(ru).toContain('We accept Visa, Mastercard and PayPal');
    expect(ru).toMatch(/tax filing yahan listed nahi hai/i);
    expect(ru).not.toContain('$29');
  }, 90000);

  it('same class other shapes: pet unlisted both halves, consultant listed both, Bitcoin + tax', async () => {
    const pet = await ask(T.pet, 'Do you accept PayPal and do you do tax filing?');
    expect(pet).toMatch(/Paypal is not listed/i);
    expect(pet).toMatch(/tax filing is not in the listed details/i);
    expect(pet).toMatch(/team/i);
    const cons = await ask(T.consultant, 'Do you accept PayPal and do you do tax filing?');
    expect(cons).toContain('We accept Visa, Mastercard and PayPal');
    expect(cons).toMatch(/tax filing is listed here/i);
    const btc = await ask(T.saas, 'Do you accept Bitcoin and do you do tax filing?');
    expect(btc).toMatch(/crypto is not listed/i);
    expect(btc).toMatch(/tax filing is not in the listed details/i);
  }, 90000);
});

describe('sup0632 guards: reversed, singles, chip, bookkeeping compound unchanged', () => {
  it('reversed order still answers both halves once', async () => {
    const a = await ask(T.saas, 'Do you do tax filing and do you accept PayPal?');
    expect(a).toContain('We accept Visa, Mastercard and PayPal');
    expect(a.match(/tax filing is not in the listed details/gi)).toHaveLength(1);
  }, 90000);

  it('single payment / single scope / chip stay single-answer', async () => {
    const pay = await ask(T.saas, 'Do you accept PayPal?');
    expect(pay).toContain('We accept Visa, Mastercard and PayPal');
    expect(pay).not.toMatch(/tax filing/i);
    expect(pay).not.toContain('$29');
    const tax = await ask(T.saas, 'Do you do tax filing?');
    expect(tax).toMatch(/tax filing is not in the listed details/i);
    expect(tax).toMatch(/Listed features here are: AI sales agent/);
    const chip = await ask(T.saas, 'Payment methods');
    expect(chip).toContain('Visa, Mastercard and PayPal');
    expect(chip).not.toMatch(/tax filing|Listed features/i);
  }, 90000);

  it('bookkeeping compound keeps both halves, honest once', async () => {
    const a = await ask(T.saas, 'Do you accept PayPal, and do you offer bookkeeping?');
    expect(a.match(/We accept Visa, Mastercard and PayPal/g)).toHaveLength(1);
    expect(a.match(/bookkeeping[^.]*(not listed|not in the listed)/gi)).toHaveLength(1);
  }, 90000);
});
