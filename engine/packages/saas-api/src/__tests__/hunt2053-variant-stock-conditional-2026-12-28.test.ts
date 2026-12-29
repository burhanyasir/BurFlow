import { describe, expect, it } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { processConversationBrain } from '@conversation-engine/conversation-orchestrator';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Hunt2053 brain (2026-12-28): variant-level stock binding +
 * conditional conclusions. KB listing "Variant XL - Out of
 * stock" answered "live stock status is not listed here";
 * "Variant UK 9 - Sold out" read the 9 as a quantity and
 * totalled 9 pairs; "Colour White - Out of stock" got a
 * generic can't-confirm and Black (in stock) a false
 * colour-not-listed decline. Same class every store whose
 * variant records carry a stock status: the asked variant's
 * own listed status binds, never a blanket not-listed.
 * Conditional conclusions: a final-sale exception beside a
 * 30-day return window was dropped (implied returnable),
 * and "free returns over $75" beside an $80 item drew no
 * conclusion (even "who pays is not listed").
 */
async function seed(pages: any[], tenant = 't1', name = 'TrailShop') {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('${tenant}','u1','${name}','${tenant}','2026-01-01','2026-01-01')`).run();
  await persistCrawledPages({ db: db as any, tenantId: tenant, crawledBy: 'test', pages });
  return new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
}
async function ask(provider: any, message: string, tenant = 't1', profile: any = { companyName: 'TrailShop', businessType: 'ecommerce', industry: 'Retail' }) {
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  const out: any = await processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: tenant, knowledgeBaseProvider: provider, businessProfile: profile } as any);
  return out.responseText as string;
}
const NO_BAD = /temporarily unavailable|something went wrong/i;

const jacket = () => seed([
  { title: 'Trail Jacket', sourceUrl: 'https://shop.example/jacket',
    content: 'Trail Jacket $80. Sizes: S, M, L, XL. Variant S - In stock. Variant M - In stock. Variant L - Low stock. Variant XL - Out of stock. Free shipping on orders over $100, otherwise shipping is $6.95. Returns within 30 days for unused items with tags attached. Sale items are final sale and cannot be returned. Free returns on orders over $75; otherwise a $5 return label fee applies.' },
]);

describe('hunt2053 variant stock + conditional conclusions', () => {
  it('XL out of stock binds (EN+RU); M in stock and L low stock bind', async () => {
    const p = await jacket();
    const xl = await ask(p, 'Is the Trail Jacket XL in stock?');
    expect(xl).toMatch(/XL/);
    expect(xl).toMatch(/out of stock/i);
    expect(xl).not.toMatch(/not listed here, so I cannot promise stock/i);
    expect(xl).not.toMatch(NO_BAD);
    const xlRu = await ask(p, 'Trail Jacket ka XL size stock mein hai kya?');
    expect(xlRu).toMatch(/XL/);
    expect(xlRu).toMatch(/out of stock|stock mein nahi|khatam/i);
    expect(xlRu).not.toMatch(/listed nahi hai, is liye main stock/i);
    const m = await ask(p, 'Is size M available for the Trail Jacket?');
    expect(m).toMatch(/\bM\b/);
    expect(m).toMatch(/in stock/i);
    expect(m).not.toMatch(/out of stock/i);
    const l = await ask(p, 'Trail Jacket L size available hai?');
    expect(l).toMatch(/low stock/i);
    expect(l).not.toMatch(NO_BAD);
  });

  it('numeric + colour variants bind; UK numeral is a size, never a quantity', async () => {
    const p = await seed([
      { title: 'Shoes and Hoodie', sourceUrl: 'https://shoe.example/',
        content: 'Runner Shoes £79. Variant UK 8 - In stock. Variant UK 9 - Sold out. Variant UK 10 - In stock. Hoodie €45. Colour Black - In stock. Colour White - Out of stock. Sizes S, M, L, XL.' },
    ], 't2', 'ShoeShop');
    const profile = { companyName: 'ShoeShop', businessType: 'ecommerce', industry: 'Retail' };
    const uk9 = await ask(p, 'Are Runner Shoes UK 9 in stock?', 't2', profile);
    expect(uk9).toMatch(/sold out|out of stock/i);
    expect(uk9).not.toMatch(/£711|Nine ×/);
    const uk10 = await ask(p, 'Runner Shoes size 10 available hai?', 't2', profile);
    expect(uk10).toMatch(/in stock/i);
    expect(uk10).not.toMatch(/size yahan listed nahi/i);
    const white = await ask(p, 'Is the Hoodie in White available?', 't2', profile);
    expect(white).toMatch(/white/i);
    expect(white).toMatch(/out of stock/i);
    const black = await ask(p, 'Hoodie black colour milega?', 't2', profile);
    expect(black).toMatch(/black/i);
    expect(black).toMatch(/in stock|stock mein hai/i);
    expect(black).not.toMatch(/colour options yahan listed nahi/i);
  });

  it('conditional conclusions: final-sale exception and free-return threshold', async () => {
    const p = await jacket();
    const sale = await ask(p, 'Can I return a sale item within 30 days?');
    expect(sale).toMatch(/final sale|cannot be returned|return nahi/i);
    expect(sale).not.toMatch(NO_BAD);
    const saleRu = await ask(p, 'Sale item return ho jayega 30 din mein?');
    expect(saleRu).toMatch(/final sale|cannot be returned|return nahi/i);
    const freeRet = await ask(p, 'If I buy the $80 Trail Jacket, is return shipping free?');
    expect(freeRet).toMatch(/free/i);
    expect(freeRet).toMatch(/\$75|75/);
    expect(freeRet).not.toMatch(/who pays the return postage is not listed/i);
  });

  it('guards: no variant stock in KB keeps honest not-listed; price ask unchanged', async () => {
    const p = await seed([
      { title: 'Plain Tee', sourceUrl: 'https://tee.example/',
        content: 'Plain Tee $25. Sizes: S, M, L, XL. Returns within 30 days.' },
    ], 't3', 'TeeShop');
    const profile = { companyName: 'TeeShop', businessType: 'ecommerce', industry: 'Retail' };
    const xl = await ask(p, 'Is the Plain Tee XL in stock?', 't3', profile);
    expect(xl).not.toMatch(/out of stock|sold out/i);
    expect(xl).not.toMatch(NO_BAD);
    const price = await ask(p, 'Plain Tee ki price kitni hai?', 't3', profile);
    expect(price).toMatch(/\$25/);
    expect(price).not.toMatch(NO_BAD);
  });
});
