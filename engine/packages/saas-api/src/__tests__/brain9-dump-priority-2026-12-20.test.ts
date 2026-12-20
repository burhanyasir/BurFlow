import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Brain9 dump priority: on the live catalogue the query-less dump
 * (the brain's rescue corpus) filled its 36k budget with
 * privacy-policy chunks (generic /policy/ priority) and PDP
 * prose, so labelled product records carrying Single-variant
 * prices never reached it — heat/price rescues that merge the
 * dump found no single price and declined or quoted the pack.
 */
describe('brain9: dump keeps decisive facts on a real catalogue shape', () => {
  it('privacy/terms never crowd out shipping scope + single-variant record', async () => {
    const db = createDatabase(':memory:');
    db.prepare(
      `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
       VALUES ('u1', 'o@example.com', 'x', 'O', '2026-01-01', '2026-01-01')`,
    ).run();
    db.prepare(
      `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
       VALUES ('t1', 'u1', 'Store', 'store', '2026-01-01', '2026-01-01')`,
    ).run();

    const filler = (label: string, n: number) =>
      Array.from({ length: n }, (_, i) =>
        `${label} section ${i}: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.`,
      ).join('\n\n');

    const pages: any[] = [
      {
        title: 'Privacy policy — Store',
        sourceUrl: 'https://shop.example/policies/privacy-policy',
        content: filler('Privacy', 40),
      },
      {
        title: 'Terms of service — Store',
        sourceUrl: 'https://shop.example/policies/terms-of-service',
        content: filler('Terms', 30),
      },
      {
        title: 'Shipping policy — Store',
        sourceUrl: 'https://shop.example/policies/shipping-policy',
        content: 'Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
      },
    ];
    // PDP prose for many products (URL matches /product/, copy
    // mentions variants) — these outranked the records before.
    for (let i = 0; i < 20; i++) {
      pages.push({
        title: `Product ${i} — Store`,
        sourceUrl: `https://shop.example/products/product-${i}`,
        content: `Product ${i} description. Choose your variant and size. ${filler(`PDP${i}`, 3)}`,
      });
    }
    // Labelled feed record, split across chunks by the chunker:
    // head (description) + priced variant lines.
    pages.push({
      title: 'Dog Cooling Vest — Wet, Wring & Wear',
      sourceUrl: 'https://shop.example/products/dog-cooling-vest',
      content: [
        'Product: Dog Cooling Vest — Wet, Wring & Wear',
        'URL: https://shop.example/products/dog-cooling-vest',
        `Description: ${filler('Vest', 2)} The 2-pack means one can be on your dog while the other is being re-wet or washed.`,
        'Price: AUD 59.95 - AUD 99.95',
        'Variant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
        'Variant: S / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
        'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
        'Variant: S / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
      ].join('\n'),
    });

    await persistCrawledPages({
      db: db as any, tenantId: 't1', crawledBy: 'test', pages,
    });
    const provider = new DbKnowledgeBaseProvider(
      { findByTenant: () => [] } as any, db as any, undefined, db as any, null,
    );
    const dump = provider.getBusinessKnowledge('t1');
    expect(dump.length).toBeLessThanOrEqual(36_000);
    expect(dump).toContain('Variant: XS / Single | Price: AUD 59.95');
    expect(dump).toContain('ship within Australia');
    // Legal boilerplate is capped per source and ranked last:
    // it can never again eat the budget ahead of product facts.
    const privacyChunks = (dump.match(/\[Privacy policy/g) || []).length;
    expect(privacyChunks).toBeLessThanOrEqual(3);
    expect(dump.indexOf('Variant: XS / Single'))
      .toBeLessThan(dump.indexOf('[Privacy policy') === -1
        ? Number.MAX_SAFE_INTEGER
        : dump.indexOf('[Privacy policy'));
  });
});
