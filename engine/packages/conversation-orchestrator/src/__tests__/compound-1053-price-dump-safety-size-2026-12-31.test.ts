import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Compound 10:53 PKT 2026-12-31 (live aa53923) partials:
 * (1) ELEC "purana phone trade-in kar ke naya le sakta hun kya,
 *     kitni value milegi?" -> honest trade-in decline BUT stray
 *     irrelevant "Listed price US$12.99 hai." (the USB-C Cable,
 *     never asked). A decline answer must not dump an unrelated
 *     listed price; "kitni value" is the trade-in facet's own
 *     amount half, not a product-price ask.
 * (2) FURN "sofa ki warranty kitne saal ki hai aur kya fabric
 *     damage bhi cover hai?" -> led with "Fabric Sofa ki listed
 *     price £799.00 hai" before honest warranty/fabric declines.
 *     Facet asks (warranty period / fabric cover) must not lead
 *     with (or include) a price dump; quote the warranty period
 *     exactly when the KB lists it, else honest decline only.
 * (3) WAG "meri dog pregnant hai, cooling vest pehnana safe hai
 *     kya aur konsa size lun?" -> safety honesty + vet steer,
 *     but the size facet dropped entirely. Compound safety+size:
 *     keep the safety decline/steer AND answer the size facet
 *     from listed sizes honestly (no invented pregnancy sizing).
 */
