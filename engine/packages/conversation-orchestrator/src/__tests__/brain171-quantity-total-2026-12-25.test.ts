import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain171 (06:53 PKT 2026-12-25, from 05:53 live probe):
 * "three hammocks at once, whats the total?" canned-declined on
 * live PR #220 (3 x A$79.95 = A$239.85 not given); earlier 2-vest
 * total also failed live. Brain163 fixed digit/RU-do vest+mat
 * totals locally. Probe the whole quantity-total class on base
 * 3340bb09 across store + SaaS + dental KB shapes: word/digit
 * quantities, "total for N", "buy N get total", RU teen, pack vs
 * quantity ambiguity, negation, plan quantity, quantity+shipping
 * compound. Own-KB only, nothing invented (seat pricing is not
 * listed, so no invented per-seat total).
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nEmbeddable chat widget\nVisitor behaviour tracking',
].join('\n\n');
const DENTAL_KB = [
  '[Bright Smile Dental] Bright Smile Dental — family dentistry. Book an appointment online.',
  '[Dental Cleaning] Product: Dental Cleaning\nPrice: $120',
  '[Dental Checkup] Product: Dental Checkup\nPrice: $80',
  '[Teeth Whitening] Product: Teeth Whitening\nPrice: $250',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const DENTAL: any = { companyName: 'Bright Smile Dental', businessType: 'dental', industry: 'Healthcare' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here|tafseel mere paas/i;

describe('brain171 store quantity totals', () => {
  const cases: Array<[string, RegExp]> = [
    ['three hammocks at once, whats the total?', /239\.85/],
    ['3 hammocks, whats the total?', /239\.85/],
    ['whats the total for 3 hammocks?', /239\.85/],
    ['if I buy 2 hammocks, whats the total?', /159\.90/],
    ['two vests, whats the total?', /99\.95/],
    ['4 cooling mats, total please?', /259\.80/],
    ['four fountains, whats the total?', /379\.80/],
    ['two fountains at once, total?', /189\.90/],
    ['teen vest ka total kitna?', /159\.90/],
    ['teen hammock ka total kitna hoga?', /239\.85/],
    ['not 2, just 3 mats — whats the total?', /194\.85/],
    ['3 hammocks plus shipping, whats the total?', /239\.85/],
    ['3 hammocks together, whats the total?', /239\.85/],
    ['whats the total if I buy three cooling mats, with shipping?', /194\.85/],
  ];
  for (const [msg, want] of cases) {
    it(`store: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`STORE "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
    });
  }
  it('store shipping compound mentions free shipping', async () => {
    const out = await ask('3 hammocks plus shipping, whats the total?');
    expect(out.responseText).toMatch(/free shipping|shipping.*free/i);
  });
  it('store pack ambiguity: "2-pack vest, whats the total?" = pack price once', async () => {
    const out = await ask('2-pack vest, whats the total?');
    console.log('PACK1 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/199\.90|119\.90/);
  });
  it('store pack quantity: "three 2-packs of the vest, total?" = 3 x 99.95', async () => {
    const out = await ask('three 2-packs of the vest, whats the total?');
    console.log('PACK2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/299\.85/);
  });
  it('store pack quantity: "3 x 2-pack vest, total?" = 3 x 99.95', async () => {
    const out = await ask('3 x 2-pack vest, whats the total?');
    console.log('PACK3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/299\.85/);
  });
});

describe('brain171 SaaS plan quantity', () => {
  it('saas: "total for 2 Pro plans?" = 98, no decline', async () => {
    const out = await ask('whats the total for 2 Pro plans?', HOME_KB, SAAS);
    console.log('SAAS1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$?98/);
  });
  it('saas: "three Starter plans, whats the total?" = 87', async () => {
    const out = await ask('three Starter plans, whats the total?', HOME_KB, SAAS);
    console.log('SAAS2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$?87/);
  });
  it('saas: "3 Pro seats, whats the total?" never invents seat pricing', async () => {
    const out = await ask('3 Pro seats, whats the total?', HOME_KB, SAAS);
    console.log('SAAS3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/\$147|A\$0/);
    expect(out.responseText).toMatch(/seat/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
  });
});

describe('brain171 dental quantity totals', () => {
  const cases: Array<[string, RegExp]> = [
    ['three cleanings, whats the total?', /360/],
    ['2 checkups, whats the total?', /160/],
    ['teen cleaning ka total kitna hoga?', /360/],
    ['total for 4 whitening sessions?', /1,?000/],
  ];
  for (const [msg, want] of cases) {
    it(`dental: "${msg}"`, async () => {
      const out = await ask(msg, DENTAL_KB, DENTAL);
      console.log(`DENTAL "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
    });
  }
});

describe('brain171 guards', () => {
  it('guard: single hammock price', async () => {
    const out = await ask('how much is the hammock?');
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('guard: 2 vest total still 99.95 (brain163)', async () => {
    const out = await ask('2 vest loon to total kitna bane ga?');
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('guard: warranty years not a quantity', async () => {
    const out = await ask('does the vest have a 2 year warranty?');
    console.log('GUARD-W =>', out.responseText);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('guard: dog weight not a quantity', async () => {
    const out = await ask('my dog weighs 8 kilograms, which vest size?');
    console.log('GUARD-KG =>', out.responseText);
    expect(out.responseText).not.toMatch(/399\.80|479\.60/);
  });
  it('guard: Pro price plain (SaaS)', async () => {
    const out = await ask('how much is the Pro plan?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
  });
});
