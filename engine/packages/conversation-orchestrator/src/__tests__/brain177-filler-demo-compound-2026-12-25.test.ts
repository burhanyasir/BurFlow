import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain177 (live retest 11:38 PKT 2026-12-25) — "haha nice, demo
 * for my bakery?" got only the laughter ack, no demo capture,
 * even though Brain170 added demo-capability capture and its
 * first-turn compound case passes. Filler/laughter + demo intent
 * in one turn must capture-not-confirm (name + phone/email, team
 * confirms, never a confirmed-demo claim), in the visitor's
 * language, core-generic: a store honestly takes no demo
 * bookings. Pure laughter stays an ack (no capture), laughter +
 * closing stays a closing ack, and a negated demo keeps the
 * pricing path.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet store, pet summer essentials. Shop now, add to cart. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = HOME_KB, profile: any = SAAS, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here|don't have demo listed|tafseel mere paas|listed nahi hai, is liye/i;
const CAPTURE_EN = /note your demo request|start your demo request|book a demo|demo request/i;
const CAPTURE_RU = /demo (ki )?request|demo book/i;
const ASK_CONTACT = /name|naam/i;
const ASK_PHONE_EMAIL = /phone|email/i;
const priceTurn = (q: string, a: string) => [{ message: q, response: a, polarity: 0, frustration: 0.1, urgency: 0.1, timestamp: Date.now() }];

describe('brain177 filler+demo compound captures (SaaS)', () => {
  for (const msg of [
    'haha nice, demo for my bakery?',
    'lol can I see a demo',
    'nice one, book a demo',
  ]) {
    it(`saas EN: "${msg}" capture-not-confirm`, async () => {
      const out = await ask(msg);
      console.log(`EN "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(CAPTURE_EN);
      expect(out.responseText).toMatch(ASK_CONTACT);
      expect(out.responseText).toMatch(ASK_PHONE_EMAIL);
      expect(out.responseText).toMatch(/not confirmed|team will confirm|confirm/i);
      expect(out.responseText).not.toMatch(/demo (is|has been) confirmed|confirmed your demo/i);
      expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
    });
  }
  it('saas RU: "acha demo mil sakta hai" capture-not-confirm in RU', async () => {
    const out = await ask('acha demo mil sakta hai');
    console.log('RU =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(CAPTURE_RU);
    expect(out.responseText).toMatch(ASK_CONTACT);
    expect(out.responseText).toMatch(ASK_PHONE_EMAIL);
    expect(out.responseText).toMatch(/confirm/i);
    expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
  });
  it('saas after pricing answer: "haha nice, demo for my bakery?" still captures', async () => {
    const out = await ask('haha nice, demo for my bakery?', HOME_KB, SAAS,
      priceTurn('how much is the Pro plan?', 'The Pro plan is $49/month.'));
    console.log('AFTER-PRICE =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(CAPTURE_EN);
    expect(out.responseText).toMatch(ASK_CONTACT);
    expect(out.responseText).toMatch(ASK_PHONE_EMAIL);
  });
});

describe('brain177 pure filler / closing stay acks, no capture', () => {
  it('saas pure: "haha nice" ack only', async () => {
    const out = await ask('haha nice');
    console.log('PURE =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/haha|glad|what else|help/i);
    expect(out.responseText).not.toMatch(CAPTURE_EN);
    expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
  });
  it('saas closing: "haha thanks thats all" closing ack only', async () => {
    const out = await ask('haha thanks thats all');
    console.log('CLOSING-SAAS =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/welcome|glad|take care|anytime|help/i);
    expect(out.responseText).not.toMatch(CAPTURE_EN);
    expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
  });
  it('store closing: "haha thanks thats all" closing ack only', async () => {
    const out = await ask('haha thanks thats all', STORE_KB, STORE);
    console.log('CLOSING-STORE =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/welcome|glad|take care|anytime|help/i);
    expect(out.responseText).not.toMatch(/59\.95|64\.95/);
  });
});

describe('brain177 store tenant honest no-demo', () => {
  for (const msg of ['haha nice, demo for my bakery?', 'lol can I see a demo', 'nice one, book a demo']) {
    it(`store EN: "${msg}"`, async () => {
      const out = await ask(msg, STORE_KB, STORE);
      console.log(`STORE-EN "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(/store/i);
      expect(out.responseText).not.toMatch(/\$49|BurFlow/);
      expect(out.responseText).not.toMatch(/note your demo request|start your demo request/i);
    });
  }
  it('store RU: "acha demo mil sakta hai"', async () => {
    const out = await ask('acha demo mil sakta hai', STORE_KB, STORE);
    console.log('STORE-RU =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/store/i);
    expect(out.responseText).not.toMatch(/\$49|BurFlow/);
  });
});

describe('brain177 guards (existing paths unchanged)', () => {
  it('guard: negated demo + pricing answers pricing, no capture', async () => {
    const out = await ask('haha no demo please, how much is the Pro plan?');
    console.log('G-NEG =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/note your demo request/i);
  });
  it('guard: book a demo plain still captures', async () => {
    const out = await ask('book a demo');
    expect(out.responseText).toMatch(/demo request/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: demo tomorrow at 10am keeps stated time', async () => {
    const out = await ask('haha nice, demo tomorrow at 10am?');
    console.log('G-TIME =>', out.responseText);
    expect(out.responseText).toMatch(/tomorrow at 10am/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
});
