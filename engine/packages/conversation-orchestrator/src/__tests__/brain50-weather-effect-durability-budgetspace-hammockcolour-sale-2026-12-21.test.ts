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
 * Brain50 — brain49 residuals 2026-12-21 18:32 PKT:
 *  1. Weather-use attribute ("vest barish mein pehna sakte
 *     hain") card dump.
 *  2. Effect/safety ("dog ko thand lag jayegi vest se") canned.
 *  3. Durability ("window hammock gir to nahi jayega") card dump.
 *  4. Budget-fit space-separated list ("vest mat bandana 200 ke
 *     andar") + 6-item list (segment cap was 5).
 *  5. Bare shared-head colour ("hammock ka rang batao") bound
 *     the Cat Window Hammock with no ambiguity note.
 *  6. Named-sale current/next quote path (untested in brain49).
 * Generic core only; non-pet proofs included.
 */
const SALE_LIVE = `${LIVE}\n\n[Christmas Sale] Christmas Sale is on now until 24 December. Sale prices are listed on the product pages.`;
const askSale = (m: string) => ask(m, { dump: SALE_LIVE });

describe('brain50-1: weather-use attribute honest', () => {
  it('vest barish mein pehna sakte hain: honest, not card dump', async () => {
    const out = await ask('vest barish mein pehna sakte hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/barish|rain/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('can the dog wear the vest in the rain: honest EN', async () => {
    const out = await ask('can my dog wear the vest in the rain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/rain/i);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/Options: XS/);
  });
  it('bandana dhoop mein use kar sakte hain: honest', async () => {
    const out = await ask('bandana dhoop mein use kar sakte hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('mat sardiyon mein use ho sakta hai: honest', async () => {
    const out = await ask('mat sardiyon mein use ho sakta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('generic apparel jacket barish mein pehen sakte: honest', async () => {
    const out = await askApparel('jacket barish mein pehen sakte hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('guard: vest waterproof hai keeps waterproof honesty', async () => {
    const out = await ask('vest waterproof hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/waterproof/i);
  });
});

describe('brain50-2: effect / safety honest', () => {
  it('dog ko thand lag jayegi vest se: honest, not canned', async () => {
    const out = await ask('dog ko thand lag jayegi vest se?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/thand|listed nahi/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('vest se dog ko sardi lagegi: honest', async () => {
    const out = await ask('vest se dog ko sardi lagegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('mat se thand lag sakti hai: honest', async () => {
    const out = await ask('mat se thand lag sakti hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('vest pehnane se dog bimar ho jayega: honest', async () => {
    const out = await ask('vest pehnane se dog bimar ho jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('generic apparel jacket se garmi lagegi: honest', async () => {
    const out = await askApparel('jacket se garmi lagegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain50-3: durability attribute honest', () => {
  it('window hammock gir to nahi jayega: honest, not card dump', async () => {
    const out = await ask('window hammock gir to nahi jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('car hammock toot to nahi jayega: honest', async () => {
    const out = await ask('car hammock toot to nahi jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('mat mazboot hai: honest', async () => {
    const out = await ask('mat mazboot hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Options: Default/);
  });
  it('bandana phat to nahi jayega: honest', async () => {
    const out = await ask('bandana phat to nahi jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('will the window hammock fall: honest EN', async () => {
    const out = await ask('will the window hammock fall down?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
  });
  it('generic apparel jacket toot to nahi jayegi: honest', async () => {
    const out = await askApparel('jacket toot to nahi jayegi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain50-4: budget-fit space list + 6 items', () => {
  it('vest mat bandana 200 ke andar: total + fits verdict', async () => {
    const out = await ask('vest mat bandana 200 ke andar aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/149\.85|139\.80/);
    expect(out.responseText).toMatch(/andar hai|within/i);
  });
  it('vest mat bandana hammock 300 ke andar: both hammock totals', async () => {
    const out = await ask('vest mat bandana hammock 300 ke andar aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/194\.80/);
    expect(out.responseText).toMatch(/229\.80/);
  });
  it('6 items aur list 400 ke andar: 334.70 fits', async () => {
    const out = await ask('400 ke andar vest aur mat aur bandana aur car hammock aur window hammock aur vest aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/334\.70/);
    expect(out.responseText).toMatch(/andar hai|within/i);
  });
  it('generic apparel jacket shirt cap 150 ke andar: 140 fits', async () => {
    const out = await askApparel('jacket shirt cap 150 ke andar aa jayega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/140/);
  });
  it('guard: comma budget-fit unchanged', async () => {
    const out = await ask('150 dollar ke andar vest aur mat mil jayega?');
    expect(out.responseText).toMatch(/124\.90/);
  });
});

describe('brain50-5: bare shared-head colour ambiguity', () => {
  it('hammock ka rang batao: both hammocks, asks which', async () => {
    const out = await ask('hammock ka rang batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/car hammock/i);
    expect(out.responseText).toMatch(/window hammock/i);
    expect(out.responseText).toMatch(/konsa|which/i);
  });
  it('hammock colour konsa hai: both named', async () => {
    const out = await ask('hammock colour konsa hai?');
    expect(out.responseText).toMatch(/car hammock/i);
    expect(out.responseText).toMatch(/window hammock/i);
  });
  it('guard: car hammock ka rang: black/orange listed', async () => {
    const out = await ask('car hammock ka rang batao');
    expect(out.responseText).toMatch(/black/i);
    expect(out.responseText).toMatch(/orange/i);
  });
  it('guard: window hammock ka rang: honest not listed', async () => {
    const out = await ask('window hammock ka rang batao');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/black/i);
  });
});

describe('brain50-6: named sale in KB quoted', () => {
  it('sale chal rahi hai kya with Christmas Sale listed: quoted', async () => {
    const out = await askSale('sale chal rahi hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Christmas Sale/i);
  });
  it('agli sale kab hai with Christmas Sale listed: current + next not listed', async () => {
    const out = await askSale('agli sale kab hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Christmas Sale/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});
