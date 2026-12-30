import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0553 (2026-12-30) — qualified inline amounts bind as the
 * exact current price. The inline priced-mention card extractor
 * stripped the qualifier word off the captured title ("Cooling
 * Vest — was" -> "Cooling Vest") and carded the qualified amount
 * as the product's price: "was A$79.95, now A$59.95" answered the
 * single price as A$79.95 and totalled 3 vests at A$239.85;
 * "from $899" totalled 2 sofas at an exact $1798; a "$50-$70"
 * range totalled 2 haircuts at the exact low end $100; a
 * "save A$20 today, now A$59.95" record carded nothing and
 * false-declined. The qualifier is part of the typed price
 * record: was/RRP/compare-at/originally/save amounts are never
 * the current price (the following now/our-price amount is),
 * from-prices keep their "from" shape, ranges keep both ends —
 * no exact total is ever derived from a qualified amount. */
function ask(message: string, kb: string, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAS_NOW = '[Products] Cooling Vest — was A$79.95, now A$59.95. Hammock — A$89.95.';

describe('brain0553 qualified inline amounts never bind as exact current price', () => {
  it('was/now: single and quantity bind the now price, EN + Roman Urdu', async () => {
    const single = await ask('What is the price of the Cooling Vest?', WAS_NOW);
    console.log('was-now single =>', single.responseText);
    expect(single.responseText).toMatch(/A\$59\.95/);
    expect(single.responseText).not.toMatch(/is A\$79\.95/);
    const qty = await ask('How much for 3 Cooling Vests in total?', WAS_NOW);
    console.log('was-now qty =>', qty.responseText);
    expect(qty.responseText).toMatch(/A\$179\.85/);
    expect(qty.responseText).not.toMatch(/239\.85/);
    const ru = await ask('3 Cooling Vest ka total kitna hoga?', WAS_NOW);
    console.log('was-now RU =>', ru.responseText);
    expect(ru.responseText).toMatch(/A\$179\.85/);
    expect(ru.responseText).not.toMatch(/239\.85/);
  });

  it('rrp / compare-at / originally / save: current amount binds, other vertical too', async () => {
    const rrp = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — RRP A$79.95, our price A$59.95. Hammock — A$89.95.');
    console.log('rrp =>', rrp.responseText);
    expect(rrp.responseText).toMatch(/A\$179\.85/);
    expect(rrp.responseText).not.toMatch(/239\.85/);
    const compare = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — compare at A$79.95, now A$59.95. Hammock — A$89.95.');
    console.log('compare-at =>', compare.responseText);
    expect(compare.responseText).toMatch(/A\$179\.85/);
    expect(compare.responseText).not.toMatch(/239\.85/);
    const save = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — save A$20.00 today, now A$59.95. Hammock — A$89.95.');
    console.log('save-now =>', save.responseText);
    expect(save.responseText).toMatch(/A\$179\.85/);
    const hotel = await ask('How much for 2 nights in the Deluxe Room in total?',
      '[Rooms] Deluxe Room — originally $200, now $150 per night. Standard Room — $100 per night.',
      { companyName: 'Hotel', businessType: 'hotel' });
    console.log('originally hotel =>', hotel.responseText);
    expect(hotel.responseText).toMatch(/\$300/);
    expect(hotel.responseText).not.toMatch(/\$400/);
  });

  it('from / starting-at / range: shape kept, never an exact total', async () => {
    const furn = { companyName: 'FurnCo', businessType: 'furniture store' };
    const fromSingle = await ask('What is the price of the Leather Sofa?',
      '[Products] Leather Sofa — from $899. Oak Table — $499.', furn);
    console.log('from single =>', fromSingle.responseText);
    expect(fromSingle.responseText).toMatch(/from \$899/i);
    const fromQty = await ask('How much for 2 Leather Sofas in total?',
      '[Products] Leather Sofa — from $899. Oak Table — $499.', furn);
    console.log('from qty =>', fromQty.responseText);
    expect(fromQty.responseText).not.toMatch(/would be \$1798\.00 in total/);
    expect(fromQty.responseText).toMatch(/from/i);
    const salon = { companyName: 'Salon', businessType: 'hair salon' };
    const rangeSingle = await ask('What is the price of a Haircut?',
      '[Services] Haircut — $50-$70 depending on length. Beard Trim — $25.', salon);
    console.log('range single =>', rangeSingle.responseText);
    expect(rangeSingle.responseText).toMatch(/\$50/);
    expect(rangeSingle.responseText).toMatch(/\$70/);
    const rangeQty = await ask('How much for 2 Haircuts in total?',
      '[Services] Haircut — $50-$70 depending on length. Beard Trim — $25.', salon);
    console.log('range qty =>', rangeQty.responseText);
    expect(rangeQty.responseText).not.toMatch(/would be \$100\.00 in total \(2 × \$50\.00\)/);
    expect(rangeQty.responseText).toMatch(/70|140/);
    const starting = await ask('How much for 2 Full Head Colour services in total?',
      '[Services] Full Head Colour — starting at $160. Ladies Cut — $85.', salon);
    console.log('starting-at qty =>', starting.responseText);
    expect(starting.responseText).not.toMatch(/would be \$320\.00 in total/);
    expect(starting.responseText).toMatch(/from|starting/i);
  });

  it('guards: exact, now-first and parenthesised-was still bind; was-only never totals', async () => {
    const exact = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — A$59.95. Hammock — A$89.95.');
    console.log('exact =>', exact.responseText);
    expect(exact.responseText).toMatch(/A\$179\.85/);
    const nowFirst = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — now A$59.95, was A$79.95. Hammock — A$89.95.');
    console.log('now-first =>', nowFirst.responseText);
    expect(nowFirst.responseText).toMatch(/A\$179\.85/);
    expect(nowFirst.responseText).not.toMatch(/239\.85/);
    const paren = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — A$59.95 (was A$79.95). Hammock — A$89.95.');
    console.log('paren was =>', paren.responseText);
    expect(paren.responseText).toMatch(/A\$179\.85/);
    const wasOnly = await ask('How much for 3 Cooling Vests in total?',
      '[Products] Cooling Vest — was A$79.95 last season. Hammock — A$89.95.');
    console.log('was-only =>', wasOnly.responseText);
    expect(wasOnly.responseText).not.toMatch(/239\.85/);
    expect(wasOnly.responseText).not.toMatch(/3 × A\$79\.95/);
  });
});
