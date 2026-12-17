import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase, TopicResponseTemplateRepository } from '@conversation-engine/saas-core';
import {
  ContentChunker, ContentNormalizer, KnowledgePipeline, KnowledgeRetriever,
  MockEmbeddingProvider, SqliteKnowledgeStore, SqliteVectorStore, TextParser,
  UnavailableEmbeddingProvider, createEmbeddingProviderFromEnv,
} from '@conversation-engine/knowledge-pipeline';
import {
  backfillChunkEmbeddings, persistCrawledPages, rankChunks, retrievalMode,
} from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};

function seedTenants(db: Database.Database): void {
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-1', 'owner@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  for (const [id, slug] of [[TENANT_A, 'a-store'], [TENANT_B, 'b-store']] as const) {
    db.prepare(
      `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
       VALUES (?, 'user-1', 'Store', ?, '2026-01-01', '2026-01-01')`,
    ).run(id, slug);
  }
}

beforeEach(() => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.unstubAllGlobals();
});

describe('rankChunks hybrid fusion (semantic fixture)', () => {
  const chunks = [
    // No keyword overlap with the query; semantically nearest vector.
    { content: 'Evaporative vest keeps dogs comfortable through summer heat.', embedding: [0.95, 0.31, 0] },
    { content: 'Canine grooming brushes and shampoo for weekly baths.', embedding: [0, 1, 0] },
    { content: 'Opening hours and store location details.', embedding: [0, 0, 1] },
  ];

  it('semantic-only chunk wins when a real query vector is supplied', () => {
    const ranked = rankChunks('canine overheating garment', chunks, [1, 0, 0]);
    expect(ranked[0].chunk.content).toContain('Evaporative vest');
    expect(ranked[0].keywordScore).toBe(0);
    expect(ranked[0].vectorScore).toBeGreaterThan(0.9);
  });

  it('without a query vector it is pure BM25 (semantic chunk scores 0)', () => {
    const ranked = rankChunks('canine overheating garment', chunks, null);
    const semantic = ranked.find((r) => r.chunk.content.includes('Evaporative'));
    expect(semantic?.keywordScore).toBe(0);
    expect(semantic?.vectorScore).toBe(0);
    expect(ranked[0].chunk.content).toContain('grooming');
  });

  it('dimension-mismatched (legacy truncated) vectors never fuse', () => {
    const legacy = chunks.map((c) => ({ ...c, embedding: c.embedding.slice(0, 2) }));
    const ranked = rankChunks('canine overheating garment', legacy, [1, 0, 0]);
    expect(ranked.every((r) => r.vectorScore === 0)).toBe(true);
  });
});

describe('provider factory honesty', () => {
  it('no key -> unavailable provider, bm25-only mode, no fabricated vectors', async () => {
    const provider = createEmbeddingProviderFromEnv();
    expect(provider).toBeInstanceOf(UnavailableEmbeddingProvider);
    expect(retrievalMode()).toBe('bm25-only');
    expect(await provider.embedQuery('anything')).toEqual([]);
  });

  it('OPENROUTER_API_KEY -> real provider, hybrid mode', () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    const provider = createEmbeddingProviderFromEnv();
    expect(provider).not.toBeInstanceOf(UnavailableEmbeddingProvider);
    expect(provider.model).toContain('text-embedding');
    expect(retrievalMode()).toBe('hybrid');
  });
});

describe('live chat retrieval (DbKnowledgeBaseProvider)', () => {
  let db: Database.Database;

  beforeEach(async () => {
    db = createDatabase(':memory:');
    seedTenants(db);
    const embedByContent = async (texts: string[]) => texts.map((t) =>
      t.includes('Evaporative') ? [0.95, 0.31, 0] : [0, 1, 0]);
    await persistCrawledPages({
      db: db as any, tenantId: TENANT_A, crawledBy: 'test',
      embedTexts: embedByContent, embeddingModel: 'openai/text-embedding-3-small',
      pages: [
        { content: 'Evaporative vest keeps dogs comfortable through summer heat. Marker A.', title: 'Vest A', sourceUrl: 'https://a.example/vest' },
        { content: 'Grooming brushes and shampoo for weekly baths.', title: 'Grooming', sourceUrl: 'https://a.example/grooming' },
      ],
    });
    await persistCrawledPages({
      db: db as any, tenantId: TENANT_B, crawledBy: 'test',
      embedTexts: embedByContent, embeddingModel: 'openai/text-embedding-3-small',
      pages: [
        { content: 'Evaporative vest keeps dogs comfortable through summer heat. Marker B secret.', title: 'Vest B', sourceUrl: 'https://b.example/vest' },
      ],
    });
  });

  function makeProvider(): DbKnowledgeBaseProvider {
    return new DbKnowledgeBaseProvider(
      new TopicResponseTemplateRepository(db as any), db as any, undefined, db as any,
    );
  }

  it('hybrid: semantic-only question retrieves stored-vector chunk, tenant-isolated', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: [{ index: 0, embedding: [1, 0, 0] }] }),
    })));
    const text = await makeProvider().getRelevantKnowledge('canine overheating garment', TENANT_A);
    expect(text).toContain('Marker A');
    expect(text).not.toContain('Marker B');
  });

  it('no key: BM25-only — keyword question works, semantic-only does not fabricate', async () => {
    const provider = makeProvider();
    const keyword = await provider.getRelevantKnowledge('grooming shampoo', TENANT_A);
    expect(keyword).toContain('Grooming');
    const semantic = await provider.getRelevantKnowledge('canine overheating garment', TENANT_A);
    expect(semantic).not.toContain('Marker A');
  });

  it('provider outage at query time degrades to BM25, never throws', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('provider down'); }));
    const text = await makeProvider().getRelevantKnowledge('grooming shampoo', TENANT_A);
    expect(text).toContain('Grooming');
  });
});

