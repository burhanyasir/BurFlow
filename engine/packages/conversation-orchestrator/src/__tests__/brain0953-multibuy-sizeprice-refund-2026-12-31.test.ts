import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { extractProductCards, correctNamedPriceHeadline, verticalDetailCompletion } from '../advanced-sales';

/**
 * Brain0953 (09:53 PKT 2026-12-31 live probe, backend aa53923):
 * 1. WAG "2 cooling vests aur 1 cat hammock khareedna hai, total
 *    batao aur buy link do" -> bound "2 x Cooling Bandana Bundle
 *    A$84.90 + AEDT WagBreeze Australia Cat Window Hammock
 *    A$69.95 = A$239.75", no link. Correct: vest 2-pack A$99.95
 *    + hammock A$69.95 = A$169.90 with links. The 0753 qty-1
 *    fix is in this branch; qty-2 multi-item must bind each
 *    named item to its own catalogue record (pack optimisation
 *    per item), never a bundle/bandana neighbour or a sentence
 *    fragment, and carry buy links.
 * 2. WAG size+price for a 30kg dog -> "Dog Cooling Vest —
 *    2-Pack ki price A$49.98 hai" (per-vest derived amount
 *    quoted as the price; listed single A$59.95, 2-pack
 *    A$99.95). Size honesty was good and stays; the price half
 *    must quote listed form prices only.
 * 4. Consultant refund-if-no-benefit -> faulty/damaged-ITEM
 *    commerce template. Service verticals get service refund
 *    wording, honest decline when no guarantee is listed.
 */
const WAG = [
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately) What\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nPrice: AUD 74.90\nVariant: M | Price: AUD 74.90 | Availability: In stock\nURL: https://wagbreeze.store/products/cooling-vest-bandana-bundle',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[2-pack value] Dog Cooling Vest 2-Pack A$99.95 for two vests — that works out to A$49.98 per vest.',
  '[Cooling Vest sizes] Dog Cooling Vest sizes: XS, S, M, L, XL. Check the size guide on the product page for the best fit.',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Sale] Christmas Sale ends 31 December 23:59 AEDT WagBreeze Australia Cat Window Hammock A$69.95.',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
  '[Exchange policy] If you ordered the wrong size, you can request an exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n\n');

const CONS = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call.',
  '[Booking policy] Consultations can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');

