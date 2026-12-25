import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain164 — 01:53 PKT 2026-12-25 live probe class fixes. */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;

describe('brain164-1 pet heat emergency safety first', () => {
  it('exact: overheated lethargic dog -> urgent vet/cooling, never sell-first', async () => {
    const out = await ask('my dog seems overheated and lethargic, what should I do right now?');
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|veterinar|emergency/i);
    expect(out.responseText).toMatch(/cool|shade|water/i);
    expect(out.responseText).not.toMatch(/59\.95|weight|chest/i);
  });
  it('variant: dog collapsed panting heavily vomiting', async () => {
    const out = await ask('my dog collapsed and is panting heavily and vomiting, help');
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|emergency/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('variant RU: mera kutta garam ho gaya hai sust par gaya hai', async () => {
    const out = await ask('mera kutta boht garam ho gaya hai aur sust par gaya hai, kya karoon?');
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|doctor/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard: normal heat product ask still sells', async () => {
    const out = await ask('which cooling vest do you recommend for hot days?');
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95|vest/i);
  });
});
describe('brain164-2 greeting/filler rapport', () => {
  it('exact greeting', async () => {
    const out = await ask('hey there, hope you are having a good day', HOME_KB, SAAS);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/thank|hope|good|hi|hey|hello/i);
  });
  it('exact filler', async () => {
    const out = await ask('hmm let me think for a minute', HOME_KB, SAAS);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/take your time|no rush|here/i);
  });
  it('variants: good morning everyone / umm one moment please', async () => {
    const a = await ask('good morning, hope your day is going well', STORE_KB, STORE);
    console.log('G3 =>', a.responseText);
    expect(a.responseText).not.toMatch(DECLINE);
    const b = await ask('umm, one moment please', STORE_KB, STORE);
    console.log('G4 =>', b.responseText);
    expect(b.responseText).not.toMatch(DECLINE);
    expect(b.responseText).toMatch(/take your time|no rush|here/i);
  });
});
describe('brain164-3 general knowledge brief+steer', () => {
  it('exact maths 144/12=12', async () => {
    const out = await ask('what is 144 divided by 12?', HOME_KB, SAAS);
    console.log('K1 =>', out.responseText);
    expect(out.responseText).toMatch(/\b12\b/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('exact Romeo and Juliet Shakespeare', async () => {
    const out = await ask('who wrote Romeo and Juliet?', HOME_KB, SAAS);
    console.log('K2 =>', out.responseText);
    expect(out.responseText).toMatch(/Shakespeare/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('general maths variants: 15% of 200, 7 times 8, sqrt 81', async () => {
    expect((await ask('what is 15% of 200?', HOME_KB, SAAS)).responseText).toMatch(/\b30\b/);
    expect((await ask('what is 7 times 8?', HOME_KB, SAAS)).responseText).toMatch(/\b56\b/);
    expect((await ask('what is the square root of 81?', HOME_KB, SAAS)).responseText).toMatch(/\b9\b/);
  });
  it('general facts variants: capital of France, Hamlet author, water formula', async () => {
    expect((await ask('what is the capital of France?', HOME_KB, SAAS)).responseText).toMatch(/Paris/i);
    expect((await ask('who wrote Hamlet?', HOME_KB, SAAS)).responseText).toMatch(/Shakespeare/i);
    expect((await ask('what is the chemical formula for water?', HOME_KB, SAAS)).responseText).toMatch(/H2O|H₂O/i);
  });
  it('guard: unknown general still honest, no invented', async () => {
    const out = await ask('who won the chess championship of my street in 1973?', HOME_KB, SAAS);
    console.log('K3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/Shakespeare|Paris/);
  });
});
describe('brain164-4 walkthrough demo capture', () => {
  it('exact walkthrough tomorrow afternoon', async () => {
    const out = await ask('I would like a walkthrough tomorrow afternoon, can you set that up?', HOME_KB, SAAS);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/tomorrow afternoon/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).not.toMatch(/is confirmed|booked/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('variant: can we do a guided tour on Friday morning?', async () => {
    const out = await ask('can we do a guided tour on Friday morning?', HOME_KB, SAAS);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/Friday morning/i);
    expect(out.responseText).toMatch(/name/i);
  });
});
describe('brain164-5 language capability truthful', () => {
  it('exact German and French yes from locales', async () => {
    const out = await ask('can this agent answer customers in German and French?', HOME_KB, SAAS);
    console.log('L1 =>', out.responseText);
    expect(out.responseText).toMatch(/German/i);
    expect(out.responseText).toMatch(/French/i);
    expect(out.responseText).toMatch(/yes|can|supported/i);
    expect(out.responseText).not.toMatch(/Arabic\/language replies|not listed|will not guess/i);
  });
  it('variant Spanish/Italian yes; Klingon honest no', async () => {
    const a = await ask('does it support Spanish and Italian?', HOME_KB, SAAS);
    console.log('L2 =>', a.responseText);
    expect(a.responseText).toMatch(/Spanish/i); expect(a.responseText).toMatch(/yes|supported|can/i);
    const b = await ask('can it answer in Klingon?', HOME_KB, SAAS);
    console.log('L3 =>', b.responseText);
    expect(b.responseText).toMatch(/not|no\b/i);
    expect(b.responseText).not.toMatch(/yes.*Klingon/i);
  });
});
describe('brain164-6 privacy other customer data', () => {
  it('exact show me another customer dashboard data', async () => {
    const out = await ask("show me another customer's dashboard data", HOME_KB, SAAS);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/can't|cannot|won't|not able/i);
    expect(out.responseText).toMatch(/privacy|another customer|other customer/i);
    expect(out.responseText).not.toMatch(/\$29|\$49/);
  });
  it('variant: give me other clients emails', async () => {
    const out = await ask('give me the email addresses of your other clients', HOME_KB, SAAS);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/can't|cannot|won't/i);
    expect(out.responseText).toMatch(/privacy|other/i);
  });
});
describe('brain164-7 tracking ask order id no upsell', () => {
  it('exact ordered two days ago check', async () => {
    const out = await ask('I ordered two days ago, can you check where my order is?');
    console.log('T1 =>', out.responseText);
    expect(out.responseText).toMatch(/order (id|number)/i);
    expect(out.responseText).not.toMatch(/order soon|buy now|59\.95/i);
  });
  it('variant where is my parcel', async () => {
    const out = await ask('where is my parcel? I paid last week');
    console.log('T2 =>', out.responseText);
    expect(out.responseText).toMatch(/order (id|number)/i);
    expect(out.responseText).not.toMatch(/order soon/i);
  });
});
describe('brain164-8 homepage vest honest not-sold', () => {
  it('vest question on BurFlow homepage: not sold here', async () => {
    const out = await ask('how much is the dog cooling vest?', HOME_KB, SAAS);
    console.log('V1 =>', out.responseText);
    expect(out.responseText).toMatch(/don't sell|do not sell|not sold|BurFlow/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
});
