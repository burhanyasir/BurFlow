import { describe, it, expect } from 'vitest';
import { createDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

// Live PR233 2026-12-26: rescan 50 unchanged, widget still quoted
// stale sale end 22 Dec and 3 vests A$179.85 (3 singles) instead
// of 2-pack + single A$159.90. Brain pickCurrentSaleEnd / combo
// DP are correct on a full dump — the ranked TOP_K retrieval
// simply never surfaces the newest sale record or the pack form
// beside many stale/product chunks, and the unchanged-hash
// short-circuit keeps stale sale docs forever. Decisive facts
// (latest sale end, pack forms for the named product) must be
// injected from the full corpus, and a rescan carrying a newer
// sale end must purge older sale-end chunks even when every
// crawled page is unchanged.
async function seed() {
  const db = createDatabase(':memory:');
  db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
  db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t1','u1','Shop','shop','2026-01-01','2026-01-01')`).run();
  const filler = Array.from({ length: 12 }, (_, i) => ({
    title: `Vest guide ${i}`,
    sourceUrl: `https://shop.example/guide-${i}`,
    content: `Christmas Sale vest price guide ${i}. The cooling vest sale price and Christmas vest offer details for dogs, vest sizing, vest care, vest walks in summer heat.`,
  }));
  const pages = [
    { title: 'Old sale page', sourceUrl: 'https://shop.example/old-sale', content: 'Christmas Sale ends 22 December — prices go back up after 11:59pm AEDT. Vest price sale Christmas offer.' },
    { title: 'Home', sourceUrl: 'https://shop.example/', content: 'Sale policy: Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT.\n\nPet summer essentials for dogs and cats.' },
    { title: 'Dog Cooling Vest', sourceUrl: 'https://shop.example/products/vest', content: 'Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: S / Single | Price: AUD 59.95\nVariant: S / 2-Pack | Price: AUD 99.95' },
    ...filler,
  ];
  await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
  const provider = new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
  return { db, provider, pages };
}

describe('decisive sale/pack retrieval + stale purge', () => {
  it('sale query surfaces latest 31 Dec record despite stale chunk + filler', async () => {
    const { provider } = await seed();
    const kb = await provider.getRelevantKnowledge('When does Christmas Sale end and vest price?', 't1');
    expect(kb).toMatch(/Sale policy:[^\n]*31 Dec/);
  });
  it('quantity query surfaces 2-pack form for named product', async () => {
    const { provider } = await seed();
    const kb = await provider.getRelevantKnowledge('How much for 3 vests?', 't1');
    expect(kb).toMatch(/2-Pack[^\n]*99\.95/);
  });
  it('rescan with newer sale end purges stale sale chunk even when pages unchanged', async () => {
    const { db, pages } = await seed();
    // Second rescan: identical pages (unchanged-hash path).
    await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages });
    const rows = db.prepare(`SELECT content FROM kb_chunks WHERE tenant_id='t1'`).all() as any[];
    const all = rows.map((r) => r.content).join('\n');
    expect(all).not.toMatch(/ends 22 December/);
    expect(all).toMatch(/31 Dec/);
  });
  it('generic tenant: latest Summer Sale wins, no invented date', async () => {
    const db = createDatabase(':memory:');
    db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','o@e.com','x','O','2026-01-01','2026-01-01')`).run();
    db.prepare(`INSERT INTO tenants (id,owner_id,name,slug,created_at,updated_at) VALUES ('t1','u1','Shop','shop','2026-01-01','2026-01-01')`).run();
    await persistCrawledPages({ db: db as any, tenantId: 't1', crawledBy: 'test', pages: [
      { title: 'Old', sourceUrl: 'https://x.example/old', content: 'Summer Sale ends 10 January. Jacket sale offer price.' },
      { title: 'Home', sourceUrl: 'https://x.example/', content: 'Sale policy: Summer Sale ends 20 Jan — prices go back up after 11:59pm AEST.' },
    ] });
    const provider = new DbKnowledgeBaseProvider({ findByTenant: () => [] } as any, db as any, undefined, db as any, null);
    const kb = await provider.getRelevantKnowledge('When does the sale end?', 't1');
    expect(kb).toMatch(/Sale policy:[^\n]*20 Jan/);
  });
});
