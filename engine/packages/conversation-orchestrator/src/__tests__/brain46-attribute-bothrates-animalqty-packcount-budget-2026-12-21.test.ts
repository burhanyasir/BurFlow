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


describe('brain46-1: misspelled attribute asks get the honest attribute answer', () => {
  it('warrenty: warranty not listed, no card dump', async () => {
    const out = await ask('warrenty hai kya vest par?');
    expect(out.responseText).toMatch(/warranty yahan listed nahi/i);
    expect(out.responseText).not.toMatch(/59\.95–/);
  });
  it('couler: colour not listed, no card dump', async () => {
    const out = await ask('bandana ka couler konsa hai?');
    expect(out.responseText).toMatch(/colour/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
  it('matirial: material not listed', async () => {
    const out = await ask('vest ka matirial kya hai?');
    expect(out.responseText).toMatch(/material yahan listed nahi/i);
  });
  it('watarproof vest: honest, never the car hammock card', async () => {
    const out = await ask('vest watarproof hai kya?');
    expect(out.responseText).toMatch(/waterproof/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
  it('correct spelling vest waterproof: same honest answer', async () => {
    const out = await ask('vest waterproof hai kya?');
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/79\.95/);
  });
});

describe('brain46-2: shared-head both-rates lists every tied product', () => {
  it('hammock ke dono types ke price = both hammocks', async () => {
    const out = await ask('hammock ke dono types ke price batao');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('dono hammock ke price = both', async () => {
    const out = await ask('dono hammock ke price batao');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('car ya window dono ke rates = both', async () => {
    const out = await ask('hammock car ke liye hai ya window ke liye, dono ke rates?');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
  it('hammock ke rates (plural) = both, no silent pick', async () => {
    const out = await ask('hammock ke rates batao');
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/44\.95/);
  });
});

describe('brain46-3: animal-count quantity totals', () => {
  it('2 dogs dono ke liye vest total = 2-Pack 99.95', async () => {
    const out = await ask('2 dogs hain, dono ke liye vest ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('2 cats window hammock total = 89.90', async () => {
    const out = await ask('2 cats ke liye window hammock ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/89\.90/);
  });
  it('guard: 2 dogs size ask stays a size ask, no total', async () => {
    const out = await ask('mere 2 dogs hain, vest konsa size hoga?');
    expect(out.responseText).toMatch(/weight|chest|size/i);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
});

describe('brain46-4: bulk percent/discount without total word', () => {
  it('bulk 10 vest percent discount = 499.75 + honest no bulk %', async () => {
    const out = await ask('bulk mein 10 vest lun to kitna percent discount milega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/499\.75/);
    expect(out.responseText).toMatch(/bulk discount listed nahi|koi bulk/i);
  });
  it('10 vest par discount milega = 499.75 + honest', async () => {
    const out = await ask('10 vest par discount milega kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/499\.75/);
  });
});

describe('brain46-5: single-item pack count + pack-only units', () => {
  it('do bandana pack = two packs 49.90', async () => {
    const out = await ask('do bandana pack ka total kitna?');
    expect(out.responseText).toMatch(/49\.90/);
  });
  it('paanch bandana pack = five packs 124.75', async () => {
    const out = await ask('paanch bandana pack ka total kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/124\.75/);
  });
  it('paanch bandana (units, pack-only) = 3 packs 74.85 stated', async () => {
    const out = await ask('paanch bandana ka total kitna?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/74\.85/);
  });
  it('generic apparel: do cap pack = 40', async () => {
    const out = await askApparel('do cap pack ka total kitna?');
    expect(out.responseText).toMatch(/40/);
  });
  it('guard: vest 2-pack price still 99.95', async () => {
    const out = await ask('vest 2-pack ka price kitna hai?');
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('guard: do vest total still 99.95', async () => {
    const out = await ask('do vest ka total kitna?');
    expect(out.responseText).toMatch(/99\.95/);
  });
});

describe('brain46-6: negation + two-item total totals the requested pair', () => {
  it('vest nahi, mat aur bandana total = 89.90', async () => {
    const out = await ask('vest nahi chahiye, mat aur bandana ka total batao');
    expect(out.responseText).toMatch(/89\.90/);
  });
  it('mat nahi, sirf vest aur bandana total = listed bundle total 74.90', async () => {
    const out = await ask('mat nahi chahiye, sirf vest aur bandana ka total batao');
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/total|bundle/i);
  });
  it('guard: vest nahi sirf bandana price = 24.95 only', async () => {
    const out = await ask('vest nahi chahiye, sirf bandana ka price batao');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
});

describe('brain46-7: budget pool includes pack-only; above-budget list', () => {
  it('under 30 dollars lists bandana 2-Pack 24.95', async () => {
    const out = await ask('under 30 dollars mein kya kya hai?');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/koi listed product nahi/i);
  });
  it('60 se zyada walay products lists mat + car hammock, not bandana', async () => {
    const out = await ask('60 dollar se zyada walay products konsay hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/24\.95/);
  });
  it('EN products over 60 dollars lists mat + car hammock', async () => {
    const out = await ask('which products are over 60 dollars?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/79\.95/);
  });
});

describe('brain46-8: cheapest-except honours the exclusion', () => {
  it('bandana ke ilawa sab se sasta = cat window 44.95, bandana not crowned', async () => {
    const out = await ask('bandana ke ilawa sab se sasta product konsa hai?');
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/sasta listed product Cooling Bandana/i);
  });
  it('except the vest, cheapest list excludes the vest', async () => {
    const out = await ask('except the vest, what is the cheapest product?');
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
});

describe('brain46-9: bundle saving equation', () => {
  it('bundle mein kitni bachat = 10.00 (84.90 vs 74.90)', async () => {
    const out = await ask('vest aur bandana bundle mein kitni bachat hoti hai?');
    expect(out.responseText).toMatch(/10\.00/);
    expect(out.responseText).toMatch(/74\.90/);
    expect(out.responseText).toMatch(/84\.90/);
  });
  it('bundle ya alag alag farq = 10.00', async () => {
    const out = await ask('bundle lun ya vest aur bandana alag alag, price mein kitna farq hai?');
    expect(out.responseText).toMatch(/10\.00/);
  });
});

describe('brain46-10: faulty money-back, no faulty fact listed', () => {
  it('kharab nikla paisay wapas: faulty not listed, exchange scoped', async () => {
    const out = await ask('product kharab nikla to paisay wapas milenge?');
    expect(out.responseText).toMatch(/faulty|kharab/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/30 din|30 days/i);
  });
});
