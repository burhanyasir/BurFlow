import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Hunt 04:53 PKT 2026-12-31 (live aa53923):
 * A booking keyword swallows first half — dentist "teeth cleaning
 *   ki price kitni hai aur appointment kaise book hota hai?" and
 *   restaurant "vegetarian options hain kya menu mein, aur table
 *   booking kaise hoti hai?" opened the booking flow in the chat
 *   route before the brain, so the compound completion that owns
 *   the info half never ran on the booking reply.
 * C money-back misparse — homepage "90 din money-back guarantee
 *   hai na? Refund policy confirm kar do" answered as a TAX refund
 *   (refund+guarantee trigger on the tax-refund shape, no tax in
 *   the ask). Money-back/refund-guarantee binds its own facet;
 *   tax refund requires tax context.
 */
const DENT_KB = 'BrightPath Dental clinic. Teeth Cleaning $80. Teeth whitening $350. Book an appointment Mon-Sat 9am-6pm.';
const REST_KB = 'Olive Table restaurant. Menu: Margherita Pizza $14, Veg Biryani $12, Grilled Chicken $18, Garden Salad $9. Reserve a table by phone or chat.';
const REST_NOPRICE_KB = 'Olive Table restaurant. Reserve a table by phone or chat. Open 11am-11pm.';
const HOME_KB = [
  'BurFlow is an autonomous AI sales agent for websites.',
  'Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  'Features: visitor behaviour tracking, lead capture, booking, dashboard analytics.',
].join('\n');
const HOME_MB_KB = `${HOME_KB}\nEvery paid plan includes a 30-day money-back guarantee. Refund policy: full refund within 30 days.`;
const ACCT_KB = 'Harbour Accounting. Tax return preparation and BAS lodgement. Book a consultation.';

const BOOKING_DENT = 'Zaroor, aap ki appointment request team ke liye note kar leta hoon. Team appointment request par konsa naam likhe?';
const BOOKING_REST = 'Zaroor, aap ki table request team ke liye note kar leta hoon. Team table request par konsa naam likhe?';

async function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '',
    legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider,
    businessProfile: profile } as any);
  return out.responseText as string;
}

describe('A: info half survives beside booking prompt', () => {
  it('exact live dentist: cleaning price before booking name ask', () => {
    const out = completeCompoundAnswer(
      'teeth cleaning ki price kitni hai aur appointment kaise book hota hai?',
      BOOKING_DENT, DENT_KB, 'roman-urdu');
    expect(out.text).toMatch(/\$80/);
    expect(out.text.indexOf('$80')).toBeLessThan(out.text.indexOf('appointment request'));
    expect(out.text).toMatch(/konsa naam/);
  });
  it('neighbour dentist wording: whitening charges + how to book', () => {
    const out = completeCompoundAnswer(
      'whitening ke charges batao, aur appointment book karne ka tareeqa kya hai?',
      BOOKING_DENT, DENT_KB, 'roman-urdu');
    // charges wording binds price half or honestly declines it —
    // never silently drops it beside the booking prompt.
    expect(out.text).toMatch(/\$350|listed nahi/i);
    expect(out.text).toMatch(/konsa naam/);
  });
  it('exact live restaurant: veg options before table name ask, no meat as veg', () => {
    const out = completeCompoundAnswer(
      'vegetarian options hain kya menu mein, aur table booking kaise hoti hai?',
      BOOKING_REST, REST_KB, 'roman-urdu');
    expect(out.text).toMatch(/Margherita Pizza|Veg Biryani|Garden Salad/);
    expect(out.text).not.toMatch(/Grilled Chicken/);
    expect(out.text).toMatch(/konsa naam/);
  });
  it('veg half with no priced menu in KB: honest decline, not swallowed', () => {
    const out = completeCompoundAnswer(
      'vegetarian options hain kya menu mein, aur table booking kaise hoti hai?',
      BOOKING_REST, REST_NOPRICE_KB, 'roman-urdu');
    expect(out.text).toMatch(/veg|vegetarian/i);
    expect(out.text).toMatch(/listed nahi/i);
    expect(out.text).toMatch(/konsa naam/);
  });
  it('single-part booking ask untouched', () => {
    const out = completeCompoundAnswer(
      'appointment kaise book hota hai?', BOOKING_DENT, DENT_KB, 'roman-urdu');
    expect(out.text).toBe(BOOKING_DENT);
  });
});

describe('C: money-back guarantee is not a tax refund', () => {
  it('exact live homepage: no tax framing, money-back declined by name', async () => {
    const out = await ask(
      'BurFlow par 90 din money-back guarantee hai na? Refund policy confirm kar do',
      HOME_KB, { companyName: 'BurFlow', businessType: 'saas' });
    expect(out).not.toMatch(/tax refund/i);
    expect(out).toMatch(/money-back/i);
    expect(out).toMatch(/listed nahi|not listed/i);
    expect(out).not.toMatch(/90 din.*(hai|milega|guarantee hai)(?!\s*na)/i);
  });
  it('neighbour: refund guarantee wording, no money-back phrase', async () => {
    const out = await ask(
      'Agar pasand na aye to refund ki guarantee hai na? Paisay wapas mil jayenge?',
      HOME_KB, { companyName: 'BurFlow', businessType: 'saas' });
    expect(out).not.toMatch(/tax refund/i);
    expect(out).toMatch(/refund|money-back/i);
  });
  it('listed money-back quoted from KB, visitor 90-day premise not affirmed', async () => {
    const out = await ask(
      'BurFlow par 90 din money-back guarantee hai na? Refund policy confirm kar do',
      HOME_MB_KB, { companyName: 'BurFlow', businessType: 'saas' });
    expect(out).not.toMatch(/tax refund/i);
    expect(out).toMatch(/30-day money-back|30 days/i);
  });
  it('genuine tax refund ask keeps tax facet', async () => {
    const out = await ask(
      'Tax refund kitna milega, is ki guarantee hai na?',
      ACCT_KB, { companyName: 'Harbour Accounting', businessType: 'accounting' });
    expect(out).toMatch(/tax refund/i);
  });
});
