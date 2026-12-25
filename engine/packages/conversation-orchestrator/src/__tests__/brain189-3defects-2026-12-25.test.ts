import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live defects 2026-12-25 (post PR #225 probe), core/generic:
// 1. Variant binding: "vest price and shipping charge?" bound
//    Dog Cooling Vest Harness A$79.95, sahi single vest A$59.95.
//    Head-noun exact match jeetay; harness/pack sirf jab manga jaye.
// 2. Compound doosra hissa: restaurant delivery fee ke sath
//    minimum order EUR 15 miss. Har facet ka jawab lazmi.
// 3. Contradiction: furniture delivery 7-10 din keh kar phir
//    "duration isn't listed". Jawab apni baat na kaate.

const SHIP = '[Shipping Policy] Shipping is free Australia-wide — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days.';
const SHIP_ANSWER = 'Free shipping is listed in Australia — no shipping charge at checkout.';

// Harness record ranked BEFORE the single vest (live shape).
const HARNESS_FIRST = [
  '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness',
  'Price: AUD 79.95',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack',
  'Price: AUD 99.95',
  SHIP,
].join('\n');
const HARNESS_PROSE_FIRST = [
  '[Vest guide] The Dog Cooling Vest Harness is A$79.95. The Dog Cooling Vest is A$59.95.',
  SHIP,
].join('\n');
// Other tenants: jacket / lamp / headphones variant shapes.
const JACKETS = [
  '[Leather Jacket] Product: Leather Jacket',
  'Price: EUR 149.95',
  '[Denim Jacket] Product: Denim Jacket',
  'Price: EUR 79.95',
  '[Shipping Policy] Shipping is EUR 4.95, free on orders over EUR 75.',
].join('\n');
const LAMPS = [
  '[Floor Lamp] Product: Floor Lamp',
  'Price: GBP 129.00',
  '[Table Lamp] Product: Table Lamp',
  'Price: GBP 49.00',
  '[Delivery Policy] Delivery is GBP 29 and takes 7-10 days.',
].join('\n');
const HEADPHONES = [
  '[Noise-Cancelling Wireless Headphones] Product: Noise-Cancelling Wireless Headphones',
  'Price: USD 149.99',
  '[Wireless Headphones] Product: Wireless Headphones',
  'Price: USD 89.99',
  '[Shipping Policy] Shipping is USD 6.99, free on orders over USD 100.',
].join('\n');

const RESTAURANT = [
  '[OliveTable Delivery] We deliver within the city. Delivery charge is EUR 2.95, free on orders over EUR 30. Minimum order for delivery is EUR 15.',
  '[Menu] Margherita Pizza EUR 12.50. Tiramisu EUR 6.50.',
].join('\n');
const FURNITURE = [
  '[CasaLiving Delivery] Furniture delivery costs GBP 29 and takes 7-10 days. Assembly service is available for GBP 49 per item.',
  '[Oak Dining Table] Product: Oak Dining Table',
  'Price: GBP 349.00',
].join('\n');

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, company = 'WagBreeze', type = 'E-commerce') {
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

describe('brain189 defect1: variant head-noun binding', () => {
  it('exact compound, harness first: single vest A$59.95, never harness', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'vest price and shipping charge?', HARNESS_FIRST, 'en', SHIP_ANSWER));
    expect(t).toContain('59.95');
    expect(t).not.toContain('79.95');
    expect(t).not.toContain('99.95');
  });
  it('prose harness sentence first: single vest binds', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'vest price and shipping charge?', HARNESS_PROSE_FIRST, 'en', SHIP_ANSWER));
    expect(t).toContain('59.95');
    expect(t).not.toContain('79.95');
  });
  it('harness asked: harness A$79.95 binds', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'vest harness price and shipping charge?', HARNESS_FIRST, 'en', SHIP_ANSWER));
    expect(t).toContain('79.95');
  });
  it('unseen phrasings bind single vest', () => {
    for (const q of ['cooling vest cost and delivery charge?', 'vest ki price aur shipping charge?']) {
      const t = seg(compoundTwoQuestionCompletion(q, HARNESS_FIRST,
        /ki price/.test(q) ? 'roman-urdu' : 'en', SHIP_ANSWER));
      expect(t, q).toContain('59.95');
      expect(t, q).not.toContain('79.95');
    }
  });
  it('brain exact compound harness-first: A$59.95 + free shipping', async () => {
    const a = await ask('vest price and shipping charge?', HARNESS_FIRST);
    expect(a).toContain('59.95');
    expect(a).not.toContain('79.95');
    expect(a).toMatch(/free shipping|shipping is free/i);
  });
  it('other tenants: named variant binds, bare head gives options or exact', async () => {
    const j = await ask('denim jacket price and shipping charge?', JACKETS, 'Modehaus', 'E-commerce');
    expect(j).toContain('79.95');
    expect(j).not.toContain('149.95');
    const l = await ask('table lamp price and delivery charge?', LAMPS, 'CasaLiving', 'E-commerce');
    expect(l).toContain('49');
    expect(l).not.toContain('129');
    const h = await ask('wireless headphones price and shipping charge?', HEADPHONES, 'VoltEdge', 'E-commerce');
    // Ambiguous: either exact wireless 89.99 alone, or both options named.
    expect(h).toContain('89.99');
    if (h.includes('149.99')) expect(h).toMatch(/noise/i);
  });
  it('bare jacket ambiguous: both options, no silent single bind', async () => {
    const a = await ask('jacket price and shipping charge?', JACKETS, 'Modehaus', 'E-commerce');
    expect(a).toContain('79.95');
    expect(a).toContain('149.95');
  });
});

