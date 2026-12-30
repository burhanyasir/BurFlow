import { describe, it, expect, beforeAll, afterAll, vi, afterEach } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  KnowledgeBaseRepository, KbDocumentRepository,
} from '@conversation-engine/saas-core';
import { createKnowledgeRoutes } from '../routes/knowledge';
import { getRankChunksCacheStats, serializeEmbedding } from '../utils/knowledge-indexing';

// lat0553 (2026-12-29): searchDurableChunks (knowledge /search, /context,
// /tester fallback over kb_chunks, up to 1000 rows) JSON.parse'd every
// row's metadata TWICE (title/sourceUrl, then embeddingModel in a second
// try) and built brand-new chunk objects per request, so rankChunks'
// WeakMap token cache missed on every call and the whole corpus was
// re-tokenized (content+title+URL, lowercasing, regexes) per search.
// Fix must keep results bit-identical, including malformed-metadata rows
// and post-update freshness (no stale chunk served from any reuse cache).

const N = 60;
let db: any;
let app: express.Express;
let tenantId: string;
let tenant2Id: string;
let owner: any;

function request(body: any, tenant = tenantId): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const payload = JSON.stringify(body);
      const r = http.request(
        {
          hostname: '127.0.0.1', port, path: '/api/knowledge/search', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            'x-test-tenant': tenant,
          },
        },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      r.write(payload);
      r.end();
    });
  });
}

function insertChunk(id: string, tenant: string, kbId: string, docId: string,
  content: string, metadata: string | null, embedding: Buffer | null = null, createdOffsetSec = 0) {
  db.prepare(
    'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, embedding, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, docId, kbId, tenant, content, metadata, embedding,
    new Date(Date.UTC(2026, 11, 29) + createdOffsetSec * 1000).toISOString());
}

