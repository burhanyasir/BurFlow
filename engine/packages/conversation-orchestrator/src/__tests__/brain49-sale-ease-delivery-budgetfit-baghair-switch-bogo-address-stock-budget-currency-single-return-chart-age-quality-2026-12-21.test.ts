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
 * Brain49 — brain48 residuals + fresh typed fuzz 2026-12-21
 * 17:53 PKT (85 + 24 probes, WagBreeze-shaped fixture + apparel
 * proof). Reproduced before fix:
 *  1. Sale timing/current ("sale kab hai agli", "agli sale kab
 *     ayegi", "when is the next sale", "sale chal rahi hai",
 *     "koi offer hai abhi") canned decline.
 *  2. Ease-of-use attribute ("dog ko vest pehnana mushkil hai",
 *     "vest pehnana asan hai", "is the vest easy to put on",
 *     "bandana lagana mushkil", "hammock car mein lagana asan")
 *     canned or product-card dump.
 *  3. Apparel delivery-time with no timing in KB ("delivery
 *     time kitna hai", "order kab tak ayega") answered
 *     free-shipping only, timing-not-listed half dropped.
 *  4. Budget-fit 4 named items canned; head word not last
 *     ("vest dog ke liye aur mat") canned.
 *  5. "X aur Y ke baghair" excluded only the last-named item /
 *     canned ("mat aur bandana ke baghair vest total").
 *  6. Switch shapes ("vest nahi chahiye mat chahiye rate" no
 *     comma, "hammock ke bajaye mat ka rate", "vest ki jagah
 *     mat le lun to total") canned.
 *  7. BOGO ("buy one get one free" order list, "ek ke sath ek
 *     free" / "doosra free milega" canned) and percent-off
 *     ("vest par kitne percent off") price-only.
 *  8. Wrong-address paraphrase ("address ghalat likh diya order
 *     mein", "ghalat address de diya") canned.
 *  9. Stock-out ask ("vest khatam ho gaya hai kya") card dump.
 * 10. Budget list paraphrase ("budget 50 hai kya milega", "50
 *     dollar budget mein kya milega") haggle reply.
 * 11. Currency conversion ("price in rupees", "vest ki price
 *     USD mein") canned / listed price with no conversion note.
 * 12. Single-only ask on pack-only product ("single bandana
 *     milega", "bandana sirf ek chahiye pack nahi", apparel
 *     "single cap") card dump, single-not-listed never said.
 * 13. Return paraphrases ("vest wapis kar sakte hain", "mat
 *     return karna hai", apparel "jacket return ho jayegi")
 *     card dump / canned.
 * 14. Size-chart ask with no chart/sizes listed (apparel
 *     "shirt ka size chart") canned.
 * 15. Dog age suitability ("dog 3 mahine ka hai vest pehna
 *     sakte hain") canned — puppy shape worked, dog+age did not.
 * 16. Quality ask ("vest achi quality ki hai") card dump.
 * Generic core only; non-pet proofs included.
 */
describe('brain49-1: sale timing / current sale honest', () => {
  it('sale kab hai agli: next-sale date not listed', async () => {
    const out = await ask('sale kab hai agli?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/sale/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('agli sale kab ayegi: honest', async () => {
    const out = await ask('agli sale kab ayegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('when is the next sale: honest EN', async () => {
    const out = await ask('when is the next sale?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed/i);
  });
  it('sale chal rahi hai kya: current-sale honest', async () => {
    const out = await ask('sale chal rahi hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/sale/i);
  });
  it('koi offer hai abhi: honest, not canned', async () => {
    const out = await ask('koi offer hai abhi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/offer|sale|bachat/i);
  });
  it('generic apparel sale kab hai agli: honest', async () => {
    const out = await askApparel('sale kab hai agli?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
});

describe('brain49-2: ease-of-use attribute', () => {
  it('dog ko vest pehnana mushkil hai: listed use or honest', async () => {
    const out = await ask('dog ko vest pehnana mushkil hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/pop it on|pehnan|listed nahi/i);
  });
  it('vest pehnana asan hai: not card dump', async () => {
    const out = await ask('vest pehnana asan hai?');
    expect(out.responseText).toMatch(/pop it on|pehnan|listed nahi/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('is the vest easy to put on: honest EN', async () => {
    const out = await ask('is the vest easy to put on?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/pop it on|not listed|easy/i);
  });
  it('bandana lagana mushkil to nahi: honest', async () => {
    const out = await ask('bandana lagana mushkil to nahi?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('hammock car mein lagana asan hai: honest', async () => {
    const out = await ask('hammock car mein lagana asan hai?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('generic apparel jacket pehnana mushkil: honest', async () => {
    const out = await askApparel('jacket pehnana mushkil hai kya?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
});

describe('brain49-3: delivery timing not listed (apparel)', () => {
  it('delivery time kitna hai: timing not listed said', async () => {
    const out = await askApparel('delivery time kitna hai?');
    expect(out.responseText).toMatch(/din yahan listed nahi|timing.*not listed|delivery.*listed nahi/i);
  });
  it('order kab tak ayega: timing not listed said', async () => {
    const out = await askApparel('order kab tak ayega?');
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('guard: WagBreeze delivery time kitna hai: 7-17 windows', async () => {
    const out = await ask('delivery time kitna hai?');
    expect(out.responseText).toMatch(/7-17/);
  });
});

describe('brain49-4: budget-fit 4 items + head not last', () => {
  it('200 ke andar vest mat bandana hammock: both totals', async () => {
    const out = await ask('200 ke andar vest, mat, bandana aur hammock aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/194\.80/);
    expect(out.responseText).toMatch(/229\.80/);
  });
  it('vest dog ke liye aur mat 150 ke andar: 124.90 fits', async () => {
    const out = await ask('150 ke andar vest dog ke liye aur mat aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.90/);
  });
  it('generic apparel jacket sardiyon ke liye aur shirt 150: 120', async () => {
    const out = await askApparel('150 ke andar jacket sardiyon ke liye aur shirt aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/120/);
  });
  it('guard: 150 vest aur mat unchanged', async () => {
    const out = await ask('150 dollar ke andar vest aur mat mil jayega?');
    expect(out.responseText).toMatch(/124\.90/);
  });
});

describe('brain49-5: X aur Y ke baghair excludes both', () => {
  it('mat aur bandana ke baghair vest total 59.95', async () => {
    const out = await ask('mat aur bandana ke baghair vest ka total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/124\.90/);
  });
  it('vest aur mat ke baghair bandana aur hammock: 69.90 present', async () => {
    const out = await ask('vest aur mat ke baghair bandana aur hammock total batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/69\.90/);
  });
  it('bandana aur mat ke ilawa vest aur hammock: 104.90, no bundle', async () => {
    const out = await ask('bandana aur mat ke ilawa vest aur hammock total');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/104\.90/);
    expect(out.responseText).not.toMatch(/74\.90/);
  });
  it('guard: bandana ke baghair vest aur mat still 124.90', async () => {
    const out = await ask('bandana ke baghair vest aur mat ka total batao');
    expect(out.responseText).toMatch(/124\.90/);
  });
});

describe('brain49-6: switch shapes', () => {
  it('vest nahi chahiye mat chahiye rate: mat 64.95', async () => {
    const out = await ask('vest nahi chahiye mat chahiye rate batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('hammock ke bajaye mat ka rate: mat 64.95', async () => {
    const out = await ask('hammock ke bajaye mat ka rate batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
  it('vest ki jagah mat le lun to total: mat 64.95', async () => {
    const out = await ask('vest ki jagah mat le lun to total kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
  });
});

describe('brain49-7: BOGO / percent-off honest', () => {
  it('buy one get one free hai: honest, not order list', async () => {
    const out = await ask('buy one get one free hai?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/konsa product order karna hai/);
  });
  it('ek ke sath ek free hai: honest', async () => {
    const out = await ask('ek ke sath ek free hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('doosra free milega: honest', async () => {
    const out = await ask('doosra free milega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('vest par kitne percent off hai: percent not listed + price', async () => {
    const out = await ask('vest par kitne percent off hai?');
    expect(out.responseText).toMatch(/percent/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('generic apparel buy one get one: honest', async () => {
    const out = await askApparel('buy one get one free hai jacket par?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain49-8: wrong-address paraphrases', () => {
  it('address ghalat likh diya order mein: honest route', async () => {
    const out = await ask('address ghalat likh diya hai order mein');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/address/i);
    expect(out.responseText).toMatch(/listed nahi|team/i);
  });
  it('ghalat address de diya hai: honest route', async () => {
    const out = await ask('ghalat address de diya hai, kya karun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/address/i);
  });
});

describe('brain49-9: stock-out ask', () => {
  it('vest khatam ho gaya hai kya: live stock honest', async () => {
    const out = await ask('vest khatam ho gaya hai kya?');
    expect(out.responseText).toMatch(/stock/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('generic apparel jacket khatam ho gaya: stock honest', async () => {
    const out = await askApparel('jacket khatam ho gaya hai kya?');
    expect(out.responseText).toMatch(/stock/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain49-10: budget list paraphrase', () => {
  it('budget 50 hai kya milega: list under 50', async () => {
    const out = await ask('budget 50 hai, kya milega?');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/listed price se kam ka wada/);
  });
  it('50 dollar budget mein kya milega: list', async () => {
    const out = await ask('50 dollar budget mein kya milega?');
    expect(out.responseText).toMatch(/24\.95/);
  });
  it('generic apparel budget 50 kya milega: cap+shirt', async () => {
    const out = await askApparel('budget 50 hai, kya milega?');
    expect(out.responseText).toMatch(/20\.00/);
    expect(out.responseText).toMatch(/40\.00/);
  });
});

describe('brain49-11: currency conversion honest', () => {
  it('price in rupees batao: conversion not listed', async () => {
    const out = await ask('price in rupees batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/rupee|conversion|listed/i);
  });
  it('vest ki price USD mein: A$ listed, conversion not listed', async () => {
    const out = await ask('vest ki price USD mein batao');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/USD|conversion/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('generic apparel jacket price rupees mein: honest', async () => {
    const out = await askApparel('jacket ki price rupees mein batao');
    expect(out.responseText).toMatch(/80\.00/);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain49-12: single-only on pack-only product', () => {
  it('single bandana milega: single not listed, 2-Pack named', async () => {
    const out = await ask('single bandana milega?');
    expect(out.responseText).toMatch(/single/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/24\.95/);
  });
  it('bandana sirf ek chahiye pack nahi: honest', async () => {
    const out = await ask('bandana sirf ek chahiye, pack nahi');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/24\.95/);
  });
  it('generic apparel single cap: single not listed', async () => {
    const out = await askApparel('single cap milega?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/20\.00/);
  });
  it('guard: single vest listed price', async () => {
    const out = await ask('single vest milega?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/single/i);
  });
});

describe('brain49-13: return paraphrases', () => {
  it('vest wapis kar sakte hain: returns/exchange policy', async () => {
    const out = await ask('vest wapis kar sakte hain?');
    expect(out.responseText).not.toMatch(/Options: XS/);
    expect(out.responseText).toMatch(/exchange|return|30 din/i);
  });
  it('mat return karna hai: policy, not canned', async () => {
    const out = await ask('mat return karna hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/exchange|return|30 din/i);
  });
  it('generic apparel jacket return: honest not listed', async () => {
    const out = await askApparel('jacket return ho jayegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('generic apparel cap wapis: honest not listed', async () => {
    const out = await askApparel('cap wapis kar sakte hain?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain49-14: size chart with none listed', () => {
  it('apparel shirt ka size chart: honest, not canned', async () => {
    const out = await askApparel('shirt ka size chart batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/size chart/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('guard: vest size chart still quoted', async () => {
    const out = await ask('vest ka size chart batao');
    expect(out.responseText).toMatch(/45/);
  });
});

describe('brain49-15: dog age suitability', () => {
  it('dog 3 mahine ka hai vest pehna sakte: honest', async () => {
    const out = await ask('mera dog 3 mahine ka hai, vest pehna sakte hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed|suitability/i);
  });
});

describe('brain49-16: quality ask honest', () => {
  it('vest achi quality ki hai: quality not listed + price', async () => {
    const out = await ask('vest achi quality ki hai?');
    expect(out.responseText).toMatch(/quality/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('generic apparel jacket quality kaisi hai: honest', async () => {
    const out = await askApparel('jacket ki quality kaisi hai?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});
