import { describe, it, expect } from 'vitest';
import { rankChunks } from '../utils/knowledge-indexing';
import { CrossEncoderReranker } from '../../../knowledge-pipeline/src/retrieval/reranker';
import { pickCurrentSaleEnd } from '../../../conversation-orchestrator/src/advanced-sales';

// Live-shaped corpus: typed records beside prose, sale, policies,
// and near-miss products (bandana pack vs vest pack).
const CORPUS = [
  { title: 'Cooling Vest', sourceUrl: 'https://store.test/products/cooling-vest', content: 'Product: Dog Cooling Vest\nURL: https://store.test/products/cooling-vest\nPrice: AUD 59.95\nVariant: Single | Price: AUD 59.95 | Availability: In stock\nVariant: 2-Pack | Price: AUD 99.95 | Availability: In stock\nDescription: Wet, wring and wear cooling vest for hot days.' },
  { title: 'Bandana', sourceUrl: 'https://store.test/products/bandana', content: 'Product: Cooling Bandana\nPrice: AUD 24.95\nVariant: Single | Price: AUD 24.95\nVariant: 2-Pack | Price: AUD 39.95\nDescription: Cooling bandana for dogs.' },
  { title: 'Fountain', sourceUrl: 'https://store.test/products/fountain', content: 'Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nDescription: Filtered drinking fountain for cats.' },
  { title: 'Hammock', sourceUrl: 'https://store.test/products/hammock', content: 'Product: Dog Car Hammock\nPrice: AUD 89.95\nVariant: Default | Price: AUD 89.95\nDescription: Back-seat hammock cover for car travel.' },
  { title: 'Shipping', sourceUrl: 'https://store.test/policies/shipping', content: 'Shipping policy: Free shipping Australia-wide on all orders. Dispatch within 1-3 business days.' },
  { title: 'Returns', sourceUrl: 'https://store.test/policies/returns', content: 'Returns policy: Wrong-size exchange within 30 days. Faulty items refunded or replaced with photo proof.' },
  { title: 'Home', sourceUrl: 'https://store.test/', content: 'Sale policy: Christmas Sale ends 31 Dec 2026 11:59pm AEDT.\nSale ends at: 2026-12-31T23:59:00+11:00\nSale timezone: AEDT\nPet essentials for Australian summers.' },
  { title: 'Guide', sourceUrl: 'https://store.test/blogs/heat', content: 'How to keep your dog cool in summer heat: shade, water, cooling vest, avoid midday walks.' },
  { title: 'Privacy', sourceUrl: 'https://store.test/policies/privacy', content: 'Privacy policy: we collect order details to fulfil purchases and never sell personal data.' },
];

const GOLDEN: Array<{ q: string; expectTitle: string }> = [
  { q: 'how much is the dog cooling vest', expectTitle: 'Cooling Vest' },
  { q: 'cooling vest 2-pack price', expectTitle: 'Cooling Vest' },
  { q: 'cat water fountain price', expectTitle: 'Fountain' },
  { q: 'dog car hammock cost', expectTitle: 'Hammock' },
  { q: 'do you offer free shipping', expectTitle: 'Shipping' },
  { q: 'wrong size exchange returns policy', expectTitle: 'Returns' },
  { q: 'when does the christmas sale end', expectTitle: 'Home' },
  { q: 'cooling bandana price', expectTitle: 'Bandana' },
];

describe('21 golden retrieval: right record in top 3', () => {
  it('hybrid/BM25 rankChunks puts the golden record top-3 (top-1 for prices)', () => {
    for (const { q, expectTitle } of GOLDEN) {
      const ranked = rankChunks(q, CORPUS.map((c) => ({ ...c })));
      const titles = ranked.slice(0, 3).map((r) => r.chunk.title);
      expect(titles, `query "${q}" top3=${titles.join(',')}`).toContain(expectTitle);
      if (/price|cost|how much/.test(q)) {
        expect(ranked[0].chunk.title, `query "${q}" top1`).toBe(expectTitle);
      }
    }
  });

  it('vector fusion keeps the golden record top-3', () => {
    // Synthetic embeddings: vest record aligned with query vector.
    const chunks = CORPUS.map((c, i) => ({
      ...c,
      embedding: c.title === 'Cooling Vest' ? [1, 0, 0] : [0, 1, i / 10],
    }));
    const ranked = rankChunks('cooling vest price', chunks, [1, 0, 0]);
    expect(ranked.slice(0, 3).map((r) => r.chunk.title)).toContain('Cooling Vest');
    expect(ranked[0].chunk.title).toBe('Cooling Vest');
  });

  it('reranker keeps the right record and drops unrelated chunks', async () => {
    const reranker = new CrossEncoderReranker();
    const results = CORPUS.map((c, i) => ({
      id: String(i), tenantId: 't1', documentId: 'd', content: c.content,
      score: 0.5, metadata: { title: c.title },
    })) as any[];
    const out = await reranker.rerank('cat water fountain price', results, 3);
    expect(out.length).toBeGreaterThan(0);
    expect(out[0].content).toMatch(/Cat Water Fountain/);
    expect(out.map((r: any) => r.content).join('\n')).not.toMatch(/Privacy policy/);
  });
});

