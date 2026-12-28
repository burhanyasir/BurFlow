import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { extractProductCards, processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Fix1547 (2026-12-28, live PR #242 c7fff0f): WagBreeze typed
 * "3 vest ka total kitna hoga?" still answered the bundle dump
 * A$74.90 / 3 singles A$179.85 beside the listed 2-pack
 * A$99.95 (correct A$159.90), although the hunt2153 suite
 * passed locally. Reproduced live-shaped divergences the
 * hunt2153 fixture did not carry:
 *  1. Pack price in a description CONTINUATION sentence
 *     ("Description: Two cooling vests. Christmas Sale price
 *     A$99.95, was A$119.90.") — chunking puts the sale
 *     sentence in its own paragraph, the card parser read
 *     only the Description: line and dropped the pack
 *     price-less -> 3 singles.
 *  2. Duplicate same-title pack records at distinct prices
 *     (stale A$119.90 beside current A$99.95) merge into one
 *     range card A$99.95-A$119.90; the quantity combo only
 *     accepted a non-range titled-pack price, so the pack
 *     form was invisible -> bundle dump.
 *  3. Sibling-form records (vest harness A$79.95 typed +
 *     A$59.95 desc) entered the bare-"vest" ambiguity list
 *     as options beside the cooling vest.
 * Class rule, generic: quantity maths considers a pack sold
 * as a separate product however its price is recorded
 * (typed, description line, description continuation,
 * duplicate records), takes the cheapest credible listed
 * combination, and a bundle/compare-at/sibling-form record
 * never substitutes for the named product's total. No pack
 * listed -> honest singles total.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);

const others = [
  ['Dog Car Hammock', '79.95'], ['XL Pet Cooling Mat', '64.95'], ['Cat Water Fountain', '79.95'],
  ['Dog Cooling Bandana 2-Pack', '24.95'], ['Snuffle Mat', '34.95'],
  ['Portable Water Bottle', '19.95'], ['Splash Sprinkler Pad', '49.95'], ['Lick Mat', '14.95'],
  ['Road Trip Kit', '109.95'], ['Cooling Towel', '16.95'], ['Pet Hair Remover', '12.95'],
  ['Cat Litter Trapping Mat', '39.95'], ['Frozen Paw Treat Mould 2-Pack', '29.95'],
  ['Pet Hair Roller', '19.95'], ['Slow Feeder Bowl', '24.95'],
  ['Dog Paw Cleaner', '22.95'], ['Cat Scratcher', '44.95'], ['Pet Blanket', '34.95'],
  ['Dog Leash', '27.95'], ['Pet Shampoo', '18.95'], ['Cat Toy Wand', '11.95'],
].map(([name, price], i) => ({
  title: `${name} — WagBreeze Australia`,
  sourceUrl: `https://wagbreeze.store/products/p${i}`,
  content: desc(`Product: ${name}\nDescription: Christmas Sale: A$${price}, free shipping Australia-wide. Cooling comfort for dogs and cats in summer heat, vest bandana mat hammock essentials.`),
}));

async function seedWag(packContent: string, extra: any[] = []) {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t1','u1','WagBreeze','wag','2026-01-01','2026-01-01')`).run();
  const pages = [
    { title: 'WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/', content: desc('WagBreeze Australia — pet summer essentials. Free shipping Australia-wide. Shop the Cooling Vest. Christmas Sale ends 31 Dec 2026.') },
    { title: 'Shop the Cooling Vest', sourceUrl: 'https://wagbreeze.store/collections/vest', content: 'Product: Shop the Cooling Vest | Price: A$59.95' },
    { title: 'Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest',
      content: desc('Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nCompare at: AUD 109.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock') },
    { title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/vest-2pack',
      content: desc(packContent) },
    { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
      content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.The cooling vest is designed to be soaked in water, wrung out and worn on warm days.") },
    { title: 'Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/harness',
      content: desc('Product: Dog Cooling Vest Harness — Reflective Quick-Release\nPrice: AUD 79.95\nVariant: M | Price: AUD 79.95 | Availability: In stock') },
    { title: 'Dog Cooling Vest Harness — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/harness',
      content: desc('Product: Dog Cooling Vest Harness\nDescription: Christmas Sale: A$59.95 (A$79.95 bought separately). Reflective harness vest.') },
    { title: 'Dog Cooling Vest Harness — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/harness2',
      content: desc('Product: Dog Cooling Vest Harness\nDescription: Christmas Sale: A$79.95, free shipping Australia-wide. Reflective harness vest.') },
    ...extra,
    ...others,
    { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
  ];
  await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}

const CONTINUATION_PACK = 'Product: Dog Cooling Vest 2-Pack\nDescription: Two cooling vests for two dogs. Christmas Sale price A$99.95, was A$119.90. Free shipping Australia-wide.';
const STALE_PACK = [{
  title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia',
  sourceUrl: 'https://wagbreeze.store/products/vest-2pack-old',
  content: desc('Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$119.90 (A$139.90 bought separately). Two cooling vests.'),
}];

async function ask(provider: any, message: string, profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }, tenantId = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('fix1547 live shapes: continuation-priced pack + duplicate pack + harness sibling', () => {
  it('exact live RU ask, worst-case combined shape: 3 = 159.90', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90|239\.85|options listed|konsa wala/i);
    expect(out).not.toMatch(NO_BAD);
  });
  it('RU variant: 3 cooling vest lun to total = 159.90', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), '3 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('EN: how much for 3 cooling vests = 159.90', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), 'How much for 3 cooling vests in total?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('2 vests = 99.95 pack, never stale 119.90 or singles', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), '2 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/99\.95/);
    expect(out).not.toMatch(/119\.90|74\.90/);
  });
  it('4 vests = 199.90 two packs', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), '4 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/199\.90/);
    expect(out).not.toMatch(/239\.80|74\.90/);
  });
  it('duplicate pack records alone (desc-line price): 3 = 159.90, no bundle dump', async () => {
    const out = await ask(await seedWag(
      'Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.',
      STALE_PACK), '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('harness sibling alone never enters bare-vest options: 3 = 159.90', async () => {
    const out = await ask(await seedWag(
      'Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.'),
      '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/harness|options listed|konsa wala/i);
  });
  it('bundle ask itself still answers bundle price (guard)', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), 'Cooling Vest + Bandana bundle ki price kya hai?');
    expect(out).toMatch(/74\.90/);
  });
  it('no-pack product totals singles honestly (mat)', async () => {
    const out = await ask(await seedWag(CONTINUATION_PACK, STALE_PACK), '3 cooling mat lun to total kitna hoga?');
    expect(out).toMatch(/194\.85/);
    expect(out).not.toMatch(/74\.90|99\.95/);
  });
});

