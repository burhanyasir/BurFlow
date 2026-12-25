import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 17:55 PKT (6e901b7), facet-drop class:
// 1. FURN "sofa ki delivery aur assembly dono ka kharcha batao"
//    -> price+shipping only, assembly facet silently dropped
//    (KB lists assembly GBP 49).
// 2. WAG "kya ye vest Australia mein bani hai? ABN number kya
//    hai?" -> ABN honest, origin facet silently ignored.
// 3. FASH "sab se best selling jacket konsi hai?" -> Denim
//    Jacket presented as the answer (implied ranking), no
//    sales-ranking honesty, plus lead-capture push.
// 4. REST booking flow replied in English to Roman Urdu
//    (covered in saas-api booking-language-1753 tests).
// Rule: every asked facet is answered from this tenant's KB or
// honestly declined for that facet; no invented ranking/origin.

const FURNITURE = [
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00',
  '[CasaLiving Delivery] Furniture delivery costs GBP 29 and takes 7-10 days. Assembly service is available for GBP 49 per item.',
].join('\n');
const FURNITURE_NO_ASSEMBLY = FURNITURE.replace(
  ' Assembly service is available for GBP 49 per item.', '');
const FURNITURE_INSTALL = FURNITURE.replace(
  'Assembly service is available for GBP 49 per item.',
  'Installation service is available for GBP 39 per item.');
const WAG = [
  '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 59.95',
  '[Shipping] Free shipping Australia-wide on all orders. Delivery takes 3-5 business days.',
  '[Refund policy] Wrong-size exchange within 30 days of delivery.',
].join('\n\n');
const WAG_ORIGIN_LISTED = WAG
  + '\n\n[Origin] Made in Vietnam. ABN 12 345 678 901.';
const FASHION = [
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: M | Price: EUR 79.95 | Availability: In stock',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95\nVariant: L | Price: EUR 149.95 | Availability: In stock',
  '[Shipping Policy] Shipping is EUR 4.95, free on orders over EUR 75.',
].join('\n\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, company = 'CasaLiving', type = 'E-commerce') {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: { companyName: company, businessType: type, domain: 'example.com' },
  } as any);
  return out.responseText as string;
}
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;

describe('facet 1753-1: assembly facet in compound ask', () => {
  it('exact live: delivery GBP29 AND assembly GBP49 both', async () => {
    const a = await ask('sofa ki delivery aur assembly dono ka kharcha batao', FURNITURE);
    expect(a).toContain('29');
    expect(a).toMatch(/assembly/i);
    expect(a).toContain('49');
  });
  it('assembly not listed: honest facet beside delivery, never silent', async () => {
    const a = await ask('sofa ki delivery aur assembly dono ka kharcha batao',
      FURNITURE_NO_ASSEMBLY);
    expect(a).toContain('29');
    expect(a).toMatch(/assembly/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toContain('49');
  });
  it('unseen EN: delivery and assembly cost', async () => {
    const a = await ask('what does delivery and assembly cost for the sofa?', FURNITURE);
    expect(a).toContain('29');
    expect(a).toMatch(/assembly/i);
    expect(a).toContain('49');
  });
  it('installation wording binds its listed charge', async () => {
    const a = await ask('sofa ki delivery aur installation ka kharcha batao',
      FURNITURE_INSTALL);
    expect(a).toContain('29');
    expect(a).toMatch(/installation/i);
    expect(a).toContain('39');
  });
  it('completion unit: assembly segment beside shipping-only answer', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'sofa ki delivery aur assembly dono ka kharcha batao', FURNITURE,
      'roman-urdu', 'Fabric Sofa ki price £799.00 hai. Shipping charge GBP 29 hai.'));
    expect(t).toMatch(/assembly/i);
    expect(t).toContain('49');
  });
  it('neighbour: negated assembly stays dropped, price answered', async () => {
    const a = await ask('assembly nahi chahiye, sirf sofa ki price batao', FURNITURE);
    expect(a).toContain('799');
    expect(a).not.toContain('49');
  });
});

describe('facet 1753-2: origin facet beside ABN', () => {
  it('exact live: origin honest AND ABN honest, no Australia-made claim', async () => {
    const a = await ask('kya ye vest Australia mein bani hai? ABN number kya hai?',
      WAG, 'WagBreeze Australia', 'Pet store');
    expect(a).toMatch(/origin|bani|banta|made/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).toMatch(/ABN/);
    expect(a).not.toMatch(/Australia mein bani hai(?!\?)/i);
    expect(a).not.toMatch(/\bABN[:\s]*\d/i);
  });
  it('origin + ABN listed: both quoted from KB', async () => {
    const a = await ask('kya ye vest Australia mein bani hai? ABN number kya hai?',
      WAG_ORIGIN_LISTED, 'WagBreeze Australia', 'Pet store');
    expect(a).toMatch(/Vietnam/);
    expect(a).toMatch(/12 345 678 901/);
  });
  it('unseen EN: made in Australia + ABN', async () => {
    const a = await ask('Is this vest made in Australia? What is your ABN?',
      WAG, 'WagBreeze Australia', 'Pet store');
    expect(a).toMatch(/origin|made/i);
    expect(a).toMatch(/not listed|listed nahi/i);
    expect(a).toMatch(/ABN/);
  });
  it('completion unit: origin segment beside ABN-only answer', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'kya ye vest Australia mein bani hai? ABN number kya hai?', WAG,
      'roman-urdu',
      'ABN number yahan listed nahi hai, is liye main koi number invent nahi karunga.'));
    expect(t).toMatch(/origin|bani|banta/i);
    expect(t).toMatch(/listed nahi/i);
  });
  it('neighbour: ABN alone still honest, no origin lecture needed', async () => {
    const a = await ask('ABN number kya hai?', WAG, 'WagBreeze Australia', 'Pet store');
    expect(a).toMatch(/ABN/);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
});

describe('facet 1753-3: best-selling ranking honesty', () => {
  it('exact live: ranking honesty + listed jacket options, no lead push', async () => {
    const a = await ask('sab se best selling jacket konsi hai?', FASHION, 'Modehaus');
    expect(a).toMatch(/ranking/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).toContain('Denim Jacket');
    expect(a).toContain('Leather Jacket');
    expect(a).not.toMatch(/email ya phone/i);
  });
  it('unseen EN: which jacket is your best seller', async () => {
    const a = await ask('which jacket is your best seller?', FASHION, 'Modehaus');
    expect(a).toMatch(/ranking/i);
    expect(a).toMatch(/not listed|listed nahi/i);
    expect(a).toContain('Denim Jacket');
  });
  it('unseen RU: sab se zyada bikne wali jacket', async () => {
    const a = await ask('sab se zyada bikne wali jacket konsi hai?', FASHION, 'Modehaus');
    expect(a).toMatch(/ranking/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('neighbour: plain price ask untouched, no ranking disclaimer', async () => {
    const a = await ask('denim jacket ki price kya hai?', FASHION, 'Modehaus');
    expect(a).toContain('79.95');
    expect(a).not.toMatch(/ranking/i);
  });
});
