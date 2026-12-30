import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { efficacyAskOf } from '../advanced-sales';

/** Brain2153 — "does it work in Dutch and Polish?" (brain165,
 * verified pre-existing fail on 2051d9e5 / 40a2630e) prepended an
 * efficacy-proof decline ("Proof or a percentage for how
 * effective it is is not listed here, so I will not guess")
 * before the correct language answer. "Work in <language>" is a
 * language-compatibility ask, never an efficacy/proof ask; the
 * shared typed facet efficacyAskOf must not claim it, in EN or
 * Roman Urdu shape, on any tenant. Genuine efficacy ("does it
 * actually work", "work in extreme heat", "garmi mein kaam
 * karega") keeps the proof facet. */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const PROOF_DECLINE = /proof or a percentage|how effective it is is not listed|efficacy/i;

describe('brain2153 work-in-language is not efficacy', () => {
  it('exact brain165: does it work in Dutch and Polish?', async () => {
    const out = await ask('does it work in Dutch and Polish?');
    console.log('L1 =>', out.responseText);
    expect(out.responseText).toMatch(/Dutch/i);
    expect(out.responseText).toMatch(/Polish/i);
    expect(out.responseText).toMatch(/yes|supported/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
    expect(out.responseText).not.toMatch(/not listed|will not guess/i);
  });
  it('will it work in German?', async () => {
    const out = await ask('will it work in German?');
    console.log('L2 =>', out.responseText);
    expect(out.responseText).toMatch(/German/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
    expect(out.responseText).not.toMatch(/not listed|will not guess/i);
  });
  it('does this work in Arabic and Urdu?', async () => {
    const out = await ask('does this work in Arabic and Urdu?');
    console.log('L3 =>', out.responseText);
    expect(out.responseText).toMatch(/Arabic/i);
    expect(out.responseText).toMatch(/Urdu/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('unsupported language: does it work in Klingon?', async () => {
    const out = await ask('does it work in Klingon?');
    console.log('L4 =>', out.responseText);
    expect(out.responseText).toMatch(/Klingon/i);
    expect(out.responseText).toMatch(/can't promise|not among/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('compound language + price: both halves, no proof decline', async () => {
    const out = await ask('does it work in Dutch, and how much is the Pro plan?');
    console.log('L5 =>', out.responseText);
    expect(out.responseText).toMatch(/Dutch/i);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
  });
  it('RU: kya ye Dutch mein kaam karega?', async () => {
    const out = await ask('kya ye Dutch mein kaam karega?');
    console.log('L6 =>', out.responseText);
    expect(out.responseText).toMatch(/Dutch/i);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
    expect(out.responseText).not.toMatch(/proof|percentage/i);
  });
  it('store tenant: language ask gets no efficacy decline, no price leak', async () => {
    const out = await ask('does it work in Dutch and Polish?', STORE_KB, STORE);
    console.log('L7 =>', out.responseText);
    expect(out.responseText).not.toMatch(PROOF_DECLINE);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('typed facet: work-in-language shapes are not efficacy', () => {
    for (const q of [
      'does it work in Dutch and Polish?',
      'will it work in German?',
      'would this work in Spanish?',
      'does it work in Klingon?',
      'kya ye Dutch mein kaam karega?',
      'ye agent Arabic mein kaam karega kya?',
    ]) expect(efficacyAskOf(q), q).toBeNull();
  });
});

describe('brain2153 genuine efficacy guards keep proof facet', () => {
  it('typed facet: bare/actually/condition efficacy stays proof', () => {
    for (const q of [
      'does it work?',
      'does it actually work?',
      'will it work in extreme heat?',
      'does it work in summer?',
      'vest garmi mein kaam karega?',
      'how effective is it, any proof?',
    ]) expect(efficacyAskOf(q), q).toBe('proof');
  });
  it('store: does it actually work? keeps honest proof answer', async () => {
    const out = await ask('does it actually work?', STORE_KB, STORE);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/not listed|will not guess|helps/i);
  });
  it('store: will it work in extreme heat? keeps efficacy answer', async () => {
    const out = await ask('will it work in extreme heat?', STORE_KB, STORE);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/effective|efficacy|not listed|will not guess|helps/i);
    expect(out.responseText).not.toMatch(/26 languages/i);
  });
});
