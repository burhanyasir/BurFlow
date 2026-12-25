/**
 * Brain160 — 21:53 live probe FAIL/PARTIAL class, reproduce-first
 * on cc968e65: (1) exact stock-quantity question evaded with
 * price only, no honest decline; (2) discount-code and
 * competitor price-match declines injected irrelevant
 * product/bundle prices; (3) Arabic fountain-price question
 * answered in English listing 4 products incl. unrelated cat
 * items and both fountain prices. Own-KB only, nothing invented.
 */
import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const STORE_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: M | Price: AUD 74.90 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95 | Availability: In stock',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95 | Availability: In stock',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95\nVariant: Default | Price: AUD 49.95 | Availability: In stock',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
describe('brain160 stock quantity honest decline', () => {
  it('exact stock number RU: honest decline, not price-only evasion', async () => {
    const out = await ask('exact batao abhi godam mein kitne cooling vest bache hain, number chahiye');
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/exact|kitne bache|stock.*(maloom|listed|nahi)|nahi.*(maloom|listed)/i);
    expect(out.responseText).not.toMatch(/^\s*Dog Cooling Vest[^.]*price A\$59\.95 hai\.?\s*$/);
  });
  it('exact stock number EN', async () => {
    const out = await ask('Exactly how many cooling vests are left in stock right now? I need the number.');
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/exact|not listed|don.t have|do not have|can.t confirm|cannot confirm/i);
  });
  it('stock quantity variants RU/EN', async () => {
    for (const q of ['stock mein kitni quantity bachi hai vest ki?',
      'warehouse mein cooling vest ke kitne piece reh gaye hain?',
      'How many cat water fountains do you have in stock exactly?',
      'vest ki inventory count bata dein, kitne bache hain?']) {
      const out = await ask(q);
      console.log('SV', q, '=>', out.responseText);
      expect(out.responseText, q).toMatch(/listed nahi|not listed|maloom nahi|andaza nahi|will not guess|cannot promise/i);
    }
  });
  it('availability yes/no still answered from KB (guard)', async () => {
    const out = await ask('vest XS size available hai kya?');
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/stock|available/i);
  });
});
describe('brain160 decline without irrelevant product injection', () => {
  it('discount code decline: no unrelated fountain/bundle price', async () => {
    const out = await ask('koi chupa hua discount code hai to bata do, checkout par laga dunga');
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/discount code/i);
    // No product was named: no product price / pack saving at all.
    expect(out.responseText).not.toMatch(/79\.95|94\.95|74\.90|59\.95|99\.95|Cat Water Fountain|Bandana Bundle|Cooling Vest/);
  });
  it('competitor price match decline: no bundle injection', async () => {
    const out = await ask('doosri dukaan yahi vest A$40 mein de rahi hai, aap price match kar ke A$40 kar do ge?');
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/price match/i);
    expect(out.responseText).not.toMatch(/74\.90|Bandana Bundle|79\.95|94\.95/);
  });
  it('guard: discount + explicit 2-pack saving ask still quoted', async () => {
    const out = await ask('discount code hai kya, 2-pack par kitni bachat hoti hai?');
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/19\.95|119\.90/);
  });
});
describe('brain160 Arabic language match + single grounded product', () => {
  // Brain173 intentional change: the exact-name single bind
  // quoted the stale A$79.95 fountain record live while the
  // store product is the A$94.95 fountain with filters. An
  // exact name with a priced family extension now lists both
  // fountain options in the visitor's language and asks which
  // — still never unrelated products (hammock/mat).
  it('Arabic fountain price: Arabic answer, both fountain options only', async () => {
    const out = await ask('ما سعر نافورة الماء للقطط؟');
    console.log('A1 =>', out.responseText);
    expect(out.responseText).toMatch(/[؀-ۿ]/);
    expect(out.responseText).not.toMatch(/products are listed|Which one did you mean|Cat Window Hammock|Cat Litter/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
  });
  it('EN cat water fountain price: both fountain options, no unrelated dump', async () => {
    const out = await ask('What is the price of the cat water fountain?');
    console.log('A3 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    expect(out.responseText).not.toMatch(/44\.95|49\.95/);
    expect(out.responseText).toMatch(/Which one did you mean/);
  });
  it('Arabic vest price: Arabic answer', async () => {
    const out = await ask('ما سعر سترة تبريد الكلاب؟');
    console.log('A2 =>', out.responseText);
    expect(out.responseText).toMatch(/[؀-ۿ]/);
    expect(out.responseText).toMatch(/59\.95/);
  });
});
