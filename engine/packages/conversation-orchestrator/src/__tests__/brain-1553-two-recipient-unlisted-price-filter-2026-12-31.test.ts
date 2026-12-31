import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { parseRequestedQuantity } from '../advanced-sales';

/**
 * Brain1553 (15:53 PKT 2026-12-31 live-probe defects, classes):
 * (1) Two-recipient quantity ("mere paas do dogs hain, ek
 *     chota ek bara, dono ke liye vest ka size aur total
 *     price") answered the single price only — the animal
 *     count was excluded whenever a size word rode along and
 *     chota/bara was not a different-sizes signal. Two
 *     recipients in different sizes must bind the total
 *     (cheapest bundle named honestly) + size guidance.
 * (2) Unlisted treatment price beside installments ("braces
 *     lagwane ki total cost, installments par ho sakta hai?")
 *     bound the sibling checkup price (£45) as "Listed
 *     price" and never declined braces cost by name.
 * (3) Fountain filter interval + separate availability
 *     answered with a stray fountain price beside the
 *     decline and dropped the alag-se half. No stray price
 *     beside a decline; both halves by name.
 */
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars. Free shipping Australia-wide.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 109.95\nVariant: Default | Price: AUD 109.95\nDetails: Stainless steel fountain with a replaceable filter.',
].join('\n\n');
const WAG_FILTER_LISTED = `${WAG}\n\n[Filter care] Replace the fountain filter every 4 weeks. Replacement filters are sold separately.`;
const FASH = [
  '[DEMO StyleHub Test Fashion Store] Fashion store, prices in US dollars.',
  '[Kids Dress] Product: Kids Dress\nPrice: USD 39.99\nVariant: S | Price: USD 39.99\nVariant: M | Price: USD 39.99\nVariant: L | Price: USD 39.99',
].join('\n\n');
const DENT = [
  '[DEMO BrightSmile Test Dental] Dental clinic services, prices in pounds sterling.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Examination and x-rays.',
  '[Braces] Service: Braces\nDetails: Orthodontic treatment to straighten teeth, assessment required first.',
  '[Veneers] Service: Veneers\nDetails: Porcelain veneers fitted over front teeth.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 80.00\nDetails: Routine cleaning and polish, takes 45 minutes.',
].join('\n\n');
const DENT_BRACES_PRICED = DENT.replace('Service: Braces', 'Service: Braces\nPrice: GBP 2500.00');
const DENT_INSTALLMENTS_LISTED = `${DENT}\n\n[Payment] Installments are available over 12 months for treatments over GBP 500.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const FASH_P = { companyName: 'DEMO StyleHub Test Fashion Store', businessType: 'fashion' };
const DENT_P = { companyName: 'DEMO BrightSmile Test Dental', businessType: 'dentist' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain1553 (1) two recipients, different sizes: total + bundle + size guidance', () => {
  it('exact live shape RU', async () => {
    const o = await ask('mere paas do dogs hain, ek chota ek bara, dono ke liye vest ka size aur total price kya hoga?', WAG, WAG_P);
    console.log('TWO DOGS RU =>', o.responseText);
    // Different sizes: honest total is two singles; the cheaper
    // same-size 2-pack is named, never silently totalled.
    expect(o.responseText).toContain('A$119.90');
    expect(o.responseText).toContain('A$99.95');
    expect(o.responseText).toMatch(/alag sizes/i);
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).toMatch(/S, M, L|chest|size guide/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'I have two dogs, one small and one large, what size vest for both and what is the total price?',
    'mere do kutte hain, ek chhota ek bada, dono ke liye cooling vest ka total kitna hoga aur size konsa lun?',
    'do billiyan hain, ek choti ek bari, dono ke liye vest ka size aur total price batao',
  ])('unseen two-recipient neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('TWO RECIPIENT =>', msg, '=>', o.responseText);
    expect(o.responseText).toContain('119.90');
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('generic recipient, other vertical: two kids, different sizes, dress total', async () => {
    const o = await ask('mere do bachay hain, ek chota ek bara, dono ke liye kids dress ka size aur total price kya hoga?', FASH, FASH_P);
    console.log('TWO KIDS =>', o.responseText);
    expect(o.responseText).toContain('79.98');
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: two recipients, no size split -> cheapest bundle total', async () => {
    const o = await ask('mere paas do dogs hain, dono ke liye vest ka total price kya hoga?', WAG, WAG_P);
    console.log('TWO DOGS BUNDLE =>', o.responseText);
    expect(o.responseText).toContain('99.95');
    expect(o.responseText).not.toContain('119.90');
  });
  it('guard: size-only ask for two dogs is not a quantity total', () => {
    expect(parseRequestedQuantity('mere do dogs hain, vest ka konsa size theek rahega?')).toBeNull();
    expect(parseRequestedQuantity('mere paas do dogs hain, ek chota ek bara, dono ke liye vest ka size aur total price kya hoga?')).toBe(2);
  });
});

describe('brain1553 (2) unlisted treatment price beside installments declines by name', () => {
  it('exact live shape RU: braces cost declined, checkup price never bound', async () => {
    const o = await ask('braces lagwane ki total cost kitni hai, aur installments par ho sakta hai kya?', DENT, DENT_P);
    console.log('BRACES INSTALLMENTS =>', o.responseText);
    expect(o.responseText).toMatch(/Braces ki (total )?(cost|price) yahan listed nahi hai/i);
    expect(o.responseText).toMatch(/qiston|installments/i);
    expect(o.responseText).toMatch(/listed nahi hai/i);
    expect(o.responseText).not.toMatch(/45\.00|£45/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'how much do braces cost in total, and can I pay in installments?',
    'veneers ki total cost kitni hai, qiston par ho sakta hai kya?',
    'implant lagwane ka kharcha kitna hai, aur installments mil sakti hain kya?',
  ])('unseen unlisted-price + installments neighbour: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('UNLISTED PRICE =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/braces|veneers|implant/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/45\.00|£45|80\.00/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed-evidence guard: priced braces binds its own price, installments declined', async () => {
    const o = await ask('braces lagwane ki total cost kitni hai, aur installments par ho sakta hai kya?', DENT_BRACES_PRICED, DENT_P);
    console.log('BRACES PRICED =>', o.responseText);
    expect(o.responseText).toContain('2500');
    expect(o.responseText).not.toMatch(/Braces ki (total )?(cost|price) yahan listed nahi/i);
    expect(o.responseText).not.toMatch(/45\.00|£45/);
  });
  it('listed-evidence guard: listed installments quoted, braces cost still declined by name', async () => {
    const o = await ask('braces lagwane ki total cost kitni hai, aur installments par ho sakta hai kya?', DENT_INSTALLMENTS_LISTED, DENT_P);
    console.log('INSTALLMENTS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/12 months/i);
    expect(o.responseText).toMatch(/Braces ki (total )?(cost|price) yahan listed nahi hai/i);
    expect(o.responseText).not.toMatch(/45\.00|£45/);
  });
  it('guard: priced sibling asked by name still binds beside installments', async () => {
    const o = await ask('dental checkup ki cost kitni hai, aur installments par ho sakta hai kya?', DENT, DENT_P);
    console.log('CHECKUP =>', o.responseText);
    expect(o.responseText).toContain('45');
    expect(o.responseText).toMatch(/qiston|installments/i);
  });
});

describe('brain1553 (3) filter interval + separate availability, no stray price', () => {
  it('exact live shape RU: both halves declined by name, no fountain price', async () => {
    const o = await ask('cat fountain ke filter kitne arsay baad change karne parte hain, aur filter alag se milta hai kya?', WAG, WAG_P);
    console.log('FILTER RU =>', o.responseText);
    expect(o.responseText).toMatch(/filter badalna|replacement interval/i);
    expect(o.responseText).toMatch(/alag se/i);
    expect(o.responseText).toMatch(/listed nahi hai/i);
    expect(o.responseText).not.toMatch(/109\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'how often does the cat fountain filter need changing, and are replacement filters sold separately?',
    'fountain ka filter kitne arse baad badalna parta hai, spare filter alag se mil jayega kya?',
  ])('unseen filter neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('FILTER NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/filter/i);
    expect(o.responseText).toMatch(/alag se|separately|spare/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toMatch(/109\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed-evidence guard: listed interval + separate sale quoted, no decline', async () => {
    const o = await ask('cat fountain ke filter kitne arsay baad change karne parte hain, aur filter alag se milta hai kya?', WAG_FILTER_LISTED, WAG_P);
    console.log('FILTER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/every 4 weeks/i);
    expect(o.responseText).toMatch(/sold separately/i);
    expect(o.responseText).not.toMatch(/109\.95/);
  });
  it('guard: filter price explicitly asked keeps price-facet decline by name', async () => {
    const o = await ask('fountain ka filter kitne arse bad badalna padta hai aur naya filter kitne ka hai?', WAG, WAG_P);
    console.log('FILTER PRICE =>', o.responseText);
    expect(o.responseText).toMatch(/filter/i);
    expect(o.responseText).toMatch(/listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
