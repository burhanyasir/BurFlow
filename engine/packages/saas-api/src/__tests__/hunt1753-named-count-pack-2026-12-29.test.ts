import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1753 brain (2026-12-29): named count segment drops
 * its count (hunt-1653 residual). "two cooling bandana
 * 2-packs plus one cooling bandana total?" answered
 * A$69.90 (one 2-pack + single); correct A$114.85
 * (2 x A$44.95 + A$24.95). parsePackForm1753 read only
 * the adjacent size label: the count token separated
 * from the size label by the product noun(s) matched
 * neither count-before-label nor plural-count, so the
 * label fallback priced ONE pack. Class rule, generic:
 * count + product noun(s) + size-pack(s) is count x
 * that listed size form, in basket segments and in the
 * standalone count-of-packs composer alike.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim. Wet it, wring it out, wear it. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026. ';
const desc = (s: string) => s + LONG.repeat(3);
async function seed(pages: any[], tenant = 't1', name = 'WagBreeze') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong|don't have that in the details/i;
const whop = (title: string, slug: string, body: string) => ({
  title: `${title} — WagBreeze Australia`, sourceUrl: `https://whop.com/wagbreeze/${slug}`,
  content: desc(`Product: ${title}\nDescription: ${body}`),
});
// Two families list a 2-pack: vest A$99.95, bandana A$44.95.
const pages = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
  whop('Cooling Bandana', 'bandana', 'Christmas Sale: A$24.95, free shipping.'),
  whop('Cooling Bandana 2-Pack', 'bandana-2pack', 'Christmas Sale: A$44.95, free shipping. Two cooling bandanas.'),
  whop('Dog Car Hammock', 'hammock', 'Christmas Sale: A$79.95, free shipping.'),
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];

describe('hunt1753 named count segment keeps its count', () => {
  it('basket: count + noun + size-packs prices count x pack + joined item', async () => {
    const p = await seed(pages);
    for (const [q, total] of [
      ['two cooling bandana 2-packs plus one cooling bandana total?', /114\.85/],
      ['two cooling vest 2-packs plus one cooling bandana total?', /224\.85/],
      ['2 cooling bandana 2-packs plus one cooling bandana total?', /114\.85/],
      ['do cooling bandana 2-pack aur ek cooling bandana ka total?', /114\.85/],
      ['one cooling bandana plus two cooling bandana 2-packs total?', /114\.85/],
      ['two cooling bandana 2-packs and a single cooling bandana total?', /114\.85/],
    ] as const) {
      const out = await ask(p, q);
      expect(out, q).toMatch(total);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('standalone named count of packs, and guards unchanged', async () => {
    const p = await seed(pages);
    const standalone = await ask(p, 'two cooling bandana 2-packs, whats the total?');
    expect(standalone).toMatch(/89\.90/); // 2 x A$44.95
    const onePack = await ask(p, 'one cooling bandana 2-pack plus one cooling bandana total?');
    expect(onePack).toMatch(/69\.90/);
    const noCount = await ask(p, 'cooling bandana 2-pack plus one cooling bandana total?');
    expect(noCount).toMatch(/69\.90/);
    const bareCount = await ask(p, 'two 2-packs plus one cooling bandana total?');
    expect(bareCount).toMatch(/114\.85/);
    const pluralNoSize = await ask(p, 'two cooling bandana packs plus one cooling bandana total?');
    expect(pluralNoSize).toMatch(/114\.85/);
    for (const out of [standalone, onePack, noCount, bareCount, pluralNoSize]) {
      expect(out).not.toMatch(NO_BAD);
    }
  });

  it('generic tenant: named count of 3-packs in a basket', async () => {
    const shop = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 24.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Gloves', sourceUrl: 'https://sockshop.example/products/gloves',
        content: 'Product: Cotton Gloves\nPrice: USD 8.00\nVariant: Single | Price: USD 8.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 20.00 | Availability: In stock\nSoft cotton gloves. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(shop, 'two cotton gloves 3-packs plus one cotton socks total?', 't4', profile);
    expect(out).toMatch(/50\.00/); // 2 x USD 20.00 gloves 3-pack + USD 10.00
    expect(out).not.toMatch(NO_BAD);
  });
});
