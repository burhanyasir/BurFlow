import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * 01:53 PKT 2026-12-26 live probe (PR #230 709ea4c) FAIL classes:
 *  1. HOME multi-turn closing "acha theek hai shukriya, bas yehi
 *     poochna tha" -> canned unknown-detail decline, no ack.
 *  2. ELEC "What is the capital of Japan?" -> answered Tokyo.
 *     CORRECTION (same day): that is Burhan's standing rule
 *     (brain62: random general questions get a proper general
 *     answer, core-wide) — the probe calling it a FAIL was wrong.
 *     General cases below assert the proper-answer behaviour.
 *  3. WAG "kulng vest kee qeemat kitny hai aur delivry muft hai
 *     kya?" -> shipping free correct, vest A$59.95 not bound
 *     under phonetic misspelling (kulng ~ cooling).
 * Class fixes, core-generic every tenant/vertical. Guards:
 * thanks+real facet still answers the facet; in-scope asks and
 * everyday small talk (greeting/maths) still work; fuzzy binding
 * never binds the wrong sibling (harness A$79.95) or invents.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Harness] Product: Dog Harness\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');
const ELEC_KB = [
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 129.00\nVariant: Default | Price: USD 129.00',
  '[Laptop Pro 14] Product: Laptop Pro 14\nPrice: USD 999.00\nVariant: Default | Price: USD 999.00',
  '[Warranty] Every product includes a 2-year warranty.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const ELEC: any = { companyName: 'ElectroDemo', business_type: 'electronics', businessType: 'electronics', industry: 'E-commerce' };
function ask(message: string, kb = STORE_KB, profile: any = STORE, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|don't have that in the details|temporarily unavailable/i;
const ACK = /welcome|glad|khushi|shukriya|anytime|take care|merci|gracias|danke|grazie|obrigad|bedankt|khayal/i;

describe('0153-1 pure acknowledgement/closing, no canned decline', () => {
  it('exact HOME multi-turn closing after pricing (Roman Urdu)', async () => {
    const turns = [{ message: 'Pro plan ki price kya hai?', response: 'Pro $49/month hai.', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }];
    const out = await ask('acha theek hai shukriya, bas yehi poochna tha', HOME_KB, SAAS, turns);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(ACK);
    expect(out.responseText).not.toMatch(/\$49|\$29/);
  });
  const closings: Array<[string, string, any]> = [
    ['okay thanks, that is all I wanted to ask', HOME_KB, SAAS],
    ['great, thanks so much, nothing else', STORE_KB, STORE],
    ['theek hai bhai shukriya bas yehi janna tha', STORE_KB, STORE],
    ['acha ji bohat shukriya, aur kuch nahi chahiye', HOME_KB, SAAS],
    ['all sorted, cheers', STORE_KB, STORE],
    ['merci beaucoup, c est tout', STORE_KB, STORE],
    ['vielen dank, das ist alles', HOME_KB, SAAS],
    ['muchas gracias, eso es todo', STORE_KB, STORE],
  ];
  for (const [msg, kb, profile] of closings) {
    it(`closing variant: "${msg}"`, async () => {
      const out = await ask(msg, kb, profile);
      console.log(`CLOSE "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(CANNED);
      expect(out.responseText).toMatch(ACK);
    });
  }
  it('guard thanks + real facet still answers facet (SaaS price)', async () => {
    const out = await ask('shukriya, Pro plan ki price kya hai?', HOME_KB, SAAS);
    console.log('C-G1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
  });
  it('guard thanks + real facet still answers facet (store shipping)', async () => {
    const out = await ask('thanks, and is shipping free?');
    console.log('C-G2 =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
  });
  it('guard thanks + product price still binds', async () => {
    const out = await ask('thanks, what is the cooling vest price?');
    console.log('C-G3 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('0153-2 general knowledge gets a proper answer (Burhan rule, brain62)', () => {
  it('exact ELEC capital of Japan: Tokyo, no canned decline', async () => {
    const out = await ask('What is the capital of Japan?', ELEC_KB, ELEC);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/Tokyo/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('HOME capital of France: Paris', async () => {
    const out = await ask('what is the capital of France?', HOME_KB, SAAS);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('store who wrote Hamlet: Shakespeare', async () => {
    const out = await ask('who wrote Hamlet?');
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/Shakespeare/);
  });
  it('Roman Urdu capital: Islamabad', async () => {
    const out = await ask('Pakistan ka capital konsa hai?', HOME_KB, SAAS);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/Islamabad/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('water formula: H2O', async () => {
    const out = await ask('what is the chemical formula for water?', ELEC_KB, ELEC);
    console.log('G5 =>', out.responseText);
    expect(out.responseText).toMatch(/H2O/);
  });
  it('compound general + maths: Paris and 540', async () => {
    const out = await ask('what is the capital of France and what is 45 times 12?', HOME_KB, SAAS);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toMatch(/Paris/);
    expect(out.responseText).toMatch(/\b540\b/);
  });
  it('guard in-scope product price still answered (ELEC)', async () => {
    const out = await ask('what is the price of the wireless headphones?', ELEC_KB, ELEC);
    console.log('G-G1 =>', out.responseText);
    expect(out.responseText).toMatch(/129/);
  });
  it('guard small talk greeting still acked', async () => {
    const out = await ask('hi, how are you?', HOME_KB, SAAS);
    console.log('G-G2 =>', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/thank|hope|good|hi|hello|theek/i);
  });
  it('guard maths small talk still answered', async () => {
    const out = await ask('what is 7 times 8?', HOME_KB, SAAS);
    console.log('G-G3 =>', out.responseText);
    expect(out.responseText).toMatch(/\b56\b/);
  });
});

describe('0153-3 phonetic/misspelled product binding', () => {
  it('exact WAG probe: vest 59.95 + free delivery, never harness 79.95', async () => {
    const out = await ask('kulng vest kee qeemat kitny hai aur delivry muft hai kya?');
    console.log('F1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free|muft/i);
    expect(out.responseText).not.toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/listed nahi hai|not listed/i);
  });
  it('variant kulng matt binds mat 64.95, not vest', async () => {
    const out = await ask('kulng matt kee qeemat kitny hai?');
    console.log('F2 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('variant harnes binds harness 79.95', async () => {
    const out = await ask('dog harnes kee qeemat kitny hai?');
    console.log('F3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('variant hedphones binds headphones (ELEC vertical)', async () => {
    const out = await ask('hedphones kee qeemat kitny hai?', ELEC_KB, ELEC);
    console.log('F4 =>', out.responseText);
    expect(out.responseText).toMatch(/129/);
  });
  it('compound vestt price + delivry muft: both facets', async () => {
    const out = await ask('vestt ki prcie kya hai aur delivry muft hai kya?');
    console.log('F5 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free|muft/i);
  });
  it('guard unknown phonetic product binds nothing', async () => {
    const out = await ask('kulng bicycle kee qeemat kitny hai?');
    console.log('F-G1 =>', out.responseText);
    expect(out.responseText).not.toMatch(/59\.95|64\.95|79\.95/);
  });
  it('guard post-negation: kulng vest nahi, kulng mat', async () => {
    const out = await ask('kulng vest nahi, kulng matt kee qeemat kitny hai?');
    console.log('F-G2 =>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard exact ask unchanged', async () => {
    const out = await ask('how much is the cooling vest?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
});
