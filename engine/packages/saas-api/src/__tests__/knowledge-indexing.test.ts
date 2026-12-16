import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase, TopicResponseTemplateRepository } from '@conversation-engine/saas-core';
import {
  chunkPageText,
  deserializeEmbedding,
  persistCrawledPages,
  rankChunks,
  sliceChunkToBudget,
  stemToken,
  sweepStaleCrawlPages,
} from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { KbJobQueue } from '../workers/kb-job-queue';

const TENANT = 'tenant-vest';

function seedTenant(db: Database.Database): void {
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-1', 'owner@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-1', 'Pet Store', 'pet-store', '2026-01-01', '2026-01-01')`,
  ).run(TENANT);
}

describe('chunkPageText', () => {
  it('splits long pages into ~1200-char chunks', () => {
    const page = Array.from({ length: 40 }, (_, i) =>
      `Paragraph ${i} about dog cooling vests and summer heat safety for pets in Australia.`,
    ).join('\n\n');
    const chunks = chunkPageText(page);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(1400);
    expect(chunks.join(' ')).toContain('Paragraph 39');
  });

  it('returns [] for empty text and one chunk for short text', () => {
    expect(chunkPageText('   ')).toEqual([]);
    expect(chunkPageText('Short page.')).toEqual(['Short page.']);
  });
});

describe('persistCrawledPages', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createDatabase(':memory:');
    seedTenant(db);
  });

  it('stores chunked pages WITH embeddings from a mock provider, one document per sourceUrl', async () => {
    const longPage = Array.from({ length: 30 }, (_, i) =>
      `Section ${i}: the cooling vest keeps dogs comfortable on hot days with evaporative cooling.`,
    ).join('\n\n');
    const embedTexts = async (texts: string[]) =>
      texts.map((_, i) => [0.1 * (i + 1), 0.2, 0.3, 0.4]);

    const result = await persistCrawledPages({
      db: db as any,
      tenantId: TENANT,
      pages: [
        { content: longPage, title: 'Cooling Vest', sourceUrl: 'https://shop.example/products/cooling-vest' },
        { content: 'About our pet store and our story since 2020.', title: 'About', sourceUrl: 'https://shop.example/pages/about' },
        { content: 'Shipping is free Australia-wide over A$50.', title: 'Shipping', sourceUrl: 'https://shop.example/pages/shipping' },
      ],
      embedTexts,
      crawledBy: 'test',
    });

    expect(result.pagesStored).toBe(3);
    expect(result.chunksStored).toBeGreaterThan(3);
    expect(result.embeddedChunks).toBe(result.chunksStored);

    const rows = db.prepare(
      'SELECT content, embedding, metadata FROM kb_chunks WHERE tenant_id = ?',
    ).all(TENANT) as Array<{ content: string; embedding: Buffer; metadata: string }>;
    expect(rows.length).toBe(result.chunksStored);
    for (const row of rows) {
      expect(row.content.length).toBeLessThanOrEqual(1400);
      expect(row.embedding).toBeTruthy();
      expect(deserializeEmbedding(row.embedding)).toHaveLength(4);
      expect(JSON.parse(row.metadata).sourceUrl).toMatch(/^https:\/\/shop\.example\//);
    }
    const docs = db.prepare(
      'SELECT source_url, chunk_count FROM kb_documents WHERE tenant_id = ?',
    ).all(TENANT) as Array<{ source_url: string; chunk_count: number }>;
    expect(docs).toHaveLength(3);
    expect(docs.reduce((s, d) => s + d.chunk_count, 0)).toBe(result.chunksStored);
  });

  it('replaces chunks by sourceUrl on rescan instead of duplicating', async () => {
    const page = (price: string) => ({
      content: `Product: Cooling Vest\nPrice: A$${price}\nA great vest for hot days.`,
      title: 'Cooling Vest',
      sourceUrl: 'https://shop.example/products/cooling-vest',
    });
    await persistCrawledPages({ db: db as any, tenantId: TENANT, pages: [page('59.95')], crawledBy: 'test' });
    const second = await persistCrawledPages({ db: db as any, tenantId: TENANT, pages: [page('64.95')], crawledBy: 'test' });

    expect(second.chunksStored).toBe(1);
    const rows = db.prepare(
      'SELECT content FROM kb_chunks WHERE tenant_id = ?',
    ).all(TENANT) as Array<{ content: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain('64.95');
    expect(rows[0].content).not.toContain('59.95');
  });

  it('sweeps deleted same-host pages on rescan, keeps uploads/other hosts', async () => {
    await persistCrawledPages({
      db: db as any, tenantId: TENANT, crawledBy: 'test',
      pages: [
        { content: 'Old product page that was removed from the store.', title: 'Old', sourceUrl: 'https://shop.example/products/old' },
        { content: 'Current product page still in the store today.', title: 'New', sourceUrl: 'https://shop.example/products/new' },
      ],
    });
    const swept = sweepStaleCrawlPages(db as any, TENANT, 'https://shop.example/', ['https://shop.example/products/new']);
    expect(swept).toBe(1);
    const rows = db.prepare('SELECT content FROM kb_chunks WHERE tenant_id = ?').all(TENANT) as any[];
    expect(rows.map((r) => r.content).join(' ')).not.toContain('Old product');
    expect(rows.map((r) => r.content).join(' ')).toContain('Current product');
  });

  it('stores chunks without embeddings when no provider is configured', async () => {
    const result = await persistCrawledPages({
      db: db as any,
      tenantId: TENANT,
      pages: [{ content: 'Cooling vest A$59.95', title: 'Vest', sourceUrl: 'https://shop.example/products/vest' }],
      embedTexts: null,
      crawledBy: 'test',
    });
    expect(result.chunksStored).toBe(1);
    expect(result.embeddedChunks).toBe(0);
    const row = db.prepare('SELECT embedding FROM kb_chunks WHERE tenant_id = ?').get(TENANT) as any;
    expect(row.embedding).toBeNull();
  });

  it('reports 0 chunks for empty pages so callers can fail visibly', async () => {
    const result = await persistCrawledPages({
      db: db as any,
      tenantId: TENANT,
      pages: [{ content: '   ', title: 'Empty', sourceUrl: 'https://shop.example/' }],
      crawledBy: 'test',
    });
    expect(result.chunksStored).toBe(0);
  });
});

