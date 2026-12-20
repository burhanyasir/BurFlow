// @vitest-environment node
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import {
  TextParser, ContentNormalizer, ContentChunker, MockEmbeddingProvider,
  SqliteVectorStore, SqliteKnowledgeStore, KnowledgePipeline,
} from '../index';

/** Deterministic stand-in for a REAL embedding provider in tests.
 * MockEmbeddingProvider vectors are (correctly) never stored/served,
 * so pipeline/retrieval tests simulate a configured provider. */
class TestEmbeddingProvider extends MockEmbeddingProvider {
  override readonly model = 'test-embedding-model';
}

function makePipeline(db: Database.Database) {
  const pipeline = new KnowledgePipeline(
    new ContentNormalizer(), new ContentChunker(),
    new TestEmbeddingProvider(64), new SqliteVectorStore(db, 64),
    new SqliteKnowledgeStore(db), db,
  );
  pipeline.registerParser(new TextParser());
  return pipeline;
}

describe('batch J — pipeline document identity and rescan replacement', () => {
  it('chunks carry the queue document id, not the parser-minted id', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const docId = await pipeline.enqueue('tenant-1', 'text', 'vest.txt', 'Cooling Vest A$59.95');
    const { chunks } = await pipeline.processDocument(docId, 'Cooling Vest A$59.95');
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.documentId === docId)).toBe(true);
    const rows = db.prepare('SELECT document_id FROM knowledge_vectors').all() as any[];
    expect(rows.every((r) => r.document_id === docId)).toBe(true);
    db.close();
  });

  it('a rescan of the same page replaces its old vectors by sourceUrl', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const parser = new TextParser();
    const url = 'https://shop.example/products/vest';

    const oldDoc = await parser.parse('Cooling Vest A$49.95 old price', 'vest', 'tenant-1');
    oldDoc.metadata = { sourceUrl: url };
    const oldId = await pipeline.enqueue('tenant-1', 'url', url, oldDoc.content);
    await pipeline.processParsedDocument(oldId, oldDoc);

    const newDoc = await parser.parse('Cooling Vest A$59.95 new price', 'vest', 'tenant-1');
    newDoc.metadata = { sourceUrl: url };
    const newId = await pipeline.enqueue('tenant-1', 'url', url, newDoc.content);
    expect(newId).not.toBe(oldId);
    const { chunks } = await pipeline.processParsedDocument(newId, newDoc);

    expect(chunks[0].metadata.sourceUrl).toBe(url);
    const rows = db.prepare('SELECT content FROM knowledge_vectors WHERE tenant_id = ?')
      .all('tenant-1') as any[];
    expect(rows.some((r) => r.content.includes('49.95'))).toBe(false);
    expect(rows.some((r) => r.content.includes('59.95'))).toBe(true);
    db.close();
  });

  it('processParsedDocument identity comes from the queue, not the caller', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const parser = new TextParser();
    const doc = await parser.parse('Secret other tenant content', 'x.txt', 'tenant-evil');
    const docId = await pipeline.enqueue('tenant-1', 'text', 'x.txt', doc.content);
    const { chunks } = await pipeline.processParsedDocument(docId, doc);
    expect(chunks.every((c) => c.tenantId === 'tenant-1' && c.documentId === docId)).toBe(true);
    db.close();
  });
});

describe('bg-jobs P1-2 worker-claimed processing', () => {
  it('claimed mode processes a row the worker already claimed; unclaimed duplicate is rejected', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const docId = await pipeline.enqueue('tenant-1', 'text', 'claimed.txt', 'Claimed cooling vest content');
    // Worker claim: queued -> processing before pre-work.
    db.prepare("UPDATE knowledge_queue SET status = 'processing' WHERE document_id = ?").run(docId);
    // A second unclaimed caller cannot steal it.
    await expect(pipeline.processDocument(docId, 'Claimed cooling vest content'))
      .rejects.toThrow(/already being processed/);
    const { chunks } = await pipeline.processDocument(
      docId, 'Claimed cooling vest content', undefined, undefined, { claimed: true });
    expect(chunks.length).toBeGreaterThan(0);
    const row = db.prepare('SELECT status FROM knowledge_queue WHERE document_id = ?').get(docId) as any;
    expect(row.status).toBe('published');
    db.close();
  });
});