const WAG_P: any = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };
const CONS_P: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consulting', industry: 'Business consultant' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('brain0953 qty-2 multi-item basket binding', () => {
  it('exact live shape: 2 vests + 1 hammock = 2-pack + hammock 169.90 + links, no bandana bundle', async () => {
    const out = await ask(
      'mujhe 2 cooling vests aur 1 cat hammock khareedna hai, total batao aur buy link do',
      WAG, WAG_P);
    console.log('2VEST+HAMMOCK =>', out.responseText);
    expect(out.responseText).toContain('A$169.90');
    expect(out.responseText).toContain('A$99.95');
    expect(out.responseText).toContain('A$69.95');
    expect(out.responseText).not.toMatch(/239\.75|84\.90|Bandana Bundle|AEDT/);
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('neighbour qty 3 vests + hammock = 159.90 + 69.95 = 229.85', async () => {
    const out = await ask(
      'mujhe 3 cooling vests aur 1 cat hammock khareedna hai, total batao aur buy link do',
      WAG, WAG_P);
    console.log('3VEST+HAMMOCK =>', out.responseText);
    expect(out.responseText).toContain('A$229.85');
    expect(out.responseText).not.toMatch(/Bandana Bundle|AEDT/);
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('neighbour EN: buy two cooling vests and one cat hammock', async () => {
    const out = await ask(
      'I want to buy 2 cooling vests and 1 cat hammock, tell me the total and give me the buy link',
      WAG, WAG_P);
    console.log('EN 2VEST+HAMMOCK =>', out.responseText);
    expect(out.responseText).toContain('A$169.90');
    expect(out.responseText).not.toMatch(/239\.75|Bandana Bundle|AEDT/);
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });
  it('guard qty 1 + 1 still single total 129.90 (0753)', async () => {
    const out = await ask(
      'mujhe 1 cooling vest aur 1 cat hammock khareedna hai, total batao aur buy link do',
      WAG, WAG_P);
    console.log('1VEST+HAMMOCK =>', out.responseText);
    expect(out.responseText).toContain('A$129.90');
    expect(out.responseText).not.toMatch(/Bandana Bundle|AEDT/);
  });
});

describe('brain0953 size question price binding', () => {
  it('exact live shape: 30kg dog size + price quotes listed single, never 49.98 as price', async () => {
    const out = await ask(
      'mera dog 30kg ka hai, konsa vest size sahi rahega aur price kya hai?',
      WAG, WAG_P);
    console.log('SIZE30 =>', out.responseText);
    expect(out.responseText).toContain('A$59.95');
    expect(out.responseText).not.toMatch(/price A\$49\.98|49\.98 hai/);
    expect(out.responseText).toMatch(/size chart|size guide|exact size|chest/i);
  });
  it('neighbour EN: 12kg dog, which size and what price', async () => {
    const out = await ask(
      'My dog is 12kg, which vest size is right and what is the price?',
      WAG, WAG_P);
    console.log('SIZE12 EN =>', out.responseText);
    expect(out.responseText).toContain('A$59.95');
    expect(out.responseText).not.toMatch(/price is A\$49\.98|49\.98 per vest is the price/i);
  });
  it('guard: plain vest price still 59.95 single', async () => {
    const out = await ask('cooling vest ki price kya hai?', WAG, WAG_P);
    console.log('VEST PRICE =>', out.responseText);
    expect(out.responseText).toContain('59.95');
    expect(out.responseText).not.toMatch(/price A\$49\.98/);
  });
});

describe('brain0953 consultant service refund wording', () => {
  it('exact live shape: no-benefit refund, service wording, no item/damage', async () => {
    const out = await ask(
      'agar strategy session se faida na hua tu paisay wapas milenge kya?',
      CONS, CONS_P);
    console.log('CONS REFUND =>', out.responseText);
    expect(out.responseText).not.toMatch(/faulty|damaged|item/i);
    expect(out.responseText).toMatch(/refund|paisay wapas|guarantee|garanti/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|confirm/i);
  });
  it('neighbour EN: money back if session does not help', async () => {
    const out = await ask(
      'If the strategy session does not help my business, can I get my money back?',
      CONS, CONS_P);
    console.log('CONS REFUND EN =>', out.responseText);
    expect(out.responseText).not.toMatch(/faulty|damaged item/i);
    expect(out.responseText).toMatch(/refund|money back|guarantee/i);
  });
  it('guard: commerce tenant faulty item still gets item wording', async () => {
    const out = await ask(
      'agar vest faulty nikla tu refund milega kya?',
      WAG, WAG_P);
    console.log('WAG FAULTY =>', out.responseText);
    expect(out.responseText).toMatch(/faulty|refund|exchange/i);
  });
});


describe('brain0953 completer basket (typed fallback + pack optimisation)', () => {
  const MSG = 'mujhe 2 cooling vests aur 1 cat hammock khareedna hai, total batao aur buy link do';
  const CANNED = 'Ye tafseel mere paas yahan listed nahi hai.';
  it('full KB, canned answer: pack total + links, never bundle dump/bandana', () => {
    const out = verticalDetailCompletion(MSG, WAG, 'roman-urdu' as any, CANNED);
    console.log('COMPLETER FULL =>', out?.replace);
    expect(out?.replace).toContain('169.90');
    expect(out?.replace).toMatch(/2-Pack/);
    expect(out?.replace).not.toMatch(/Bandana|84\.90|AEDT|239\.75/);
    expect(out?.replace).toContain('https://wagbreeze.store/products/dog-cooling-vest');
    expect(out?.replace).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('subset without pack record: clean labels, singles total, honest no-link', () => {
    const subset = [
      '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately) What\'s included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.',
      '[Sale] Christmas Sale ends 31 December 23:59 AEDT WagBreeze Australia Cat Window Hammock A$69.95.',
      '[Cooling Vest] Dog Cooling Vest A$59.95 for one vest.',
    ].join('\n\n');
    const out = verticalDetailCompletion(MSG, subset, 'roman-urdu' as any, CANNED);
    console.log('COMPLETER SUBSET =>', out?.replace);
    expect(out?.replace).toContain('189.85');
    expect(out?.replace).toContain('Cat Window Hammock');
    expect(out?.replace).not.toMatch(/Bandana Bundle|AEDT|84\.90/);
  });
  it('typed total already stated: completer never replaces it', () => {
    const out = verticalDetailCompletion(MSG, WAG, 'roman-urdu' as any,
      'Total A$169.90 hoga — Dog Cooling Vest 2-Pack A$99.95 + Cat Window Hammock A$69.95.');
    expect(out).toBeNull();
  });
});

describe('brain0953 headline guard single-form binding', () => {
  it('pack amount headlining a plain price ask is corrected to single', () => {
    const cards = extractProductCards(WAG, 96);
    const out = correctNamedPriceHeadline(
      'Dog Cooling Vest ki price A$99.95 hai.', cards,
      'cooling vest ki price kya hai?', 'roman-urdu' as any);
    expect(out).toContain('A$59.95');
    expect(out).not.toContain('99.95');
  });
  it('per-vest amount headlining size+price is corrected, size honesty kept', () => {
    const cards = extractProductCards(WAG, 96);
    const out = correctNamedPriceHeadline(
      'Dog Cooling Vest — 2-Pack ki price A$49.98 hai. Mere paas published size chart nahi hai, exact size listed nahi hai.',
      cards,
      'mera dog 30kg ka hai, konsa vest size sahi rahega aur price kya hai?',
      'roman-urdu' as any);
    console.log('HEADLINE49 =>', out);
    expect(out).toContain('A$59.95');
    expect(out).not.toContain('49.98');
    expect(out).toMatch(/size chart/);
  });
  it('guard: explicit 2-pack ask still headlines the pack price', async () => {
    const out = await ask('cooling vest ka 2-pack kitne ka hai?', WAG, WAG_P);
    console.log('PACK ASK =>', out.responseText);
    expect(out.responseText).toContain('99.95');
  });
});

describe('brain0953 service refund neighbours', () => {
  it('dentist treatment outcome refund: service wording, no item', async () => {
    const dent = [
      '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450.00\nDetails: Single-root tooth, may need two visits.',
      '[Opening hours and appointments] Appointments can be requested through this chat; our team confirms the exact time.',
    ].join('\n\n');
    const out = await ask(
      'agar root canal treatment se faida na hua tu paisay wapas milenge kya?',
      dent, { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' });
    console.log('DENT REFUND =>', out.responseText);
    expect(out.responseText).not.toMatch(/faulty|damaged|item/i);
    expect(out.responseText).toMatch(/refund|paisay wapas|guarantee/i);
  });
});
