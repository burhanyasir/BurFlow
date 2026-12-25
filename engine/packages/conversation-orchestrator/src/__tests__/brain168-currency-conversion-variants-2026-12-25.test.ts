import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain168 (hunt 04:53 PKT 2026-12-25, leftover from 03:53 probe +
 * team1 04:32) — currency-conversion variants evade the Brain49
 * conversion decline: its regex is singular-only ("us dollar",
 * "dirham"), has no NZD, and the SaaS plan path never reaches it.
 * On 5d49092f: "vest in US dollars" / "mat in NZD" / "vest in
 * dirhams" silently answer the A$ price as if that were the asked
 * currency, "Pro plan in British pounds" answers $49 with no note,
 * "Can I pay in US dollars?" canned-declines. Class fix: detect
 * conversion/payment-currency asks (plural + code + named forms,
 * EN + Roman Urdu), bind the named plan/product in THIS tenant's
 * KB, answer listed price + conversion-not-listed note, never an
 * invented converted amount. Same-currency and which-currency asks
 * keep their existing composers.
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
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess/i;
const NOTE = /conversion|not listed|exchange rate/i;

describe('brain168 store conversion variants (listed price + honest note, no invented amount)', () => {
  it('vest in US dollars (plural)', async () => {
    const out = await ask('how much is the cooling vest in US dollars?');
    console.log('USD-PLURAL =>', out.responseText);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).toMatch(/US dollars/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('mat in NZD (code not in Brain49 list)', async () => {
    const out = await ask('what is the price of the cooling mat in NZD?');
    console.log('NZD =>', out.responseText);
    expect(out.responseText).toMatch(/A\$64\.95/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).toMatch(/NZD/);
  });
  it('vest in dirhams (plural)', async () => {
    const out = await ask('cooling vest price in dirhams?');
    console.log('DIRHAMS =>', out.responseText);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).toMatch(/dirham/i);
  });
  it('fountain in New Zealand dollars', async () => {
    const out = await ask('how much is the cat water fountain in New Zealand dollars?');
    expect(out.responseText).toMatch(/A\$94\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('pay in US dollars (no named item, was canned decline)', async () => {
    const out = await ask('Can I pay in US dollars?');
    console.log('PAY-USD =>', out.responseText);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).toMatch(/A\$/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('Roman Urdu: vest dirhams mein', async () => {
    const out = await ask('vest ki price dirhams mein kitni hai?');
    console.log('RU-DIRHAM =>', out.responseText);
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(/listed nahi|andaza nahi/i);
  });
  it('negation binds wanted item: not vest, mat in USD', async () => {
    const out = await ask('not the vest — how much is the cooling mat in US dollars?');
    expect(out.responseText).toMatch(/A\$64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
});

describe('brain168 SaaS conversion variants', () => {
  it('Pro plan in British pounds', async () => {
    const out = await ask('how much is the Pro plan in British pounds?', HOME_KB, SAAS);
    console.log('GBP-SAAS =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).toMatch(/British pounds|GBP/i);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
  });
  it('Starter in euros', async () => {
    const out = await ask('what does the Starter plan cost in euros?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('generic plans in dirhams lists this tenant plans + note', async () => {
    const out = await ask('what are your plan prices in dirhams?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(NOTE);
  });
});

describe('brain168 guards (existing behaviour kept)', () => {
  it('guard: vest price plain unchanged', async () => {
    const out = await ask('how much is the cooling vest?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/conversion/i);
  });
  it('guard: vest in AUD (same currency) no conversion note', async () => {
    const out = await ask('how much is the cooling vest in AUD?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/conversion to AUD is not listed/i);
  });
  it('guard: euros store ask still gets note (Brain49 shape)', async () => {
    const out = await ask('how much is the vest in euros?');
    expect(out.responseText).toMatch(/A\$59\.95/);
    expect(out.responseText).toMatch(NOTE);
  });
  it('guard: which-currency ask not hijacked into conversion decline', async () => {
    const out = await ask('is the price in dollars or rupees?');
    console.log('WHICH =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: no currency mention, shipping ask unchanged', async () => {
    const out = await ask('is shipping free in Australia?');
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/conversion/i);
  });
  it('guard: Pro plan price plain unchanged', async () => {
    const out = await ask('how much is the Pro plan?', HOME_KB, SAAS);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/conversion/i);
  });
});