describe('fix1547 generic sibling tenant: socks pack continuation + duplicate + mug bundle', () => {
  async function seedSocks() {
    const db = createDatabase(':memory:');
    db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
    db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t2','u1','SockShop','socks','2026-01-01','2026-01-01')`).run();
    const pages = [
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nSoft cotton socks for everyday wear.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nDescription: Three pairs of cotton socks. Summer Sale price $24.00, was $30.00. Free shipping.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack-old',
        content: 'Product: Cotton Socks 3-Pack\nDescription: Summer Sale: $27.00 ($30.00 bought separately). Three pairs.' },
      { title: 'Cotton Socks + Ceramic Mug Bundle', sourceUrl: 'https://sockshop.example/products/bundle',
        content: "Product: Cotton Socks + Ceramic Mug Bundle\nDescription: Summer Sale: $19.95 ($25.00 bought separately) What's included: 1 x Cotton Socks and 1 x Ceramic Mug." },
      { title: 'Ceramic Mug', sourceUrl: 'https://sockshop.example/products/mug',
        content: 'Product: Ceramic Mug\nPrice: USD 15.00\nVariant: Single | Price: USD 15.00 | Availability: In stock' },
    ];
    await persistCrawledPages({ db: db as any, tenantId: 't2', crawledBy: 'test', pages });
    return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
  }
  const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
  it('EN 3 socks = 24.00 pack, no bundle, no singles', async () => {
    const out = await ask(await seedSocks(), 'How much for 3 cotton socks in total?', profile, 't2');
    expect(out).toMatch(/24\.00/);
    expect(out).not.toMatch(/30\.00|19\.95|27\.00/);
  });
  it('EN 4 socks = 34.00 pack + single', async () => {
    const out = await ask(await seedSocks(), 'How much for 4 cotton socks in total?', profile, 't2');
    expect(out).toMatch(/34\.00/);
    expect(out).not.toMatch(/40\.00|19\.95/);
  });
  it('EN 2 socks = 20.00 honest singles (pack is 3)', async () => {
    const out = await ask(await seedSocks(), 'How much for 2 cotton socks in total?', profile, 't2');
    expect(out).toMatch(/20\.00/);
    expect(out).not.toMatch(/19\.95/);
  });
  it('RU 3 socks = 24.00', async () => {
    const out = await ask(await seedSocks(), '3 cotton socks ka total kitna hoga?', profile, 't2');
    expect(out).toMatch(/24\.00/);
    expect(out).not.toMatch(/19\.95|30\.00/);
  });
});

describe('fix1547 card parser units', () => {
  it('description continuation sale amount binds pack card, was-amount never', () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
      '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nDescription: Two cooling vests for two dogs.\n\nChristmas Sale price A$99.95, was A$119.90. Free shipping Australia-wide.',
    ].join('\n\n');
    const cards = extractProductCards(kb, 96);
    const pack = cards.find((c) => /2-pack/i.test(c.title));
    expect(pack?.price).toMatch(/99\.95/);
    expect(pack?.price).not.toMatch(/119\.90/);
  });
  it('compare-at-only continuation binds no price (guard)', () => {
    const kb = '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nDescription: Two cooling vests.\n\nRegular price A$119.90, compare-at A$129.90.';
    const cards = extractProductCards(kb, 96);
    expect(cards.find((c) => /2-pack/i.test(c.title))?.price).toBeUndefined();
  });
  it('typed Price line still wins over continuation amount (guard)', () => {
    const kb = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDescription: Our best seller.\n\nChristmas Sale price A$49.95 for the bandana add-on.';
    const cards = extractProductCards(kb, 96);
    expect(cards.find((c) => c.title === 'Dog Cooling Vest')?.price).toMatch(/59\.95/);
  });
});
