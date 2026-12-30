import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0153 brain (2026-12-29): buy-X-get-Y (BOGO)
 * basket-total conclusion derivation, the residual
 * hunt2353/0053 named after percent/fixed discount
 * conclusions. Probed on base 91b187d7: 3 caps beside
 * "Buy 2 get 1 free" totalled the full 3 x price
 * ignoring the free one, and buy-1-get-1-half-price
 * totalled both at full price. Class-level, typed
 * records only: buy/get quantities + free-or-percent
 * second-item cut, scoped to the named item or
 * storewide, derived against the named item's listed
 * price and asked quantity. An offer scoped to another
 * product, no listed offer, or a percent/fixed cut
 * also applying (stacking unlisted) invents no total.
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

describe('hunt0153 BOGO basket conclusions', () => {
  it('buy 2 get 1 free derives the pay total (EN + RU, remainder, two groups)', async () => {
    const p = await seed('Canvas Cap $45. Trail Jacket $80. Buy 2 get 1 free on all Canvas Caps. Shipping charge is $9. Delivery takes 3-5 business days.');
    const en = await ask(p, 'If I buy 3 Canvas Caps, how much will I pay in total?');
    expect(en).toMatch(/\$90\b/);
    expect(en).toMatch(/free/i);
    expect(en).not.toMatch(/pay \$135\b|would be \$135/);
    expect(en).not.toMatch(NO_BAD);
    const ru = await ask(p, '3 Canvas Cap kitne ke parenge?');
    expect(ru).toMatch(/\$90\b/);
    expect(ru).toMatch(/free|muft/i);
    expect(ru).not.toMatch(NO_BAD);
    const four = await ask(p, 'How much for 4 Canvas Caps in total?');
    expect(four).toMatch(/\$135\b/);
    expect(four).not.toMatch(NO_BAD);
    const six = await ask(p, 'How much will I pay for 6 Canvas Caps?');
    expect(six).toMatch(/\$180\b/);
    expect(six).not.toMatch(NO_BAD);
  });

  it('buy one get one half price / percent-off second derives; buy-qty alone names the free next', async () => {
    const p = await seed('Canvas Cap $45. Buy one get one half price on Canvas Caps. Shipping charge is $9.', 't2');
    const two = await ask(p, 'How much will I pay for 2 Canvas Caps?', 't2');
    expect(two).toMatch(/\$67\.50/);
    expect(two).not.toMatch(/pay \$90\b|would be \$90/);
    expect(two).not.toMatch(NO_BAD);
    const three = await ask(p, 'How much for 3 Canvas Caps in total?', 't2');
    expect(three).toMatch(/\$112\.50/);
    expect(three).not.toMatch(NO_BAD);
    const pct = await seed('Wool Scarf $40. Buy 1 get 1 50% off on Wool Scarves. Shipping charge is $9.', 't3');
    const b = await ask(pct, 'If I buy 2 Wool Scarves, how much do I pay?', 't3');
    expect(b).toMatch(/\$60\b/);
    expect(b).not.toMatch(NO_BAD);
    const bogo = await seed('Canvas Cap $45. Buy 2 get 1 free. Shipping charge is $9.', 't4');
    const c = await ask(bogo, 'How much will I pay for 2 Canvas Caps?', 't4');
    expect(c).toMatch(/\$90\b/);
    expect(c).toMatch(/third|one more|next/i);
    expect(c).toMatch(/free/i);
    expect(c).not.toMatch(NO_BAD);
  });

  it('guards: no offer, offer scoped to another product, stacking cut invent no BOGO total', async () => {
    const none = await seed('Canvas Cap $45. Shipping charge is $9.', 't5');
    const a = await ask(none, 'If I buy 3 Canvas Caps, how much will I pay in total?', 't5');
    expect(a).toMatch(/\$135\b/);
    expect(a).not.toMatch(/free/i);
    expect(a).not.toMatch(NO_BAD);
    const other = await seed('Canvas Cap $45. Trail Jacket $80. Buy 2 get 1 free on Trail Jackets. Shipping charge is $9.', 't6');
    const b = await ask(other, 'If I buy 3 Canvas Caps, how much will I pay in total?', 't6');
    expect(b).not.toMatch(/you would pay \$90\b|pay \$90\b/i);
    expect(b).not.toMatch(NO_BAD);
    const jacket = await ask(other, 'If I buy 3 Trail Jackets, how much will I pay in total?', 't6');
    expect(jacket).toMatch(/\$160\b/);
    expect(jacket).not.toMatch(NO_BAD);
    const both = await seed('Canvas Cap $45. Buy 2 get 1 free on Canvas Caps. Sale: 25% off everything. Shipping charge is $9.', 't7');
    const c = await ask(both, 'How much will I pay for 3 Canvas Caps in total?', 't7');
    expect(c).not.toMatch(/you would pay \$90\b/i);
    expect(c).not.toMatch(NO_BAD);
    const named = await ask(both, 'With the buy 2 get 1 free offer, how much for 3 Canvas Caps?', 't7');
    expect(named).toMatch(/\$90\b/);
    expect(named).not.toMatch(NO_BAD);
  });
});