let kbId: string;
let docId: string;

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const kbRepo = new KnowledgeBaseRepository(db);
  const docRepo = new KbDocumentRepository(db);
  owner = userRepo.create({ email: 'lat0553@test.com', password: 'password123', name: 'Lat' });
  tenantId = tenantRepo.create({ name: 'Lat Co', ownerId: owner.id }).id;
  tenant2Id = tenantRepo.create({ name: 'Lat Two', ownerId: owner.id }).id;
  const kb = kbRepo.create(tenantId, 'Website: shop.example');
  kbId = kb.id;
  const doc = docRepo.create({
    knowledgeBaseId: kb.id, tenantId, filename: 'catalog',
    sourceType: 'url' as any, sourceUrl: 'https://shop.example/catalog',
  });
  docId = doc.id;
  docRepo.updateStatus(doc.id, 'published' as any);

  for (let i = 0; i < N; i++) {
    insertChunk(
      `chunk-${i}`, tenantId, kbId, docId,
      `Product: cooling vest for dogs number ${i}. Price: A$59.95. Keeps dogs cool in summer heat.`,
      JSON.stringify({
        title: `Cooling Vest ${i}`,
        sourceUrl: `https://shop.example/products/vest-${i}`,
        embeddingModel: 'mock-model',
        lat0553marker: i,
      }),
      serializeEmbedding([0.1, 0.2, 0.3]), i,
    );
  }
  // Malformed / edge metadata rows: outputs must stay exactly as base.
  insertChunk('chunk-null-meta', tenantId, kbId, docId,
    'Zebra blanket for winter nights, very warm zebra blanket.', 'null');
  insertChunk('chunk-bad-meta', tenantId, kbId, docId,
    'Plain cotton towel for drying paws after walks.', 'not json{');
  insertChunk('chunk-no-meta', tenantId, kbId, docId,
    'Ceramic water fountain with quiet pump for cats.', null);
  // Another tenant's chunk (kb_chunks.id is globally unique): reuse
  // cache is keyed by tenant too, so it can never cross tenants.
  insertChunk('chunk-two-0', tenant2Id, kbId, docId,
    'Tenant two secret cooling vest manual, do not leak.',
    JSON.stringify({ title: 'Tenant Two Vest', sourceUrl: 'https://two.example/vest', lat0553marker: 999 }));

  app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = {
      sub: owner.id, email: owner.email, name: owner.name,
      tenantId: req.headers['x-test-tenant'] || tenantId, role: 'owner',
    };
    req.tenantId = req.user.tenantId;
    next();
  });
  app.use('/api/knowledge', createKnowledgeRoutes({ db, embeddingDimension: 64 }));
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('durable search metadata parse + token cache (lat0553)', () => {
  it('parses each row metadata at most once and reuses token cache on repeat search', async () => {
    const parseSpy = vi.spyOn(JSON, 'parse');
    const markerParses = () =>
      parseSpy.mock.calls.filter((c) => typeof c[0] === 'string' && c[0].includes('lat0553marker')).length;

    const first = await request({ query: 'cooling vest price', topK: 5 });
    expect(first.status).toBe(200);
    expect(first.body.results.length).toBe(5);
    // Base: 2 parses x 60 marked rows = 120. Fix: at most 1 per row.
    expect(markerParses()).toBeLessThanOrEqual(N);

    const before = getRankChunksCacheStats();
    parseSpy.mockClear();
    const second = await request({ query: 'cooling vest price', topK: 5 });
    const after = getRankChunksCacheStats();
    expect(second.status).toBe(200);
    expect(second.body.results).toEqual(first.body.results);
    // Repeat search over an unchanged corpus must not re-tokenize:
    // base built fresh chunk objects, so every row missed the WeakMap.
    expect(after.misses - before.misses).toBe(0);
    expect(after.hits - before.hits).toBeGreaterThanOrEqual(N);
    expect(markerParses()).toBeLessThanOrEqual(N);
  });

  it('results are bit-identical to base golden, incl. malformed metadata', async () => {
    const res = await request({ query: 'cooling vest price', topK: 5 });
    expect(res.status).toBe(200);
    expect(res.body.results.every((r: any) => r.tenantId === tenantId && r.documentId === docId)).toBe(true);
    const normalized = res.body.results.map((r: any) => ({ ...r, tenantId: 'T', documentId: 'D' }));
    expect(normalized).toEqual(GOLDEN_TOP5);

    const zebra = await request({ query: 'zebra blanket', topK: 5 });
    expect(zebra.body.results[0].chunkId).toBe('chunk-null-meta');
    expect(zebra.body.results[0].metadata).toEqual({ title: '', sourceUrl: '', durable: true });

    const towel = await request({ query: 'cotton towel', topK: 5 });
    expect(towel.body.results[0].chunkId).toBe('chunk-bad-meta');
    expect(towel.body.results[0].metadata).toEqual({ title: '', sourceUrl: '', durable: true });

    const fountain = await request({ query: 'ceramic fountain', topK: 5 });
    expect(fountain.body.results[0].chunkId).toBe('chunk-no-meta');
    expect(fountain.body.results[0].metadata).toEqual({ title: '', sourceUrl: '', durable: true });
  });

  it('never serves another tenant chunk, and reflects updates', async () => {
    const two = await request({ query: 'cooling vest', topK: 5 }, tenant2Id);
    expect(two.status).toBe(200);
    expect(two.body.results).toHaveLength(1);
    expect(two.body.results[0].content).toContain('Tenant two secret');
    expect(two.body.results[0].metadata.title).toBe('Tenant Two Vest');

    const one = await request({ query: 'cooling vest price', topK: 5 });
    expect(one.body.results.every((r: any) => !r.content.includes('Tenant two'))).toBe(true);

    // Owner edits a chunk: next search must see new content/title, not a
    // stale reused object.
    db.prepare('UPDATE kb_chunks SET content = ?, metadata = ? WHERE id = ? AND tenant_id = ?')
      .run(
        'Product: cooling vest for dogs number 0. Price: A$44.95. Updated summer edition.',
        JSON.stringify({
          title: 'Cooling Vest Zero Updated',
          sourceUrl: 'https://shop.example/products/vest-0',
          embeddingModel: 'mock-model',
          lat0553marker: 0,
        }),
        'chunk-0', tenantId,
      );
    const updated = await request({ query: 'updated summer edition', topK: 5 });
    expect(updated.body.results[0].chunkId).toBe('chunk-0');
    expect(updated.body.results[0].content).toContain('A$44.95');
    expect(updated.body.results[0].metadata.title).toBe('Cooling Vest Zero Updated');
  });
});

// Golden captured on base 61834cbd before the fix.
const GOLDEN_TOP5: any[] = [9, 8, 7, 6, 5].map((i) => ({
  chunkId: `chunk-${i}`,
  documentId: 'D',
  tenantId: 'T',
  content: `Product: cooling vest for dogs number ${i}. Price: A$59.95. Keeps dogs cool in summer heat.`,
  // Exact score/confidence captured on base 61834cbd before the fix.
  score: 7.266892752207402,
  confidence: 0.6449775383531255,
  metadata: {
    title: `Cooling Vest ${i}`,
    sourceUrl: `https://shop.example/products/vest-${i}`,
    durable: true,
  },
}));
