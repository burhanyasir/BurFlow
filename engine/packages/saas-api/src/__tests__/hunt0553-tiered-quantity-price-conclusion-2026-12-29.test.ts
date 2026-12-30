import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0553 brain (2026-12-29): tiered quantity-price
 * conclusions — the bulk-pricing shape beside multi-buy
 * (hunt0353) and BOGO (hunt0153) that was never typed:
 * "Printed T-Shirt $20 each. Buy 10 or more for $15 each.
 * Buy 50 or more for $10 each" answered 20 shirts with the
 * bare single price "$20.00", 10 shirts as 10 x $20 = $200
 * (the tier price ignored), 60 shirts "$20.00", and the
 * Roman-Urdu 30-tote ask with the $12 single price.
 * Typed records only: threshold + scoped item + per-unit
 * tier price parsed from KB units; the highest threshold
 * the asked quantity reaches derives qty x tier price.
 * Below the lowest tier the listed single price totals;
 * a scope-less tier beside two priced products, conflicting
 * tier prices at one threshold, or another discount cut
 * also applying (stacking unlisted) invents no total.
 */
async function seed(content: string, tenant = 't1', type = 'ecommerce') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','TrailShop','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages: [{ title: 'TrailShop', sourceUrl: 'https://shop.example/', content }] });
  return { p: new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null), type };
}
async function ask(s: any, message: string, tenant = 't1') {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: s.p, businessProfile: { companyName: 'TrailShop', businessType: s.type, industry: 'Retail' } } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

describe('hunt0553 tiered quantity price conclusions', () => {
  it('quantity reaching a tier pays qty x tier price (EN + RU, boundary + higher tier)', async () => {
    const s = await seed('Printed T-Shirt $20 each. Buy 10 or more for $15 each. Buy 50 or more for $10 each.', 'v1');
    const twenty = await ask(s, 'How much for 20 Printed T-Shirts?', 'v1');
    expect(twenty).toMatch(/\$300\b/);
    expect(twenty).toMatch(/\$15\b/);
    expect(twenty).not.toMatch(NO_BAD);
    const ten = await ask(s, 'How much for 10 Printed T-Shirts?', 'v1');
    expect(ten).toMatch(/\$150\b/);
    expect(ten).not.toMatch(/\$200\b/);
    expect(ten).not.toMatch(NO_BAD);
    const sixty = await ask(s, 'How much for 60 Printed T-Shirts?', 'v1');
    expect(sixty).toMatch(/\$600\b/);
    expect(sixty).not.toMatch(NO_BAD);
    const scoped = await seed('Printed T-Shirt $20 each. 10+ Printed T-Shirts: $15 each. Orders of 50 or more Printed T-Shirts are $10 each.', 'v2');
    const twelve = await ask(scoped, 'How much for 12 Printed T-Shirts?', 'v2');
    expect(twelve).toMatch(/\$180\b/);
    expect(twelve).not.toMatch(NO_BAD);
    const tote = await seed('Canvas Tote $12 each. Buy 25 or more Canvas Totes for $9 each.', 'v3');
    const ru = await ask(tote, 'Canvas Tote 30 kitne ke parenge?', 'v3');
    expect(ru).toMatch(/\$270\b/);
    expect(ru).not.toMatch(NO_BAD);
  });

  it('guards: below tier totals at single price; scope-less tier beside two products invents nothing', async () => {
    const s = await seed('Printed T-Shirt $20 each. Buy 10 or more for $15 each.', 'v4');
    const five = await ask(s, 'How much for 5 Printed T-Shirts?', 'v4');
    expect(five).toMatch(/\$100\b/);
    expect(five).not.toMatch(NO_BAD);
    const two = await seed('Mug $8 each. Cap $10 each. Buy 10 or more for $6 each.', 'v5');
    const mugs = await ask(two, 'How much for 20 Mugs?', 'v5');
    expect(mugs).not.toMatch(/\$120\b/);
    expect(mugs).not.toMatch(NO_BAD);
  });

  it('guards: discount stacking invents no combined total; compound keeps its half', async () => {
    const s = await seed('Printed T-Shirt $20 each. Buy 10 or more for $15 each. Sale: 10% off everything.', 'v6');
    const d = await ask(s, 'How much for 20 Printed T-Shirts?', 'v6');
    expect(d).not.toMatch(/pay \$270\b|total[^.]*\$270\b/i);
    expect(d).toMatch(/10%|discount/i);
    expect(d).not.toMatch(NO_BAD);
    const plain = await seed('Printed T-Shirt $20 each. Buy 10 or more for $15 each. Delivery takes 3 days.', 'v7');
    const compound = await ask(plain, 'How much for 20 Printed T-Shirts, and how long does delivery take?', 'v7');
    expect(compound).toMatch(/\$300\b/);
    expect(compound).toMatch(/3 days|delivery|not listed/i);
    expect(compound).not.toMatch(NO_BAD);
  });
});
