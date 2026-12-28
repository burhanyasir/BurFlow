import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import {
  listedVariantSizes, parseRequestedQuantity,
} from '../../../conversation-orchestrator/src/advanced-sales';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt 1553 BRAIN (2026-12-28): numeric sizes (fashion 6-14,
 * shoe UK 7-11) were invisible to the size binder AND the size
 * numeral parsed as a purchase quantity:
 *  - "What sizes does the summer dress come in?" beside listed
 *    "Available in sizes 6 to 14" -> false "size is not listed".
 *  - "Is size 10 available in the summer dress?" -> "Ten x the
 *    Summer Dress would be EUR399.50" (size read as quantity).
 *  - "Running shoes size 9 milega kya?" -> 9 x GBP79 = GBP711.
 *  - Variant: UK 8/9/10 lines -> false size-not-listed.
 * Class rule, generic: a size-anchored numeral is an attribute
 * token, never a quantity (same class as the seater strip); a
 * listed numeric size range/list binds as quoted (range quoted
 * whole, step never invented); an asked numeric size inside
 * the listed range/list is named as such, outside it the gap
 * is named beside the listed sizes. A genuine quantity beside
 * a size ("2 dresses size 10, total?") still totals 2.
 */
const CANNED = /temporarily unavailable|I don't have that in the details|main andaza nahi lagaunga\.\s*Ask|something went wrong/i;

async function seed(pages: any[], name: string) {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t1','u1',?,'t','2026-01-01','2026-01-01')`).run(name);
  await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(p: any, m: string, profile: any): Promise<string> {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message: m, responseText: '', legacyMemory: memory, tenantId: 't1', knowledgeBaseProvider: p, businessProfile: profile } as any);
  return out.responseText || '';
}

const fashionPages = [
  { title: 'Summer Dress', sourceUrl: 'https://f.store/dress', content: 'Product: Summer Dress\nPrice: EUR 39.95\nDescription: Light summer dress. Available in sizes 6 to 14. Colours: Red, Green.' },
  { title: 'Evening Gown', sourceUrl: 'https://f.store/gown', content: 'Product: Evening Gown\nPrice: EUR 120.00\nDescription: Formal gown. Sizes: 8, 10, 12.' },
];
const fp = { companyName: 'FashionCo', businessType: 'fashion', industry: 'Retail' };
const shoePages = [
  { title: 'Running Shoes', sourceUrl: 'https://sh.store/run', content: 'Product: Running Shoes\nPrice: GBP 79.00\nDescription: Lightweight runners. UK sizes 7 to 11 available.' },
  { title: 'Court Trainers', sourceUrl: 'https://sh.store/court', content: 'Product: Court Trainers\nPrice: GBP 65.00\nVariant: UK 8 | Price: GBP 65.00\nVariant: UK 9 | Price: GBP 65.00\nVariant: UK 10 | Price: GBP 65.00' },
];
const shp = { companyName: 'ShoeCo', businessType: 'fashion', industry: 'Retail' };

describe('hunt1553 numeric sizes', () => {
  it('fashion numeric range binds EN+RU, no false honest', async () => {
    const p = await seed(fashionPages, 'FashionCo');
    for (const q of ['What sizes does the summer dress come in?', 'Summer dress ke sizes kya hain?']) {
      const a = await ask(p, q, fp);
      expect(a).toContain('6 to 14');
      expect(a).not.toMatch(/size is not listed|size yahan listed nahi/i);
      expect(a).not.toMatch(CANNED);
    }
  }, 30000);

  it('asked size inside range is not a quantity total', async () => {
    const p = await seed(fashionPages, 'FashionCo');
    const a = await ask(p, 'Is size 10 available in the summer dress?', fp);
    expect(a).not.toContain('399.50');
    expect(a).toContain('6 to 14');
    expect(a).toMatch(/size 10/i);
    const b = await ask(p, 'Summer dress size 10 ki price kya hai?', fp);
    expect(b).not.toContain('399.50');
    expect(b).toContain('39.95');
  }, 30000);

  it('asked size outside range names the gap beside listed range', async () => {
    const p = await seed(fashionPages, 'FashionCo');
    const a = await ask(p, 'Size 16 milega kya dress mein?', fp);
    expect(a).toContain('6 to 14');
    expect(a).toMatch(/16/);
    expect(a).toMatch(/listed nahi|not.*listed/i);
    expect(a).not.toMatch(/639|total/i);
  }, 30000);

  it('numeric size list binds (gown 8, 10, 12)', async () => {
    const p = await seed(fashionPages, 'FashionCo');
    const a = await ask(p, 'What sizes does the evening gown come in?', fp);
    expect(a).toMatch(/8/); expect(a).toMatch(/10/); expect(a).toMatch(/12/);
    expect(a).not.toMatch(/size is not listed/i);
  }, 30000);

  it('shoe UK range + asked size, no quantity total', async () => {
    const p = await seed(shoePages, 'ShoeCo');
    const a = await ask(p, 'What sizes do the running shoes come in?', shp);
    expect(a).toContain('7 to 11');
    expect(a).not.toMatch(/size is not listed/i);
    const b = await ask(p, 'Running shoes size 9 milega kya?', shp);
    expect(b).not.toContain('711');
    expect(b).toContain('7 to 11');
    const c = await ask(p, 'Is UK size 12 available in running shoes?', shp);
    expect(c).toContain('7 to 11');
    expect(c).toMatch(/12/);
    expect(c).toMatch(/not.*listed|listed nahi/i);
  }, 30000);

  it('numeric variant lines bind (trainers UK 8/9/10)', async () => {
    const p = await seed(shoePages, 'ShoeCo');
    const a = await ask(p, 'Court trainers ke sizes kya hain?', shp);
    expect(a).toMatch(/8/); expect(a).toMatch(/9/); expect(a).toMatch(/10/);
    expect(a).not.toMatch(/listed nahi hai, is liye/i);
  }, 30000);

  it('genuine quantity beside a size still totals', async () => {
    const p = await seed(fashionPages, 'FashionCo');
    const a = await ask(p, '2 summer dresses size 10, total kitna hoga?', fp);
    expect(a).toContain('79.90');
  }, 30000);

  it('binder + quantity units with guards', () => {
    expect(listedVariantSizes('Available in sizes 6 to 14.')).toEqual(['6 to 14']);
    expect(listedVariantSizes('UK sizes 7-11 available')).toEqual(['7 to 11']);
    expect(listedVariantSizes('Sizes: 8, 10, 12.')).toEqual(['8', '10', '12']);
    expect(listedVariantSizes('Variant: UK 8 | Price: GBP 65.00\nVariant: UK 9 | Price: GBP 65.00')).toEqual(['8', '9']);
    // Guards: age range, price range, dimension, years never bind.
    expect(listedVariantSizes('For ages 6 to 14 years.')).toEqual([]);
    expect(listedVariantSizes('Prices from $6 to $14. Sizes vary.')).toEqual([]);
    expect(listedVariantSizes('Product: Monitor\nDescription: 27-inch display, size guide online.')).toEqual([]);
    expect(listedVariantSizes('Sizes XS to XL')).toEqual(['XS', 'S', 'M', 'L', 'XL']);
    expect(parseRequestedQuantity('Is size 10 available in the summer dress?')).toBeNull();
    expect(parseRequestedQuantity('Running shoes size 9 milega kya?')).toBeNull();
    expect(parseRequestedQuantity('2 summer dresses size 10, total kitna hoga?')).toBe(2);
    expect(parseRequestedQuantity('3 vest ka total kitna hoga?')).toBe(3);
  });
});
