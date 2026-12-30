import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';
import {
  ParsedDocument, NormalizedDocument, Chunk, EmbeddingChunk, VectorRecord,
  ChunkingConfig, EmbeddingConfig, QueueItem, DocumentStatus,
} from './types';
import { DocumentParser, Normalizer, Chunker, EmbeddingProvider, VectorStore, KnowledgePublisher } from './interfaces';

export interface PipelineConfig {
  maxDocumentSizeBytes?: number;
}

const DEFAULT_PIPELINE_CONFIG: PipelineConfig = {
  maxDocumentSizeBytes: 50 * 1024 * 1024,
};

export class KnowledgePipeline {
  private parsers: Map<string, DocumentParser> = new Map();
  private normalizer: Normalizer;
  private chunker: Chunker;
  private embedder: EmbeddingProvider;
  private vectorStore: VectorStore;
  private publisher: KnowledgePublisher;
  private db: Database.Database;
  private config: PipelineConfig;

  constructor(
    normalizer: Normalizer,
    chunker: Chunker,
    embedder: EmbeddingProvider,
    vectorStore: VectorStore,
    publisher: KnowledgePublisher,
    db: Database.Database,
    config?: PipelineConfig,
  ) {
    this.normalizer = normalizer;
    this.chunker = chunker;
    this.embedder = embedder;
    this.vectorStore = vectorStore;
    this.publisher = publisher;
    this.db = db;
    this.config = { ...DEFAULT_PIPELINE_CONFIG, ...config };
    this.ensureQueueTable();
  }