describe('backfillChunkEmbeddings', () => {
  it('embeds only the target tenant; no provider is an honest no-op', async () => {
    const db = createDatabase(':memory:');
    seedTenants(db);
    for (const tenantId of [TENANT_A, TENANT_B]) {
      await persistCrawledPages({
        db: db as any, tenantId, crawledBy: 'test', embedTexts: null,
        pages: [{ content: `Knowledge for ${tenantId} about cooling vests and shipping.`, title: 'Page', sourceUrl: `https://${tenantId}.example/` }],
      });
    }
    const noProvider = await backfillChunkEmbeddings({ db: db as any, tenantId: TENANT_A, embedTexts: null });
    expect(noProvider).toMatchObject({ mode: 'bm25-only', embedded: 0, remaining: 1 });

    const result = await backfillChunkEmbeddings({
      db: db as any, tenantId: TENANT_A,
      embedTexts: async (texts) => texts.map(() => [0.1, 0.2, 0.3]),
      embeddingModel: 'openai/text-embedding-3-small',
    });
    expect(result).toMatchObject({ mode: 'hybrid', embedded: 1, remaining: 0 });
    const a = db.prepare('SELECT embedding, metadata FROM kb_chunks WHERE tenant_id = ?').get(TENANT_A) as any;
    const b = db.prepare('SELECT embedding FROM kb_chunks WHERE tenant_id = ?').get(TENANT_B) as any;
    expect(a.embedding).toBeTruthy();
    expect(JSON.parse(a.metadata).embeddingModel).toBe('openai/text-embedding-3-small');
    expect(b.embedding).toBeNull();
  });
});

describe('vector store mock/dimension guards + retriever honesty', () => {
  function record(chunkId: string, model: string, embedding: number[], content: string) {
    return {
      chunkId, tenantId: TENANT_A, documentId: 'doc-1', knowledgeVersion: 1,
      embeddingVersion: '1', embeddingModel: model, chunkingVersion: '1',
      embedding, metadata: { content }, deleted: false,
    } as any;
  }

  it('mock and empty vectors are never stored; real vectors keep full dimension', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db as any, 128);
    const full = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0));
    await store.upsert([
      record('mock-1', 'mock-embedding-model', [1, 0, 0], 'mock chunk'),
      record('empty-1', 'none (keyword-only)', [], 'empty chunk'),
      record('real-1', 'openai/text-embedding-3-small', full, 'cooling vest chunk'),
    ]);
    const rows = db.prepare('SELECT chunk_id, LENGTH(embedding) AS bytes FROM knowledge_vectors').all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].chunk_id).toBe('real-1');
    expect(rows[0].bytes).toBe(1536 * 4);
  });

  it('legacy mock rows already in the table are never served', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db as any, 128);
    db.prepare(
      `INSERT INTO knowledge_vectors (chunk_id, tenant_id, document_id, knowledge_version, embedding_version, embedding_model, chunking_version, embedding, content, metadata, deleted)
       VALUES ('legacy-mock', ?, 'doc-1', 1, '1', 'mock-embedding-model', '1', ?, 'cooling vest legacy', '{}', 0)`,
    ).run(TENANT_A, Buffer.from(new Float32Array([1, 0, 0]).buffer));
    const results = await store.search([1, 0, 0], TENANT_A, 5, 0, undefined, 'cooling vest');
    expect(results).toHaveLength(0);
  });

  it('retriever: keyword-only and mock embedders report usedHybridSearch=false', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db as any, 1536);
    await store.upsert([record('real-1', 'openai/text-embedding-3-small', [1, 0, 0], 'cooling vest for dogs')]);

    const keywordOnly = await new KnowledgeRetriever(new UnavailableEmbeddingProvider(), store)
      .retrieve({ query: 'cooling vest', tenantId: TENANT_A, topK: 5, useHybridSearch: true } as any);
    expect(keywordOnly.usedHybridSearch).toBe(false);
    expect(keywordOnly.chunks[0]?.content).toContain('cooling vest');

    const mock = await new KnowledgeRetriever(new MockEmbeddingProvider(3), store)
      .retrieve({ query: 'cooling vest', tenantId: TENANT_A, topK: 5, useHybridSearch: true } as any);
    expect(mock.usedHybridSearch).toBe(false);

    const otherTenant = await new KnowledgeRetriever(new UnavailableEmbeddingProvider(), store)
      .retrieve({ query: 'cooling vest', tenantId: TENANT_B, topK: 5 } as any);
    expect(otherTenant.chunks).toHaveLength(0);
  });

  it('pipeline with no provider publishes snapshot, stores zero vectors', async () => {
    const db = new Database(':memory:');
    const store = new SqliteVectorStore(db as any, 1536);
    const pipeline = new KnowledgePipeline(
      new ContentNormalizer(), new ContentChunker(),
      new UnavailableEmbeddingProvider(), store,
      new SqliteKnowledgeStore(db as any), db as any,
    );
    pipeline.registerParser(new TextParser());
    const docId = await pipeline.enqueue(TENANT_A, 'text', 'page.txt', 'Cooling vests keep dogs comfortable in summer heat.');
    const result = await pipeline.processDocument(docId, 'Cooling vests keep dogs comfortable in summer heat.');
    expect(result.chunks.length).toBeGreaterThan(0);
    const vectors = db.prepare('SELECT COUNT(*) AS c FROM knowledge_vectors').get() as any;
    expect(vectors.c).toBe(0);
  });
});
