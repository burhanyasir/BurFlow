import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt0953 brain (2026-12-29): live PR #245 retest shapes
 * "3 vest ka total kitna hoga?" / "2 vest pack aur 1 single
 * vest ka total kitna hoga?" already answer A$159.90 on base
 * 216a82e0 with live-shaped duplicate/stale KB (pinned below).
 * The neighbouring explicit-composition shapes do not: a bare
 * pack segment naming no product noun beside the same
 * product's single segment ("one 2-pack and one single vest
 * in total?", "ek 2-pack aur ek single vest total kitne ka
 * hoga?", "2-pack plus a single vest, total price?") bound
 * nothing in the basket builder, was falsely reported "pack
 * is not listed here" although the pack form is listed, and
 * the pack-vs-singles comparison completer then replaced the
 * turn with a better-value comparison the visitor never
 * asked for — no combined total at all. Class rule, generic:
 * a bare pack/single form segment binds the one sibling
 * segment's product form; an explicit total ask is never a
 * pack-vs-singles comparison. A genuine comparison ask still
 * compares, and an unlisted pack form stays honest.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim. Wet it, wring it out, wear it. Free shipping Australia-wide, dispatch 1-3 business days, delivery 7-17 days. Christmas Sale ends 31 Dec 2026 11:59pm AEDT. ';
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
const vestPages = (withPack = true) => [
  { title: 'Dog Cooling Vest Australia | WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest',
    content: desc(`Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nCompare at: AUD 109.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock${withPack ? '\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock' : ''}`) },
  { title: 'Shop the Cooling Vest — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/vest',
    content: desc('Product: Shop the Cooling Vest\nDescription: Christmas Sale: A$59.95, free shipping Australia-wide.') },
  ...(withPack ? [{ title: 'Dog Cooling Vest 2-Pack — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/vest-2pack',
    content: desc('Product: Dog Cooling Vest 2-Pack\nDescription: Christmas Sale: A$99.95 (A$119.90 bought separately), free shipping Australia-wide. Two cooling vests.') }] : []),
  { title: 'Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia', sourceUrl: 'https://whop.com/wagbreeze/bundle',
    content: desc("Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately)What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.") },
  { title: 'Shipping policy', sourceUrl: 'https://wagbreeze.store/policies/shipping', content: 'Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.' },
];

describe('hunt0953 bare pack segment basket total', () => {
  it('live exact shapes already total A$159.90 on base (guard evidence)', async () => {
    const p = await seed(vestPages());
    const q1 = await ask(p, '3 vest ka total kitna hoga?');
    expect(q1).toMatch(/159\.90/);
    expect(q1).not.toMatch(NO_BAD);
    const q2 = await ask(p, '2 vest pack aur 1 single vest ka total kitna hoga?');
    expect(q2).toMatch(/159\.90/);
    expect(q2).not.toMatch(NO_BAD);
  });

  it('bare pack segment beside single segment totals pack + single (EN/RU, both orders)', async () => {
    const p = await seed(vestPages());
    for (const q of [
      'How much is one 2-pack and one single vest in total?',
      '2-pack plus a single vest, total price?',
      'ek 2-pack aur ek single vest total kitne ka hoga?',
      '1 single vest aur 1 2-pack vest ka total kitna hoga?',
    ]) {
      const out = await ask(p, q);
      expect(out, q).toMatch(/159\.90/);
      expect(out, q).not.toMatch(/pack is not listed|pack yahan listed nahi/i);
      expect(out, q).not.toMatch(NO_BAD);
    }
  });

  it('generic sibling tenant + guards: comparison still compares, unlisted pack honest', async () => {
    const socks = await seed([
      { title: 'Cotton Socks', sourceUrl: 'https://sockshop.example/products/socks',
        content: 'Product: Cotton Socks\nPrice: USD 10.00\nVariant: Single | Price: USD 10.00 | Availability: In stock\nVariant: 3-Pack | Price: USD 24.00 | Availability: In stock\nSoft cotton socks. Free shipping.' },
    ], 't2', 'SockShop');
    const profile = { companyName: 'SockShop', businessType: 'retail', industry: 'E-commerce' };
    const out = await ask(socks, 'How much is one 3-pack and one single socks in total?', 't2', profile);
    expect(out).toMatch(/34\.00/);
    expect(out).not.toMatch(/pack is not listed/i);
    expect(out).not.toMatch(NO_BAD);

    const p = await seed(vestPages());
    const cmp = await ask(p, '2-pack behtar hai ya 2 single vest?');
    expect(cmp).toMatch(/119\.90/);
    expect(cmp).not.toMatch(NO_BAD);

    const noPack = await seed(vestPages(false));
    const honest = await ask(noPack, 'How much is one 2-pack and one single vest in total?');
    expect(honest).not.toMatch(/159\.90|99\.95/);
    expect(honest).toMatch(/179\.85|not listed/i);
    expect(honest).not.toMatch(NO_BAD);
  });
});
