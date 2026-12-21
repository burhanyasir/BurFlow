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
 * Brain48 — fresh typed hunt 2026-12-21 16:53 PKT (71 + 32 probes,
 * WagBreeze-shaped fixture + apparel proof). Reproduced before fix:
 *  1. Budget-fit with named items canned / currency-lecture /
 *     card dump ("150 ke andar vest aur mat", "mere paas 100
 *     dollar hain vest aur bandana aa jayega", "do vest 100 ke
 *     andar", "50 ke andar vest" no fit verdict).
 *  2. Exchange-size paraphrases without the exchange word got
 *     the size script or canned ("size fit na ho to kya hoga",
 *     "size change karwana hai", "L ki jagah XL", "chota nikla
 *     to bara size", "M ki jagah L exchange ho sakta hai").
 *  3. COD paraphrase ("paisa delivery par de dun", "paisay ghar
 *     par de dun jab parcel aye", "parcel milne par payment")
 *     answered shipping / canned / generic checkout.
 *  4. Gift card / voucher answered gift-shipping, never said
 *     gift card is not listed.
 *  5. International / outside shipping ("international shipping
 *     hai", "bahar ke mulk delivery") canned or generic;
 *     "Australia se bahar bhej sakte hain" led with "Ji haan".
 *  6. Delivery-time ("kab milega agar aaj order karun", "kitne
 *     din mein pohonchega") got the order list / canned.
 *  7. Negation "ke baghair / ke ilawa" in totals: canned
 *     ("bandana ke baghair vest aur mat"), wrong bundle served
 *     ("vest ke ilawa mat aur bandana" -> vest bundle), wording
 *     named the excluded item as the missing single.
 * Generic core only; non-pet proofs included.
 */
describe('brain48-1: budget-fit verdict for named items', () => {
  it('150 ke andar vest aur mat: fits, total 124.90', async () => {
    const out = await ask('150 dollar ke andar vest aur mat mil jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
    expect(out.responseText).toMatch(/andar|fit/i);
  });
  it('mere paas 100 dollar, vest aur bandana: bundle 74.90 fits', async () => {
    const out = await ask('mere paas 100 dollar hain, vest aur bandana aa jayega?');
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).not.toMatch(/rupee mein nahi/);
  });
  it('budget 120 vest aur hammock: both totals, one fits one over', async () => {
    const out = await ask('budget 120 hai, vest aur hammock dono aa jayenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/104\.90/);
    expect(out.responseText).toMatch(/139\.90/);
  });
  it('200 ke budget mein do vest aur ek mat: 164.90 fits', async () => {
    const out = await ask('200 ke budget mein do vest aur ek mat aa jayega?');
    expect(out.responseText).toMatch(/164\.90/);
  });
  it('do vest 100 ke andar: 2-Pack 99.95 fits', async () => {
    const out = await ask('do vest 100 ke andar aa jayenge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('50 ke andar vest: honest over-budget verdict 59.95', async () => {
    const out = await ask('50 ke andar vest aa jayega?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/zyada|over|nahi/i);
  });
  it('80 dollar ke andar vest: fits 59.95', async () => {
    const out = await ask('80 dollar ke andar vest mil jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/andar|fit/i);
  });
  it('generic apparel: jacket aur shirt 150 ke andar 120 fits', async () => {
    const out = await askApparel('jacket aur shirt 150 ke andar aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/120/);
  });
  it('generic apparel: jacket aur shirt 100 ke andar over verdict', async () => {
    const out = await askApparel('100 dollar ke andar jacket aur shirt mil jayega?');
    expect(out.responseText).toMatch(/120/);
    expect(out.responseText).toMatch(/zyada|over/i);
  });
  it('guard: under-70 list ask still lists, no fit verdict hijack', async () => {
    const out = await ask('70 dollar se kam wali cheezein batao');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
});

describe('brain48-2: exchange-size paraphrases', () => {
  it('size fit na ho to kya hoga: exchange policy', async () => {
    const out = await ask('agar size fit na ho to kya hoga?');
    expect(out.responseText).toMatch(/exchange/);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('size change karwana hai: exchange policy', async () => {
    const out = await ask('size change karwana hai, ho jayega?');
    expect(out.responseText).toMatch(/exchange/);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('L size ki jagah XL: exchange policy', async () => {
    const out = await ask('L size ki jagah XL mil jayega?');
    expect(out.responseText).toMatch(/exchange/);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('chota nikla to bara size: exchange policy', async () => {
    const out = await ask('agar vest chota nikla to bara size mil jayega?');
    expect(out.responseText).toMatch(/exchange/);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('M ki jagah L exchange ho sakta hai: policy, not canned', async () => {
    const out = await ask('M ki jagah L chahiye, exchange ho sakta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/30 din/);
  });
  it('generic apparel no policy listed: honest, not canned', async () => {
    const out = await askApparel('size fit na ho to exchange ho jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guard: sizing ask stays sizing, no exchange policy', async () => {
    const out = await ask('mere dog ka chest 70cm hai, konsa size fit hoga?');
    expect(out.responseText).not.toMatch(/30 din ke andar exchange/);
  });
});

describe('brain48-3: COD paraphrases', () => {
  it('paisa delivery par de dun: COD honest', async () => {
    const out = await ask('paisa delivery par de dun to chalega?');
    expect(out.responseText).toMatch(/cash on delivery/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('paisay ghar par de dun jab parcel aye: COD honest', async () => {
    const out = await ask('paisay ghar par de dun jab parcel aye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cash on delivery/i);
  });
  it('parcel milne par payment: COD honest', async () => {
    const out = await ask('parcel milne par payment kar dunga, chalega?');
    expect(out.responseText).toMatch(/cash on delivery/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('generic apparel paisa delivery par: COD honest', async () => {
    const out = await askApparel('paisa delivery par de dun?');
    expect(out.responseText).toMatch(/cash on delivery/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain48-4: gift card / voucher honest', () => {
  it('gift card hai: not-listed, not gift-shipping', async () => {
    const out = await ask('gift card hai aapke paas?');
    expect(out.responseText).toMatch(/gift card/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/delivery address likh dein/);
  });
  it('voucher gift ke liye: honest', async () => {
    const out = await ask('voucher hai koi gift ke liye?');
    expect(out.responseText).toMatch(/voucher/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('generic apparel gift card honest', async () => {
    const out = await askApparel('gift card hai?');
    expect(out.responseText).toMatch(/gift card/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guard: gift wrap still wrap answer', async () => {
    const out = await ask('gift wrap ho jayega?');
    expect(out.responseText).toMatch(/gift wrapping/i);
  });
});

describe('brain48-5: international / outside shipping honest', () => {
  it('international shipping hai: only-Australia honest', async () => {
    const out = await ask('international shipping hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/sirf|only|listed nahi|not listed/i);
  });
  it('bahar ke mulk delivery: scope honest', async () => {
    const out = await ask('bahar ke mulk delivery hoti hai?');
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/sirf|only/i);
  });
  it('Australia se bahar: no Ji haan lead', async () => {
    const out = await ask('Australia se bahar bhej sakte hain?');
    expect(out.responseText).not.toMatch(/^Ji haan/);
    expect(out.responseText).toMatch(/sirf|only|listed nahi|not listed/i);
  });
  it('guard: Pakistan still honest not-listed', async () => {
    const out = await ask('Pakistan bhej sakte hain?');
    expect(out.responseText).toMatch(/Pakistan tak delivery yahan listed nahi/);
  });
});

describe('brain48-6: delivery-time paraphrases', () => {
  it('kab milega agar aaj order karun: timing, not order list', async () => {
    const out = await ask('kab milega agar aaj order karun?');
    expect(out.responseText).toMatch(/7-17/);
    expect(out.responseText).not.toMatch(/konsa product order karna hai/);
  });
  it('aaj order karun to kab tak milega: timing', async () => {
    const out = await ask('aaj order karun to kab tak milega?');
    expect(out.responseText).toMatch(/7-17/);
  });
  it('kitne din mein pohonchega mera order: timing', async () => {
    const out = await ask('kitne din mein pohonchega mera order?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/7-17/);
  });
});

describe('brain48-7: ke baghair / ke ilawa negation in totals', () => {
  it('bandana ke baghair vest aur mat total 124.90', async () => {
    const out = await ask('bandana ke baghair vest aur mat ka total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
  });
  it('vest ke ilawa mat aur bandana total 89.90, no vest bundle', async () => {
    const out = await ask('vest ke ilawa mat aur bandana ka total batao');
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('mat ke baghair vest aur bandana: bundle 74.90 + pack named', async () => {
    const out = await ask('mat ke baghair vest aur bandana ka total batao');
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/single mat/);
  });
  it('mat ke baghair vest ka rate 59.95', async () => {
    const out = await ask('mat ke baghair vest ka rate batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard: cheapest-except unchanged', async () => {
    const out = await ask('bandana ke ilawa sab se sasta konsa hai?');
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('guard: vest aur bandana bundle unchanged', async () => {
    const out = await ask('vest aur bandana ka total kitna?');
    expect(out.responseText).toMatch(/74\.90/);
  });
});
