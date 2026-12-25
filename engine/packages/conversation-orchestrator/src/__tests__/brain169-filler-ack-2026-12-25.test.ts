import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain169 (hunt 05:53 PKT 2026-12-25, leftover from 04:53 hunt/probe)
 * — filler/acknowledgement turns ("okay then", "lol", "haha nice",
 * "theek hai", "acha", "shukriya") canned-decline or dump irrelevant
 * KB on both tenant shapes, first turn and after a pricing answer.
 * Pure filler must never reach retrieval and never be stored as a
 * booking/lead slot; filler+question compounds must answer the
 * question part. Core-generic, not WagBreeze-only.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
let retrievalCalls = 0;
function ask(message: string, kb = STORE_KB, profile: any = STORE, turns: any[] = []) {
  retrievalCalls = 0;
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => { retrievalCalls++; return kb; }, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here/i;
const ACK = /got it|what else|i'?m here|main yahan|help you|welcome|ji bilkul|glad|haha|aur kuch|janna hai/i;
const STORE_DUMP = /59\.95|64\.95|94\.95/;
const SAAS_DUMP = /\$49|\$29|\$99/;
const priceTurn = (q: string, a: string) => [{ message: q, response: a, polarity: 0, frustration: 0.1, urgency: 0.1, timestamp: Date.now() }];

describe('brain169 pure filler first turn (store)', () => {
  for (const msg of ['okay then', 'lol', 'haha nice', 'ok', 'yeah', 'well', 'theek hai', 'acha', 'shukriya', 'thanks', 'haha', 'lol nice', 'acha theek hai', 'okay then thanks']) {
    it(`store first: "${msg}" ack, no decline/dump`, async () => {
      const out = await ask(msg);
      console.log(`STORE-FIRST "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).not.toMatch(STORE_DUMP);
      expect(out.responseText).toMatch(ACK);
    });
  }
});

describe('brain169 pure filler first turn (SaaS)', () => {
  for (const msg of ['okay then', 'lol', 'haha nice', 'theek hai', 'acha', 'shukriya']) {
    it(`saas first: "${msg}" ack, no decline/dump`, async () => {
      const out = await ask(msg, HOME_KB, SAAS);
      console.log(`SAAS-FIRST "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).not.toMatch(SAAS_DUMP);
      expect(out.responseText).toMatch(ACK);
    });
  }
});

describe('brain169 filler after pricing answer continues thread', () => {
  const storeHist = priceTurn('how much is the cooling vest?', 'The Dog Cooling Vest Australia is A$59.95.');
  const saasHist = priceTurn('how much is the Pro plan?', 'The Pro plan is $49/month.');
  for (const msg of ['okay then', 'lol', 'haha nice', 'ok', 'theek hai', 'thanks']) {
    it(`store after price: "${msg}"`, async () => {
      const out = await ask(msg, STORE_KB, STORE, storeHist);
      console.log(`STORE-AFTER "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).not.toMatch(STORE_DUMP);
      expect(out.responseText).toMatch(ACK);
    });
  }
  for (const msg of ['okay then', 'lol', 'haha nice']) {
    it(`saas after price: "${msg}"`, async () => {
      const out = await ask(msg, HOME_KB, SAAS, saasHist);
      console.log(`SAAS-AFTER "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).not.toMatch(SAAS_DUMP);
      expect(out.responseText).toMatch(ACK);
    });
  }
});

describe('brain169 filler+question compound answers the question', () => {
  it('lol nice, and the mat price? (store)', async () => {
    const out = await ask('lol nice, and the mat price?');
    console.log('COMPOUND-MAT =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('haha, what does the Pro plan cost? (SaaS)', async () => {
    const out = await ask('haha, what does the Pro plan cost?', HOME_KB, SAAS);
    console.log('COMPOUND-PRO =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('okay then, is shipping free? (store)', async () => {
    const out = await ask('okay then, is shipping free?');
    console.log('COMPOUND-SHIP =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('acha, vest ki price kya hai? (store RU)', async () => {
    const out = await ask('acha, vest ki price kya hai?');
    console.log('COMPOUND-RU =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
});

describe('brain169 filler never retrieval / lead slot', () => {
  for (const msg of ['okay then', 'lol', 'ok']) {
    it(`no retrieval + no lead slot: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`NORETR "${msg}" calls=${retrievalCalls} lead=`, JSON.stringify(out.extractedLead || {}));
      expect(retrievalCalls).toBe(0);
      const lead = out.extractedLead || {};
      expect(Object.values(lead).filter((v: any) => v != null && v !== '')).toEqual([]);
    });
  }
});

describe('brain169 guards (real asks unchanged)', () => {
  it('guard: vest price plain', async () => {
    const out = await ask('how much is the cooling vest?');
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard: nice vest, what is the price?', async () => {
    const out = await ask('nice vest, what is the price?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: Pro plan price plain', async () => {
    const out = await ask('how much is the Pro plan?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
  });
  it('guard: shukriya lekin vest ki price kya hai? answers price', async () => {
    const out = await ask('shukriya, lekin vest ki price kya hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
});
