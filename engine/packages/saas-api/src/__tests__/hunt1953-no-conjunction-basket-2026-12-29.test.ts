import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1953 brain (2026-12-29): hunt-1853 named residual —
 * a two-product total ask with NO conjunction ("cooling
 * vest cooling bandana dono ka total?") answered with a
 * raw KB snippet ("Yahan ye listed hai: Two cooling
 * bandanas.Made for Australian summer.") or the canned
 * decline, while the same ask with "aur" totalled
 * A$84.90. Root class: isMultiItemTotalAsk required
 * aur/and/plus and the basket builder only split on a
 * conjunction, so an adjacent two-product mention never
 * reached the basket. Generic fix: a dono/both/comma/
 * explicit-total shape routes to the basket, and the
 * builder splits one segment naming two distinct priced
 * catalogue families at the second family's mention
 * (distinctive title term = carried by exactly one
 * family). Single-family asks never split.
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
const NO_BAD = /temporarily unavailable|something went wrong|don't have that in the details|Yahan ye listed hai/i;
const whop = (title: string, slug: string, body: string) => ({
  title: `${title} — WagBreeze Australia`, sourceUrl: `https://whop.com/wagbreeze/${slug}`,
  content: desc(`Product: ${title}\nDescription: ${body}`),
});
// Vest A$59.95 / 2-pack A$99.95, bandana A$24.95 /
// 2-pack A$44.95, hammock A$79.95.
const pages = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
  whop('Cooling Bandana', 'bandana', 'Christmas Sale: A$24.95, free shipping.'),
  whop('Cooling Bandana 2-Pack', 'bandana-2pack', 'Christmas Sale: A$44.95, free shipping. Two cooling bandanas.'),
  whop('Dog Car Hammock', 'hammock', 'Christmas Sale: A$79.95, free shipping.'),
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];

describe('hunt1953 no-conjunction two-product basket', () => {
  it('adjacent product mentions total without a conjunction', async () => {
    const p = await seed(pages);
    for (const [q, total] of [
      ['cooling vest cooling bandana dono ka total?', /84\.90/],
      ['cooling vest cooling bandana total?', /84\.90/],
      ['cooling vest, cooling bandana dono ka total kitna hoga?', /84\.90/],
      ['dog car hammock cooling bandana dono ka total?', /104\.90/],
      ['cooling bandana dog car hammock dono ka total?', /104\.90/],
      ['cooling vest 2-pack cooling bandana dono ka total?', /124\.90/],
      ['2 cooling vest cooling bandana dono ka total?', /124\.90/],
    ] as const) {
      const out = await ask(p, q);
      expect(out, q).toMatch(total);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('conjunction, single-product and comparison guards unchanged', async () => {
    const p = await seed(pages);
    const conj = await ask(p, 'cooling vest aur cooling bandana dono ka total?');
    expect(conj).toMatch(/84\.90/);
    const single = await ask(p, 'cooling vest ki price?');
    expect(single).toMatch(/59\.95/);
    expect(single).not.toMatch(/84\.90/);
    const packOnly = await ask(p, 'cooling vest 2-pack ka total?');
    expect(packOnly).toMatch(/99\.95/);
    expect(packOnly).not.toMatch(/124\.90/);
    const compare = await ask(p, 'cooling vest cooling bandana konsa behtar hai?');
    expect(compare).not.toMatch(/84\.90/);
    for (const out of [conj, single, packOnly]) {
      expect(out).not.toMatch(NO_BAD);
    }
  });

  it('generic tenant: adjacent mentions total, shared modifier intact', async () => {
    const shop = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 24.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Gloves', sourceUrl: 'https://sockshop.example/products/gloves',
        content: 'Product: Cotton Gloves\nPrice: USD 8.00\nVariant: Single | Price: USD 8.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 20.00 | Availability: In stock\nSoft cotton gloves. Free shipping.' },
      { title: 'Cotton Towel', sourceUrl: 'https://sockshop.example/products/towel',
        content: 'Product: Cotton Towel\nPrice: USD 5.00\nVariant: Single | Price: USD 5.00 | Availability: In stock\nSoft cotton towel. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    for (const [q, total] of [
      ['cotton socks cotton gloves dono ka total?', /18\.00/],
      ['cotton socks cotton towel total?', /15\.00/],
      ['cotton gloves cotton towel dono ka total?', /13\.00/],
    ] as const) {
      const out = await ask(shop, q, 't4', profile);
      expect(out, q).toMatch(total);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });
});
