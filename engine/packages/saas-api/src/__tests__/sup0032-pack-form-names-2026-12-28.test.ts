import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Sup0032 (2026-12-28): residual of the live 3-vest gate. Hunt2153
 * fixed the desc-priced "2-Pack" record (159.90), but the same
 * catalogue shape under other pack-form names still fails:
 * "Twin Pack" totalled 3 singles A$179.85 (isBundleForm did not
 * know twin/double/pack-of, so dedupe merged the pack card into
 * the single slot) and "Pack of 2" answered pack-only A$199.90
 * (baseProductTitle never stripped "pack of N", so the pack card
 * left the product family). Class: every pack-form name the
 * pack-size parser knows must be one form everywhere — base
 * title, bundle-form test, dedupe, cheapest combo. Generic
 * tenant (socks) pinned too; harness sibling never merges.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim for evening walks. Wet it, wring it out, wear it on warm days at the beach, park or backyard. Rinse after use and hang to dry. Measure your dog chest and neck for the best fit, sizes from XS to XL. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
const desc = (s: string) => s + LONG.repeat(3);
const NO_BAD = /temporarily unavailable|something went wrong/i;

async function seed(packTitle: string, singleName = 'Dog Cooling Vest', singlePrice = '59.95', packPrice = '99.95', cur = 'A$') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t1','u1','Shop','shop','2026-01-01','2026-01-01')`).run();
  const pages = [
    { title: `Shop the ${singleName}`, sourceUrl: 'https://shop.example/collections/x', content: `Product: Shop the ${singleName} | Price: ${cur}${singlePrice}` },
    { title: `${singleName} — Shop`, sourceUrl: 'https://shop.example/products/x', content: desc(`Product: ${singleName} — Wet, Wring & Wear\nPrice: AUD ${singlePrice}\nVariant: M / Single | Price: AUD ${singlePrice} | Availability: In stock`) },
    { title: `${packTitle} — Shop`, sourceUrl: 'https://shop.example/products/x-pack', content: desc(`Product: ${packTitle}\nDescription: Christmas Sale: ${cur}${packPrice} (A$119.90 bought separately). Two of them.`) },
    { title: 'Dog Cooling Vest Harness — Shop', sourceUrl: 'https://shop.example/products/harness', content: desc('Product: Dog Cooling Vest Harness\nDescription: Christmas Sale: A$79.95, free shipping Australia-wide.') },
    { title: 'Snuffle Mat — Shop', sourceUrl: 'https://shop.example/products/mat', content: desc('Product: Snuffle Mat\nDescription: Christmas Sale: A$34.95, free shipping Australia-wide.') },
    { title: 'Shipping policy', sourceUrl: 'https://shop.example/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
  ];
  await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't1', knowledgeBaseProvider: provider, businessProfile: { companyName: 'Shop', businessType: 'pet', industry: 'E-commerce' } } as any);
  return out.responseText as string;
}

describe('sup0032 pack-form names share one family (3-vest residual)', () => {
  it('Twin Pack RU: 3 = 159.90, never 179.85 singles', async () => {
    const out = await ask(await seed('Dog Cooling Vest Twin Pack'), '3 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('Twin Pack EN chip-style: price for 3 = 159.90', async () => {
    const out = await ask(await seed('Dog Cooling Vest Twin Pack'), 'Price for 3 cooling vests?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85/);
  });
  it('Pack of 2 RU: 3 = 159.90, never pack-only 199.90', async () => {
    const out = await ask(await seed('Dog Cooling Vest Pack of 2'), '3 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/199\.90|179\.85/);
    expect(out).not.toMatch(NO_BAD);
  });
  it('Double Pack EN: 3 = 159.90', async () => {
    const out = await ask(await seed('Dog Cooling Vest Double Pack'), 'How much for 3 cooling vests in total?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85/);
  });
  it('Pack of 2: 5 = 259.85 two packs + single', async () => {
    const out = await ask(await seed('Dog Cooling Vest Pack of 2'), '5 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/259\.85/);
  });
  it('generic tenant socks Twin Pack: 3 = 28.00 pack+single', async () => {
    const out = await ask(await seed('Cotton Socks Twin Pack', 'Cotton Socks', '10.00', '18.00', 'A$'), '3 cotton socks lun to total kitna hoga?');
    expect(out).toMatch(/28\.00/);
    expect(out).not.toMatch(/30\.00/);
  });
  it('guard: harness sibling still totals own singles, vest pack never merges', async () => {
    const out = await ask(await seed('Dog Cooling Vest Twin Pack'), '3 cooling vest harness lun to total kitna hoga?');
    expect(out).toMatch(/239\.85/);
    expect(out).not.toMatch(/159\.90/);
  });
  it('guard: 2-Pack shape unchanged 159.90', async () => {
    const out = await ask(await seed('Dog Cooling Vest 2-Pack'), '3 cooling vest lun to total kitna hoga?');
    expect(out).toMatch(/159\.90/);
  });
});
