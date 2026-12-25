import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 16:55 PKT (PR #227 b4d8bda), compound-
// facet-drop class, core/generic for every business type:
// 1. FURN "sofa ki price aur warranty kitni hai?" -> warranty
//    decline only, sofa price facet dropped entirely.
// 2. REST "minimum order kitna hai delivery ke liye?" -> only
//    shipping EUR2.95/free>30, minimum-order facet ignored
//    (demo KB minimum EUR 15, brain189 fixture shape).
// 3. REST "2 margherita pizza ka total delivery ke sath?" ->
//    subtotal + delivery stated separately, grand total not added.
// 4. HOME "Pro plan mein Starter se zyada kya milta hai?" ->
//    misread as downgrade/proration, feature difference dropped.
// Rule: every asked facet is answered from this tenant's KB, or
// honestly declined for that facet ONLY beside the other facet.

const FURNITURE = [
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799.00\nVariant: 3-seater | Price: GBP 799.00 | Availability: In stock',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 349.00',
  '[CasaLiving Delivery] Furniture delivery costs GBP 29 and takes 7-10 days. Assembly service is available for GBP 49 per item.',
].join('\n');
const JACKETS_WARRANTY = [
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95',
  '[Warranty] Every jacket includes a 2-year warranty on stitching.',
  '[Shipping Policy] Shipping is EUR 4.95, free on orders over EUR 75.',
].join('\n');
const RESTAURANT = [
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Tiramisu] Dish: Tiramisu\nPrice: EUR 6.50\nDetails: Classic Italian dessert with coffee and mascarpone.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Minimum order for delivery is EUR 15. Delivery takes 30-45 minutes.',
].join('\n\n');
const RESTAURANT_NO_MIN = RESTAURANT.replace(
  ' Minimum order for delivery is EUR 15.', '');
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM',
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

describe('compound facet 1: price beside warranty decline', () => {
  it('exact live: sofa price answered, warranty honest only', async () => {
    const a = await ask('sofa ki price aur warranty kitni hai?', FURNITURE);
    expect(a).toContain('799');
    expect(a).toMatch(/warranty/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
  it('unseen EN: sofa price and warranty', async () => {
    const a = await ask('what is the sofa price and warranty?', FURNITURE);
    expect(a).toContain('799');
    expect(a).toMatch(/warranty/i);
  });
  it('warranty listed: jacket price + listed warranty both', async () => {
    const a = await ask('leather jacket ki price aur warranty kitni hai?',
      JACKETS_WARRANTY, 'Modehaus');
    expect(a).toContain('149.95');
    expect(a).toMatch(/2-year|2 saal|2 year/i);
  });
  it('completion unit: price segment beside warranty-only answer', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'sofa ki price aur warranty kitni hai?', FURNITURE, 'roman-urdu',
      'Warranty yahan listed nahi hai, is liye main koi muddat ya wada confirm nahi kar sakta.'));
    expect(t).toContain('799');
  });
});

describe('compound facet 2: minimum order facet binds its record', () => {
  it('exact live: minimum EUR 15 answered, not shipping only', async () => {
    const a = await ask('minimum order kitna hai delivery ke liye?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toMatch(/minimum/i);
    expect(a).toContain('15');
  });
  it('unseen EN: minimum spend for delivery', async () => {
    const a = await ask('what is the minimum spend for delivery?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toMatch(/minimum/i);
    expect(a).toContain('15');
  });
  it('minimum not listed: honest, threshold never passed off as minimum', async () => {
    const a = await ask('minimum order kitna hai delivery ke liye?',
      RESTAURANT_NO_MIN, 'OliveTable', 'Restaurant');
    expect(a).toMatch(/minimum/i);
    expect(a).toMatch(/listed nahi|not listed/i);
    expect(a).not.toMatch(/minimum[^.]{0,40}30/i);
  });
});

describe('compound facet 3: grand total with delivery added', () => {
  it('exact live: 2 margherita + delivery = 27.95 grand total', async () => {
    const a = await ask('2 margherita pizza ka total delivery ke sath?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('25');
    expect(a).toContain('2.95');
    expect(a).toContain('27.95');
  });
  it('over free threshold: 3 margherita delivery free, grand = subtotal', async () => {
    const a = await ask('3 margherita pizza ka total delivery ke sath?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('37.50');
    expect(a).toMatch(/free/i);
    expect(a).not.toContain('40.45');
  });
  it('unseen EN: 2 tiramisu including delivery = 15.95', async () => {
    const a = await ask('what is the total for 2 tiramisu including delivery?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('15.95');
  });
  it('no delivery-in-total ask: plain quantity total untouched', async () => {
    const a = await ask('2 margherita pizza ka total kitna hoga?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('25');
    expect(a).not.toContain('27.95');
  });
});

describe('compound facet 4: plan feature difference, not downgrade', () => {
  it('exact live: Pro vs Starter zyada = conversations diff, no prorate', async () => {
    const a = await ask('Pro plan mein Starter se zyada kya milta hai?',
      HOME, 'BurFlow', 'SaaS');
    expect(a).toContain('10,000');
    expect(a).toContain('3,000');
    expect(a).not.toMatch(/prorat|adjust/i);
  });
  it('unseen: Advanced mein Pro se zyada kya milta hai', async () => {
    const a = await ask('Advanced plan mein Pro se zyada kya milta hai?',
      HOME, 'BurFlow', 'SaaS');
    expect(a).toContain('25,000');
    expect(a).toContain('10,000');
    expect(a).not.toMatch(/prorat|adjust/i);
  });
  it('unseen EN: what extra do I get with Pro over Starter', async () => {
    const a = await ask('What extra do I get with the Pro plan compared to Starter?',
      HOME, 'BurFlow', 'SaaS');
    expect(a).toContain('10,000');
    expect(a).toContain('3,000');
    expect(a).not.toMatch(/prorat/i);
  });
  it('unseen: kam se kam order + no-conjunction price warranty', async () => {
    const a = await ask('delivery ke liye kam se kam kitna order karna hoga?',
      RESTAURANT, 'OliveTable', 'Restaurant');
    expect(a).toContain('15');
    const b = await ask('sofa price warranty?', FURNITURE);
    expect(b).toContain('799');
    expect(b).toMatch(/warranty/i);
  });
  it('neighbour: real downgrade ask keeps proration honesty', async () => {
    const a = await ask('Advanced se Pro par ana ho to kab se apply hoga, paisay adjust honge?',
      HOME, 'BurFlow', 'SaaS');
    expect(a).toMatch(/adjust|prorat/i);
    expect(a).toMatch(/listed nahi|not listed/i);
  });
});
