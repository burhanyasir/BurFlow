import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt2053 brain (2026-12-29): hunt-1953 named residual —
 * a named variant qualifier never bound on price/total
 * asks. "XL vest ki price?" listed M/XL/S and asked which
 * one (the XL was already named), "3 XL vest total?"
 * listed all three totals, "red bandana ki price?"
 * silently quoted the Blue/base A$24.95 instead of the
 * Red A$27.95, and "US 12 runner shoes price?" read the
 * size numeral as a quantity of 12. The stock path
 * already binds the named variant; the price path dropped
 * short labels (XL/S) from its terms, never matched a
 * colour label against variantPrices, and the quantity
 * parser stripped "size 10" but not bare "US 12".
 * Generic fix: ambiguousBindingReply binds exactly one
 * named variant row (label from this tenant's own
 * variant records, product named, every other named term
 * covered by that product+label) and parseRequestedQuantity
 * treats a size-system numeral as an attribute token.
 * Two named variants / unnamed variant keep the honest
 * options list; no label/price hardcode.
 */
const LONG = 'Made for Australian summer. Breathable mesh, adjustable straps, reflective trim. Free shipping Australia-wide, dispatch 1-3 business days. ';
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
const pages = [
  { title: 'Cooling Vest — WagBreeze', sourceUrl: 'https://wagbreeze.store/products/vest',
    content: desc('Product: Cooling Vest\nPrice: A$59.95\nVariant: M | Price: A$59.95 | Availability: In stock\nVariant: XL | Price: A$69.95 | Availability: Out of stock\nVariant: S | Price: A$49.95 | Availability: In stock') },
  { title: 'Cooling Bandana — WagBreeze', sourceUrl: 'https://wagbreeze.store/products/bandana',
    content: desc('Product: Cooling Bandana\nPrice: A$24.95\nVariant: Blue | Price: A$24.95 | Availability: In stock\nVariant: Red | Price: A$27.95 | Availability: In stock') },
];

describe('hunt2053 named variant qualifier binds on price/total', () => {
  it('size and colour labels bind their own listed price', async () => {
    const p = await seed(pages);
    for (const [q, price] of [
      ['XL vest ki price?', /69\.95/],
      ['S vest ki price kitni hai?', /49\.95/],
      ['size M vest ki price?', /59\.95/],
      ['red bandana ki price?', /27\.95/],
      ['blue bandana ki price?', /24\.95/],
    ] as const) {
      const out = await ask(p, q);
      expect(out, q).toMatch(price);
      expect(out, q).not.toMatch(/which one did you mean|konsa wala/i);
      expect(out, q).not.toMatch(NO_BAD);
    }
    const red = await ask(p, 'red bandana ki price?');
    expect(red).not.toMatch(/24\.95/);
  });

  it('quantity totals use the named variant, size numeral is not a quantity', async () => {
    const p = await seed(pages);
    const xl3 = await ask(p, '3 XL vest total?');
    expect(xl3).toMatch(/209\.85/);
    expect(xl3).not.toMatch(/which one did you mean|konsa wala/i);
    const red2 = await ask(p, '2 red bandana total?');
    expect(red2).toMatch(/55\.90/);
    expect(red2).not.toMatch(/49\.90/);
    expect(red2).not.toMatch(NO_BAD);
  });

  it('generic tenant: numeric size labels bind, never total as quantity', async () => {
    const p = await seed([
      { title: 'Runner Shoes', sourceUrl: 'https://shoes.example/runner',
        content: 'Product: Runner Shoes\nPrice: USD 80.00\nVariant: US 9 | Price: USD 80.00 | Availability: In stock\nVariant: US 12 | Price: USD 95.00 | Availability: Out of stock\nVariant: US 10 | Price: USD 85.00 | Availability: In stock' },
    ], 't2', 'ShoeShop');
    const profile = { companyName: 'ShoeShop', businessType: 'retail', industry: 'E-commerce' };
    const us12 = await ask(p, 'US 12 runner shoes price?', 't2', profile);
    expect(us12).toMatch(/95\.00/);
    expect(us12).not.toMatch(/1140|960|which one did you mean/i);
    const us10x2 = await ask(p, '2 US 10 runner shoes total?', 't2', profile);
    expect(us10x2).toMatch(/170\.00/);
    expect(us10x2).not.toMatch(/which one did you mean|konsa wala/i);
    expect(us10x2).not.toMatch(NO_BAD);
  });

  it('guards: unnamed variant and two named variants stay an honest list', async () => {
    const p = await seed(pages);
    const bare = await ask(p, 'vest ki price?');
    expect(bare).toMatch(/59\.95/);
    expect(bare).toMatch(/69\.95/);
    expect(bare).toMatch(/which one did you mean|konsa wala/i);
    const both = await ask(p, 'XL ya M vest ki price?');
    expect(both).toMatch(/69\.95/);
    expect(both).toMatch(/59\.95/);
    expect(both).not.toMatch(NO_BAD);
    const stock = await ask(p, 'XL vest available hai?');
    expect(stock).toMatch(/out of stock|stock mein nahi/i);
    expect(stock).not.toMatch(NO_BAD);
  });
});
