import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 17:53 PKT (PR #228 6e901b7): ELEC demo
// typed "keyboard ki warranty hai? aur delivery charges kitne
// hain?" -> warranty answered, delivery facet only said free
// above USD 100; the listed base charge (USD 6.99) was silently
// dropped. Charge-facet class, core/generic for every tenant:
// a delivery/shipping CHARGE ask is covered only by the listed
// base charge, unconditional free, or a facet-named honest
// "charge not listed" beside the free-over threshold. A
// threshold alone never covers a charge ask, and no charge is
// ever invented.

const ELEC = [
  '[Mechanical Keyboard] Product: Mechanical Keyboard\nPrice: USD 49.99\nAvailability: In stock',
  '[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_NO_BASE = ELEC.replace(
  'Shipping within the United States costs USD 6.99 flat per order. ', '');
const FASHION = [
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95',
  '[Warranty] Every jacket includes a 2-year warranty on stitching.',
  '[Shipping Policy] Shipping is EUR 4.95, free on orders over EUR 75. Delivery takes 3-5 days.',
].join('\n');
const FASHION_NO_BASE = FASHION.replace('Shipping is EUR 4.95, free', 'Shipping is free');
const FURNITURE = [
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00',
  '[CasaLiving Delivery] Furniture delivery costs GBP 29 and takes 7-10 days. Assembly service is available for GBP 49 per item.',
].join('\n');
const WAG = [
  '[Cooling Vest] Product: Dog Cooling Vest\nPrice: A$59.95',
  '[Shipping policy] Free shipping Australia-wide — no shipping charge at checkout. Orders are dispatched within 1-3 business days.',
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
async function ask(message: string, kb: string, company = 'VoltEdge') {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb),
    businessProfile: { companyName: company, businessType: 'E-commerce', domain: 'example.com' },
  } as any);
  return out.responseText as string;
}
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;

describe('delivery-charge facet: compound warranty + charges', () => {
  it('exact live ELEC: warranty AND listed base charge USD 6.99 + threshold', async () => {
    const a = await ask('keyboard ki warranty hai? aur delivery charges kitne hain?', ELEC);
    expect(a).toMatch(/warranty/i);
    expect(a).toMatch(/2-year|2 saal|2 year/i);
    expect(a).toContain('6.99');
    expect(a).toContain('100');
  });
  it('ELEC no base charge listed: honest not-listed + threshold, nothing invented', async () => {
    const a = await ask('keyboard ki warranty hai? aur delivery charges kitne hain?', ELEC_NO_BASE);
    expect(a).toMatch(/warranty/i);
    expect(a).toMatch(/charge[^.]{0,60}listed nahi|listed nahi[^.]{0,60}charge/i);
    expect(a).toContain('100');
    expect(a).not.toContain('6.99');
  });
  it('fashion compound: warranty + EUR 4.95 base charge', async () => {
    const a = await ask('jacket ki warranty hai? aur delivery charges kitne hain?',
      FASHION, 'Modehaus');
    expect(a).toMatch(/2-year|2 saal|2 year/i);
    expect(a).toContain('4.95');
    expect(a).toContain('75');
  });
  it('fashion no base: honest charge + EUR 75 threshold only', async () => {
    const a = await ask('jacket ki warranty hai? aur delivery charges kitne hain?',
      FASHION_NO_BASE, 'Modehaus');
    expect(a).toMatch(/listed nahi/i);
    expect(a).toContain('75');
    expect(a).not.toContain('4.95');
  });
  it('furniture compound: warranty honest + GBP 29 delivery charge', async () => {
    const a = await ask('sofa ki warranty hai? aur delivery charges kitne hain?',
      FURNITURE, 'CasaLiving');
    expect(a).toMatch(/warranty/i);
    expect(a).toContain('29');
  });
  it('unseen EN compound: warranty and delivery charge', async () => {
    const a = await ask('Does the keyboard have a warranty, and what is the delivery charge?', ELEC);
    expect(a).toMatch(/2-year|2 year/i);
    expect(a).toContain('6.99');
  });
  it('completion unit: threshold-only answer gains the listed charge', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'keyboard ki warranty hai? aur delivery charges kitne hain?', ELEC, 'roman-urdu',
      'Keyboard par 2-year warranty hai. Shipping USD 100 se zyada ke orders par free hai.'));
    expect(t).toContain('6.99');
  });
  it('completion unit: no-base KB gains honest charge + threshold', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'keyboard ki warranty hai? aur delivery charges kitne hain?', ELEC_NO_BASE, 'roman-urdu',
      'Keyboard par 2-year warranty hai. Shipping USD 100 se zyada ke orders par free hai.'));
    expect(t).toMatch(/listed nahi/i);
    expect(t).toContain('100');
    expect(t).not.toContain('6.99');
  });
});

describe('delivery-charge facet: chip + lone typed parity', () => {
  it('chip payload ELEC: charge + threshold + days', async () => {
    const a = await ask('How much is shipping and how long does delivery take?', ELEC);
    expect(a).toContain('6.99');
    expect(a).toContain('100');
    expect(a).toMatch(/2-4|2–4/);
  });
  it('chip payload no-base: charge honest + threshold + days', async () => {
    const a = await ask('How much is shipping and how long does delivery take?', ELEC_NO_BASE);
    expect(a).toMatch(/not listed/i);
    expect(a).toContain('100');
    expect(a).not.toContain('6.99');
  });
  it('lone typed charge ask ELEC: base charge stated', async () => {
    const a = await ask('delivery charges kitne hain?', ELEC);
    expect(a).toContain('6.99');
  });
  it('lone typed charge ask no-base: honest + threshold', async () => {
    const a = await ask('delivery charges kitne hain?', ELEC_NO_BASE);
    expect(a).toMatch(/listed nahi/i);
    expect(a).toContain('100');
    expect(a).not.toContain('6.99');
  });
});

describe('delivery-charge facet neighbours untouched', () => {
  it('free-ask ELEC: conditional honesty, no not-listed contradiction', async () => {
    const a = await ask('shipping free kab hoti hai?', ELEC);
    expect(a).toContain('6.99');
    expect(a).toContain('100');
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('unconditional free compound: price + free, no invented charge', async () => {
    const a = await ask('vest ki price aur delivery charges kitne hain?', WAG, 'WagBreeze');
    expect(a).toContain('59.95');
    expect(a).toMatch(/free/i);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('already-covered compound: no duplicate charge segment', () => {
    const c = compoundTwoQuestionCompletion(
      'keyboard ki warranty hai? aur delivery charges kitne hain?', ELEC, 'roman-urdu',
      'Keyboard par 2-year warranty hai. Shipping charge USD 6.99 hai — USD 100 se zyada ke orders par shipping free hai.');
    expect(seg(c)).not.toContain('6.99');
  });
});
