import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createDatabase } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { persistCrawledPages } from '../utils/knowledge-indexing';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';

/**
 * Async-pool knowledge retrieval: with asyncDb present,
 * getRelevantKnowledge must load corpus + relevance prefilter +
 * embeddings through asyncDb.query and never touch the sync bridge,
 * and must warm chunkCache/dumpCache so the sync
 * getBusinessKnowledge/hasOwnKnowledge calls hit cache. The sync dbs
 * handed to the provider are poisoned — any prepare() is recorded
 * and throws — while the fake asyncDb is backed by a real database.
 */

const TENANT = 'tenant-a';
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};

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

async function seedDb(withVectors: boolean): Promise<Database.Database> {
  const db = createDatabase(':memory:');
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('user-1', 'owner@example.com', 'x', 'Owner', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO tenants (id, owner_id, name, slug, created_at, updated_at)
     VALUES (?, 'user-1', 'Store', 'a-store', '2026-01-01', '2026-01-01')`,
  ).run(TENANT);
  await persistCrawledPages({
    db: db as any,
    tenantId: TENANT,
    crawledBy: 'test',
    embedTexts: withVectors
      ? async (texts: string[]) => texts.map((t) => (t.includes('Evaporative') ? [0.95, 0.31, 0] : [0, 1, 0]))
      : null,
    embeddingModel: withVectors ? 'openai/text-embedding-3-small' : undefined,
    pages: [
      {
        content: 'Product: Dog Cooling Vest\nPrice: A$59.95\nEvaporative vest keeps dogs comfortable through summer heat.',
        title: 'Dog Cooling Vest',
        sourceUrl: 'https://shop.example/products/dog-cooling-vest',
      },
      {
        content: 'Grooming brushes and shampoo for weekly baths.',
        title: 'Grooming',
        sourceUrl: 'https://shop.example/grooming',
      },
    ],
  });
  return db;
}

interface QueryLog { sql: string; params: unknown[] }

function asyncOver(db: Database.Database, log: QueryLog[]): AsyncSqlDatabase {
  const self: AsyncSqlDatabase = {
    dialect: 'sqlite',
    query: async (sql: string, params: unknown[] = []) => {
      log.push({ sql, params });
      return db.prepare(sql).all(...(params as any[]));
    },
    get: async (sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as any[])),
    run: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...(params as any[])) as any,
    exec: async (sql: string) => { db.exec(sql); },
    withTransaction: async (fn) => fn(self),
    close: async () => undefined,
  };
  return self;
}

/** Sync db whose prepare() records the call and throws. */
function poisonDb(calls: string[]): any {
  return {
    prepare(sql: string) {
      calls.push(sql);
      throw new Error('sync prepare must not be called on the async path');
    },
  };
}

const repoStub = { findByTenant: () => [] } as any;

describe('DbKnowledgeBaseProvider — async pool retrieval', () => {
  it('loads corpus + prefilter via asyncDb, never sync prepare, warms sync caches', async () => {
    const db = await seedDb(false);
    const log: QueryLog[] = [];
    const syncCalls: string[] = [];
    const provider = new DbKnowledgeBaseProvider(
      repoStub, poisonDb(syncCalls), undefined, poisonDb(syncCalls), asyncOver(db, log),
    );

    const text = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(text).toContain('A$59.95');
    expect(syncCalls).toEqual([]);

    // Corpus query: same SQL/params as the sync path.
    const corpus = log.find((q) => q.sql.includes('ORDER BY kb_chunks.created_at DESC LIMIT ?')
      && !q.sql.includes('term_hits'));
    expect(corpus?.params).toEqual([TENANT, 400]);
    // Whole corpus below cap is already in hand: the LIKE
    // prefilter scan is skipped (KB-load intermittency fix).
    const prefilter = log.find((q) => q.sql.includes('term_hits'));
    expect(prefilter).toBeUndefined();

    // Sync calls after the async load hit warm caches: no sync
    // prepare, and no further async queries either.
    const queriesBefore = log.length;
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    const dump = provider.getBusinessKnowledge(TENANT);
    expect(dump).toContain('A$59.95');
    expect(dump).toContain('Grooming');
    expect(syncCalls).toEqual([]);
    expect(log.length).toBe(queriesBefore);

    // Repeat question is served from the warmed caches.
    const again = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(again).toContain('A$59.95');
    expect(log.length).toBe(queriesBefore);
    expect(syncCalls).toEqual([]);
    db.close();
  });

  it('loads embeddings via asyncDb in hybrid mode, never sync prepare', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: [{ index: 0, embedding: [1, 0, 0] }] }),
    })));
    const db = await seedDb(true);
    const log: QueryLog[] = [];
    const syncCalls: string[] = [];
    const provider = new DbKnowledgeBaseProvider(
      repoStub, poisonDb(syncCalls), undefined, poisonDb(syncCalls), asyncOver(db, log),
    );

    // Semantic-only question: no keyword overlap, vector must carry it.
    const text = await provider.getRelevantKnowledge('canine overheating garment', TENANT);
    expect(text).toContain('Evaporative vest');
    expect(syncCalls).toEqual([]);

    const embeddingQuery = log.find((q) => q.sql.includes('SELECT id, embedding, metadata FROM kb_chunks'));
    expect(embeddingQuery).toBeTruthy();
    expect(embeddingQuery?.params[0]).toBe(TENANT);
    expect(embeddingQuery?.params.length).toBeGreaterThan(1);
    db.close();
  });

  it('empty tenant: snapshot + count diagnostics via asyncDb, empty negative-cached briefly', async () => {
    const db = await seedDb(false);
    const log: QueryLog[] = [];
    const syncCalls: string[] = [];
    const provider = new DbKnowledgeBaseProvider(
      repoStub, poisonDb(syncCalls), undefined, poisonDb(syncCalls), asyncOver(db, log),
    );

    expect(await provider.getRelevantKnowledge('cooling vest price', 'tenant-with-nothing')).toBe('');
    expect(syncCalls).toEqual([]);
    expect(log.some((q) => q.sql.includes('FROM knowledge_snapshots'))).toBe(true);
    expect(log.some((q) => q.sql.includes('COUNT(*) AS c FROM kb_chunks'))).toBe(true);

    // Empty corpus is negative-cached for 10s: one stall must not
    // become a per-turn retry storm (rescan clears via clearTenant).
    const queriesBefore = log.length;
    expect(await provider.getRelevantKnowledge('cooling vest price', 'tenant-with-nothing')).toBe('');
    expect(log.length).toBe(queriesBefore);
    expect(syncCalls).toEqual([]);
    db.close();
  });

  it('async load failure serves the stale warm corpus and dump, never sync prepare', async () => {
    const db = await seedDb(false);
    const log: QueryLog[] = [];
    const syncCalls: string[] = [];
    let failing = false;
    const flaky: AsyncSqlDatabase = {
      ...asyncOver(db, log),
      query: async (sql: string, params: unknown[] = []) => {
        if (failing) throw new Error('pool down');
        log.push({ sql, params });
        return db.prepare(sql).all(...(params as any[]));
      },
    };
    const provider = new DbKnowledgeBaseProvider(
      repoStub, poisonDb(syncCalls), undefined, poisonDb(syncCalls), flaky,
    );

    expect(await provider.getRelevantKnowledge('cooling vest price', TENANT)).toContain('A$59.95');

    // Expire the caches, then break the pool: stale corpus must serve.
    const internals = provider as any;
    for (const entry of internals.chunkCache.values()) entry.ts = 0;
    for (const entry of internals.dumpCache.values()) entry.ts = 0;
    internals.relevantChunkCache.clear();
    failing = true;

    const text = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(text).toContain('A$59.95');
    expect(syncCalls).toEqual([]);
    // Dump was re-warmed from the stale corpus for the sync call.
    expect(provider.getBusinessKnowledge(TENANT)).toContain('A$59.95');
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    expect(syncCalls).toEqual([]);
    db.close();
  });

  it('asyncDb null keeps the sync fallback exactly', async () => {
    const db = await seedDb(false);
    const provider = new DbKnowledgeBaseProvider(
      repoStub, db as any, undefined, db as any, null,
    );
    const text = await provider.getRelevantKnowledge('cooling vest price', TENANT);
    expect(text).toContain('A$59.95');
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    expect(provider.getBusinessKnowledge(TENANT)).toContain('Grooming');
    db.close();
  });
});

describe('DbKnowledgeBaseProvider — KB load intermittency', () => {
  it('sync getters are cache-only before warm-up, ensureWarm is single-flight', async () => {
    const db = await seedDb(false);
    const log: QueryLog[] = [];
    const syncCalls: string[] = [];
    const provider = new DbKnowledgeBaseProvider(
      repoStub, poisonDb(syncCalls), undefined, poisonDb(syncCalls), asyncOver(db, log),
    );
    // Cold cache: no sync bridge, honest empty (brain warms first).
    expect(provider.hasOwnKnowledge(TENANT)).toBe(false);
    expect(provider.getBusinessKnowledge(TENANT)).toBe('');
    expect(syncCalls).toEqual([]);
    // Concurrent warm-ups share one corpus load.
    await Promise.all([provider.ensureWarm(TENANT), provider.ensureWarm(TENANT), provider.ensureWarm(TENANT)]);
    const corpusLoads = log.filter((q) => q.sql.includes('ORDER BY kb_chunks.created_at DESC LIMIT ?') && !q.sql.includes('term_hits'));
    expect(corpusLoads.length).toBe(1);
    expect(provider.hasOwnKnowledge(TENANT)).toBe(true);
    expect(provider.getBusinessKnowledge(TENANT)).toContain('A$59.95');
    expect(syncCalls).toEqual([]);
    db.close();
  });
});
