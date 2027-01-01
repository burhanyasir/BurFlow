import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Compound 01:53 PKT 2027-01-01 live defects (class):
 * (1) "5 cooling vest lene hain, total kitna hoga aur buy
 * link bhej dein" shipped the CORRECT total A$259.85
 * (2 x 2-pack A$99.95 + 1 single A$59.95) with NO buy
 * link, only a pet-weight question. The pooled group's
 * display title ("Shop the Cooling Vest") never appears
 * in the equation, which names another pooled record —
 * the verifier bailed before the missing-link repair.
 * A correct equation missing only its asked link keeps
 * its exact total/equation and gains the bound forms'
 * listed link(s); a weight question may follow, never
 * replace the link.
 * (2) "cooling vest XL size ki chest measurement kitne cm
 * hai, aur agar size galat ho jaye to exchange kaise
 * hoga?" shipped the size decline + exact 30-day
 * wrong-size exchange, then a garble name ("Shop the
 * Cooling Vest"), an unasked A$59.95 price, and appended
 * listed-facts dumps (2-pack A$99.95 line + stale
 * "Christmas Sale: A$74.90 … Vest and Bandana 2-Pack").
 * Measurement+exchange compounds never append unrelated
 * product/bundle or stale sale-dated records.
 */
const VEST_LINK = 'https://wagbreeze.store/products/dog-cooling-vest';
const PACK_LINK = 'https://wagbreeze.store/products/dog-cooling-vest-2-pack';
const HAM_LINK = 'https://wagbreeze.store/products/cat-window-hammock';

// Live-shaped: garble page-title records pooled by URL,
// stale Christmas bundle record, exact exchange policy.
const LIVE_KB = [
  `[Shop the Cooling Vest] Product: Shop the Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear] Product: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: ${VEST_LINK}`,
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately) What\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  `[AEDT WagBreeze Australia Cat Window Hammock] Product: AEDT WagBreeze Australia Cat Window Hammock\nPrice: AUD 69.95\nURL: ${HAM_LINK}`,
  '[Returns and exchanges] If you ordered the wrong size, you can request an exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');

// Split-URL forms: the 2-pack lives on its own page.
const SPLIT_KB = [
  `[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nURL: ${VEST_LINK}`,
  `[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nURL: ${PACK_LINK}`,
].join('\n\n');

function ask(message: string, kb: string = LIVE_KB) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' } } as any) as Promise<any>;
}
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const SHOP_GARBLE = /Shop the Cooling|Shop summer cooling Sale/i;