describe('keyword ranking without embeddings', () => {
  const chunks = [
    {
      content: 'Welcome to our store. We sell quality pet supplies for Australian dogs and cats, shipped fast.',
      title: 'Home',
      sourceUrl: 'https://shop.example/',
    },
    {
      content: 'Our story: founded by dog lovers, we focus on summer comfort, travel gear and everyday essentials for pets.',
      title: 'About us',
      sourceUrl: 'https://shop.example/pages/about',
    },
    {
      content: 'Product: Dog Cooling Vest\nPrice: A$59.95\nVariant: Medium | Price: A$59.95 | Availability: In stock\nEvaporative cooling vest for hot days.',
      title: 'Dog Cooling Vest',
      sourceUrl: 'https://shop.example/products/dog-cooling-vest',
    },
    {
      content: 'Shipping policy: free shipping Australia-wide on orders over A$50. Delivery in 3-7 business days.',
      title: 'Shipping',
      sourceUrl: 'https://shop.example/pages/shipping',
    },
  ];

  it('ranks the product chunk first for a vest-price query', () => {
    const ranked = rankChunks('How much is the dog cooling vest?', chunks);
    expect(ranked[0].chunk.sourceUrl).toContain('dog-cooling-vest');
    expect(ranked[0].keywordScore).toBeGreaterThan(ranked[1].keywordScore);
  });

  it('ranks a bare-price product record above generic mentions for a price query', () => {
    const realistic = [
      { content: 'Summer Cooling collection: cooling vest, cooling mat, bandana and more for hot days. Shop the range and keep your dog cool all summer long with our best sellers.', title: 'Summer Cooling', sourceUrl: 'https://shop.example/collections/summer-cooling' },
      { content: 'Product: Dog Cooling Vest\nURL: https://shop.example/products/dog-cooling-vest\nPrice: 59.95\nVariant: Medium | Price: 59.95 | Availability: In stock', title: 'Dog Cooling Vest', sourceUrl: 'https://shop.example/products/dog-cooling-vest' },
      { content: 'Our story: dog lovers making summer gear.', title: 'About', sourceUrl: 'https://shop.example/pages/about' },
    ];
    const ranked = rankChunks('How much is the dog cooling vest?', realistic);
    expect(ranked[0].chunk.sourceUrl).toContain('dog-cooling-vest');
  });

  it('ranks the shipping chunk first for a shipping query', () => {
    const ranked = rankChunks('Do you offer free shipping?', chunks);
    expect(ranked[0].chunk.sourceUrl).toContain('shipping');
  });
});

describe('batch F — stemmer and named-term binding', () => {
  it('stemmer meets shipping/ship, pricing/price, sizes/size', () => {
    expect(stemToken('shipping')).toBe(stemToken('ship'));
    expect(stemToken('ships')).toBe(stemToken('shipping'));
    expect(stemToken('pricing')).toBe(stemToken('price'));
    expect(stemToken('prices')).toBe(stemToken('pricing'));
    expect(stemToken('sizes')).toBe(stemToken('size'));
    expect(stemToken('sizing')).toBe(stemToken('sizes'));
    expect(stemToken('charges')).toBe(stemToken('charging'));
    expect(stemToken('cooling')).toBe(stemToken('cool'));
  });

  it('shipping/pricing/sizes queries rank ship/price/size chunks first', () => {
    const chunks = [
      { content: 'We ship orders within 1-3 business days with tracking.', title: 'Delivery', sourceUrl: 'https://shop.example/pages/delivery' },
      { content: 'Product: Cooling Vest\nPrice: A$59.95\nSize guide: measure the chest for the right size.', title: 'Cooling Vest', sourceUrl: 'https://shop.example/products/vest' },
      { content: 'Our story and values since 2020, dog lovers making summer gear.', title: 'About', sourceUrl: 'https://shop.example/pages/about' },
    ];
    expect(rankChunks('What is your shipping time?', chunks)[0].chunk.title).toBe('Delivery');
    expect(rankChunks('Pricing for the cooling vest?', chunks)[0].chunk.title).toBe('Cooling Vest');
    expect(rankChunks('What sizes does the vest come in?', chunks)[0].chunk.title).toBe('Cooling Vest');
  });

  it('named-term boost is not substring: vest does not boost investment', () => {
    const chunks = [
      { content: 'Investment planning session is A$199.00 for founders. Material formats explained.', title: 'Invest', sourceUrl: 'https://shop.example/pages/invest' },
      { content: 'Product: Dog Cooling Vest\nPrice: A$59.95', title: 'Dog Cooling Vest', sourceUrl: 'https://shop.example/products/vest' },
    ];
    const ranked = rankChunks('How much is the vest?', chunks);
    expect(ranked[0].chunk.title).toBe('Dog Cooling Vest');
  });
});

