import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain46 — fresh typed hunt 2026-12-21 15:53 PKT (40 probes:
 * brain45 residuals + negation/quantity/compare/budget/decline/
 * misspellings, WagBreeze-shaped fixture + apparel proof).
 * Real fails reproduced before fix:
 *  1. Misspelled attribute (warrenty/couler/matirial/watarproof)
 *     dumped the product card; correct-spelling "vest waterproof"
 *     served the car-hammock card (waterproof in its title).
 *  2. Shared-head both-rates ("hammock ke dono types ke price",
 *     "dono hammock ke price", "car ya window dono ke rates")
 *     named only the Cat Window Hammock.
 *  3. Animal-count quantity ("2 dogs, dono ke liye vest total",
 *     "2 cats window hammock total") canned-declined in scope.
 *  4. Bulk percent/discount without a total word canned
 *     ("kitna percent discount", "10 vest par discount milega")
 *     — percent/kya named phantom products in the qty guard.
 *  5. Single-item pack count ("do bandana pack" = one 2-Pack
 *     A$24.95, "paanch bandana pack" canned; brain45 fixed the
 *     multi-item shape only). Pack-only units ("paanch bandana")
 *     canned too.
 *  6. Negation + two-item total ("vest nahi, mat aur bandana
 *     total") answered one price / a price list, never the total.
 *  7. Budget pool excluded pack-only ("under 30 dollars" said
 *     nothing listed, cheapest A$44.95 — bandana 2-Pack A$24.95
 *     exists); above-budget list ("60 se zyada walay products",
 *     "products over 60 dollars") canned.
 *  8. Cheapest-except ignored the exclusion ("bandana ke ilawa
 *     sab se sasta" crowned the bandana).
 *  9. Bundle saving ("bundle mein kitni bachat", "bundle ya alag
 *     alag farq") gave bundle price / wrong-pair comparison,
 *     never the A$10.00 saving equation.
 * 10. Faulty money-back with no faulty fact in KB served the
 *     wrong-size exchange policy as the answer.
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
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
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

/**
 * Brain47 — Brain46 residual hunt 2026-12-21 16:32 PKT.
 * Reproduced before fix:
 *  1. Bare shared head in a total silently picked one product
 *     ("do vest aur ek hammock" = Cat Window total only;
 *     "do hammock" likewise; car-hammock total never surfaced).
 *  2. Size-chart reply duplicated the chart row.
 *  3. Stock reply dumped a raw "Variant: XS / Single | Price..."
 *     line — for "mat stock" it was the VEST variant line.
 *  4. Shop-visit / self-pickup RU phrasings canned-declined
 *     ("shop par aa kar product dekh sakta hun?",
 *     "store se khud pick kar sakta hun?").
 *  5. Above-budget pool missed pack-variant prices ("over 90"
 *     said nothing listed / priciest A$79.95 — vest 2-Pack
 *     variant A$99.95 exists).
 *  6. Bundle-total wording claimed no separate bandana while
 *     the Cooling Bandana 2-Pack card exists.
 */
const JACKETS = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Single | Price: USD 80.00\nVariant: 2-Pack | Price: USD 140.00',
  '[Trail Jacket] Product: Trail Jacket\nPrice: USD 50.00\nVariant: Default | Price: USD 50.00',
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
const askJackets = (m: string) => ask(m, {
  dump: JACKETS,
  profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
});

describe('brain47-1: bare shared head in a total surfaces both totals', () => {
  it('do vest aur ek hammock: both 144.90 and 179.90, asks which', async () => {
    const out = await ask('do vest aur ek hammock ka total kitna?');
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/179\.90/);
    expect(out.responseText).toMatch(/Cat Window Hammock/);
    expect(out.responseText).toMatch(/Car Hammock/);
    expect(out.responseText).toMatch(/konsa|which/i);
  });
  it('ek vest aur ek hammock: both 104.90 and 139.90', async () => {
    const out = await ask('ek vest aur ek hammock ka total kitna?');
    expect(out.responseText).toMatch(/104\.90/);
    expect(out.responseText).toMatch(/139\.90/);
    expect(out.responseText).toMatch(/konsa|which/i);
  });
  it('do hammock ka total: both 89.90 and 159.90', async () => {
    const out = await ask('do hammock ka total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/konsa|which/i);
  });
  it('generic apparel: ek shirt aur ek jacket, both totals', async () => {
    const out = await askJackets('ek shirt aur ek jacket ka total kitna?');
    expect(out.responseText).toMatch(/90/);
    expect(out.responseText).toMatch(/120/);
    expect(out.responseText).toMatch(/konsa|which/i);
  });
  it('guard: named car hammock stays one total 139.90', async () => {
    const out = await ask('ek vest aur ek car hammock ka total kitna?');
    expect(out.responseText).toMatch(/139\.90/);
    expect(out.responseText).not.toMatch(/104\.90/);
  });
  it('guard: vest aur mat total unchanged 124.90', async () => {
    const out = await ask('ek vest aur ek mat ka total kitna?');
    expect(out.responseText).toMatch(/124\.90/);
  });
  it('guard: do vest total still 99.95, no ambiguity ask', async () => {
    const out = await ask('do vest ka total kitna?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).not.toMatch(/konsa wala/i);
  });
});

describe('brain47-2: size chart row not duplicated', () => {
  it('chart row appears once', async () => {
    const out = await ask('vest ka size chart dikhao');
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText.match(/45–55/g)).toHaveLength(1);
  });
});

describe('brain47-3: stock answer never dumps a raw variant line', () => {
  it('vest stock: honest, no Variant raw line', async () => {
    const out = await ask('vest stock mein hai kya?');
    expect(out.responseText).not.toMatch(/Variant:/);
    expect(out.responseText).not.toMatch(/XS \/ Single/);
    expect(out.responseText).toMatch(/stock/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|confirm/i);
  });
  it('mat stock: no vest variant/price leakage', async () => {
    const out = await ask('mat stock mein hai kya?');
    expect(out.responseText).not.toMatch(/Variant:/);
    expect(out.responseText).not.toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95|Cooling Mat/);
  });
  it('guard: kitne piece stock count honest, no raw line', async () => {
    const out = await ask('vest ke kitne piece stock mein bache hain?');
    expect(out.responseText).toMatch(/stock[^.]*listed nahi/i);
    expect(out.responseText).not.toMatch(/Variant:/);
  });
});

describe('brain47-4: shop-visit / self-pickup RU phrasings', () => {
  it('shop par aa kar dekh sakta: visit honest, not canned', async () => {
    const out = await ask('shop par aa kar product dekh sakta hun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/visit|shop/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('store se khud pick kar sakta: pickup honest, not canned', async () => {
    const out = await ask('store se khud pick kar sakta hun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/pickup/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('shop par aa kar le sakta: pickup/visit honest', async () => {
    const out = await ask('shop par aa kar product le sakta hun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('generic apparel shop visit honest', async () => {
    const out = await askApparel('shop par aa kar dekh sakta hun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain47-5: above-budget pool includes pack-variant prices', () => {
  it('90 se zyada: vest 2-Pack variant 99.95 listed', async () => {
    const out = await ask('90 dollar se zyada walay products konsay hain?');
    expect(out.responseText).not.toMatch(/koi listed product nahi/i);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/2-Pack/);
  });
  it('EN over 95 dollars: 99.95', async () => {
    const out = await ask('which products are over 95 dollars?');
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('generic apparel over 100: jacket 2-Pack variant 140', async () => {
    const out = await askJackets('100 dollar se zyada walay products konsay hain?');
    expect(out.responseText).toMatch(/140/);
    expect(out.responseText).toMatch(/2-Pack/);
  });
  it('guard: over 60 still mat + car hammock, no bandana', async () => {
    const out = await ask('60 dollar se zyada walay products konsay hain?');
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/24\.95/);
  });
});

describe('brain47-6: bundle wording acknowledges the pack-only form', () => {
  it('RU vest aur bandana total: bundle 74.90 + 2-Pack 24.95 named', async () => {
    const out = await ask('vest aur bandana ka total kitna?');
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/2-Pack/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/84\.90/);
  });
  it('EN vest and bandana total: bundle + pack named', async () => {
    const out = await ask('ek vest aur ek bandana total?');
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/24\.95/);
  });
});