describe('compound0153 multi-buy qty5 buy link (live KB)', () => {
  it('verifier: exact live reply keeps equation, gains both form links before weight question', () => {
    const out = completeCompoundAnswer(
      '5 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      'Paanch ka total A$259.85 hoga — sab se sasta combo 2 × Dog Cooling Vest — Wet, Wring & Wear 2-Pack (A$99.95) aur ek single (A$59.95) hai: A$99.95 + A$99.95 + A$59.95 = A$259.85, paanch alag lene se sasta hai. Order se pehle bas ye confirm kar dein: pet ka weight kitna hai, taake size sahi bheja jaye?',
      LIVE_KB, 'roman-urdu');
    console.log('0153 qty5 verifier =>', out.text);
    expect(out.text).toContain('A$99.95 + A$99.95 + A$59.95 = A$259.85');
    expect(out.text).toMatch(/2-pack [^;]*https:\/\/wagbreeze\.store\/products\/dog-cooling-vest/);
    expect(out.text).toMatch(/single [^;]*https:\/\/wagbreeze\.store\/products\/dog-cooling-vest/);
    expect(out.text.indexOf(VEST_LINK))
      .toBeLessThan(out.text.indexOf('pet ka weight'));
    expect(out.text).not.toMatch(CANNED);
  });
  it('composer: exact live ask = 259.85 + link, no shop garble', async () => {
    const o = await ask('5 cooling vest lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0153 qty5 composer =>', o.responseText);
    expect(o.responseText).toContain('A$259.85');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(SHOP_GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unseen qty6 correct total, no link: 3x2-pack 299.85 gains link', () => {
    const out = completeCompoundAnswer(
      '6 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      'Chhe ka total A$299.85 hoga — sab se sasta combo 3 × Dog Cooling Vest 2-Pack (A$99.95) hai: A$99.95 + A$99.95 + A$99.95 = A$299.85. Size confirm kar dein?',
      LIVE_KB, 'roman-urdu');
    console.log('0153 qty6 verifier =>', out.text);
    expect(out.text).toContain('A$299.85');
    expect(out.text).toContain(VEST_LINK);
  });
  it('unseen qty4 composer: 2x2-pack 199.90 + link, no garble', async () => {
    const o = await ask('4 cooling vest lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0153 qty4 composer =>', o.responseText);
    expect(o.responseText).toContain('A$199.90');
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).not.toMatch(SHOP_GARBLE);
  });
  it('unseen split-URL forms qty3: both form links ship', () => {
    const out = completeCompoundAnswer(
      '3 cooling vest lene hain, total kitna hoga aur buy link bhej dein',
      'Teen ka total A$159.90 hoga — 2-pack + single Dog Cooling Vest hai: A$99.95 + A$59.95 = A$159.90. Pet ka weight bata dein?',
      SPLIT_KB, 'roman-urdu');
    console.log('0153 split qty3 verifier =>', out.text);
    expect(out.text).toContain('A$159.90');
    expect(out.text).toContain(PACK_LINK);
    expect(out.text).toContain(VEST_LINK);
  });
  it('guard compound0053 qty3+2 hammock still exact + both links', async () => {
    const o = await ask('3 cooling vest aur 2 cat hammock lene hain, total kitna hoga aur buy link bhej dein');
    console.log('0153 guard 3+2 composer =>', o.responseText);
    expect(o.responseText).toContain('A$159.90');
    expect(o.responseText).toContain('A$139.90');
    expect(o.responseText).toMatch(/total A\$299\.80/i);
    expect(o.responseText).toContain(VEST_LINK);
    expect(o.responseText).toContain(HAM_LINK);
    expect(o.responseText).not.toMatch(SHOP_GARBLE);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound0153 size measurement + exchange (live KB)', () => {
  const ASK = 'cooling vest XL size ki chest measurement kitne cm hai, aur agar size galat ho jaye to exchange kaise hoga?';
  it('verifier: exact live reply drops dump/stale sale/unasked price, cleans name, keeps decline+exchange', () => {
    const out = completeCompoundAnswer(ASK,
      "Shop the Cooling Vest ke size/lambai/chorai (dimensions) yahan listed nahi hain, is liye main andaza nahi lagaunga. Listed price A$59.95 hai. Team se confirm karwa dun? Exchange/return ke baray mein listed ye hai: If you ordered the wrong size, you can request an exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. Listed ye hai: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear 2-pack A$99.95 (A$49.98/vest). Listed ye hai: Description: Christmas Sale: A$74.90 (A$84.90 bought separately) What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.",
      LIVE_KB, 'roman-urdu');
    console.log('0153 size+exch verifier =>', out.text);
    expect(out.text).toMatch(/^Cooling Vest ke size/);
    expect(out.text).toContain('listed nahi hain');
    expect(out.text).toContain('exchange within 30 days of delivery');
    expect(out.text).toContain('replacement free of charge');
    expect(out.text).not.toMatch(/Christmas|74\.90|99\.95|59\.95|Listed ye hai|Bandana/);
    expect(out.text).not.toMatch(SHOP_GARBLE);
    expect(out.text).not.toMatch(CANNED);
  });
  it('composer: exact live ask, clean name, decline+exchange, no dump/price', async () => {
    const o = await ask(ASK);
    console.log('0153 size+exch composer =>', o.responseText);
    expect(o.responseText).not.toMatch(SHOP_GARBLE);
    expect(o.responseText).toContain('30 days');
    expect(o.responseText).not.toMatch(/Christmas|74\.90|99\.95|59\.95|Listed ye hai/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unseen EN measurement+exchange dump stripped the same way', () => {
    const out = completeCompoundAnswer(
      'What is the chest measurement in cm for the XL cooling vest, and how does exchange work if the size is wrong?',
      'The dimensions for Shop the Cooling Vest are not listed here, so I will not guess them. Listed price A$59.95 hai. Exchange/return ke baray mein listed ye hai: If you ordered the wrong size, you can request an exchange within 30 days of delivery. Listed ye hai: Description: Christmas Sale: A$74.90 (A$84.90 bought separately) What\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      LIVE_KB, 'en');
    console.log('0153 size+exch EN verifier =>', out.text);
    expect(out.text).toContain('not listed');
    expect(out.text).toContain('exchange within 30 days');
    expect(out.text).not.toMatch(/Christmas|74\.90|59\.95|Listed ye hai|Shop the/);
  });
  it('guard: listed measurement answer beside exchange is kept', () => {
    const out = completeCompoundAnswer(ASK,
      'Cooling Vest XL size ki chest measurement 55-60 cm listed hai. Exchange/return ke baray mein listed ye hai: If you ordered the wrong size, you can request an exchange within 30 days of delivery. Listed ye hai: Description: Christmas Sale: A$74.90 (A$84.90 bought separately) What\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      LIVE_KB, 'roman-urdu');
    console.log('0153 listed-measurement guard =>', out.text);
    expect(out.text).toContain('55-60 cm');
    expect(out.text).toContain('exchange within 30 days');
    expect(out.text).not.toMatch(/Christmas|74\.90/);
  });
  it('guard: price explicitly asked beside measurement+exchange is kept', () => {
    const out = completeCompoundAnswer(
      'cooling vest XL size ki chest measurement kitne cm hai, price kitni hai, aur agar size galat ho jaye to exchange kaise hoga?',
      'Cooling Vest ke size/lambai/chorai (dimensions) yahan listed nahi hain, is liye main andaza nahi lagaunga. Listed price A$59.95 hai. Exchange/return ke baray mein listed ye hai: If you ordered the wrong size, you can request an exchange within 30 days of delivery.',
      LIVE_KB, 'roman-urdu');
    console.log('0153 price-asked guard =>', out.text);
    expect(out.text).toContain('A$59.95');
    expect(out.text).toContain('exchange within 30 days');
  });
});
