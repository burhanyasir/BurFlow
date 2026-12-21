import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain45 — fresh typed free-text hunt 2026-12-21 14:53 PKT
 * (28 probes: misspellings, negation, quantity/age traps,
 * decline matrix, mixed RU/EN, budget, compare). Real fails:
 *  1. Bare form-word negation: "I don't want the bundle, just
 *     the vest price" served the negated bundle A$74.90 —
 *     "bundle" alone binds no card, so nothing was excluded.
 *  2. Pack-count quantity: "ek vest aur do bandana pack, total"
 *     totalled A$84.90 (qty 2 read as 2 units = one 2-Pack);
 *     "do bandana pack" is two packs = A$109.85.
 *  3. Budget range: "50 se 70 dollar ke darmiyan koi product?"
 *     got the currency line, range ignored.
 *  4. Pairwise compare: "vest aur mat mein mehenga konsa hai?"
 *     got objection boilerplate (mehenga = haggle trigger).
 * Generic core only; non-pet proofs included.
 */
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided once your order is dispatched.';
const RETURNS = '[Returns and exchanges] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge.';
const LIVE = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Price: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: L / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XL / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest — Wet, Wring & Wear] Size Chest S 45–55 cm M 55–65 cm L 65–75 cm XL 75–85 cm Details & care Check the size chart before ordering.',
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90\nURL: https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95\nURL: https://wagbreeze.store/products/cooling-bandana-2-pack',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  SHIPPING, RETURNS,
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.',
};
const APPAREL = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Trail Shirt] Product: Trail Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Rain Jacket + Trail Shirt Bundle] Product: Rain Jacket + Trail Shirt Bundle\nPrice: USD 100.00\nVariant: Default | Price: USD 100.00',
  '[Trail Cap 2-Pack] Product: Trail Cap 2-Pack\nPrice: USD 20.00\nVariant: Default | Price: USD 20.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const askApparel = (m: string) => ask(m, {
  dump: APPAREL,
  profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
});

function ask(message: string, opts: { dump?: string; profile?: any } = {}) {
  const dump = opts.dump ?? LIVE;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('brain45-1: bare bundle/combo negation excludes the combo', () => {
  it('EN: don\'t want the bundle, just vest price = 59.95 not 74.90', async () => {
    const out = await ask("I don't want the bundle, just the vest price please");
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('RU: bundle nahi chahiye, sirf vest = 59.95 not 74.90', async () => {
    const out = await ask('bundle nahi chahiye, sirf vest ka price batao');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('EN combo word: just the bandana = 24.95 not 74.90', async () => {
    const out = await ask("I don't want the combo, just the bandana price");
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('generic apparel: don\'t want the bundle, just jacket = 80 not 100', async () => {
    const out = await askApparel("I don't want the bundle, just the jacket price please");
    expect(out.responseText).toMatch(/80/);
    expect(out.responseText).not.toMatch(/100/);
  });
});

describe('brain45-2: qty + product + pack noun counts packs', () => {
  it('ek vest aur do bandana pack = 109.85 (two packs)', async () => {
    const out = await ask('ek vest aur do bandana pack, total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/109\.85/);
  });
  it('do bandana pack aur ek mat = 114.85', async () => {
    const out = await ask('do bandana pack aur ek mat, total kitna?');
    expect(out.responseText).toMatch(/114\.85/);
  });
  it('guard: ek vest aur do bandana (units) = 84.90 one 2-Pack', async () => {
    const out = await ask('ek vest aur do bandana, total kitna?');
    expect(out.responseText).toMatch(/84\.90/);
  });
  it('guard: vest 2-pack aur ek bandana pack = 124.90', async () => {
    const out = await ask('vest 2-pack aur ek bandana pack, total kitna?');
    expect(out.responseText).toMatch(/124\.90/);
  });
  it('generic apparel: ek jacket aur do cap pack = 120', async () => {
    const out = await askApparel('ek jacket aur do cap pack, total kitna?');
    expect(out.responseText).toMatch(/120/);
  });
});

describe('brain45-3: budget range darmiyan/between', () => {
  it('RU 50 se 70 darmiyan lists vest + mat, not hammock, no currency line', async () => {
    const out = await ask('50 se 70 dollar ke darmiyan koi product hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/rupee/i);
  });
  it('EN between 50 and 70 dollars lists vest + mat', async () => {
    const out = await ask('anything between 50 and 70 dollars?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('empty range is honest, no invented product', async () => {
    const out = await ask('200 se 300 dollar ke darmiyan koi product hai?');
    expect(out.responseText).not.toMatch(/59\.95|64\.95|79\.95/);
    expect(out.responseText).toMatch(/nahi|no |nothing/i);
  });
});

describe('brain45-4: pairwise mehenga/sasta compare', () => {
  it('vest aur mat mein mehenga konsa = mat 64.95 over vest 59.95', async () => {
    const out = await ask('vest aur mat mein mehenga konsa hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/mat/i);
    expect(out.responseText).not.toMatch(/shipping free/i);
  });
  it('bandana aur vest mein sasta konsa = bandana 24.95', async () => {
    const out = await ask('bandana aur vest mein sasta konsa hai?');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('EN which is more expensive, vest or mat', async () => {
    const out = await ask('which is more expensive, the vest or the mat?');
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard: plain objection still honest, no compare answer', async () => {
    const out = await ask('vest bohat mehenga hai');
    expect(out.responseText).not.toMatch(/64\.95/);
  });
});
