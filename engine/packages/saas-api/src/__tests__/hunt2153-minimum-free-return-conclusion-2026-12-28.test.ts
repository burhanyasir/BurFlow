import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt2153 brain (2026-12-28): conditional-conclusion
 * completeness, residual from integrate-2053. (a) A single
 * item priced below a published minimum-order threshold was
 * quoted as if orderable alone — the minimum conclusion
 * (not met / add more) never derived from the item's own
 * listed price. (b) Free-returns conclusion only fired when
 * the visitor typed the amount; naming the item alone drew
 * no conclusion from its listed price vs the threshold.
 * Class-level, typed records only: minimum-order record +
 * priced product record, free-returns threshold record +
 * priced product record, same currency, scope respected
 * (a delivery minimum never blocks a pickup ask).
 */
async function seed(pages: any[], tenant = 't1', name = 'MugShop') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'MugShop', businessType: 'ecommerce', industry: 'Retail' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

const mugShop = () => seed([
  { title: 'Ceramic Mug', sourceUrl: 'https://mug.example/mug',
    content: 'Ceramic Mug $18. Travel Flask $40. Minimum order is $25. Delivery takes 2-4 business days.' },
]);

describe('hunt2153 minimum-order + free-returns conclusions', () => {
  it('single item below minimum concludes not-met (EN+RU); above minimum concludes met', async () => {
    const p = await mugShop();
    const below = await ask(p, 'Can I order just one Ceramic Mug?');
    expect(below).toMatch(/\$18/);
    expect(below).toMatch(/\$25/);
    expect(below).toMatch(/below|not met|does not meet|add more|minimum/i);
    expect(below).toMatch(/below the|not met|does not meet|add/i);
    expect(below).not.toMatch(NO_BAD);
    const belowRu = await ask(p, 'Sirf ek Ceramic Mug order kar sakta hoon?');
    expect(belowRu).toMatch(/\$25/);
    expect(belowRu).toMatch(/neeche|pura nahi|kam hai|minimum/i);
    expect(belowRu).not.toMatch(NO_BAD);
    const above = await ask(p, 'Can I order just one Travel Flask?');
    expect(above).toMatch(/\$40/);
    expect(above).toMatch(/meets|above|pura/i);
    expect(above).not.toMatch(/below the .*minimum|does not meet/i);
    expect(above).not.toMatch(NO_BAD);
    const two = await ask(p, 'Can I order 2 Ceramic Mugs?');
    expect(two).toMatch(/\$36/);
    expect(two).toMatch(/meets/i);
    expect(two).not.toMatch(NO_BAD);
  });

  it('delivery-scoped minimum binds delivery ask, never a pickup ask; no minimum listed invents none', async () => {
    const p = await seed([
      { title: 'Trattoria Menu', sourceUrl: 'https://food.example/',
        content: 'Margherita Pizza EUR 12.50. Garlic Bread EUR 6. Delivery charge is EUR 2.95, free on orders over EUR 30. Minimum order for delivery is EUR 15. Pickup is available at the counter.' },
    ], 't2', 'Trattoria');
    const profile = { companyName: 'Trattoria', businessType: 'restaurant', industry: 'Restaurant' };
    const del = await ask(p, 'Can I order just one Margherita Pizza for delivery?', 't2', profile);
    expect(del).toMatch(/EUR 15|€15/);
    expect(del).toMatch(/below|not met|does not meet|add/i);
    expect(del).not.toMatch(NO_BAD);
    const pickup = await ask(p, 'Can I pick up just one Margherita Pizza?', 't2', profile);
    expect(pickup).not.toMatch(/below the .*minimum|does not meet the minimum/i);
    expect(pickup).not.toMatch(NO_BAD);

    const plain = await seed([
      { title: 'Plain Tee', sourceUrl: 'https://tee.example/',
        content: 'Plain Tee $25. Sizes: S, M, L, XL. Returns within 30 days.' },
    ], 't3', 'TeeShop');
    const teeProfile = { companyName: 'TeeShop', businessType: 'ecommerce', industry: 'Retail' };
    const tee = await ask(plain, 'Can I order just one Plain Tee?', 't3', teeProfile);
    expect(tee).not.toMatch(/minimum order/i);
    expect(tee).not.toMatch(NO_BAD);
  });

  it('free-returns conclusion derives from named item price (above + below + fee)', async () => {
    const p = await seed([
      { title: 'Trail Jacket', sourceUrl: 'https://shop.example/jacket',
        content: 'Trail Jacket $80. Canvas Cap $45. Returns within 30 days for unused items with tags attached. Free returns on orders over $75; otherwise a $5 return label fee applies.' },
    ], 't4', 'TrailShop');
    const profile = { companyName: 'TrailShop', businessType: 'ecommerce', industry: 'Retail' };
    const above = await ask(p, 'If I buy the Trail Jacket, is return shipping free?', 't4', profile);
    expect(above).toMatch(/\$80/);
    expect(above).toMatch(/\$75/);
    expect(above).toMatch(/free/i);
    expect(above).not.toMatch(/who pays the return postage is not listed/i);
    expect(above).not.toMatch(NO_BAD);
    const below = await ask(p, 'If I buy the Canvas Cap, is return shipping free?', 't4', profile);
    expect(below).toMatch(/\$45/);
    expect(below).toMatch(/below|not free|free nahi/i);
    expect(below).toMatch(/\$5/);
    expect(below).not.toMatch(NO_BAD);
    const belowRu = await ask(p, 'Canvas Cap loon to return free hoga?', 't4', profile);
    expect(belowRu).toMatch(/neeche|free nahi|not free/i);
    expect(belowRu).not.toMatch(NO_BAD);
  });

  it('guards: unknown item and cross-currency never derive a conclusion', async () => {
    const p = await seed([
      { title: 'Hoodie', sourceUrl: 'https://shop.example/hoodie',
        content: 'Hoodie €45. Returns within 30 days. Free returns on orders over $75; otherwise a $5 return label fee applies.' },
    ], 't5', 'EuroShop');
    const profile = { companyName: 'EuroShop', businessType: 'ecommerce', industry: 'Retail' };
    const cross = await ask(p, 'If I buy the Hoodie, is return shipping free?', 't5', profile);
    expect(cross).not.toMatch(/€45[^.]*below|below[^.]*€45/i);
    expect(cross).not.toMatch(NO_BAD);
    const unknown = await ask(p, 'If I buy the Leather Boots, is return shipping free?', 't5', profile);
    expect(unknown).not.toMatch(/Leather Boots[^.]*\$\d/i);
    expect(unknown).not.toMatch(NO_BAD);
  });

  it('equality: "over $75" excludes a $75 item, "at least $75" includes it', async () => {
    const over = await seed([
      { title: 'Denim Jacket', sourceUrl: 'https://shop.example/denim',
        content: 'Denim Jacket $75. Returns within 30 days. Free returns on orders over $75; otherwise a $5 return label fee applies.' },
    ], 't6', 'DenimShop');
    const profile = { companyName: 'DenimShop', businessType: 'ecommerce', industry: 'Retail' };
    const a = await ask(over, 'If I buy the Denim Jacket, is return shipping free?', 't6', profile);
    expect(a).toMatch(/does not exceed|not free/i);
    expect(a).not.toMatch(/return shipping is listed as free/i);
    const atLeast = await seed([
      { title: 'Denim Jacket', sourceUrl: 'https://shop.example/denim',
        content: 'Denim Jacket $75. Returns within 30 days. Free returns on orders of at least $75; otherwise a $5 return label fee applies.' },
    ], 't7', 'DenimShop');
    const b = await ask(atLeast, 'If I buy the Denim Jacket, is return shipping free?', 't7', profile);
    expect(b).toMatch(/return shipping is listed as free/i);
    expect(b).not.toMatch(NO_BAD);
  });
});
