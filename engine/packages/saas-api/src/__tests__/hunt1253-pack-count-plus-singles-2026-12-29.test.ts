import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt1253 brain (2026-12-29): an explicit pack-count PLUS
 * single(s) basket of the same product drops the single
 * segment. "two 2-packs and a single cooling vest, total?"
 * answered A$199.90 (2 packs only, correct A$259.85);
 * "three 2-packs and two single vests" answered A$299.85
 * (correct A$419.75); "one 2-pack and two single vests"
 * counted only ONE single (A$159.90, correct A$219.85).
 * The brain171 count-of-packs early block fires first and
 * ignores the trailing single segment, and the pack+single
 * block hard-codes exactly 1 pack + 1 single. Class rule,
 * generic: a same-product basket naming N packs and M
 * singles totals N x listed pack price + M x listed single
 * price, either order, either language; a bare count of
 * packs and the 1+1 shape stay unchanged, and a distinctive
 * sibling pack never binds.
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
const pages = [
  whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
  whop('Dog Cooling Vest 2-Pack', 'vest-2pack', 'Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.'),
  whop('Cooling Bandana', 'bandana', 'Christmas Sale: A$24.95, free shipping.'),
  whop('Dog Car Hammock', 'hammock', 'Christmas Sale: A$79.95, free shipping.'),
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];

describe('hunt1253 pack count plus singles basket', () => {
  it('N packs + M singles of same product total both segments', async () => {
    const p = await seed(pages);
    const twoPlusOne = await ask(p, 'two 2-packs and a single cooling vest, total?');
    expect(twoPlusOne).toMatch(/259\.85/);
    expect(twoPlusOne).not.toMatch(NO_BAD);
    const threePlusTwo = await ask(p, 'three 2-packs and two single vests total?');
    expect(threePlusTwo).toMatch(/419\.75/);
    expect(threePlusTwo).not.toMatch(NO_BAD);
    const onePlusTwo = await ask(p, 'one 2-pack and two single vests total?');
    expect(onePlusTwo).toMatch(/219\.85/);
    expect(onePlusTwo).not.toMatch(NO_BAD);
    const singleFirst = await ask(p, 'a single vest and two 2-packs total?');
    expect(singleFirst).toMatch(/259\.85/);
    expect(singleFirst).not.toMatch(NO_BAD);
  });

  it('Roman Urdu pack count + single segment binds too', async () => {
    const p = await seed(pages);
    const ru = await ask(p, '2 x 2-pack vest aur ek single vest total kitna hoga?');
    expect(ru).toMatch(/259\.85/);
    expect(ru).not.toMatch(NO_BAD);
    const ruTwo = await ask(p, 'ek 2-pack aur do single vest total kitna parega?');
    expect(ruTwo).toMatch(/219\.85/);
    expect(ruTwo).not.toMatch(NO_BAD);
  });

  it('guards: 1+1 and bare pack count unchanged, sibling never binds, generic tenant', async () => {
    const p = await seed(pages);
    const oneOne = await ask(p, 'one 2-pack and one single vest total?');
    expect(oneOne).toMatch(/159\.90/);
    expect(oneOne).not.toMatch(NO_BAD);
    const barePacks = await ask(p, 'two 2-packs of vests, whats the total?');
    expect(barePacks).toMatch(/199\.90/);
    expect(barePacks).not.toMatch(NO_BAD);

    // No vest pack listed: a harness 2-pack sibling price
    // must never be multiplied into the vest basket.
    const sib = await seed([
      whop('Shop the Cooling Vest', 'vest', 'Christmas Sale: A$59.95, free shipping Australia-wide.'),
      whop('Cooling Vest Harness 2-Pack', 'harness-2pack', 'Christmas Sale: A$79.95, free shipping. Two cooling vest harnesses.'),
      { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide.' },
    ], 't3');
    const guard = await ask(sib, 'two 2-packs and a single cooling vest, total?', 't3');
    expect(guard).not.toMatch(/219\.85/); // 2 x harness pack + single
    expect(guard).not.toMatch(NO_BAD);

    const socks = await seed([
      { title: 'Shop the Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Shop the Cotton Socks\nPrice: USD 10.00\nSoft cotton socks. Free shipping.' },
      { title: 'Cotton Socks 3-Pack', sourceUrl: 'https://sockshop.example/products/socks-3pack',
        content: 'Product: Cotton Socks 3-Pack\nPrice: USD 24.00\nThree pairs of cotton socks. Free shipping.' },
    ], 't4', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(socks, 'How much for two 3-packs and a single pair of socks in total?', 't4', profile);
    expect(out).toMatch(/58\.00/);
    expect(out).not.toMatch(NO_BAD);
  });
});
