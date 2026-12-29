import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt2253 brain (2026-12-28): conditional-conclusion
 * completeness, residual from hunt2153 (minimum-order +
 * free-returns derived from the named item's listed price).
 * The same class was not done for (a) free-shipping
 * threshold: naming an item drew only the policy quote
 * ("free on orders over $75") with no conclusion whether
 * THIS item's price crosses it, and (b) multi-item basket
 * derivation: two named items whose listed prices together
 * cross (or miss) a threshold drew no summed conclusion.
 * Class-level, typed records only: free-shipping threshold
 * record + priced product records, same currency, "over"
 * strict / "at least" inclusive, quantity honoured.
 */
async function seed(pages: any[], tenant = 't1', name = 'TrailShop') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'TrailShop', businessType: 'ecommerce', industry: 'Retail' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

const trailShop = () => seed([
  { title: 'Trail Jacket', sourceUrl: 'https://shop.example/jacket',
    content: 'Trail Jacket $80. Canvas Cap $45. Wool Scarf $35. Leather Gloves $20. Shipping charge is $9. Free shipping on orders over $75. Delivery takes 3-5 business days. Returns within 30 days. Free returns on orders over $75; otherwise a $5 return label fee applies.' },
]);

describe('hunt2253 free-shipping + basket conclusions', () => {
  it('named item price vs free-shipping threshold concludes (above + below + charge + RU)', async () => {
    const p = await trailShop();
    const above = await ask(p, 'If I buy the Trail Jacket, is shipping free?');
    expect(above).toMatch(/\$80/);
    expect(above).toMatch(/over the \$75 free-shipping threshold|free-shipping threshold se upar/i);
    expect(above).toMatch(/shipping is (listed as )?free/i);
    expect(above).not.toMatch(NO_BAD);
    const below = await ask(p, 'If I buy the Canvas Cap, is shipping free?');
    expect(below).toMatch(/\$45/);
    expect(below).toMatch(/below the \$75 free-shipping threshold/i);
    expect(below).toMatch(/not free|shipping charge is \$9|\$9/i);
    expect(below).not.toMatch(/shipping is (listed as )?free/i);
    expect(below).not.toMatch(NO_BAD);
    const belowRu = await ask(p, 'Canvas Cap loon to shipping free hogi?');
    expect(belowRu).toMatch(/neeche|free nahi/i);
    expect(belowRu).not.toMatch(NO_BAD);
    const two = await ask(p, 'If I buy 2 Canvas Caps, is shipping free?');
    expect(two).toMatch(/\$90/);
    expect(two).toMatch(/shipping is (listed as )?free/i);
    expect(two).not.toMatch(NO_BAD);
  });

  it('multi-item basket total vs threshold concludes (crosses + misses)', async () => {
    const p = await trailShop();
    const crosses = await ask(p, 'If I buy the Canvas Cap and the Wool Scarf, is shipping free?');
    expect(crosses).toMatch(/\$45/);
    expect(crosses).toMatch(/\$35/);
    expect(crosses).toMatch(/\$80/);
    expect(crosses).toMatch(/shipping is (listed as )?free/i);
    expect(crosses).not.toMatch(NO_BAD);
    const misses = await ask(p, 'If I buy the Canvas Cap and the Leather Gloves, is shipping free?');
    expect(misses).toMatch(/\$65/);
    expect(misses).toMatch(/below the \$75 free-shipping threshold/i);
    expect(misses).toMatch(/not free|\$9/i);
    expect(misses).not.toMatch(/shipping is (listed as )?free/i);
    expect(misses).not.toMatch(NO_BAD);
    // Same basket derivation for the free-returns threshold.
    const returns = await ask(p, 'If I buy the Canvas Cap and the Wool Scarf, is return shipping free?');
    expect(returns).toMatch(/\$80/);
    expect(returns).toMatch(/return shipping is listed as free/i);
    expect(returns).not.toMatch(NO_BAD);
  });

  it('multi-item basket vs minimum order concludes', async () => {
    const p = await seed([
      { title: 'Ceramic Mug', sourceUrl: 'https://mug.example/mug',
        content: 'Ceramic Mug $18. Travel Flask $40. Cork Coaster $5. Minimum order is $25. Delivery takes 2-4 business days.' },
    ], 't2', 'MugShop');
    const profile = { companyName: 'MugShop', businessType: 'ecommerce', industry: 'Retail' };
    const misses = await ask(p, 'Can I order a Ceramic Mug and a Cork Coaster?', 't2', profile);
    expect(misses).toMatch(/\$23/);
    expect(misses).toMatch(/below the \$25 minimum order/i);
    expect(misses).not.toMatch(NO_BAD);
    const meets = await ask(p, 'Can I order a Ceramic Mug and a Travel Flask?', 't2', profile);
    expect(meets).toMatch(/\$58/);
    expect(meets).toMatch(/meets the \$25 minimum order/i);
    expect(meets).not.toMatch(NO_BAD);
  });

  it('equality: "over $75" excludes a $75 item, "at least $75" includes it', async () => {
    const over = await seed([
      { title: 'Denim Jacket', sourceUrl: 'https://shop.example/denim',
        content: 'Denim Jacket $75. Shipping charge is $9. Free shipping on orders over $75.' },
    ], 't3', 'DenimShop');
    const profile = { companyName: 'DenimShop', businessType: 'ecommerce', industry: 'Retail' };
    const a = await ask(over, 'If I buy the Denim Jacket, is shipping free?', 't3', profile);
    expect(a).toMatch(/does not exceed|not free/i);
    expect(a).not.toMatch(/shipping is listed as free/i);
    const atLeast = await seed([
      { title: 'Denim Jacket', sourceUrl: 'https://shop.example/denim',
        content: 'Denim Jacket $75. Shipping charge is $9. Free shipping on orders of at least $75.' },
    ], 't4', 'DenimShop');
    const b = await ask(atLeast, 'If I buy the Denim Jacket, is shipping free?', 't4', profile);
    expect(b).toMatch(/shipping is listed as free/i);
    expect(b).not.toMatch(NO_BAD);
  });

  it('guards: unknown item, cross-currency, unconditional and charged-only invent no threshold conclusion', async () => {
    const cross = await seed([
      { title: 'Hoodie', sourceUrl: 'https://shop.example/hoodie',
        content: 'Hoodie €45. Shipping charge is $9. Free shipping on orders over $75.' },
    ], 't5', 'EuroShop');
    const profile = { companyName: 'EuroShop', businessType: 'ecommerce', industry: 'Retail' };
    const a = await ask(cross, 'If I buy the Hoodie, is shipping free?', 't5', profile);
    expect(a).not.toMatch(/free-shipping threshold/i);
    expect(a).not.toMatch(NO_BAD);
    const unknown = await ask(cross, 'If I buy the Leather Boots, is shipping free?', 't5', profile);
    expect(unknown).not.toMatch(/Leather Boots[^.]*\$\d/i);
    expect(unknown).not.toMatch(NO_BAD);

    const uncond = await seed([
      { title: 'Plain Tee', sourceUrl: 'https://tee.example/',
        content: 'Plain Tee $25. Free shipping on all orders. Returns within 30 days.' },
    ], 't6', 'TeeShop');
    const teeProfile = { companyName: 'TeeShop', businessType: 'ecommerce', industry: 'Retail' };
    const b = await ask(uncond, 'If I buy the Plain Tee, is shipping free?', 't6', teeProfile);
    expect(b).toMatch(/shipping (is )?free/i);
    expect(b).not.toMatch(/threshold/i);
    expect(b).not.toMatch(NO_BAD);

    const charged = await seed([
      { title: 'Plain Tee', sourceUrl: 'https://tee.example/',
        content: 'Plain Tee $25. Shipping charge is $6. Returns within 30 days.' },
    ], 't7', 'TeeShop');
    const c = await ask(charged, 'If I buy the Plain Tee, is shipping free?', 't7', teeProfile);
    expect(c).not.toMatch(/free-shipping threshold|free on orders over/i);
    expect(c).not.toMatch(NO_BAD);
  });
});
