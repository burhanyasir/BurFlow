import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1853 brain (2026-12-29): hunt-1753 named residuals.
 * (1) Sets shape: "cooling bandana 2-pack ke do set aur ek
 * cooling bandana total?" answered A$89.90 sets-only —
 * the brain27 sets block fired before the basket builder
 * and dropped the joined item; joined to a different
 * product it fell through to the basket, whose segment
 * parse read only the size label and priced ONE pack
 * (A$124.90 for sets + hammock). Correct A$114.85 /
 * A$169.85. Class rule, generic: a set count beside a
 * pack form is a count of that listed form in basket
 * segments too, and the sets composer defers to the
 * basket when a joined segment is present.
 * (2) Ambiguous pack owner: "two 2-packs plus one dog car
 * hammock total?" answered A$239.85 with a false "pack
 * form is not listed" — the bare pack segment bound the
 * sibling product although two catalogue families list a
 * 2-pack and the sibling is neither. Class rule: a bare
 * pack segment whose size form is listed by several
 * families, with no sibling naming one of them, quotes
 * every owner's basket total and asks which one.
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

describe('hunt1853 sets basket + ambiguous pack owner', () => {
  it('sets of a pack plus a joined item prices every segment', async () => {
    const p = await seed(pages);
    for (const [q, total] of [
      ['cooling bandana 2-pack ke do set aur ek cooling bandana total?', /114\.85/],
      ['two sets of the cooling bandana 2-pack plus one cooling bandana total?', /114\.85/],
      ['cooling vest 2-pack ke do set aur ek cooling vest total?', /259\.85/],
      ['cooling bandana 2-pack ke do set aur ek dog car hammock total?', /169\.85/],
      ['ek cooling bandana aur cooling bandana 2-pack ke do set total?', /114\.85/],
      ['cooling bandana 2-pack ke do set aur ek single cooling bandana total?', /114\.85/],
    ] as const) {
      const out = await ask(p, q);
      expect(out, q).toMatch(total);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('sets-only and sibling-disambiguated guards unchanged', async () => {
    const p = await seed(pages);
    const setsOnly = await ask(p, 'cooling bandana 2-pack ke do set lun to total kitna hoga?');
    expect(setsOnly).toMatch(/89\.90/);
    const vestSets = await ask(p, 'vest 2-pack ke do set lun to kitna parega?');
    expect(vestSets).toMatch(/199\.90/);
    const siblingOwner = await ask(p, 'two 2-packs plus one cooling bandana total?');
    expect(siblingOwner).toMatch(/114\.85/);
    for (const out of [setsOnly, vestSets, siblingOwner]) {
      expect(out).not.toMatch(NO_BAD);
    }
  });

  it('bare pack segment with several listed owners quotes every total', async () => {
    const p = await seed(pages);
    for (const q of [
      'two 2-packs plus one dog car hammock total?',
      'do 2-pack aur ek dog car hammock total?',
    ]) {
      const out = await ask(p, q);
      // Vest packs: 2 x A$99.95 + A$79.95; bandana packs:
      // 2 x A$44.95 + A$79.95. Never the hammock-as-pack
      // A$239.85, never a false not-listed claim.
      expect(out, q).toMatch(/279\.85/);
      expect(out, q).toMatch(/169\.85/);
      expect(out, q).not.toMatch(/239\.85/);
      expect(out, q).not.toMatch(/not listed/i);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('generic tenant: sets basket and ambiguous 3-pack owner', async () => {
    const shop = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 24.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Gloves', sourceUrl: 'https://sockshop.example/products/gloves',
        content: 'Product: Cotton Gloves\nPrice: USD 8.00\nVariant: Single | Price: USD 8.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 20.00 | Availability: In stock\nSoft cotton gloves. Free shipping.' },
      { title: 'Cotton Towel', sourceUrl: 'https://sockshop.example/products/towel',
        content: 'Product: Cotton Towel\nPrice: USD 5.00\nVariant: Single | Price: USD 5.00 | Availability: In stock\nSoft cotton towel. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const sets = await ask(shop, 'cotton gloves 3-pack ke do set aur ek cotton socks total?', 't4', profile);
    expect(sets).toMatch(/50\.00/); // 2 x USD 20.00 + USD 10.00
    const ambiguous = await ask(shop, 'two 3-packs plus one cotton towel total?', 't4', profile);
    expect(ambiguous).toMatch(/53\.00/); // socks: 2 x 24 + 5
    expect(ambiguous).toMatch(/45\.00/); // gloves: 2 x 20 + 5
    expect(ambiguous).not.toMatch(/not listed/i);
    for (const out of [sets, ambiguous]) expect(out).not.toMatch(NO_BAD);
  });
});
