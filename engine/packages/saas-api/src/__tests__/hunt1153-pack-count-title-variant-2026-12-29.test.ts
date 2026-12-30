import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1153 brain (2026-12-29): count-of-packs asks ("2 x
 * 2-pack vest ka total", "two 2-packs of vests", "vest
 * 2-pack ke do set") total correctly only when the pack
 * card shares the single card's exact base title. Under
 * the live Whop shapes — "Shop the Cooling Vest" single
 * A$59.95 beside separate "Dog Cooling Vest 2-Pack"
 * A$99.95 — the brain171 / sets early blocks in
 * buildQuantityAnswerInner still paired forms by strict
 * base-title equality (hunt1053's samePackFamilyTitle
 * never reached them), fell through, and answered ONE
 * pack (A$99.95) or the item-count total (3 x 2-pack →
 * A$159.90 for 3 vests instead of A$299.85 for 3 packs).
 * RU count words (do/teen) before the pack form were not
 * in the count regex either. Class rule, generic: a
 * pack-count ask multiplies the listed pack price of the
 * same product family (generic-word title variants pair,
 * distinctive siblings never bind), in either language.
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
const NO_BAD = /temporarily unavailable|something went wrong/i;
const whop = (title: string, slug: string, body: string) => ({
  title: `${title} — WagBreeze Australia`, sourceUrl: `https://whop.com/wagbreeze/${slug}`,
  content: desc(`Product: ${title}\nDescription: ${body}`),
});
const others = [
  whop('Cooling Bandana', 'bandana', 'Christmas Sale: A$24.95, free shipping.'),
  whop('Cooling Bandana 2-Pack', 'bandana-2pack', 'Christmas Sale: A$39.95 (A$49.90 bought separately). Two cooling bandanas.'),
  whop('Dog Car Hammock', 'hammock', 'Christmas Sale: A$79.95, free shipping.'),
  whop('Cooling Mat', 'mat', 'Christmas Sale: A$49.95, free shipping.'),
];
const policy = [
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];
const vestWhopOnly = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
];

describe('hunt1153 pack-count title variant', () => {
  it('count of packs multiplies listed pack price under title-variant pack card', async () => {
    const p = await seed([...others, ...vestWhopOnly, ...policy]);
    const ru = await ask(p, '2 x 2-pack vest ka total kitna hoga?');
    expect(ru).toMatch(/199\.90/);
    expect(ru).not.toMatch(NO_BAD);
    const en = await ask(p, 'How much for two 2-packs of vests?');
    expect(en).toMatch(/199\.90/);
    expect(en).not.toMatch(NO_BAD);
    const three = await ask(p, 'three 2-packs of the vest, whats the total?');
    expect(three).toMatch(/299\.85/);
    expect(three).not.toMatch(NO_BAD);
    const threeX = await ask(p, '3 x 2-pack vest total kitna hoga?');
    expect(threeX).toMatch(/299\.85/);
    expect(threeX).not.toMatch(/159\.90/);
    expect(threeX).not.toMatch(NO_BAD);
  });

  it('RU count words and set counts bind the same pack form', async () => {
    const p = await seed([...others, ...vestWhopOnly, ...policy]);
    const doPack = await ask(p, 'do 2-pack vest ka total kitna hoga?');
    expect(doPack).toMatch(/199\.90/);
    expect(doPack).not.toMatch(NO_BAD);
    const teenPack = await ask(p, 'teen 2-pack vest ka total kitna hoga?');
    expect(teenPack).toMatch(/299\.85/);
    expect(teenPack).not.toMatch(NO_BAD);
    const sets = await ask(p, 'vest 2-pack ke do set lun to kitna parega?');
    expect(sets).toMatch(/199\.90/);
    expect(sets).not.toMatch(NO_BAD);
  });

  it('guards: same-title pack unchanged, sibling pack never binds, generic tenant', async () => {
    const same = await seed([
      whop('Cooling Vest', 'vest2', 'Christmas Sale: A$59.95, free shipping.'),
      whop('Cooling Vest 2-Pack', 'vest2-2pack', 'Christmas Sale: A$99.95, free shipping. Two cooling vests.'),
    ], 't2');
    const sameOut = await ask(same, '2 x 2-pack vest ka total kitna hoga?', 't2');
    expect(sameOut).toMatch(/199\.90/);
    expect(sameOut).not.toMatch(NO_BAD);

    // No vest pack listed: a harness 2-pack is a sibling,
    // never the vest's pack form — its price must not be
    // multiplied as the vest pack total.
    const p = await seed([
      ...others,
      whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
      whop('Cooling Vest Harness 2-Pack', 'harness-2pack', 'Christmas Sale: A$79.95, free shipping. Two cooling vest harnesses.'),
      ...policy,
    ], 't3');
    const guard = await ask(p, 'two 2-packs of vests, whats the total?', 't3');
    expect(guard).not.toMatch(/159\.90/);
    expect(guard).not.toMatch(NO_BAD);

    const socks = await seed([
      { title: 'Shop the Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Shop the Cotton Socks\nPrice: USD 10.00\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nPrice: USD 24.00\nThree pairs of cotton socks. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(socks, 'How much for two 3-packs of socks in total?', 't4', profile);
    expect(out).toMatch(/48\.00/);
    expect(out).not.toMatch(NO_BAD);
  });
});
