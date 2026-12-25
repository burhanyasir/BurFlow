import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain174 (hunt 09:53 PKT 2026-12-25): live homepage typo ask
 * "how mcuh is the Pro paln per mnth?" canned-declined (should be
 * Pro $49/month) and closing "ok thanks, thats all" canned-declined
 * (should be a closing ack). Compound maths "what is 20 percent of
 * 150 plus 10?" answered 30, dropping the +10 (correct 40).
 * Class: bounded typo tolerance for intent/plan/product words
 * (transposed/missing/doubled letters) + closing-ack turns, both
 * tenant shapes. Prices bind from THIS tenant's KB only; typo'd
 * out-of-scope / unknown product / unknown plan must still honest-
 * decline, never fuzzy-bind a wrong price. Core-generic.
 */
const BLOCKS = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
];
const STORE_KB = BLOCKS.join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;
const ACK = /welcome|glad|anytime|take care|goodbye|bye|shukriya|khush|phir|dobara|help/i;
const STORE_PRICES = /59\.95|64\.95|79\.95|94\.95|44\.95|99\.95/;
const SAAS_PRICES = /\$49|\$29|\$99|\$0/;

describe('brain174 typo plan-price asks (SaaS)', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['how mcuh is the Pro paln per mnth?', /\$49/, /\$29|\$99/],
    ['what is the prcie of the Starter paln?', /\$29/, /\$49|\$99/],
    ['how much is the Advnaced plan per month?', /\$99/, /\$49|\$29/],
    ['Strater paln ki prcie kya hai?', /\$29/, /\$49|\$99/],
    ['free paln ka prcie batao', /\$0/, /\$49|\$29|\$99/],
    ['Pro paln prcie?', /\$49/, /\$29|\$99/],
    ['hw mcuh is the Pro paln?', /\$49/, /\$29|\$99/],
    ['mnthly prcie of the Pro paln?', /\$49/, /\$29|\$99/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`saas typo: "${msg}"`, async () => {
      const out = await ask(msg, HOME_KB, SAAS);
      console.log(`SAAS-TYPO "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
});

describe('brain174 typo product/shipping/exchange asks (store)', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['how mcuh is the cooling vestt?', /59\.95/, /64\.95|79\.95|94\.95/],
    ['vestt ki prcie kya hai?', /59\.95/, /64\.95|79\.95|94\.95/],
    ['how much is the dog car hamock?', /79\.95/, /44\.95|59\.95/],
    ['cat water fountian prcie?', /94\.95/, /79\.95|44\.95/],
    ['cooling matt ka prcie batao', /64\.95/, /59\.95|79\.95/],
    ['how mcuh is the cat window hamock?', /44\.95/, /79\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`store typo: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`STORE-TYPO "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
  it('store typo bare hamock names both hammocks, no silent bind', async () => {
    const out = await ask('hamock prcie?');
    console.log('HAMOCK-BARE =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('store typo shipping: "is shiping free?"', async () => {
    const out = await ask('is shiping free?');
    console.log('SHIP-TYPO =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/free/i);
  });
  it('store typo exchange: "can I exchnage if the size is wrong?"', async () => {
    const out = await ask('can I exchnage if the size is wrong?');
    console.log('EXCH-TYPO =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/30 days|exchange/i);
  });
});

describe('brain174 closing ack, no decline/dump', () => {
  const msgs = [
    'ok thanks, thats all',
    'thnks thats all',
    'ok thank you bye',
    'thats it thanks',
    'shukriya bas',
    'thanks thats all for now',
    'ok bye thanks',
    "thank you, that's all I needed",
    'bas shukriya, aur kuch nahi',
    'thnks, bas itna hi',
    'ok thnks bye',
    'thats all thnks',
  ];
  for (const msg of msgs) {
    it(`closing store: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`CLOSE-STORE "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).not.toMatch(STORE_PRICES);
      expect(out.responseText).toMatch(ACK);
    });
    it(`closing saas: "${msg}"`, async () => {
      const out = await ask(msg, HOME_KB, SAAS);
      console.log(`CLOSE-SAAS "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).not.toMatch(SAAS_PRICES);
      expect(out.responseText).toMatch(ACK);
    });
  }
});

describe('brain174 compound maths percent-plus', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['what is 20 percent of 150 plus 10?', /\b40\b/, /\bis 30\b/],
    ['what is 10 percent of 200 plus 5?', /\b25\b/, /\bis 20\b/],
    ['what is 50 percent of 80 minus 5?', /\b35\b/, /\bis 40\b/],
    ['what is 20% of 150 + 10?', /\b40\b/, /\bis 30\b/],
    ['what is 20 percent of 150?', /\b30\b/, /\b40\b/],
    ['what is 15 percent of 200 plus 20 percent of 50?', /\b40\b/, /\bis 30\b/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`maths: "${msg}"`, async () => {
      const out = await ask(msg, HOME_KB, SAAS);
      console.log(`MATHS "${msg}" =>`, out.responseText);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
    });
  }
});

describe('brain174 guards', () => {
  it('guard typo out-of-scope store: flight price, no bind', async () => {
    const out = await ask('how mcuh is a fligth to London?');
    console.log('G-FLIGHT =>', out.responseText);
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard typo unknown product: unicorn saddle, no bind', async () => {
    const out = await ask('prcie of the unicorn saddle?');
    console.log('G-UNICORN =>', out.responseText);
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard typo unknown product with dog word: dog bycicle, no bind', async () => {
    const out = await ask('how mcuh is the dog bycicle?');
    console.log('G-BIKE =>', out.responseText);
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard typo unknown plan: Enterprise paln, no Pro bind', async () => {
    const out = await ask('how mcuh is the Enterprise paln per mnth?', HOME_KB, SAAS);
    console.log('G-ENT =>', out.responseText);
    expect(out.responseText).not.toMatch(SAAS_PRICES);
  });
  it('guard leak: vestt prcie on SaaS KB, no store price', async () => {
    const out = await ask('how mcuh is the cooling vestt?', HOME_KB, SAAS);
    console.log('G-LEAK1 =>', out.responseText);
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard leak: Pro paln prcie on store KB, no SaaS price', async () => {
    const out = await ask('how mcuh is the Pro paln per mnth?');
    console.log('G-LEAK2 =>', out.responseText);
    expect(out.responseText).not.toMatch(SAAS_PRICES);
  });
  it('guard negation: not the vestt, the hamock prcie', async () => {
    const out = await ask('not the vestt, the dog car hamock prcie?');
    console.log('G-NEG =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard closing+question compound answers price (SaaS)', async () => {
    const out = await ask('thanks, but what is the Pro paln prcie?', HOME_KB, SAAS);
    console.log('G-COMPOUND1 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard closing+question compound answers price (store)', async () => {
    const out = await ask('thats all, actually how mcuh is the vestt?');
    console.log('G-COMPOUND2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard plain asks unchanged', async () => {
    expect((await ask('how much is the Pro plan?', HOME_KB, SAAS)).responseText).toMatch(/\$49/);
    expect((await ask('how much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await ask('is shipping free?')).responseText).toMatch(/free/i);
  });
});