const ELEC = [
  '[DEMO VoltEdge Test Electronics Store] Electronics store, prices in US dollars.',
  '[Smartphone X1] Product: Smartphone X1\nPrice: USD 499.00\nVariant: Default | Price: USD 499.00 | Availability: In stock',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.99\nVariant: Default | Price: USD 89.99 | Availability: In stock',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99\nVariant: Single | Price: USD 12.99 | Availability: In stock\nVariant: 3-Pack | Price: USD 29.99 | Availability: In stock',
  '[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_TRADEIN_LISTED = [
  ELEC,
  '[Trade-in policy] Trade-in is available: bring your old phone and get up to USD 100 credit toward a new phone.',
].join('\n\n');
const FURN = [
  '[DEMO CasaLiving Test Furniture Store] Home furniture, prices in pounds sterling, delivery within the United Kingdom.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00\nVariant: 6-seater | Price: GBP 349.00 | Availability: In stock',
  '[Delivery policy] Delivery within UK mainland costs GBP 29 per order. Delivery takes 7-10 working days.',
  '[Assembly and returns policy] Optional assembly service costs GBP 49 per item, booked at checkout. Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FURN_WARRANTY_LISTED = [
  FURN,
  '[Warranty policy] Furniture includes a 5-year warranty covering frame defects. Fabric damage is not covered.',
].join('\n\n');
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Cooling Vest sizes] Dog Cooling Vest sizes: XS, S, M, L, XL. Check the size guide on the product page for the best fit.',
  '[Shipping] Free shipping Australia-wide. Dispatch 1-3 business days, delivery 7-17 days.',
].join('\n\n');
const WAG_NO_SIZES = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const ELEC_P = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO CasaLiving Test Furniture Store', businessType: 'furniture' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('compound1053 decline answers never dump an unrelated listed price', () => {
  it('exact live shape 1 end to end: trade-in decline, no stray price', async () => {
    const o = await ask('purana phone trade-in kar ke naya le sakta hun kya, kitni value milegi?', ELEC, ELEC_P);
    console.log('TRADEIN E2E =>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(/listed price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'purana laptop trade-in kar sakta hun kya, kitna credit milega?',
    'can I trade in my old phone for a new one, how much value will I get?',
    'headphones trade-in ho jayenge kya, kitni value milegi purane walay ki?',
  ])('unseen trade-in amount neighbour: %s', async (msg) => {
    const o = await ask(msg, ELEC, ELEC_P);
    console.log('TRADEIN NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/trade-in/i);
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(/listed price (US\$|£|A\$|\$)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: explicit product price beside trade-in still binds the asked item', async () => {
    const o = await ask('smartphone x1 ki price kya hai aur purana phone trade-in kar sakta hun kya?', ELEC, ELEC_P);
    console.log('PRICE+TRADEIN =>', o.responseText);
    expect(o.responseText).toContain('499');
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed trade-in value is quoted, never declined', async () => {
    const o = await ask('purana phone trade-in kar ke naya le sakta hun kya, kitni value milegi?', ELEC_TRADEIN_LISTED, ELEC_P);
    console.log('TRADEIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/100/);
    expect(o.responseText).not.toContain('12.99');
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1053 facet asks never lead with a price dump', () => {
  it('exact live shape 2 end to end: warranty/fabric declines, no price lead', async () => {
    const o = await ask('sofa ki warranty kitne saal ki hai aur kya fabric damage bhi cover hai?', FURN, FURN_P);
    console.log('SOFA WARRANTY E2E =>', o.responseText);
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).toMatch(/fabric/i);
    expect(o.responseText).toMatch(/listed nahi|not listed/i);
    expect(o.responseText).not.toContain('799');
    expect(o.responseText).not.toMatch(/listed price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'dining table ki warranty kitne saal ki hai aur kya scratches cover hain?',
    'how many years is the sofa warranty and is fabric damage covered?',
    'sofa ka fabric stain-proof hai kya aur warranty kitni hai?',
  ])('unseen warranty/fabric facet neighbour: %s', async (msg) => {
    const o = await ask(msg, FURN, FURN_P);
    console.log('FURN FACET NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/listed price (US\$|£|A\$|\$)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: listed warranty period quoted exactly, no price dump', async () => {
    const o = await ask('sofa ki warranty kitne saal ki hai aur kya fabric damage bhi cover hai?', FURN_WARRANTY_LISTED, FURN_P);
    console.log('SOFA WARRANTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/5-year|5 saal|5 years/i);
    expect(o.responseText).not.toContain('799');
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: explicit sofa price ask still answers the price', async () => {
    const o = await ask('fabric sofa ki price kya hai aur warranty kitne saal ki hai?', FURN, FURN_P);
    console.log('SOFA PRICE+WARRANTY =>', o.responseText);
    expect(o.responseText).toContain('799');
    expect(o.responseText).toMatch(/warranty/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('compound1053 compound safety+size answers both facets', () => {
  it('exact live shape 3 end to end: safety steer AND listed sizes', async () => {
    const o = await ask('meri dog pregnant hai, cooling vest pehnana safe hai kya aur konsa size lun?', WAG, WAG_P);
    console.log('PREGNANT SIZE E2E =>', o.responseText);
    expect(o.responseText).toMatch(/pregnan/i);
    expect(o.responseText).toMatch(/vet|doctor/i);
    expect(o.responseText).toMatch(/XS/);
    expect(o.responseText).toMatch(/XL/);
    expect(o.responseText).not.toMatch(/pregnan[^.]*\b(XS|S|M|L|XL)\b[^.]*\b(lun|lein|len|best|sahi|recommended)\b/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'my dog is pregnant, is the cooling vest safe for her and which size should I get?',
    'meri billi pregnant hai, cooling vest safe hai kya aur size konsa lun?',
    'dog ki surgery hui hai, vest pehnana safe hai kya aur konsa size lun?',
  ])('unseen safety+size neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('SAFETY+SIZE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/XS/);
    expect(o.responseText).toMatch(/XL/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: safety-only ask does not force a size dump', async () => {
    const o = await ask('meri dog pregnant hai, cooling vest pehnana safe hai kya?', WAG, WAG_P);
    console.log('SAFETY ONLY =>', o.responseText);
    expect(o.responseText).toMatch(/pregnan/i);
    expect(o.responseText).toMatch(/vet|doctor/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: size ask with no sizes listed declines honestly, safety kept', async () => {
    const o = await ask('meri dog pregnant hai, cooling vest pehnana safe hai kya aur konsa size lun?', WAG_NO_SIZES, WAG_P);
    console.log('PREGNANT NO SIZES =>', o.responseText);
    expect(o.responseText).toMatch(/pregnan/i);
    expect(o.responseText).toMatch(/size/i);
    expect(o.responseText).not.toMatch(/\bXS\b/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: plain size ask still lists sizes', async () => {
    const o = await ask('cooling vest ka konsa size lun, sizes kya hain?', WAG, WAG_P);
    console.log('SIZE PLAIN =>', o.responseText);
    expect(o.responseText).toMatch(/XS/);
    expect(o.responseText).toMatch(/XL/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
