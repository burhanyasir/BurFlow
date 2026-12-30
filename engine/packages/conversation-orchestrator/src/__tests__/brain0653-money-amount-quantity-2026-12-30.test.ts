import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0653 (2026-12-30) — a currency-prefixed money amount in
 * the visitor's ask binds as the purchase quantity.
 * parseRequestedQuantity's digit rule took the first
 * digit+noun pair in the message: "$50 gift card … buy 2
 * Cooling Vests" totalled 50 vests (A$2997.50), "A$100
 * voucher cover 2 Cooling Vests?" totalled 100 (A$5995.00),
 * a $100 budget totalled 100, Roman Urdu likewise. The basket
 * parser (qtyFor2153) already money-guards its candidates
 * (hunt0053); the main quantity parser never stripped money
 * amounts the way it strips seater/size/level numerals, and
 * its first-match digit rule also dropped a genuine quantity
 * standing after a guarded numeral ("100 dollars, 2 vests").
 * A money amount is a typed amount, never a count: strip it
 * before quantity parsing and let the digit rule skip guarded
 * numerals to the genuine quantity. */
function ask(message: string, kb: string, profile: any = { companyName: 'Shop', businessType: 'pet store' }) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const KB = '[Products] Cooling Vest — A$59.95. Hammock — A$89.95.';

describe('brain0653 money amount in ask never binds as quantity', () => {
  it('gift card / voucher / budget amount does not override the genuine quantity', async () => {
    const gift = await ask('I have a $50 gift card. If I buy 2 Cooling Vests, how much is left on my gift card?', KB);
    console.log('giftcard =>', gift.responseText);
    expect(gift.responseText).toMatch(/A\$119\.90/);
    expect(gift.responseText).not.toMatch(/2997\.50|50 ×/);
    const voucher = await ask('Will a A$100 voucher cover 2 Cooling Vests?', KB);
    console.log('voucher =>', voucher.responseText);
    expect(voucher.responseText).toMatch(/A\$119\.90/);
    expect(voucher.responseText).not.toMatch(/5995|100 ×/);
    const budget = await ask('I have a $100 budget. How much for 2 Cooling Vests in total?', KB);
    console.log('budget =>', budget.responseText);
    expect(budget.responseText).toMatch(/A\$119\.90/);
    expect(budget.responseText).not.toMatch(/5995|100 ×/);
    const ru = await ask('Mere paas $50 ka gift card hai, 2 Cooling Vest ka total kitna hoga?', KB);
    console.log('ru giftcard =>', ru.responseText);
    expect(ru.responseText).toMatch(/A\$119\.90/);
    expect(ru.responseText).not.toMatch(/2997\.50/);
  });

  it('money-only ask never totals the amount; other vertical too', async () => {
    const cover = await ask('Will a $50 gift card cover one Cooling Vest?', KB);
    console.log('cover one =>', cover.responseText);
    // No 50-vest total; gift cards are unlisted in this KB, so
    // an honest gift-card decline (or the single price) is the
    // grounded answer — never A$2997.50.
    expect(cover.responseText).not.toMatch(/2997\.50|50 ×/);
    expect(cover.responseText).toMatch(/A\$59\.95|gift card is not listed/i);
    const hotel = await ask('I have a $100 voucher. How much for 2 nights in the Deluxe Room in total?',
      '[Rooms] Deluxe Room — $150 per night. Standard Room — $100 per night.',
      { companyName: 'Hotel', businessType: 'hotel' });
    console.log('hotel voucher =>', hotel.responseText);
    expect(hotel.responseText).toMatch(/\$300/);
    expect(hotel.responseText).not.toMatch(/15000|100 ×/);
  });

  it('guards: plain quantity, single price and amount-word asks unchanged', async () => {
    const qty = await ask('How much for 3 Cooling Vests in total?', KB);
    expect(qty.responseText).toMatch(/A\$179\.85/);
    const single = await ask('What is the price of the Cooling Vest?', KB);
    expect(single.responseText).toMatch(/A\$59\.95/);
    const dollars = await ask('I have 100 dollars to spend. How much for 2 Cooling Vests in total?', KB);
    console.log('dollars word =>', dollars.responseText);
    expect(dollars.responseText).toMatch(/A\$119\.90/);
    expect(dollars.responseText).not.toMatch(/5995/);
  });
});
