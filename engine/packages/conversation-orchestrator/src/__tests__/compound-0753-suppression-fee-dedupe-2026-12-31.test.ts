import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 07:53 PKT 2026-12-31 (live aa53923) partials:
 * (1) CONS duration-only: "strategy session kitni der ka hota
 *     hai, sirf duration batao price nahi chahiye" -> one hour
 *     correct but STILL quoted US$150 despite explicit price
 *     suppression. Explicit facet suppression ("price nahi
 *     chahiye" / "sirf duration") must suppress that facet.
 * (2) REST booking fee: "kal raat 8 baje 6 logon ke liye table
 *     book karna hai, pehle batao koi booking fee hai kya?" ->
 *     reservation note ok but fee facet garble "pehle koi ki
 *     price yahan listed nahi hai" (function words bound as a
 *     product). Booking fee is its own facet, named honestly.
 * (3) WAG wrong-size exchange answer ended with a truncated
 *     duplicate policy sentence "...send the replacement free
 *     of." A repeated policy sentence never renders truncated.
 */
const CONS = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call.',
  '[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');
const REST = [
  '[DEMO Olive Table Test Restaurant] Restaurant, prices in euros, located in Berlin.',
  '[Menu] Product: Margherita Pizza\nPrice: EUR 12.00',
  '[Menu] Product: Grilled Salmon\nPrice: EUR 22.00',
  '[Delivery policy] Delivery fee is EUR 2.95 per order. Free delivery on orders over EUR 30. Delivery takes 30-45 minutes.',
  '[Booking] Book a table for dining, open Mon-Sun 11am-11pm.',
].join('\n\n');
const REST_FEE_LISTED = [
  REST,
  '[Booking policy] A booking fee of EUR 5 applies to table reservations and is deducted from the bill.',
].join('\n\n');
// Truncated scanned chunk of the same policy sentence sits in
// the KB before the full record (live shape).
const WAG = [
  'Product: Shop the Cooling Vest\nPrice: AUD 59.95\nDetails: Cooling vest for dogs. Check the size guide on the product page for the best fit.',
  '[Shipping] Free shipping Australia-wide. Delivery 7-17 days.',
  '[Returns] You pay the return postage, and we will send the replacement free of',
  '[Exchange policy] If you ordered the wrong size, you can request an exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consulting' };
