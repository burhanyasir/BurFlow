import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1053 brain (2026-12-29): live WagBreeze "3 vest ka total
 * kitna hoga?" answers only the single A$59.95, no A$159.90
 * total. The exact shape totals correctly on base when a
 * Shopify variant record bridges single+2-pack on one card
 * (hunt0953), so the live cause (retrieval/card pool, stale
 * KB) is still unproven. The nearest proven defect in the
 * same quantity/pack-total class: when the pack form is a
 * SEPARATE card whose title differs from the single card's
 * title only by generic words ("Shop the Cooling Vest"
 * single A$59.95 beside "Dog Cooling Vest 2-Pack" A$99.95 —
 * the Whop record shapes), strict base-title equality never
 * pairs them and 3 total as singles A$179.85 beside the
 * cheaper listed pack. Same for a size-page single
 * ("Cooling Vest Size L"). Class rule, generic: a pack/single
 * card whose title terms differ from the anchor's only by
 * generic words (dog/cat/pet/shop/size…) is the same
 * product's form; a distinctive extra term (harness,
 * bandana) is a sibling product and never binds.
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
  whop('Cat Water Fountain', 'fountain', 'Christmas Sale: A$94.95, free shipping.'),
];
const policy = [
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];
const vestWhopOnly = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
  whop('Cooling Vest + Cooling Bandana Bundle', 'bundle', "Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack."),
];

describe('hunt1053 pack card title variant', () => {
  it('separate pack card under title variant composes cheapest total (RU exact + EN)', async () => {
    const p = await seed([...others, ...vestWhopOnly, ...policy]);
    const ru = await ask(p, '3 vest ka total kitna hoga?');
    expect(ru).toMatch(/159\.90/);
    expect(ru).not.toMatch(/179\.85/);
    expect(ru).not.toMatch(NO_BAD);
    const en = await ask(p, 'How much for 3 vests in total?');
    expect(en).toMatch(/159\.90/);
    expect(en).not.toMatch(NO_BAD);
    const two = await ask(p, '2 vest ka total kitna hoga?');
    expect(two).toMatch(/99\.95/);
    expect(two).not.toMatch(/119\.90/);
    expect(two).not.toMatch(NO_BAD);
  });

  it('size-page single beside pack card totals pack + single', async () => {
    const sizePages = ['XS', 'S', 'M', 'L', 'XL', 'XXL'].map((s) =>
      whop(`Cooling Vest Size ${s}`, `vest-${s.toLowerCase()}`, `Christmas Sale: A$59.95, free shipping Australia-wide. Size ${s} cooling vest.`));
    const p = await seed([...others, ...sizePages, ...vestWhopOnly, ...policy]);
    const out = await ask(p, '3 vest ka total kitna hoga?');
    expect(out).toMatch(/159\.90/);
    expect(out).not.toMatch(/179\.85/);
    expect(out).not.toMatch(NO_BAD);
  });

  it('generic tenant + sibling guards: harness/bandana pack never binds as vest pack', async () => {
    const socks = await seed([
      { title: 'Shop the Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Shop the Cotton Socks\nPrice: USD 10.00\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nPrice: USD 24.00\nThree pairs of cotton socks. Free shipping.' },
    ], 't2', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(socks, 'How much for 4 socks in total?', 't2', profile);
    expect(out).toMatch(/34\.00/);
    expect(out).not.toMatch(NO_BAD);

    // No vest pack listed: a harness 2-pack and bandana 2-pack
    // are siblings, never the vest's pack form.
    const p = await seed([
      ...others,
      whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
      whop('Cooling Vest Harness 2-Pack', 'harness-2pack', 'Christmas Sale: A$79.95, free shipping. Two cooling vest harnesses.'),
      ...policy,
    ]);
    const guard = await ask(p, '3 vest ka total kitna hoga?');
    expect(guard).not.toMatch(/139\.90|99\.95/);
    expect(guard).toMatch(/179\.85/);
    expect(guard).not.toMatch(NO_BAD);
  });
});