  private ensureQueueTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_queue (
        document_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        original_name TEXT NOT NULL,
        content_hash TEXT,
        status TEXT NOT NULL DEFAULT 'queued',
        error TEXT,
        queued_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_kq_tenant ON knowledge_queue(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_kq_status ON knowledge_queue(status);
      CREATE INDEX IF NOT EXISTS idx_kq_hash ON knowledge_queue(tenant_id, content_hash);
    `);
  }

  registerParser(parser: DocumentParser): void {
    const types = ['pdf', 'docx', 'text', 'markdown', 'html', 'faq', 'url'];
    for (const t of types) {
      if (parser.supports(t)) this.parsers.set(t, parser);
    }
  }

  async enqueue(tenantId: string, sourceType: string, originalName: string, content: Buffer | string, metadata?: Record<string, unknown>): Promise<string> {
    const contentSize = typeof content === 'string' ? Buffer.byteLength(content, 'utf-8') : content.length;
    if (this.config.maxDocumentSizeBytes && contentSize > this.config.maxDocumentSizeBytes) {
      throw new Error(`Document size ${contentSize} bytes exceeds maximum ${this.config.maxDocumentSizeBytes} bytes`);
    }

    const contentHash = createHash('sha256').update(typeof content === 'string' ? content : content).digest('hex');

    const existing = this.db.prepare(
      "SELECT document_id FROM knowledge_queue WHERE tenant_id = ? AND content_hash = ? AND status != 'failed'"
    ).get(tenantId, contentHash) as any;
    if (existing) {
      return existing.document_id;
    }

    const docId = `${tenantId}_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO knowledge_queue (document_id, tenant_id, source_type, original_name, content_hash, status, queued_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)
    `).run(docId, tenantId, sourceType, originalName, contentHash, now, now);

    return docId;
  }


  /**
   * Atomic claim of a queue row. Default: queued/failed -> processing
   * (direct callers). With `claimed: true` the caller (knowledge
   * worker) already performed the queued -> processing claim before
   * doing pre-work (URL crawl), so we only fence on the row still
   * being 'processing' and refresh its lease timestamp. Returns the
   * already-published knowledge version when there is nothing to do,
   * or null when the claim was acquired.
   */
  private acquireDocument(documentId: string, claimed?: boolean, tenantId?: string): number | null {
    // security120: when the caller knows its tenant, fence the claim
    // (and the status read below) so a foreign document id is
    // indistinguishable from missing — never acquired, never
    // published under the owning tenant with caller content.
    const fence = tenantId ? ' AND tenant_id = ?' : '';
    const fenceParams = tenantId ? [tenantId] : [];
    const acquired = claimed
      ? this.db.prepare(
          `UPDATE knowledge_queue SET updated_at = ? WHERE document_id = ? AND status = 'processing'${fence}`
        ).run(new Date().toISOString(), documentId, ...fenceParams)
      : this.db.prepare(
          `UPDATE knowledge_queue SET status = 'processing', updated_at = ? WHERE document_id = ? AND status IN ('queued', 'failed')${fence}`
        ).run(new Date().toISOString(), documentId, ...fenceParams);
    if (acquired.changes > 0) return null;
    const row = this.db.prepare(`SELECT status FROM knowledge_queue WHERE document_id = ?${fence}`).get(documentId, ...fenceParams) as any;
    if (!row) throw new Error(`Document ${documentId} not found in queue`);
    if (row.status === 'published') {
      const published = this.db.prepare('SELECT knowledge_version FROM knowledge_snapshots WHERE tenant_id = (SELECT tenant_id FROM knowledge_queue WHERE document_id = ?) ORDER BY knowledge_version DESC LIMIT 1').get(documentId) as any;
      return published?.knowledge_version || 0;
    }
    throw new Error(`Document ${documentId} is already being processed (status: ${row.status})`);
  }

  async processDocument(documentId: string, content: Buffer | string, chunkingConfig?: Partial<ChunkingConfig>, embeddingConfig?: Partial<EmbeddingConfig>, opts?: { claimed?: boolean; tenantId?: string }): Promise<{ chunks: Chunk[]; knowledgeVersion: number }> {
    const alreadyPublished = this.acquireDocument(documentId, opts?.claimed, opts?.tenantId);
    if (alreadyPublished !== null) return { chunks: [], knowledgeVersion: alreadyPublished };

    try {
      const row = this.db.prepare('SELECT * FROM knowledge_queue WHERE document_id = ?').get(documentId) as any;
      if (!row) throw new Error(`Document ${documentId} not found in queue`);
      const queueItem = this.mapQueueItem(row);

      this.updateStatus(documentId, 'parsing');

      const parser = this.parsers.get(queueItem.sourceType);
      if (!parser) throw new Error(`No parser registered for type: ${queueItem.sourceType}`);

      const parsed = await parser.parse(content, queueItem.originalName, queueItem.tenantId);
      // Parsers mint their own random documentId; chunks/vectors
      // carried that id while deleteByDocument used the queue id, so
      // reprocessing never replaced the old vectors. The queue row
      // is the identity.
      parsed.documentId = documentId;
      parsed.tenantId = queueItem.tenantId;
      this.updateStatus(documentId, 'normalizing');

      const normalized = await this.normalizer.normalize(parsed);
      this.updateStatus(documentId, 'chunking');

      const chunks = await this.chunker.chunk(normalized, chunkingConfig);
      this.assertHasReadableChunks(chunks);
      this.updateStatus(documentId, 'embedding');

      const embedded = await this.embedder.embed(chunks, embeddingConfig);
      this.updateStatus(documentId, 'indexed');

      await this.vectorStore.deleteByDocument(documentId, queueItem.tenantId);
      // A rescan is a NEW queue document for the same page: replace
      // the page's old vectors by source, or old+new prices both
      // answer from vector search.
      const sourceUrl = (parsed.metadata?.sourceUrl as string) || '';
      if (sourceUrl && this.vectorStore.deleteBySourceUrl) {
        await this.vectorStore.deleteBySourceUrl(queueItem.tenantId, sourceUrl);
      }

      const records: VectorRecord[] = embedded.map(e => ({
        chunkId: e.chunk.chunkId,
        tenantId: e.chunk.tenantId,
        documentId: e.chunk.documentId,
        knowledgeVersion: 0,
        embeddingVersion: this.embedder.embeddingVersion,
        embeddingModel: this.embedder.model,
        chunkingVersion: chunkingConfig?.chunkingVersion || '1.0.0',
        embedding: e.embedding,
        metadata: { ...e.chunk.metadata, content: e.chunk.content, sectionPath: e.chunk.sectionPath, position: e.chunk.position },
        deleted: false,
      }));

      // Keyword-only mode (no embedding provider) and mock providers
      // produce no storable vectors: publish the snapshot for BM25
      // retrieval, store nothing in the vector index.
      const storable = /^mock/i.test(this.embedder.model.trim())
        ? []
        : records.filter((r) => r.embedding && r.embedding.length > 0);
      if (storable.length > 0) await this.vectorStore.upsert(storable);

      const snapshot = await this.publisher.publish(
        queueItem.tenantId,
        chunks,
        this.embedder.embeddingVersion,
        this.embedder.model,
        chunkingConfig?.chunkingVersion || '1.0.0',
      );

      this.updateStatus(documentId, 'published');

      return { chunks, knowledgeVersion: snapshot.knowledgeVersion };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.updateStatus(documentId, 'failed', message);
      throw err;
    }
  }

  async processParsedDocument(documentId: string, parsed: ParsedDocument, chunkingConfig?: Partial<ChunkingConfig>, embeddingConfig?: Partial<EmbeddingConfig>, opts?: { claimed?: boolean; tenantId?: string }): Promise<{ chunks: Chunk[]; knowledgeVersion: number }> {
    const alreadyPublished = this.acquireDocument(documentId, opts?.claimed, opts?.tenantId);
    if (alreadyPublished !== null) return { chunks: [], knowledgeVersion: alreadyPublished };

    try {
      // Identity comes from the queue row, never the caller's parsed
      // document: a mismatched tenantId/documentId published chunks
      // into another tenant and made deleteByDocument miss.
      const row = this.db.prepare('SELECT tenant_id FROM knowledge_queue WHERE document_id = ?').get(documentId) as any;
      if (!row) throw new Error(`Document ${documentId} not found in queue`);
      parsed.documentId = documentId;
      parsed.tenantId = row.tenant_id;
      this.updateStatus(documentId, 'normalizing');
      const normalized = await this.normalizer.normalize(parsed);
      this.updateStatus(documentId, 'chunking');
      const chunks = await this.chunker.chunk(normalized, chunkingConfig);
      this.assertHasReadableChunks(chunks);
      this.updateStatus(documentId, 'embedding');
      const embedded = await this.embedder.embed(chunks, embeddingConfig);
      this.updateStatus(documentId, 'indexed');

      await this.vectorStore.deleteByDocument(documentId, parsed.tenantId);
      // A rescan is a NEW queue document for the same page: replace
      // the page's old vectors by source, or old+new prices both
      // answer from vector search.
      const sourceUrl = (parsed.metadata?.sourceUrl as string) || '';
      if (sourceUrl && this.vectorStore.deleteBySourceUrl) {
        await this.vectorStore.deleteBySourceUrl(parsed.tenantId, sourceUrl);
      }

      const records: VectorRecord[] = embedded.map(e => ({
        chunkId: e.chunk.chunkId,
        tenantId: e.chunk.tenantId,
        documentId: e.chunk.documentId,
        knowledgeVersion: 0,
        embeddingVersion: this.embedder.embeddingVersion,
        embeddingModel: this.embedder.model,
        chunkingVersion: chunkingConfig?.chunkingVersion || '1.0.0',
        embedding: e.embedding,
        metadata: { ...e.chunk.metadata, content: e.chunk.content, sectionPath: e.chunk.sectionPath, position: e.chunk.position },
        deleted: false,
      }));

      // Keyword-only mode (no embedding provider) and mock providers
      // produce no storable vectors: publish the snapshot for BM25
      // retrieval, store nothing in the vector index.
      const storable = /^mock/i.test(this.embedder.model.trim())
        ? []
        : records.filter((r) => r.embedding && r.embedding.length > 0);
      if (storable.length > 0) await this.vectorStore.upsert(storable);

      const snapshot = await this.publisher.publish(
        parsed.tenantId,
        chunks,
        this.embedder.embeddingVersion,
        this.embedder.model,
        chunkingConfig?.chunkingVersion || '1.0.0',
      );

      this.updateStatus(documentId, 'published');

      return { chunks, knowledgeVersion: snapshot.knowledgeVersion };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.updateStatus(documentId, 'failed', message);
      throw err;
    }
  }

  /**
   * Zero readable chunks is a failure, not a publish: an empty/scanned/
   * corrupted document previously reached 'published' with no knowledge
   * while the UI showed the upload as successful. Throwing here lands
   * the queue row in 'failed' with this message via the callers' catch.
   */
  private assertHasReadableChunks(chunks: Chunk[]): void {
    const hasText = chunks.some((c) => typeof c?.content === 'string' && c.content.trim().length > 0);
    if (!hasText) {
      throw new Error('No readable text could be extracted from this document (0 chunks). It may be empty, scanned/image-only, or a binary file sent without text extraction.');
    }
  }

  /**
   * Mark a published document failed when the durable kb_chunks persist
   * that follows publishing fails in the background. Guarded to
   * 'published' so a concurrent duplicate processing attempt can never
   * clobber a document that is still processing or already failed.
   * Returns true when the row was transitioned.
   */
  failPublishedDocument(documentId: string, error: string, tenantId?: string): boolean {
    const fence = tenantId ? ' AND tenant_id = ?' : '';
    const result = this.db.prepare(
      `UPDATE knowledge_queue SET status = 'failed', error = ?, updated_at = ? WHERE document_id = ? AND status = 'published'${fence}`
    ).run(error, new Date().toISOString(), documentId, ...(tenantId ? [tenantId] : []));
    return result.changes > 0;
  }

  private updateStatus(documentId: string, status: DocumentStatus, error?: string): void {
    this.db.prepare(
      'UPDATE knowledge_queue SET status = ?, error = ?, updated_at = ? WHERE document_id = ?'
    ).run(status, error || null, new Date().toISOString(), documentId);
  }

  getQueueStatus(documentId: string, tenantId?: string): QueueItem | undefined {
    const fence = tenantId ? ' AND tenant_id = ?' : '';
    const row = this.db.prepare(`SELECT * FROM knowledge_queue WHERE document_id = ?${fence}`).get(documentId, ...(tenantId ? [tenantId] : [])) as any;
    return row ? this.mapQueueItem(row) : undefined;
  }

  listByTenant(tenantId: string, status?: DocumentStatus): QueueItem[] {
    let sql = 'SELECT * FROM knowledge_queue WHERE tenant_id = ?';
    const params: any[] = [tenantId];
    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }
    sql += ' ORDER BY queued_at DESC';
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map(r => this.mapQueueItem(r));
  }

  private mapQueueItem(row: any): QueueItem {
    return {
      documentId: row.document_id,
      tenantId: row.tenant_id,
      sourceType: row.source_type,
      originalName: row.original_name,
      status: row.status,
      error: row.error,
      queuedAt: row.queued_at,
      updatedAt: row.updated_at,
    };
  }
}
