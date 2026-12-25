import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 18:53 PKT (PR #228 6e901b7), silent
// facet-drop class, three instances:
// (a) ELEC "monitor ki price aur warranty dono bata dein" ->
//     warranty only; the monitor price facet (no monitor in
//     the catalogue) vanished instead of a facet-named honest.
// (b) CONS "pricing kaise hoti hai aapki, per hour ya fixed?"
//     -> irrelevant "One hour video call..." Details dump; no
//     pricing-model answer (listed fixed service prices /
//     per-hour not listed).
// (c) FASH "return policy kya hai, kitne din mein wapas kar
//     sakta hoon?" -> 30-day wrong-size exchange only; the
//     return-for-refund facet vanished (exchange != return).
// Typed facet records, core/generic for every tenant: each
// asked facet is covered only by its own listed substance or
// a facet-named honest; nothing invented, no dump as answer.

const ELEC = `[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const FASH = `[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Leather Jacket] Product: Leather Jacket
Price: EUR 149.95
Variant: M | Price: EUR 149.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.

[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.`;
const CONS = `[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.

[Strategy Consultation] Service: Strategy Consultation
Price: USD 150.00
Details: One hour video call with a senior consultant, written summary included.

[Discovery Call] Service: Discovery Call
Price: USD 0.00
Details: Free 30 minute introductory call to understand your goals, no obligation.

[Marketing Audit] Service: Marketing Audit
Price: USD 499.00
Details: Full review of your marketing channels with a written action plan, delivered in 7 days.

[Operations Review] Service: Operations Review
Price: USD 899.00
Details: Two week review of business operations and processes with recommendations.

[Monthly Advisory] Service: Monthly Advisory
Price: USD 1200.00
Details: Four consultation hours per month plus email support, billed monthly.

[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.`;
const DENTIST = [
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish, 45 minutes.',
  '[Opening hours] Open Monday to Friday, 9am to 5pm. Appointments can be requested through this chat.',
].join('\n\n');
const WAG = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: A$59.95',
  '[Shipping policy] Free shipping Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, profile: any) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb), businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const E = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const F = { companyName: 'DEMO Modehaus', businessType: 'fashion', industry: 'E-commerce' };
const C = { companyName: 'DEMO NorthPeak', businessType: 'consultant', industry: 'Business consultant' };
const D = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const W = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' };
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;

describe('facet-drop 1853 (a): absent named price beside warranty', () => {
  it('exact live ELEC: warranty AND monitor price honest, no sibling price', async () => {
    const a = await ask('monitor ki price aur warranty dono bata dein', ELEC, E);
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).toMatch(/monitor[^.]{0,60}listed nahi|listed nahi[^.]{0,60}monitor/i);
    expect(a).not.toContain('89.99');
    expect(a).not.toContain('119.99');
  });
  it('EN compound: monitor price honest + warranty', async () => {
    const a = await ask('What is the monitor price and warranty?', ELEC, E);
    expect(a).toMatch(/2-year/i);
    expect(a).toMatch(/monitor[^.]{0,60}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,60}monitor/i);
  });
  it('generic absent price + delivery charge: honest + USD 6.99', async () => {
    const a = await ask('tablet ki price aur delivery charges kitne hain?', ELEC, E);
    expect(a).toMatch(/tablet[^.]{0,60}listed nahi|listed nahi[^.]{0,60}tablet/i);
    expect(a).toContain('6.99');
  });
  it('completion unit: warranty-only answer gains price honest', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'monitor ki price aur warranty dono bata dein', ELEC, 'roman-urdu',
      'Warranty ke baray mein listed ye hai: All electronics include a 2-year warranty.'));
    expect(t).toMatch(/monitor/i);
    expect(t).toMatch(/listed nahi/i);
  });
  it('lone typed absent price: facet honest, not generic canned', async () => {
    const a = await ask('monitor ki price kya hai?', ELEC, E);
    expect(a).toMatch(/monitor/i);
    expect(a).toMatch(/listed nahi/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('neighbour priced compound untouched: keyboard 119.99 + warranty', async () => {
    const a = await ask('keyboard ki price aur warranty dono bata dein', ELEC, E);
    expect(a).toContain('119.99');
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
});

describe('facet-drop 1853 (b): pricing-model facet', () => {
  it('exact live CONS: fixed listed prices + per-hour honest, no Details dump', async () => {
    const a = await ask('pricing kaise hoti hai aapki, per hour ya fixed?', CONS, C);
    expect(a).toMatch(/fixed/i);
    expect(a).toContain('150');
    expect(a).toMatch(/per[- ]hour[^.]{0,60}listed nahi|listed nahi[^.]{0,60}per[- ]hour/i);
    expect(a).not.toMatch(/written summary included/i);
  });
  it('EN pricing model: fixed prices + per-hour not listed', async () => {
    const a = await ask('How does your pricing work, per hour or fixed?', CONS, C);
    expect(a).toMatch(/fixed/i);
    expect(a).toContain('150');
    expect(a).toMatch(/per[- ]hour[^.]{0,60}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,60}per[- ]hour/i);
  });
  it('lone typed pricing ask: listed fixed prices, no canned', async () => {
    const a = await ask('pricing kaise hoti hai aapki?', CONS, C);
    expect(a).toContain('150');
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('generic dentist pricing model: listed service prices', async () => {
    const a = await ask('pricing kaise hoti hai, per visit ya fixed?', DENTIST, D);
    expect(a).toMatch(/fixed/i);
    expect(a).toContain('45');
    expect(a).toMatch(/per[- ]visit[^.]{0,60}listed nahi|listed nahi[^.]{0,60}per[- ]visit/i);
  });
  it('pricing + booking compound: both facets', async () => {
    const a = await ask('pricing per hour hai ya fixed, aur booking kaise hoti hai?', CONS, C);
    expect(a).toContain('150');
    expect(a).toMatch(/booking|book/i);
  });
  it('completion unit: Details dump replaced by pricing record', () => {
    const c = compoundTwoQuestionCompletion(
      'pricing kaise hoti hai aapki, per hour ya fixed?', CONS, 'roman-urdu',
      'Yahan ye listed hai: Details: One hour video call with a senior consultant, written summary included.');
    expect(c?.replace || '').toContain('150');
    expect(c?.replace || '').not.toMatch(/written summary/i);
  });
});

describe('facet-drop 1853 (c): return-for-refund vs exchange', () => {
  it('exact live FASH: exchange 30 days AND return/refund honest', async () => {
    const a = await ask('return policy kya hai, kitne din mein wapas kar sakta hoon?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/exchange/i);
    expect(a).toMatch(/(return|refund)[^.]{0,80}listed nahi|listed nahi[^.]{0,80}(return|refund)/i);
  });
  it('EN FASH: exchange + return/refund not listed', async () => {
    const a = await ask('What is your return policy, within how many days can I return it?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/(return|refund)[^.]{0,80}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,80}(return|refund)/i);
  });
  it('generic WagBreeze return policy: exchange + return honest', async () => {
    const a = await ask('return policy kya hai, kitne din mein wapas kar sakta hoon?', WAG, W);
    expect(a).toContain('30');
    expect(a).toMatch(/(return|refund)[^.]{0,80}listed nahi|listed nahi[^.]{0,80}(return|refund)/i);
  });
  it('ELEC return listed: 30-day full refund, no honest contradiction', async () => {
    const a = await ask('return policy kya hai, kitne din mein wapas kar sakta hoon?', ELEC, E);
    expect(a).toContain('30');
    expect(a).toMatch(/refund/i);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('chip parity lone EN return policy FASH', async () => {
    const a = await ask('What is your return policy?', FASH, F);
    expect(a).toContain('30');
    expect(a).toMatch(/(return|refund)[^.]{0,80}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,80}(return|refund)/i);
  });
  it('completion unit: exchange-only answer gains return honest', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'return policy kya hai, kitne din mein wapas kar sakta hoon?', FASH, 'roman-urdu',
      'Size ghalat ho jaye to delivery ke 30 din ke andar exchange ho jata hai.'));
    expect(t).toMatch(/listed nahi/i);
    expect(t).toMatch(/return|refund/i);
  });
  it('neighbour exchange-only ask: no return honest appended', async () => {
    const a = await ask('size exchange kitne din mein ho jata hai?', FASH, F);
    expect(a).toContain('30');
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
});

describe('facet-drop 1853 neighbours', () => {
  it('delivery-charge compound still covered (ed9870ff)', async () => {
    const a = await ask('keyboard ki warranty hai? aur delivery charges kitne hain?', ELEC, E);
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).toContain('6.99');
    expect(a).toContain('100');
  });
  it('already-covered pricing answer: no duplicate segment', () => {
    const c = compoundTwoQuestionCompletion(
      'pricing kaise hoti hai aapki, per hour ya fixed?', CONS, 'roman-urdu',
      'Pricing fixed listed hai: Strategy Consultation USD 150, Marketing Audit USD 499. Per-hour rate listed nahi hai.');
    expect(seg(c)).not.toContain('150');
  });
  it('already-covered return answer: no duplicate honest', () => {
    const c = compoundTwoQuestionCompletion(
      'return policy kya hai, kitne din mein wapas kar sakta hoon?', FASH, 'roman-urdu',
      'Wrong-size exchange 30 din ke andar hai. Return karke refund milna listed nahi hai.');
    expect(seg(c)).not.toMatch(/listed nahi/i);
  });
});
