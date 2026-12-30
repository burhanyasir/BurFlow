// @vitest-environment node
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import {
  TextParser, ContentNormalizer, ContentChunker, MockEmbeddingProvider,
  SqliteVectorStore, SqliteKnowledgeStore, KnowledgePipeline,
} from '../index';

/**
 * security120 (hunt 0153): KnowledgePipeline's public queue surface was
 * keyed by document_id alone with no tenant fence:
 *  - getQueueStatus(id) returned any tenant's row (originalName, error);
 *  - failPublishedDocument(id, err) flipped any tenant's published row
 *    to failed;
 *  - processDocument/processParsedDocument(id, content) acquired and
 *    published caller-supplied content UNDER the queue row's tenant, so
 *    a caller passing a foreign id injected knowledge into that tenant
 *    (and deleted its vectors by document/source first).
 * Routes currently post-check tenantId after getQueueStatus, but the
 * pipeline itself (security115/118/119 class) must fence when the
 * caller knows its tenant. Unscoped legacy behaviour stays exact.
 */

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

describe('security120 — pipeline queue tenant fence', () => {
  it('scoped getQueueStatus: foreign undefined, own exact, legacy unscoped unchanged', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const docId = await pipeline.enqueue('tenant-b', 'text', 'b-secret.txt', 'Tenant B secret policy');
    expect((pipeline as any).getQueueStatus(docId, 'tenant-a')).toBeUndefined();
    expect((pipeline as any).getQueueStatus(docId, 'tenant-b')?.originalName).toBe('b-secret.txt');
    expect(pipeline.getQueueStatus(docId)?.tenantId).toBe('tenant-b');
    db.close();
  });

  it('scoped failPublishedDocument: foreign refused, own works', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const docId = await pipeline.enqueue('tenant-b', 'text', 'b.txt', 'Tenant B cooling vest');
    await pipeline.processDocument(docId, 'Tenant B cooling vest');
    expect(pipeline.getQueueStatus(docId)?.status).toBe('published');
    expect((pipeline as any).failPublishedDocument(docId, 'attacker error', 'tenant-a')).toBe(false);
    expect(pipeline.getQueueStatus(docId)?.status).toBe('published');
    expect((pipeline as any).failPublishedDocument(docId, 'real error', 'tenant-b')).toBe(true);
    expect(pipeline.getQueueStatus(docId)?.status).toBe('failed');
    db.close();
  });

  it('scoped processDocument: foreign id refused before acquire/publish, own works', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const docId = await pipeline.enqueue('tenant-b', 'text', 'b.txt', 'Tenant B real content');
    await expect(
      (pipeline as any).processDocument(docId, 'Attacker injected content', undefined, undefined, { tenantId: 'tenant-a' }),
    ).rejects.toThrow(/not found/);
    // Row untouched: still queued, nothing published for tenant-b.
    expect(pipeline.getQueueStatus(docId)?.status).toBe('queued');
    const snaps = db.prepare('SELECT COUNT(*) AS c FROM knowledge_snapshots WHERE tenant_id = ?').get('tenant-b') as any;
    expect(snaps.c).toBe(0);
    const { chunks } = await (pipeline as any).processDocument(
      docId, 'Tenant B real content', undefined, undefined, { tenantId: 'tenant-b' },
    );
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c: any) => c.tenantId === 'tenant-b')).toBe(true);
    db.close();
  });

  it('scoped processParsedDocument: foreign id refused, row untouched', async () => {
    const db = new Database(':memory:');
    const pipeline = makePipeline(db);
    const parser = new TextParser();
    const doc = await parser.parse('Attacker injected parsed content', 'x.txt', 'tenant-a');
    const docId = await pipeline.enqueue('tenant-b', 'text', 'b.txt', 'Tenant B real content');
    await expect(
      (pipeline as any).processParsedDocument(docId, doc, undefined, undefined, { tenantId: 'tenant-a' }),
    ).rejects.toThrow(/not found/);
    expect(pipeline.getQueueStatus(docId)?.status).toBe('queued');
    db.close();
  });
});