const REST_P = { companyName: 'DEMO Olive Table Test Restaurant', businessType: 'restaurant' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('compound0753 explicit facet suppression', () => {
  it('exact live shape: duration only, no price quoted', async () => {
    const o = await ask('strategy session kitni der ka hota hai, sirf duration batao price nahi chahiye', CONS, CONS_P);
    console.log('DURATION ONLY =>', o.responseText);
    expect(o.responseText).toMatch(/one hour/i);
    expect(o.responseText).not.toMatch(/150|US\$|USD/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('variant: price mat batao, sirf time', async () => {
    const o = await ask('strategy session ka sirf time batao, price mat batao', CONS, CONS_P);
    console.log('PRICE MAT =>', o.responseText);
    expect(o.responseText).toMatch(/one hour/i);
    expect(o.responseText).not.toMatch(/150|US\$|USD/);
  });
  it('variant EN: only the duration, do not mention price', async () => {
    const o = await ask('How long is the strategy session? Only tell me the duration, do not mention the price', CONS, CONS_P);
    console.log('DURATION ONLY EN =>', o.responseText);
    expect(o.responseText).toMatch(/one hour/i);
    expect(o.responseText).not.toMatch(/150|US\$|USD/);
  });
  it('variant: sirf duration alone (no explicit nahi) still suppresses price', async () => {
    const o = await ask('strategy session ki sirf duration bata do', CONS, CONS_P);
    console.log('SIRF DURATION =>', o.responseText);
    expect(o.responseText).toMatch(/one hour/i);
    expect(o.responseText).not.toMatch(/150|US\$|USD/);
  });
  it('guard: price + duration both asked keeps both halves', async () => {
    const o = await ask('strategy session ki price aur duration dono batao', CONS, CONS_P);
    console.log('PRICE+DURATION =>', o.responseText);
    expect(o.responseText).toMatch(/150/);
    expect(o.responseText).toMatch(/one hour/i);
  });
  it('guard: plain duration ask without suppression keeps listed price bit', async () => {
    const o = await ask('strategy session kitni der ka hota hai?', CONS, CONS_P);
    console.log('DURATION PLAIN =>', o.responseText);
    expect(o.responseText).toMatch(/one hour/i);
  });
  it('unit: suppression strips a pure price sentence, keeps the rest', () => {
    const out = completeCompoundAnswer(
      'strategy session kitni der ka hota hai, sirf duration batao price nahi chahiye',
      'Strategy Consultation ke time ke baray mein ye listed hai: One hour video call with a senior consultant, written summary included. Listed price US$150.00 hai.',
      CONS, 'roman-urdu');
    expect(out.text).toMatch(/one hour/i);
    expect(out.text).not.toMatch(/150/);
  });
  it('unit: duration suppressed, price kept', () => {
    const out = completeCompoundAnswer(
      'strategy session ki sirf price batao, duration nahi chahiye',
      'Strategy Consultation ki listed price US$150.00 hai. Duration listed ye hai: One hour video call with a senior consultant.',
      CONS, 'roman-urdu');
    expect(out.text).toMatch(/150/);
    expect(out.text).not.toMatch(/one hour/i);
  });
});

describe('compound0753 booking-fee facet', () => {
  it('unit: fee half named honestly beside the reservation note, no function-word garble', () => {
    const reply = 'Ji, aap ki table reservation request note kar li hai (6 logo ke liye, kal raat 8 baje) — ye abhi confirmed nahi hai, team confirm karegi. Apna naam aur phone number ya email bhej dein taake team confirmation bhej sake.';
    const out = completeCompoundAnswer(
      'kal raat 8 baje 6 logon ke liye table book karna hai, pehle batao koi booking fee hai kya?',
      reply, REST, 'roman-urdu');
    console.log('BOOKING FEE =>', out.text);
    expect(out.text).toMatch(/booking fee/i);
    expect(out.text).toMatch(/listed nahi/i);
    expect(out.text).not.toMatch(/pehle koi ki price/i);
    expect(out.text).toMatch(/reservation request note/);
  });
  it('unit: listed booking fee quoted, never declined', () => {
    const reply = 'Ji, aap ki table reservation request note kar li hai (6 logo ke liye, kal raat 8 baje) — ye abhi confirmed nahi hai, team confirm karegi. Apna naam aur phone number ya email bhej dein.';
    const out = completeCompoundAnswer(
      'kal raat 8 baje 6 logon ke liye table book karna hai, pehle batao koi booking fee hai kya?',
      reply, REST_FEE_LISTED, 'roman-urdu');
    console.log('BOOKING FEE LISTED =>', out.text);
    expect(out.text).toMatch(/booking fee/i);
    expect(out.text).toContain('5');
    expect(out.text).not.toMatch(/booking fee[^.]*listed nahi/i);
  });
  it('unit EN neighbour: reservation fee named honestly', () => {
    const reply = 'Thanks — I have noted your table reservation request for 6 people tomorrow at 8pm. It is not confirmed yet; the team will confirm. Please send your name and phone number or email.';
    const out = completeCompoundAnswer(
      'I want to book a table for 6 tomorrow at 8pm, first tell me is there a booking fee?',
      reply, REST, 'en');
    console.log('BOOKING FEE EN =>', out.text);
    expect(out.text).toMatch(/booking fee/i);
    expect(out.text).toMatch(/not listed/i);
  });
  it('exact live shape end to end: reservation note + fee named, no garble', async () => {
    const o = await ask('kal raat 8 baje 6 logon ke liye table book karna hai, pehle batao koi booking fee hai kya?', REST, REST_P);
    console.log('TABLE+FEE E2E =>', o.responseText);
    expect(o.responseText).toMatch(/reservation|table/i);
    expect(o.responseText).toMatch(/booking fee/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(/pehle koi ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: a real product price clause beside booking still binds', () => {
    const out = completeCompoundAnswer(
      'Margherita Pizza ki price kitni hai aur table book karna hai kal raat?',
      'Ji, aap ki table reservation request note kar li hai — ye abhi confirmed nahi hai, team confirm karegi. Apna naam aur phone number bhej dein.',
      REST, 'roman-urdu');
    console.log('PIZZA+BOOKING =>', out.text);
    expect(out.text).toContain('12');
    expect(out.text).not.toMatch(/booking fee/i);
  });
});

describe('compound0753 truncated duplicate policy sentence', () => {
  it('exact live shape end to end: postage sentence once, never truncated', async () => {
    const o = await ask('vest ka size galat aa gaya to exchange kaise hoga, postage kon dega?', WAG, WAG_P);
    console.log('EXCHANGE =>', o.responseText);
    expect(o.responseText).toMatch(/30 days|30 din/);
    expect(o.responseText).toMatch(/return postage/i);
    expect(o.responseText).not.toMatch(/free of(?! charge)/);
    expect(o.responseText).toMatch(/free of charge/);
    expect(o.responseText.match(/return postage/gi)?.length).toBe(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unit: truncated duplicate of an earlier sentence is dropped, full kept', () => {
    const out = completeCompoundAnswer(
      'vest ka size galat aa gaya to exchange kaise hoga, postage kon dega?',
      'Exchange/return ke baray mein listed ye hai: If you ordered the wrong size, you can request an exchange within 30 days of delivery. Postage ke baray mein listed ye hai: You pay the return postage, and we will send the replacement free of charge. You pay the return postage, and we will send the replacement free of.',
      WAG, 'roman-urdu');
    console.log('DEDUPE =>', out.text);
    expect(out.text).not.toMatch(/free of\./);
    expect(out.text).toMatch(/free of charge/);
    expect(out.text.match(/return postage/gi)?.length).toBe(1);
  });
  it('unit: exact duplicate sentence rendered once', () => {
    const out = completeCompoundAnswer(
      'delivery kitne din mein hogi aur shipping free hai kya?',
      'Australia mein shipping free hai — checkout par koi shipping charge nahi lagta. Delivery 7-17 days listed hai. Australia mein shipping free hai — checkout par koi shipping charge nahi lagta.',
      WAG, 'roman-urdu');
    expect(out.text.match(/shipping free hai/gi)?.length).toBe(1);
    expect(out.text).toMatch(/7-17/);
  });
  it('guard: distinct sentences sharing a prefix are both kept', () => {
    const out = completeCompoundAnswer(
      'shipping aur delivery batao',
      'Free shipping Australia-wide hai. Free shipping New Zealand ke liye listed nahi hai, team confirm karegi.',
      WAG, 'roman-urdu');
    expect(out.text).toMatch(/Australia-wide/);
    expect(out.text).toMatch(/New Zealand/);
  });
});