describe('brain189 defect2: compound minimum order facet', () => {
  it('compound completion: minimum order segment beside delivery fee answer', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'Do you deliver? What is the delivery fee and minimum order?',
      RESTAURANT, 'en',
      'Yes, we deliver. Delivery charge is EUR 2.95, free on orders over EUR 30.'));
    expect(t).toMatch(/minimum/i);
    expect(t).toContain('15');
  });
  it('brain compound: fee + minimum both answered', async () => {
    const a = await ask('Do you deliver? What is the delivery fee and minimum order?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('2.95');
    expect(a).toMatch(/minimum/i);
    expect(a).toContain('15');
  });
  it('unseen: minimum spend phrasing + delivery charge', async () => {
    const a = await ask('delivery charge and minimum spend kitna hai?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('15');
  });
  it('minimum not listed: honest, no invented amount', () => {
    const kb = '[Delivery] Delivery charge is EUR 2.95, free on orders over EUR 30.';
    const t = seg(compoundTwoQuestionCompletion(
      'delivery fee and minimum order?', kb, 'en',
      'Delivery charge is EUR 2.95, free on orders over EUR 30.'));
    expect(t).toMatch(/minimum/i);
    expect(t).toMatch(/not listed|listed nahi/i);
    expect(t).not.toContain('15');
  });
});

describe('brain189 defect3: duration contradiction', () => {
  it('compound: 7-10 days in answer, no duration-not-listed append', () => {
    const c = compoundTwoQuestionCompletion(
      'how long does delivery take and is assembly available?',
      FURNITURE, 'en',
      'Furniture delivery costs GBP 29 and takes 7-10 days. Assembly is GBP 49 per item.');
    const t = seg(c);
    expect(t).not.toMatch(/duration.*not listed|not listed.*duration/i);
  });
  it('brain: delivery duration compound has no self-contradiction', async () => {
    const a = await ask('how long does delivery take and how much is assembly?',
      FURNITURE, 'CasaLiving', 'E-commerce');
    expect(a).toMatch(/7\s*[-–]\s*10/);
    expect(a).not.toMatch(/duration.*not listed|how long.*not listed/i);
  });
  it('duration in KB days quoted when answer lacks it', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'how long does delivery take and what is the delivery charge?',
      FURNITURE, 'en', 'Delivery charge is GBP 29.'));
    expect(t).toMatch(/7\s*[-–]\s*10/);
    expect(t).not.toMatch(/not listed/i);
  });
});
