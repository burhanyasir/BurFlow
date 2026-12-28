import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1853 (2026-12-28, live PR #244 probe): duplicate/stale
 * records of the SAME product from duplicate sources
 * (Shopify + Whop) bind as if they were distinct offers.
 * Typed "3 vest ka total kitna hoga?" listed three options
 * (2-Pack A$99.95 + single A$84.95 = A$184.90; 2-Pack
 * A$99.95 + single A$59.95 = A$159.90; 2-Pack A$49.98 +
 * single A$59.95 = A$109.93) plus a clarifying question,
 * and "2 vest pack aur 1 single vest ka total kitna hoga?"
 * answered "2 x Pack A$49.98 + Single A$59.95 = A$159.91".
 * A$49.98 is the per-vest amount of the A$99.95 2-pack
 * (99.95 / 2), A$84.95 a stale single record; the canonical
 * listed offer repeated across records is single A$59.95 /
 * 2-pack A$99.95, so both asks total exactly A$159.90.
 * Generic class, every business: duplicate records of one
 * product/pack at conflicting prices resolve to the
 * canonical (repeated / credible) price — a per-unit
 * amount never binds as the pack price, and a lone stale
 * duplicate never turns one product into an options list.
 * Genuinely distinct products (fountain vs fountain with
 * filter, cat vs dog hammock) and a lone pack priced below
 * its single (no competing pack record) keep existing
 * behaviour.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);

