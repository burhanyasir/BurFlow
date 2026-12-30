import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain0353 (2026-12-30) — head-only quantity binding.
 * qtyFor2153 only bound a quantity standing before the
 * FIRST title term, so a visitor naming the item by its
 * head noun alone lost their quantity in every typed
 * basket conclusion: "How much per instalment for
 * 2 vests?" answered the single-vest instalment
 * (A$14.99, A$59.95 total), "3 hammocks ki har
 * instalment" the single hammock, "2 sofas" the single
 * sofa — while the full-title "2 cooling vests" bound
 * correctly. A quantity before the head term (plural
 * forms included) is the same typed quantity record;
 * instalment counts, percents and money amounts stay
 * non-quantities. */
const PET_KB = [
  '[Products] Cooling Vest — A$59.95. Dog Car Hammock — A$89.95.',
  '[Payment] We accept Visa, Mastercard, PayPal and Afterpay. Pay in 4 interest-free instalments with Afterpay.',
].join('\n\n');
const FURN_KB = [
  '[Products] Oak Dining Table — $499. Linen Sofa — $899.',
  '[Payment] Pay in 4 interest-free instalments with Afterpay.',
].join('\n\n');
const PET: any = { companyName: 'WagBreeze', businessType: 'pet store' };
const FURN: any = { companyName: 'OakHome', businessType: 'furniture store' };
function ask(message: string, kb = PET_KB, profile: any = PET) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain0353 head-only quantity binds in basket conclusions', () => {
  it('EN head-only quantity: 2 vests instalment splits the 2-vest total', async () => {
    const out = await ask('How much per instalment for 2 vests?');
    console.log('2 vests =>', out.responseText);
    expect(out.responseText).toMatch(/119\.90/);
    expect(out.responseText).toMatch(/29\.98/);
    expect(out.responseText).not.toMatch(/14\.99/);
  });
  it('Roman Urdu head-only quantities bind (word and digit forms)', async () => {
    const two = await ask('two vests ki har qist kitni hogi?');
    console.log('two vests RU =>', two.responseText);
    expect(two.responseText).toMatch(/119\.90/);
    expect(two.responseText).toMatch(/29\.98/);
    expect(two.responseText).not.toMatch(/14\.99/);
    const three = await ask('3 hammocks ki har instalment kitni hogi?');
    console.log('3 hammocks RU =>', three.responseText);
    expect(three.responseText).toMatch(/269\.85/);
    expect(three.responseText).toMatch(/67\.46/);
    expect(three.responseText).not.toMatch(/22\.49/);
  });
  it('other vertical: 2 sofas instalment splits the 2-sofa total', async () => {
    const out = await ask('How much per instalment for 2 sofas?', FURN_KB, FURN);
    console.log('2 sofas =>', out.responseText);
    expect(out.responseText).toMatch(/1798/);
    expect(out.responseText).toMatch(/449\.50/);
    expect(out.responseText).not.toMatch(/224\.75/);
  });
  it('guards: single, full-title quantity, instalment count is not quantity', async () => {
    const single = await ask('How much is each instalment for the cooling vest?');
    console.log('single =>', single.responseText);
    expect(single.responseText).toMatch(/14\.99/);
    const full = await ask('How much per instalment for 2 cooling vests?');
    console.log('full title =>', full.responseText);
    expect(full.responseText).toMatch(/119\.90/);
    expect(full.responseText).toMatch(/29\.98/);
    const count = await ask('pay in 4 mein vest ki qist kitni hogi?');
    console.log('pay in 4 =>', count.responseText);
    expect(count.responseText).toMatch(/14\.99/);
    expect(count.responseText).not.toMatch(/239\.80|59\.95.*each|har qist lagbhag A\$59/);
    const both = await ask('4 qiston mein 2 vest kitne ke parenge har qist?');
    console.log('4 qiston 2 vest =>', both.responseText);
    expect(both.responseText).toMatch(/119\.90/);
    expect(both.responseText).toMatch(/29\.98/);
  });
});
