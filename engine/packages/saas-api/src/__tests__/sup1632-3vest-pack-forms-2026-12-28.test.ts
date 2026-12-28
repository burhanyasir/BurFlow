import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { extractProductCards, processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Sup1632 (2026-12-28, live PR #243 20649cf): typed
 * "3 vest ka total kitna hoga?" STILL answered 3 singles
 * A$179.85 beside the listed 2-pack A$99.95 (correct
 * A$159.90) after fix1547 (continuation-priced pack,
 * duplicate pack range, harness sibling, bare-$). Probe
 * matrix of further live-shaped pack records reproduced
 * the same 179.85 (or worse) on the integrate tip:
 *  1. Suffix-currency pack price ("Price: $99.95 AUD" /
 *     desc "Christmas Sale: $99.95 AUD" — Shopify's default
 *     money format) bound as bare-$ beside an A$ single.
 *  2. Range-headline card (A$59.95-A$99.95) whose priced
 *     variants are uniform size-only lines (XS..XL all
 *     A$59.95, pack variant chunk-truncated): the high end
 *     was unexplained and no pack form composed.
 *  3. Savings amount in the pack title ("2-Pack (Save
 *     A$19.95)") bound as the pack PRICE by the knowledge
 *     scan -> wrong-cheap A$79.90 total.
 *  4. Pack forms named without "pack": "Set of 2",
 *     "2 x Dog Cooling Vest", variant "M / 2 Vests",
 *     "Dog Cooling Vest Duo" totalled singles or asked
 *     an ambiguity question.
 * Class rule, generic: a same-product multi-unit form
 * however named/priced composes the cheapest listed
 * total; a savings amount is never a price; a duo/pair
 * form only counts when its price sits between one and
 * two singles (a pair of shoes is one unit); a range
 * high end explained by a pricier variant, or a larger
 * pack evidenced on the card, never invents a 2-pack.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);
const SINGLE = 'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nCompare at: AUD 109.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock';

async function seed(pages: any[], tenant = 't1', name = 'WagBreeze') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
const wag = (vestContent: string, extra: any[] = []) => seed([
  { title: 'Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest', content: desc(vestContent) },
  ...extra,
  { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
    content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.") },
  { title: 'Dog Cooling Vest Harness — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/harness',
    content: desc('Product: Dog Cooling Vest Harness\nPrice: AUD 79.95\nVariant: M | Price: AUD 79.95 | Availability: In stock') },
  { title: 'Dog Cooling Bandana 2-Pack — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/bandana',
    content: desc('Product: Dog Cooling Bandana 2-Pack\nDescription: Christmas Sale: A$24.95, free shipping Australia-wide.') },
  { title: 'XL Pet Cooling Mat — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/mat',
    content: desc('Product: XL Pet Cooling Mat\nDescription: Christmas Sale: A$64.95, free shipping Australia-wide.') },
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
]);
const packPage = (title: string, content: string) => ({
  title, sourceUrl: 'https://wagbreeze.store/products/vest-2pack', content: desc(content),
});
async function ask(provider: any, message = '3 vest ka total kitna hoga?', tenant = 't1', profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong|konsa wala/i;

describe('sup1632 pack forms missed after fix1547', () => {
  it('typed suffix-currency pack price ($99.95 AUD): 3 = 159.90', async () => {
    const out = await ask(await wag(SINGLE, [packPage('Dog Cooling Vest 2-Pack — WagBreeze Australia',
      'Product: Dog Cooling Vest 2-Pack\nPrice: $99.95 AUD\nTwo cooling vests.')]));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('description suffix-currency pack price: 3 = 159.90', async () => {
    const out = await ask(await wag(SINGLE, [packPage('Dog Cooling Vest 2-Pack — WagBreeze Australia',
      'Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: $99.95 AUD, free shipping Australia-wide. Two cooling vests.')]));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('savings amount in pack title is never the pack price: 3 = 159.90, never 79.90', async () => {
    const out = await ask(await wag(SINGLE, [packPage('Dog Cooling Vest 2-Pack (Save A$19.95) — WagBreeze Australia',
      'Product: Dog Cooling Vest 2-Pack (Save A$19.95)\nPrice: AUD 99.95\nTwo cooling vests.')]));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/79\.90|179\.85/);
  });
  it('savings-only pack record, no pack price listed: honest singles, never 79.90 (guard)', async () => {
    const out = await ask(await wag(SINGLE, [packPage('Dog Cooling Vest 2-Pack (Save A$19.95) — WagBreeze Australia',
      'Product: Dog Cooling Vest 2-Pack (Save A$19.95)\nDescription: Two cooling vests, free shipping Australia-wide.')]));
    expect(out).toMatch(/179\.85/);
    expect(out).not.toMatch(/79\.90|159\.90/);
  });
  it('range card, uniform size-only variants, pack variant truncated: 3 = 159.90', async () => {
    const out = await ask(await wag(
      'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 – AUD 99.95\nCompare at: AUD 84.95\n'
      + ['XS', 'S', 'M', 'L', 'XL'].map((s) => `Variant: ${s} | Price: AUD 59.95 | Availability: In stock`).join('\n')));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
  it('range high end explained by pricier XL variant: no invented pack (guard)', async () => {
    const out = await ask(await wag(
      'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 – AUD 99.95\n'
      + 'Variant: M | Price: AUD 59.95 | Availability: In stock\nVariant: L | Price: AUD 59.95 | Availability: In stock\nVariant: XL | Price: AUD 99.95 | Availability: In stock'));
    expect(out).not.toMatch(/159\.90/);
  });
  it('set-of-2 pack title: 3 = 159.90', async () => {
    const out = await ask(await wag(SINGLE, [packPage('Dog Cooling Vest Set of 2 — WagBreeze Australia',
      'Product: Dog Cooling Vest Set of 2\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.')]));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('2x pack title: 3 = 159.90, no ambiguity question', async () => {
    const out = await ask(await wag(SINGLE, [packPage('2 x Dog Cooling Vest — WagBreeze Australia',
      'Product: 2 x Dog Cooling Vest\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.')]));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|299\.85/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('variant named by count + noun (M / 2 Vests): 3 = 159.90', async () => {
    const out = await ask(await wag(
      'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 – AUD 99.95\n'
      + 'Variant: M / 1 Vest | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2 Vests | Price: AUD 99.95 | Availability: In stock'));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|299\.85/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('duo pack title priced between one and two singles: 3 = 159.90', async () => {
    const out = await ask(await wag(SINGLE, [packPage('Dog Cooling Vest Duo — WagBreeze Australia',
      'Product: Dog Cooling Vest Duo\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately). Two cooling vests.')]));
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85|74\.90/);
  });
});

describe('sup1632 generic sibling tenants + guards', () => {
  const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
  it('socks: suffix-USD description pack price, 3 = 24.00', async () => {
    const provider = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nSoft cotton socks.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nDescription: Summer Sale: $24.00 USD, free shipping. Three pairs.' },
    ], 't2', 'SockShop');
    const out = await ask(provider, 'How much for 3 cotton socks in total?', 't2', profile);
    expect(out).toMatch(/24\.00/);
    expect(out).not.toMatch(/30\.00/);
  });
  it('socks: set-of-3 title, 4 = 34.00', async () => {
    const provider = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nSoft cotton socks.' },
      { title: 'Cotton Socks Set of 3', sourceUrl: 'https://sockshop.example/products/socks-set',
        content: 'Product: Cotton Socks Set of 3\nDescription: Summer Sale: $24.00, free shipping. Three pairs.' },
    ], 't2', 'SockShop');
    const out = await ask(provider, 'How much for 4 cotton socks in total?', 't2', profile);
    expect(out).toMatch(/34\.00/);
    expect(out).not.toMatch(/40\.00/);
  });
  it('pair of shoes is one unit: 3 pairs = 237, never duo-combo (guard)', async () => {
    const provider = await seed([
      { title: 'Running Shoes', sourceUrl: 'https://shoe.example/products/shoes',
        content: 'Product: Running Shoes\nPrice: GBP 79.00\nVariant: UK 9 | Price: GBP 79.00 | Availability: In stock\nLightweight running shoes.' },
      { title: 'Running Shoes Pair', sourceUrl: 'https://shoe.example/products/shoes-pair',
        content: 'Product: Running Shoes Pair\nDescription: Sale: £79.00, free shipping. One pair of running shoes.' },
    ], 't3', 'ShoeShop');
    const out = await ask(provider, 'How much for 3 running shoes in total?', 't3',
      { companyName: 'ShoeShop', businessType: 'retail', industry: 'E-commerce' });
    expect(out).toMatch(/237/);
    expect(out).not.toMatch(/158/);
  });
  it('larger pack evidenced: two chairs never priced at the 4-pack (guard)', async () => {
    const provider = await seed([
      { title: 'Dining Chair', sourceUrl: 'https://furn.example/products/chair',
        content: 'Product: Dining Chair\nPrice: GBP 79.00 – GBP 279.00\nVariant: Single | Price: GBP 79.00 | Availability: In stock\nVariant: 4-Pack | Price: GBP 279.00 | Availability: In stock\nOak dining chair.' },
    ], 't4', 'FurnShop');
    const out = await ask(provider, 'How much for 2 dining chairs in total?', 't4',
      { companyName: 'FurnShop', businessType: 'retail', industry: 'E-commerce' });
    expect(out).toMatch(/158/);
    expect(out).not.toMatch(/279/);
  });
});

describe('sup1632 card parser units', () => {
  it('suffix-currency typed and description prices bind with the code symbol', () => {
    const kb = [
      '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest 2-Pack\nPrice: $99.95 AUD\nTwo cooling vests.',
      '[Cotton Socks 3-Pack] Product: Cotton Socks 3-Pack\nDescription: Summer Sale: $24.00 USD, free shipping.',
      '[Mug Set of 2] Product: Mug Set of 2\nDescription: Sale: 19.95 EUR, free shipping.',
    ].join('\n\n');
    const cards = extractProductCards(kb, 96);
    expect(cards.find((c) => /2-pack/i.test(c.title))?.price).toBe('A$99.95');
    expect(cards.find((c) => /3-pack/i.test(c.title))?.price).toBe('US$24.00');
    expect(cards.find((c) => /set of 2/i.test(c.title))?.price).toBe('€19.95');
  });
});
