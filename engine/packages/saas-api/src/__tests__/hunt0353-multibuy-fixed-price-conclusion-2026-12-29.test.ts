import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0353 brain (2026-12-29): fixed-price multi-buy
 * conclusion derivation — the quantity-maths shape
 * beside BOGO (hunt0153) and pack records that was
 * never typed: "Any 2 Canvas Caps for $50" beside a
 * $30 single was parsed as a second product card
 * priced $50 EACH, so 2 caps answered "$60 / 2 x $50
 * = $100, which one?", 3 caps "$90 / $150", and the
 * Roman-Urdu 4-cap ask totalled 4 singles ($120)
 * ignoring the deal. Class-level, typed records only:
 * count + scoped item + fixed group price parsed from
 * KB units, derived as full groups at the deal price
 * plus remainder units at the item's own listed single
 * price, same currency only. A deal scoped to another
 * product, a bare "any 2 for $50" with no item scope,
 * a remainder with no listed single price, or another
 * discount cut also applying (stacking unlisted)
 * invents no combined total.
 */
async function seed(content: string, tenant = 't1', name = 'TrailShop') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages: [{ title: 'Shop', sourceUrl: 'https://shop.example/', content }] });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: { companyName: 'TrailShop', businessType: 'ecommerce', industry: 'Retail' } } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt0353 fixed-price multi-buy conclusions', () => {
  it('groups at deal price + remainder at single price (EN + RU)', async () => {
    const p = await seed('Canvas Cap $30 each. Any 2 Canvas Caps for $50. Shipping charge is $9. Delivery takes 3-5 business days.');
    const two = await ask(p, 'How much for 2 Canvas Caps?');
    expect(two).toMatch(/\$50\b/);
    expect(two).not.toMatch(/\$100\b|\$60\b|which one/i);
    expect(two).not.toMatch(NO_BAD);
    const three = await ask(p, 'How much for 3 Canvas Caps?');
    expect(three).toMatch(/\$80\b/);
    expect(three).not.toMatch(/\$90\b|\$150\b|which one/i);
    expect(three).not.toMatch(NO_BAD);
    const four = await ask(p, '4 Canvas Caps kitne ke parenge?');
    expect(four).toMatch(/\$100\b/);
    expect(four).not.toMatch(/\$120\b/);
    expect(four).not.toMatch(NO_BAD);
    const five = await ask(p, 'How much would 5 Canvas Caps cost in total?');
    expect(five).toMatch(/\$130\b/);
    expect(five).not.toMatch(/\$150\b/);
    expect(five).not.toMatch(NO_BAD);
    const one = await ask(p, 'How much for 1 Canvas Cap?');
    expect(one).toMatch(/\$30\b/);
    expect(one).not.toMatch(NO_BAD);
  });

  it('deal shapes: title-first and buy-N-for forms bind the same way', async () => {
    const p = await seed('Wool Scarf $25 each. Wool Scarf — 3 for $60. Shipping charge is $9.', 't2');
    const three = await ask(p, 'How much for 3 Wool Scarves?', 't2');
    expect(three).toMatch(/\$60\b/);
    expect(three).not.toMatch(/\$75\b|\$180\b/);
    const four = await ask(p, '4 Wool Scarves kitne ke honge?', 't2');
    expect(four).toMatch(/\$85\b/);
    expect(four).not.toMatch(NO_BAD);
    const q = await seed('Trail Jacket $120 each. Buy 2 Trail Jackets for $200. Shipping charge is $9.', 't3');
    const two = await ask(q, 'How much for 2 Trail Jackets?', 't3');
    expect(two).toMatch(/\$200\b/);
    expect(two).not.toMatch(/\$240\b|\$400\b/);
    expect(two).not.toMatch(NO_BAD);
  });

  it('guards: other-product scope, bare scope, no single price, stacking invent no total', async () => {
    const scoped = await seed('Canvas Cap $30 each. Trail Jacket $120 each. Any 2 Trail Jackets for $200. Shipping charge is $9.', 't4');
    const a = await ask(scoped, 'How much for 2 Canvas Caps?', 't4');
    expect(a).toMatch(/\$60\b/);
    expect(a).not.toMatch(/\$50\b/);
    expect(a).not.toMatch(NO_BAD);
    const bare = await seed('Canvas Cap $30 each. Any 2 for $50 in store. Shipping charge is $9.', 't5');
    const b = await ask(bare, 'How much for 2 Canvas Caps?', 't5');
    expect(b).not.toMatch(/2 (×|x) Canvas Caps?[^.]*\$50|pay \$50|total[^.]*\$50/i);
    expect(b).not.toMatch(NO_BAD);
    const noSingle = await seed('Any 2 Canvas Caps for $50. Shipping charge is $9.', 't6');
    const c = await ask(noSingle, 'How much for 3 Canvas Caps?', 't6');
    expect(c).not.toMatch(/\$75\b|\$80\b/);
    expect(c).toMatch(/\$50\b/);
    expect(c).not.toMatch(NO_BAD);
    const exact = await ask(noSingle, 'How much for 4 Canvas Caps?', 't6');
    expect(exact).toMatch(/\$100\b/);
    expect(exact).not.toMatch(NO_BAD);
    const stacking = await seed('Canvas Cap $30 each. Any 2 Canvas Caps for $50. Sale: 25% off everything. Shipping charge is $9.', 't7');
    const d = await ask(stacking, 'How much for 2 Canvas Caps?', 't7');
    expect(d).not.toMatch(/pay \$50\b|total[^.]*\$(50|37\.50|45)\b/i);
    expect(d).toMatch(/25%|discount/i);
    expect(d).not.toMatch(NO_BAD);
  });

  it('compound ask keeps the delivery half beside the multi-buy total', async () => {
    const p = await seed('Canvas Cap $30 each. Any 2 Canvas Caps for $50. Shipping charge is $9. Delivery takes 3-5 business days.', 't8');
    const a = await ask(p, 'How much for 3 Canvas Caps, and how long does delivery take?', 't8');
    expect(a).toMatch(/\$80\b/);
    expect(a).toMatch(/3-5|business days/i);
    expect(a).not.toMatch(NO_BAD);
  });
});
