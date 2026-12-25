import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain175 (supervisor 10:32 PKT 2026-12-25, next slice after
 * Brain174) — typo + currency compound: Brain174 typo binding
 * yields on currency words and Brain168 currency binding is
 * exact-token only, so "vestt prcie in euros", "hamock prcie in
 * US dollars" and homepage "how mcuh is the Pro paln in euros?"
 * got only the generic "prices are listed in A$/$" note with no
 * bound listed price. Same binding gap, exact words: "I am in
 * Berlin, how much is Starter for 3000 chats in euros?" (09:53
 * probe PARTIAL, euros half ignored) and "Pro vs Starter in
 * euros?" bound only one plan. Class fix, core-generic: the
 * currency composer binds named plans/products with the same
 * bounded one-edit tolerance as Brain174 (head noun must match
 * exact-or-typo, negated tokens never bind, tied heads list
 * every option), in THIS tenant's KB only, listed price +
 * conversion-not-listed note, never an invented converted
 * amount. Unknown/qualifier-only typo asks keep the honest
 * generic note, no fuzzy wrong price, no cross-tenant leak.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Dog Car Hammock] Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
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
const DECLINE = /don't have that in the details|won't guess/i;
const NOTE = /conversion|listed nahi|exchange rate|andaza nahi/i;
const STORE_PRICES = /59\.95|64\.95|79\.95|94\.95|44\.95|99\.95/;
const SAAS_PRICES = /\$49|\$29|\$99|\$0/;

describe('brain175 typo+currency store (listed price + honest note)', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['vestt prcie in euros?', /59\.95/, /64\.95|79\.95|94\.95|44\.95/],
    ['how mcuh is the cooling vestt in US dollars?', /59\.95/, /64\.95|79\.95|94\.95/],
    ['cat water fountian prcie in pounds?', /94\.95/, /59\.95|79\.95|44\.95/],
    ['cooling matt in dirhams kitne ka?', /64\.95/, /59\.95|79\.95|94\.95/],
    ['vestt ki prcie euros mein kitni hai?', /59\.95/, /64\.95|79\.95/],
    ['dog car hamock in euros?', /79\.95/, /44\.95|59\.95/],
    ['how mcuh vestt euros?', /59\.95/, /64\.95|79\.95/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`store: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`STORE175 "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
      expect(out.responseText).toMatch(NOTE);
    });
  }
  it('bare typo hamock in USD names both hammocks, no silent bind', async () => {
    const out = await ask('hamock prcie in US dollars?');
    console.log('HAMOCK175 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('negation: not vestt, matt in euros', async () => {
    const out = await ask('not the vestt, the cooling matt in euros?');
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('compare: vestt vs matt in euros lists both', async () => {
    const out = await ask('vestt vs matt prcie in euros?');
    console.log('COMPARE-STORE175 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
});

describe('brain175 typo+currency SaaS / EU euro plan price', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ['how mcuh is the Pro paln in euros?', /\$49/, /\$29|\$99/],
    ['Pro paln prcie in US dollars?', /\$49/, /\$29|\$99/],
    ['Advnaced paln in euros?', /\$99/, /\$49|\$29/],
    ['Strater plan in pounds?', /\$29/, /\$49|\$99/],
    ['I am in Berlin, how much is Starter for 3000 chats in euros?', /\$29/, /\$49|\$99/],
    ['Pro in euros?', /\$49/, /\$29|\$99/],
    ['free paln in euros?', /\$0/, /\$49|\$29|\$99/],
  ];
  for (const [msg, want, notWant] of cases) {
    it(`saas: "${msg}"`, async () => {
      const out = await ask(msg, HOME_KB, SAAS);
      console.log(`SAAS175 "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(want);
      expect(out.responseText).not.toMatch(notWant);
      expect(out.responseText).toMatch(NOTE);
    });
  }
  it('negation: not Starter, Pro paln in euros', async () => {
    const out = await ask('not Starter, the Pro paln in euros?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/\$29/);
  });
  it('compare: Pro vs Starter in euros lists both named plans', async () => {
    const out = await ask('Pro vs Starter in euros?', HOME_KB, SAAS);
    console.log('COMPARE-SAAS175 =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).not.toMatch(/\$99/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('generic typo plans in euros lists this tenant plans + note', async () => {
    const out = await ask('paln prcies in euros?', HOME_KB, SAAS);
    console.log('GENERIC175 =>', out.responseText);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(NOTE);
  });
});

describe('brain175 guards (no fuzzy wrong price, no leak, exact paths kept)', () => {
  it('guard qualifier-only: dog bycicle in euros binds nothing', async () => {
    const out = await ask('dog bycicle prcie in euros?');
    console.log('G-BYCICLE =>', out.responseText);
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard unknown product typo in euros binds nothing', async () => {
    const out = await ask('flamingo prcie in euros?');
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard unknown plan typo in euros binds no SaaS price', async () => {
    const out = await ask('how mcuh is the Enterprise paln in euros?', HOME_KB, SAAS);
    console.log('G-ENT175 =>', out.responseText);
    expect(out.responseText).not.toMatch(SAAS_PRICES);
  });
  it('guard leak: vestt in euros on SaaS KB, no store price', async () => {
    const out = await ask('vestt prcie in euros?', HOME_KB, SAAS);
    expect(out.responseText).not.toMatch(STORE_PRICES);
  });
  it('guard leak: Pro paln in euros on store KB, no SaaS price', async () => {
    const out = await ask('how mcuh is the Pro paln in euros?');
    expect(out.responseText).not.toMatch(SAAS_PRICES);
  });
  it('guard exact vest in euros unchanged', async () => {
    const out = await ask('how much is the cooling vest in euros?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('guard exact Pro plan in euros unchanged', async () => {
    const out = await ask('how much is the Pro plan in euros?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('guard same-currency vestt in AUD: price, no conversion note', async () => {
    const out = await ask('vestt prcie in AUD?');
    console.log('G-AUD175 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/conversion to Australian dollars is not listed/i);
  });
  it('guard pay in US dollars generic unchanged', async () => {
    const out = await ask('Can I pay in US dollars?');
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard which-currency ask not hijacked', async () => {
    const out = await ask('is the price in dollars or rupees?');
    expect(out.responseText).not.toMatch(DECLINE);
  });
});