describe('sliceChunkToBudget', () => {
  it('keeps the relevant section of an oversized legacy page chunk', () => {
    const filler = Array.from({ length: 20 }, (_, i) =>
      `Generic paragraph ${i} about our company values, team culture and community events.`,
    ).join('\n\n');
    const page = `${filler}\n\nThe dog cooling vest costs A$59.95 and comes in sizes S to XL.\n\n${filler}`;
    const sliced = sliceChunkToBudget(page, 'How much is the cooling vest?', 600);
    expect(sliced.length).toBeLessThanOrEqual(700);
    expect(sliced).toContain('A$59.95');
  });
});

describe('DbKnowledgeBaseProvider retrieval + own-knowledge rules', () => {
  let db: Database.Database;
  let provider: DbKnowledgeBaseProvider;

  beforeEach(async () => {
    db = createDatabase(':memory:');
    seedTenant(db);
    await persistCrawledPages({
      db: db as any,
      tenantId: TENANT,
      pages: [
        {
          content: 'Welcome to our pet store. Quality supplies for Australian dogs and cats.',
          title: 'Home',
          sourceUrl: 'https://shop.example/',
        },
        {
          content: 'Product: Dog Cooling Vest\nPrice: A$59.95\nAvailability: In stock\nEvaporative cooling for hot days.',
          title: 'Dog Cooling Vest',
          sourceUrl: 'https://shop.example/products/dog-cooling-vest',
        },
      ],
      embedTexts: null,
      crawledBy: 'test',
    });
    provider = new DbKnowledgeBaseProvider(
      new TopicResponseTemplateRepository(db as any),
      db as any,
      undefined,
      db as any,
    );
  });

  it('answers a vest-price query with the product chunk first, no embeddings needed', async () => {
    const text = await provider.getRelevantKnowledge('How much is the dog cooling vest?', TENANT);
    expect(text).toContain('A$59.95');
    expect(text.indexOf('Cooling Vest')).toBeLessThan(
      text.indexOf('Welcome') === -1 ? Number.MAX_SAFE_INTEGER : text.indexOf('Welcome'),
    );
  });

  it('hasOwnKnowledge counts tenant chunks only', () => {
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    expect(provider.hasOwnKnowledge('tenant-with-nothing')).toBe(false);
  });

  it('never injects generic templates for a tenant with its own knowledge', () => {
    expect(provider.getTopicResponse('pricing' as any, TENANT, 0)).toBeNull();
    expect(provider.getAvailableTopics(TENANT)).toEqual([]);
  });
});

describe('KbJobQueue failure visibility', () => {
  it('permanent failure marks the job failed immediately; progress is stored', () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    let jobRow: any = {
      id: 'job-1', tenant_id: TENANT, job_type: 'crawl', status: 'running',
      website_url: 'https://shop.example', max_depth: 2, max_pages: 20,
      payload: '{}', result: null, error_message: null,
      retry_count: 0, max_retries: 3, next_retry_at: null,
      started_at: null, completed_at: null,
      created_at: '2026-01-01', updated_at: '2026-01-01',
    };
    const fakeDb = {
      prepare(sql: string) {
        return {
          get: () => jobRow,
          all: () => [jobRow],
          run: (...params: unknown[]) => {
            calls.push({ sql, params });
            if (sql.includes("status = 'failed'")) jobRow = { ...jobRow, status: 'failed' };
            return { changes: 1 };
          },
        };
      },
    };
    const queue = new KbJobQueue(fakeDb as any);
    queue.updateProgress('job-1', { phase: 'crawling', pagesCrawled: 3, chunksStored: 0 });
    expect(calls.some((c) => String(c.params[0]).includes('pagesCrawled'))).toBe(true);

    queue.markFailed('job-1', 'Crawl produced 0 chunks', { permanent: true });
    const failCall = calls.find((c) => c.sql.includes("status = 'failed'"));
    expect(failCall).toBeTruthy();
    expect(calls.some((c) => c.sql.includes("status = 'pending'"))).toBe(false);
  });
});
