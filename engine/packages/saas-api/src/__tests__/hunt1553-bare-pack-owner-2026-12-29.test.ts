import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1553 brain (2026-12-29): a bare pack-form basket
 * segment beside a DIFFERENT product double-bound to that
 * sibling — "two 2-packs plus one cooling bandana total?"
 * answered A$74.85 (3 x bandana) with a false "A pack form
 * is not listed here", although the catalogue lists exactly
 * one 2-pack form (Dog Cooling Vest 2-Pack A$99.95);
 * correct A$224.85. The Hunt0953 bare-form rule assumed the
 * sibling segment is the same product's single form ("one
 * 2-pack and one single vest") and bound the sibling
 * unconditionally. Class rule, generic: a bare pack segment
 * (quantity + pack form, no product noun) binds the ONE
 * catalogue family that lists that pack form; the sibling
 * rule remains the fallback when no unique listed-form
 * owner exists (same-product single beside it, unlisted
 * form stays honest, several owners keep the sibling
 * reading).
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
const pages = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
  whop('Cooling Bandana', 'bandana', 'Christmas Sale: A$24.95, free shipping.'),
  whop('Dog Car Hammock', 'hammock', 'Christmas Sale: A$79.95, free shipping.'),
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];

describe('hunt1553 bare pack segment binds its listed-form owner', () => {
  it('count of bare 2-packs beside another product totals the listed pack', async () => {
    const p = await seed(pages);
    for (const q of [
      'two 2-packs plus one cooling bandana total?',
      'two 2-packs and one cooling bandana total?',
      '2 2-packs plus 1 cooling bandana total?',
      'one cooling bandana plus two 2-packs total?',
      'do 2-pack aur ek cooling bandana ka total?',
    ]) {
      const out = await ask(p, q);
      expect(out, q).toMatch(/224\.85/); // 2 x A$99.95 vest 2-pack + A$24.95 bandana
      expect(out, q).not.toMatch(/74\.85|pack form is not listed|pack form yahan listed nahi/i);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('one bare 2-pack beside counted other product totals pack + others', async () => {
    const p = await seed(pages);
    const out = await ask(p, 'one 2-pack plus two cooling bandanas total?');
    expect(out).toMatch(/149\.85/); // A$99.95 + 2 x A$24.95
    expect(out).not.toMatch(/99\.80|2-pack is not listed/i);
    expect(out).not.toMatch(NO_BAD);
    const hammock = await ask(p, 'two 2-packs plus one dog car hammock total?');
    expect(hammock).toMatch(/279\.85/); // 2 x A$99.95 + A$79.95
    expect(hammock).not.toMatch(NO_BAD);
  });

  it('guards: same-product single, named segments, several owners unchanged', async () => {
    const p = await seed(pages);
    // Hunt0953 shape: bare pack beside its own single.
    const own = await ask(p, 'How much is one 2-pack and one single vest in total?');
    expect(own).toMatch(/159\.90/);
    expect(own).not.toMatch(/pack is not listed/i);
    // Single-form contrast anchors the pack to the sibling
    // product: its unlisted pack form stays honest units,
    // never the vest pack (hunt1253 harness rule).
    const contrast = await ask(p, 'two 2-packs plus one single cooling bandana total?');
    expect(contrast).toMatch(/74\.85/);
    expect(contrast).not.toMatch(/224\.85/);
    // Named-product segments unchanged.
    const named = await ask(p, 'two cooling vests plus one cooling bandana total?');
    expect(named).toMatch(/124\.90/);
    const basket = await ask(p, 'cooling vest aur cooling bandana dono ka total?');
    expect(basket).toMatch(/84\.90/);
    for (const out of [own, named, basket]) expect(out).not.toMatch(NO_BAD);

    // Two families list a 2-pack: no unique owner is
    // invented — the bare pack binds the sibling family
    // and the joined single is priced (hunt1653 fixed the
    // pack-only A$89.90 answer that dropped the single).
    const twoOwners = await seed([
      ...pages,
      whop('Cooling Bandana 2-Pack', 'bandana-2pack', 'Christmas Sale: A$44.95, free shipping. Two cooling bandanas.'),
    ], 't3');
    const sibling = await ask(twoOwners, 'two 2-packs plus one cooling bandana total?', 't3');
    expect(sibling).toMatch(/114\.85/); // 2 x A$44.95 bandana 2-pack + A$24.95
    expect(sibling).not.toMatch(/224\.85|74\.85/);
    expect(sibling).not.toMatch(NO_BAD);
  });

  it('generic tenant: bare 3-packs beside another product bind the pack owner', async () => {
    const socks = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 24.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Gloves', sourceUrl: 'https://sockshop.example/products/gloves',
        content: 'Product: Cotton Gloves\nPrice: USD 8.00\nSoft cotton gloves. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(socks, 'two 3-packs plus one cotton gloves total?', 't4', profile);
    expect(out).toMatch(/56\.00/); // 2 x USD 24.00 socks 3-pack + USD 8.00 gloves
    expect(out).not.toMatch(/pack form is not listed/i);
    expect(out).not.toMatch(NO_BAD);
    const own = await ask(socks, 'How much is one 3-pack and one single socks in total?', 't4', profile);
    expect(own).toMatch(/34\.00/);
    expect(own).not.toMatch(NO_BAD);
  });
});