async function seed(pages: any[], tenant = 't1', name = 'WagBreeze') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
// Live-shaped duplicate catalogue: the same vest recorded by
// two sources under variant titles, one stale single price,
// one per-unit pack amount recorded as a pack price.
const wag = () => seed([
  { title: 'Sale Dog Cooling Vest — Wet, Wring & Wear', sourceUrl: 'https://whop.com/wagbreeze/vest',
    content: desc('Product: Sale Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 84.95\nVariant: M / Single | Price: AUD 84.95 | Availability: In stock') },
  { title: 'Sale Dog Cooling Vest 2-Pack', sourceUrl: 'https://whop.com/wagbreeze/vest-2pack',
    content: desc('Product: Sale Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.') },
  { title: 'Shop the Cooling Vest', sourceUrl: 'https://wagbreeze.store/collections/vest',
    content: desc('Product: Shop the Cooling Vest\nPrice: A$59.95\nVariant: M / Single | Price: A$59.95 | Availability: In stock') },
  { title: 'Shop the Cooling Vest 2-Pack', sourceUrl: 'https://wagbreeze.store/collections/vest-2pack',
    content: desc('Product: Shop the Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95, free shipping Australia-wide.') },
  { title: 'Dog Cooling Vest — Wet, Wring & Wear — Dog Cooling Vest', sourceUrl: 'https://wagbreeze.store/products/vest',
    content: desc('Product: Dog Cooling Vest — Wet, Wring & Wear — Dog Cooling Vest\nPrice: AUD 59.95\nCompare at: AUD 109.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock') },
  // Per-unit amount recorded as its own pack record.
  { title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/vest-pack-per-unit',
    content: desc('Product: Dog Cooling Vest 2-Pack\nPrice: AUD 49.98\nDescription: Christmas Sale: 2-Pack A$99.95 (Pack A$49.98 each), free shipping Australia-wide. Single A$59.95.') },
  { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
    content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.") },
  { title: 'Dog Cooling Vest Harness — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/harness',
    content: desc('Product: Dog Cooling Vest Harness\nPrice: AUD 79.95\nVariant: M | Price: AUD 79.95 | Availability: In stock') },
  { title: 'Dog Cooling Bandana 2-Pack — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/bandana',
    content: desc('Product: Dog Cooling Bandana 2-Pack\nDescription: Christmas Sale: A$24.95, free shipping Australia-wide.') },
  { title: 'Dog Cooling Bandana — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/bandana-single',
    content: desc('Product: Dog Cooling Bandana\nDescription: Christmas Sale: A$39.95, free shipping Australia-wide.') },
  { title: 'XL Pet Cooling Mat — WagBreeze Australia', sourceUrl: 'https://wagbreeze.store/products/mat',
    content: desc('Product: XL Pet Cooling Mat\nDescription: Christmas Sale: A$64.95, free shipping Australia-wide.') },
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
]);
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt1853 duplicate/stale pack records', () => {
  it('exact live shape 1: 3 vest = one exact total 159.90, no wrong options, no clarifier', async () => {
    const out = await ask(await wag(), '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/184\.90|109\.93|84\.95|49\.98|179\.85/);
    expect(out).not.toMatch(/konsa wala|which one/i);
    expect(out).not.toMatch(NO_BAD);
  });
  it('exact live shape 2: 2 vest pack + 1 single = 159.90, pack 99.95 never per-unit 49.98', async () => {
    const out = await ask(await wag(), '2 vest pack aur 1 single vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).toMatch(/99\.95/);
    expect(out).not.toMatch(/159\.91|49\.98|84\.95/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('neighbours: 2 vest = 99.95, 4 vest = 199.90, single price, pack price', async () => {
    const p = await wag();
    const two = await ask(p, '2 vest ka total kitna hoga?');
    expect(two).toMatch(/99\.95/);
    expect(two).not.toMatch(/49\.98|119\.90|84\.95/);
    const four = await ask(p, '4 vest ka total kitna hoga?');
    expect(four).toMatch(/199\.90/);
    expect(four).not.toMatch(/49\.98|84\.95/);
    const single = await ask(p, 'vest ki price kitni hai?');
    expect(single).toMatch(/59\.95/);
    expect(single).not.toMatch(/84\.95/);
    const pack = await ask(p, 'vest 2-pack ki price kitni hai?');
    expect(pack).toMatch(/99\.95/);
    expect(pack).not.toMatch(/49\.98/);
  });
  it('lone pack below single keeps binding (no competing pack record): bandana packs', async () => {
    const p = await wag();
    expect(await ask(p, 'do bandana pack ka total kitna?')).toMatch(/49\.90/);
    expect(await ask(p, 'ek vest aur do bandana pack, total kitna?')).toMatch(/109\.85/);
  });
  it('distinct products stay ambiguous: fountain family + hammocks list options', async () => {
    const provider = await seed([
      { title: 'Cat Water Fountain', sourceUrl: 'https://pet.example/fountain',
        content: 'Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Single | Price: AUD 79.95 | Availability: In stock' },
      { title: 'Cat Water Fountain with Filter', sourceUrl: 'https://pet.example/fountain-filter',
        content: 'Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Single | Price: AUD 94.95 | Availability: In stock' },
      { title: 'Cat Window Hammock', sourceUrl: 'https://pet.example/cat-hammock',
        content: 'Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Single | Price: AUD 44.95 | Availability: In stock' },
      { title: 'Dog Car Hammock', sourceUrl: 'https://pet.example/dog-hammock',
        content: 'Product: Dog Car Hammock\nPrice: AUD 79.95\nVariant: Single | Price: AUD 79.95 | Availability: In stock' },
    ], 't3', 'PetShop');
    const profile = { companyName: 'PetShop', businessType: 'pet', industry: 'E-commerce' };
    const fountain = await ask(provider, 'cat water fountain ki price kitni hai?', 't3', profile);
    expect(fountain).toMatch(/79\.95/);
    expect(fountain).toMatch(/94\.95/);
    expect(fountain).toMatch(/konsa wala|which one/i);
    const hammock = await ask(provider, 'do hammock ka total kitna hoga?', 't3', profile);
    expect(hammock).toMatch(/89\.90/);
    expect(hammock).toMatch(/159\.90/);
    expect(hammock).toMatch(/konsa wala|which one/i);
  });
  it('other vertical duplicates: socks stale single + per-unit pack record', async () => {
    const provider = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
      { title: 'Shop the Cotton Socks', sourceUrl: 'https://sockshop.example/collections/socks',
        content: 'Product: Shop the Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock' },
      { title: 'Sale Cotton Socks', sourceUrl: 'https://market.example/socks',
        content: 'Product: Sale Cotton Socks\nPrice: USD 14.00\nVariant: Single | Price: USD 14.00 | Availability: In stock' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nDescription: Summer Sale: $24.00, free shipping. Three pairs.' },
      { title: 'Cotton Socks 3-Pack — Market', sourceUrl: 'https://market.example/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nPrice: USD 8.00\nDescription: 3-Pack $24.00 (Pack $8.00 each). Single $10.00.' },
      { title: 'Wool Socks', sourceUrl: 'https://sockshop.example/products/wool',
        content: 'Product: Wool Socks\nPrice: USD 14.00\nVariant: Single | Price: USD 14.00 | Availability: In stock\nWarm wool socks.' },
    ], 't2', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const four = await ask(provider, 'How much for 4 cotton socks in total?', 't2', profile);
    expect(four).toMatch(/34\.00/);
    expect(four).not.toMatch(/8\.00|14\.00|which one/i);
    const basket = await ask(provider, 'How much for a 3 cotton sock pack and 1 single cotton sock in total?', 't2', profile);
    expect(basket).toMatch(/34\.00/);
    expect(basket).not.toMatch(/18\.00|which one/i);
  });
});