describe('17 brain sale status at answer time', () => {
  const kb = 'Sale policy: Christmas Sale ends 31 Dec 2026 11:59pm AEDT.\nSale ends at: 2026-12-31T23:59:00+11:00\nSale timezone: AEDT';
  it('active before the end, ended after (timezone honoured)', () => {
    expect(pickCurrentSaleEnd(kb, new Date('2026-12-29T00:00:00Z'))?.status).toBe('active');
    // 2026-12-31T13:30Z is already 2027-01-01 00:30 AEDT.
    expect(pickCurrentSaleEnd(kb, new Date('2026-12-31T13:30:00Z'))?.status).toBe('ended');
    expect(pickCurrentSaleEnd(kb, new Date('2026-12-31T12:00:00Z'))?.status).toBe('active');
  });
  it('yearless stale 22 Dec beside typed 31 Dec still picks 31 Dec', () => {
    const mixed = 'Christmas Sale ends 22 December. Sale policy: Christmas Sale ends 31 Dec 2026 11:59pm AEDT.';
    const pick = pickCurrentSaleEnd(mixed, new Date('2026-12-29T00:00:00Z'));
    expect(pick?.date).toMatch(/31 Dec/);
    expect(pick?.status).toBe('active');
  });
});

import express from 'express';
import request from 'supertest';
import { createRescanTriggerRoutes } from '../routes/website-scanner';

describe('19 token-protected rescan trigger', () => {
  const TOKEN = 't'.repeat(32);
  function appWith(token?: string) {
    const started: any[] = [];
    const deps: any = {
      scanner: { startScan: (tenantId: string, url: string, opts: any) => {
        started.push({ tenantId, url, opts });
        return { id: 'scan-1', tenantId, rootUrl: url, status: 'queued' };
      } },
      scanRepo: { findLatestByTenantAndUrl: (tenantId: string, url: string) =>
        tenantId === 'tenant-1' && url === 'https://store.test/'
          ? { id: 'old', schedule: 'daily', maxDepth: 2, pageLimit: 50 } : null },
      pageRepo: {},
    };
    const app = express();
    app.use(express.json());
    app.use('/api/knowledge', createRescanTriggerRoutes(deps, { token }));
    return { app, started };
  }
  it('disabled when token unconfigured, rejects wrong token', async () => {
    const off = appWith(undefined);
    // env may be set in some environments; only assert when unset
    if (!process.env.BURFLOW_RESCAN_TOKEN) {
      await request(off.app).post('/api/knowledge/scan/trigger')
        .set('x-rescan-token', TOKEN).send({ tenantId: 'tenant-1', url: 'https://store.test/' })
        .expect(503);
    }
    const { app, started } = appWith(TOKEN);
    await request(app).post('/api/knowledge/scan/trigger')
      .set('x-rescan-token', 'wrong-token-wrong-token-wrong-12')
      .send({ tenantId: 'tenant-1', url: 'https://store.test/' }).expect(401);
    expect(started).toHaveLength(0);
  });
  it('valid token rescans only a known tenant site', async () => {
    const { app, started } = appWith(TOKEN);
    await request(app).post('/api/knowledge/scan/trigger')
      .set('x-rescan-token', TOKEN)
      .send({ tenantId: 'tenant-1', url: 'https://unknown.test/' }).expect(404);
    const res = await request(app).post('/api/knowledge/scan/trigger')
      .set('x-rescan-token', TOKEN)
      .send({ tenantId: 'tenant-1', url: 'https://store.test' }).expect(202);
    expect(res.body.scan.id).toBe('scan-1');
    expect(started).toHaveLength(1);
    expect(started[0].opts).toMatchObject({ schedule: 'daily', maxDepth: 2, pageLimit: 50 });
  });
});
