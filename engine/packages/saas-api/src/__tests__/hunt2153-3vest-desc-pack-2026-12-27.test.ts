import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { extractProductCards, processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt2153 (2026-12-27, live PR #240/#241): typed
 * "3 cooling vest lun to total kitna hoga?" on WagBreeze first
 * dumped the Vest+Bandana bundle (A$74.90, no total), then
 * totalled 3 singles A$179.85 beside the listed 2-pack
 * A$99.95 (correct A$159.90). Local typed/card/variant shapes
 * all passed (hunt1753 13/13) — the live shape is a TYPED
 * single card beside a DESCRIPTION-priced pack record (Whop
 * scrape: "Product: Dog Cooling Vest 2-Pack / Description:
 * Christmas Sale: A$99.95 (A$119.90 bought separately)", no
 * Price: line) among many other products. The card parser
 * dropped that record price-less, so the quantity path
 * totalled singles and the block completer never replaces a
 * stated total. Class: a labelled record priced only in its
 * Description sale line is a priced card, generically; a
 * bundle record never substitutes for a quantity total and
 * compare-at/bought-separately amounts never bind.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);

async function seedWag() {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t1','u1','WagBreeze','wag','2026-01-01','2026-01-01')`).run();
  const others = [
    ['Dog Car Hammock', '79.95'], ['XL Pet Cooling Mat', '64.95'], ['Cat Water Fountain', '79.95'],
    ['Dog Cooling Bandana 2-Pack', '24.95'], ['Dog Cooling Vest Harness', '79.95'], ['Snuffle Mat', '34.95'],
    ['Portable Water Bottle', '19.95'], ['Splash Sprinkler Pad', '49.95'], ['Lick Mat', '14.95'],
    ['Road Trip Kit', '109.95'], ['Cooling Towel', '16.95'], ['Pet Hair Remover', '12.95'],
  ].map(([name, price], i) => ({
    title: `${name} — WagBreeze Australia`,
    sourceUrl: `https://wagbreeze.store/products/p${i}`,
    content: desc(`Product: ${name}\nDescription: Christmas Sale: A$${price}, free shipping Australia-wide. Cooling comfort for dogs and cats in summer heat, vest bandana mat hammock essentials.`),
  }));
  const pages = [
    { title: 'WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/', content: desc('WagBreeze Australia — pet summer essentials. Free shipping Australia-wide. Shop the Cooling Vest. Christmas Sale ends 31 Dec 2026.') },
    { title: 'Shop the Cooling Vest', sourceUrl: 'https://wagbreeze.store/collections/vest', content: 'Product: Shop the Cooling Vest | Price: A$59.95' },
    { title: 'Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest',
      content: desc('Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock') },
    { title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/vest-2pack',
      content: desc('Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.') },
    { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
      content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.The cooling vest is designed to be soaked in water, wrung out and worn on warm days.") },
    ...others,
    { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
  ];
  await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}

async function ask(provider: any, message: string, profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }, tenantId = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt2153 desc-priced pack record binds beside typed single (live shape)', () => {
  it('exact live RU ask: 3 = 159.90, no bundle dump, no singles total', async () => {
    const out = await ask(await seedWag(), '3 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90|84\.90/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('live probe variant: 3 vest ka total = 159.90', async () => {
    const out = await ask(await seedWag(), '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('EN: how much for 3 cooling vests = 159.90', async () => {
    const out = await ask(await seedWag(), 'How much for 3 cooling vests in total?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('2 vests = 99.95 desc-priced 2-pack, never 119.90 singles/bought-separately', async () => {
    const out = await ask(await seedWag(), '2 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/99\.95/);
    expect(out).not.toMatch(/119\.90|74\.90/);
  });
  it('4 vests = 199.90 two desc-priced packs', async () => {
    const out = await ask(await seedWag(), '4 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/199\.90/);
    expect(out).not.toMatch(/239\.80|74\.90/);
  });
  it('bundle ask itself still answers bundle price (guard)', async () => {
    const out = await ask(await seedWag(), 'Cooling Vest + Bandana bundle ki price kya hai?');
    expect(out).toMatch(/74\.90/);
  });
  it('no-pack product totals singles honestly (mat)', async () => {
    const out = await ask(await seedWag(), '3 cooling mat lun to total kitna hoga?');
    expect(out).toMatch(/194\.85/);
    expect(out).not.toMatch(/74\.90|99\.95/);
  });
});

describe('hunt2153 card parser: description sale price binds, compare-at never', () => {
  it('desc-priced pack card carries its sale price, not bought-separately', () => {
    const kb = [
      '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
      '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.',
    ].join('\n\n');
    const cards = extractProductCards(kb, 96);
    const pack = cards.find((c) => /2-pack/i.test(c.title));
    expect(pack?.price).toMatch(/99\.95/);
    expect(pack?.price).not.toMatch(/119\.90/);
  });
  it('generic tenant: desc-priced 3-pack card binds (socks)', () => {
    const kb = [
      '[Cotton Socks] Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock',
      '[Cotton Socks 3-Pack] Product: Cotton Socks 3-Pack\nDescription: Summer Sale: $24.00 ($30.00 bought separately). Three pairs.',
      '[Cotton Socks + Ceramic Mug Bundle] Product: Cotton Socks + Ceramic Mug Bundle\nDescription: Summer Sale: $19.95 ($25.00 bought separately) What\'s included: 1 x Cotton Socks and 1 x Ceramic Mug.',
    ].join('\n\n');
    const cards = extractProductCards(kb, 96);
    expect(cards.find((c) => /3-pack/i.test(c.title))?.price).toMatch(/24\.00/);
    expect(cards.find((c) => /bundle/i.test(c.title))?.price).toMatch(/19\.95/);
  });
  it('compare-at-only description binds no price (guard)', () => {
    const kb = '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nDescription: Regular price A$119.90, compare-at A$129.90. Two cooling vests.';
    const cards = extractProductCards(kb, 96);
    expect(cards.find((c) => /2-pack/i.test(c.title))?.price).toBeUndefined();
  });
  it('typed Price line still wins over description amount (guard)', () => {
    const kb = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nDescription: Christmas Sale: A$49.95 for the bandana add-on.';
    const cards = extractProductCards(kb, 96);
    expect(cards.find((c) => c.title === 'Dog Cooling Vest')?.price).toMatch(/59\.95/);
  });
});
