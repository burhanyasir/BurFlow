import Database from 'better-sqlite3';
import { VectorRecord, VectorSearchResult } from '../types';
import { VectorStore } from '../interfaces';
import { createHash } from 'crypto';

interface StoredVector {
  chunk_id: string;
  tenant_id: string;
  document_id: string;
  knowledge_version: number;
  embedding_version: string;
  embedding_model: string;
  chunking_version: string;
  embedding: Buffer;
  content: string;
  metadata: string;
  deleted: number;
}

export class SqliteVectorStore implements VectorStore {
  private db: Database.Database;
  private dimension: number;

  constructor(db: Database.Database, dimension = 1536) {
    this.db = db;
    // Kept for call-site compatibility only. Vectors are stored at
    // their full native length: truncating a real 1536-dim embedding
    // to a configured 512/128 silently degraded cosine search.
    this.dimension = dimension;
    this.ensureTables();
  }

  private ensureTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_vectors (
        chunk_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        knowledge_version INTEGER NOT NULL,
        embedding_version TEXT NOT NULL,
        embedding_model TEXT NOT NULL,
        chunking_version TEXT NOT NULL,
        embedding BLOB NOT NULL,
        content TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_kv_tenant ON knowledge_vectors(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_kv_document ON knowledge_vectors(document_id);
      CREATE INDEX IF NOT EXISTS idx_kv_version ON knowledge_vectors(knowledge_version);
      CREATE INDEX IF NOT EXISTS idx_kv_deleted ON knowledge_vectors(deleted);
      CREATE INDEX IF NOT EXISTS idx_kv_content_fts ON knowledge_vectors(content);
    `);
  }

  async upsert(records: VectorRecord[]): Promise<void> {
    // security119: chunk_id is the sole PK and chunk ids are
    // deterministic hashes without the tenant, so INSERT OR REPLACE
    // let one tenant's record silently replace (steal) another
    // tenant's row on a chunkId collision. Conflict-update only
    // fires for the owning tenant; a foreign collision is a no-op
    // and the owning row is left byte-untouched. Same-tenant
    // rescan/reindex refresh is unchanged.
    const insert = this.db.prepare(`
      INSERT INTO knowledge_vectors
        (chunk_id, tenant_id, document_id, knowledge_version, embedding_version, embedding_model, chunking_version, embedding, content, metadata, deleted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chunk_id) DO UPDATE SET
        document_id = excluded.document_id,
        knowledge_version = excluded.knowledge_version,
        embedding_version = excluded.embedding_version,
        embedding_model = excluded.embedding_model,
        chunking_version = excluded.chunking_version,
        embedding = excluded.embedding,
        content = excluded.content,
        metadata = excluded.metadata,
        deleted = excluded.deleted
      WHERE knowledge_vectors.tenant_id = excluded.tenant_id
    `);

    const tx = this.db.transaction(() => {
      for (const r of records) {
        // Never store empty or mock vectors: they poison cosine search
        // and let a keyword-only deployment pose as hybrid.
        if (!r.embedding || r.embedding.length === 0) continue;
        if (/^mock/i.test((r.embeddingModel || '').trim())) continue;
        const buf = Buffer.alloc(r.embedding.length * 4);
        for (let i = 0; i < r.embedding.length; i++) {
          buf.writeFloatLE(r.embedding[i], i * 4);
        }
        insert.run(
          r.chunkId, r.tenantId, r.documentId, r.knowledgeVersion,
          r.embeddingVersion, r.embeddingModel, r.chunkingVersion,
          buf, r.metadata.content || '', JSON.stringify(r.metadata),
          r.deleted ? 1 : 0,
        );
      }
    });

    tx();
  }

  async search(query: number[], tenantId: string, topK: number, threshold = 0.0, filters?: Record<string, unknown>, queryText?: string): Promise<VectorSearchResult[]> {
    if (!tenantId || typeof tenantId !== 'string') {
      return [];
    }

    let sql = "SELECT chunk_id, document_id, tenant_id, embedding, content, metadata, knowledge_version, embedding_model FROM knowledge_vectors WHERE tenant_id = ? AND deleted = 0 AND embedding_model NOT LIKE 'mock%'";
    const params: any[] = [tenantId];

    if (filters) {
      for (const [key, value] of Object.entries(filters)) {
        const normalizedKey = this.validateMetadataKey(key);
        sql += ` AND json_extract(metadata, '$.${normalizedKey}') = ?`;
        params.push(String(value));
      }
    }

    sql += ' LIMIT 50000';
    const rows = this.db.prepare(sql).all(...params) as StoredVector[];
    const results: VectorSearchResult[] = [];

    // Pre-compute BM25 scores for the whole corpus if queryText provided
    const bm25Scores = queryText ? this.computeBM25(queryText, rows) : null;

    const hasQueryVector = Array.isArray(query) && query.length > 0;
    for (const row of rows) {
      const embedding = this.bufferToEmbedding(row.embedding);
      // Vector component only on an exact dimension match: a legacy
      // truncated/mock-dimension row must not cosine against a real
      // query vector on a shared prefix.
      const vectorScore = hasQueryVector && embedding.length === query.length
        ? this.cosineSimilarity(query, embedding)
        : 0;
      const metadata = JSON.parse(row.metadata || '{}');
      const bm25 = bm25Scores ? (bm25Scores.get(row.chunk_id) || 0) : 0;

      // Fusion: hybrid blend when a real query vector exists;
      // BM25-only (honestly, full keyword score) when it does not.
      let similarity: number;
      if (hasQueryVector && bm25Scores) similarity = Math.max(0, vectorScore) * 0.7 + bm25 * 0.3;
      else if (hasQueryVector) similarity = vectorScore;
      else similarity = bm25;

      if (similarity >= threshold) {
        results.push({
          chunkId: row.chunk_id,
          documentId: row.document_id,
          tenantId: row.tenant_id,
          score: similarity,
          content: row.content,
          metadata,
        });
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, topK);
  }

  // ─── BM25 Keyword Search ────────────────────────────────
  private computeBM25(query: string, rows: StoredVector[]): Map<string, number> {
    const scores = new Map<string, number>();
    const terms = query.toLowerCase().split(/\s+/).filter(t => t.length > 2);
    if (terms.length === 0) return scores;

    const N = rows.length;
    const avgDocLen = rows.reduce((sum, r) => sum + r.content.split(/\s+/).length, 0) / Math.max(N, 1);
    const k1 = 1.5;
    const b = 0.75;

    // Compute IDF for each term
    const idf = new Map<string, number>();
    for (const term of terms) {
      let docsWithTerm = 0;
      for (const row of rows) {
        if (row.content.toLowerCase().includes(term)) docsWithTerm++;
      }
      idf.set(term, Math.log((N - docsWithTerm + 0.5) / (docsWithTerm + 0.5) + 1));
    }

    // Score each document
    for (const row of rows) {
      const docLen = row.content.split(/\s+/).length;
      const contentLower = row.content.toLowerCase();
      let score = 0;
      for (const term of terms) {
        const safeTerm = this.escapeRegExp(term);
        const tf = (contentLower.match(new RegExp(safeTerm, 'g')) || []).length;
        if (tf > 0) {
          score += (idf.get(term) || 0) * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / avgDocLen))));
        }
      }
      if (score > 0) scores.set(row.chunk_id, Math.tanh(score)); // Normalize to [0,1)
    }

    return scores;
  }

  async softDelete(chunkIds: string[], tenantId?: string): Promise<void> {
    // security119: optional tenant fence (same pattern as
    // deleteByDocument) — a tenant-known caller must not soft-delete
    // another tenant's chunk by id. Unscoped legacy unchanged.
    const stmt = tenantId
      ? this.db.prepare('UPDATE knowledge_vectors SET deleted = 1 WHERE chunk_id = ? AND tenant_id = ?')
      : this.db.prepare('UPDATE knowledge_vectors SET deleted = 1 WHERE chunk_id = ?');
    this.db.transaction(() => {
      for (const id of chunkIds) {
        if (tenantId) stmt.run(id, tenantId);
        else stmt.run(id);
      }
    })();
  }

  async hardDelete(chunkIds: string[], tenantId?: string): Promise<void> {
    const stmt = tenantId
      ? this.db.prepare('DELETE FROM knowledge_vectors WHERE chunk_id = ? AND tenant_id = ?')
      : this.db.prepare('DELETE FROM knowledge_vectors WHERE chunk_id = ?');
    this.db.transaction(() => {
      for (const id of chunkIds) {
        if (tenantId) stmt.run(id, tenantId);
        else stmt.run(id);
      }
    })();
  }

  async deleteByDocument(documentId: string, tenantId?: string): Promise<void> {
    if (tenantId) {
      this.db.prepare('DELETE FROM knowledge_vectors WHERE document_id = ? AND tenant_id = ?').run(documentId, tenantId);
      return;
    }
    this.db.prepare('DELETE FROM knowledge_vectors WHERE document_id = ?').run(documentId);
  }

  async deleteBySourceUrl(tenantId: string, sourceUrl: string): Promise<void> {
    if (!tenantId || !sourceUrl) return;
    this.db.prepare(
      "DELETE FROM knowledge_vectors WHERE tenant_id = ? AND json_extract(metadata, '$.sourceUrl') = ?",
    ).run(tenantId, sourceUrl);
  }

  async deleteByTenant(tenantId: string): Promise<void> {
    this.db.prepare('DELETE FROM knowledge_vectors WHERE tenant_id = ?').run(tenantId);
  }

  async getStats(tenantId: string): Promise<{ totalChunks: number; deletedChunks: number; activeChunks: number }> {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM knowledge_vectors WHERE tenant_id = ?').get(tenantId) as any).c;
    const deleted = (this.db.prepare('SELECT COUNT(*) as c FROM knowledge_vectors WHERE tenant_id = ? AND deleted = 1').get(tenantId) as any).c;
    return { totalChunks: total, deletedChunks: deleted, activeChunks: total - deleted };
  }

  async reindex(records: VectorRecord[]): Promise<void> {
    // security119: delete each chunk only under its own record's
    // tenant — an unscoped delete let a reindex destroy another
    // tenant's chunk before the (now fenced) upsert.
    const stmt = this.db.prepare(
      'DELETE FROM knowledge_vectors WHERE chunk_id = ? AND tenant_id = ?',
    );
    this.db.transaction(() => {
      for (const r of records) stmt.run(r.chunkId, r.tenantId);
    })();
    await this.upsert(records);
  }

  private validateMetadataKey(key: string): string {
    const normalized = key.trim();
    if (!normalized || normalized.includes('..') || !/^[A-Za-z0-9_.-]+$/.test(normalized)) {
      throw new Error(`Invalid metadata filter key: ${key}`);
    }
    return normalized;
  }

  private escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    let dot = 0, magA = 0, magB = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      dot += a[i] * b[i];
      magA += a[i] * a[i];
      magB += b[i] * b[i];
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    return denom === 0 ? 0 : dot / denom;
  }

  private bufferToEmbedding(buf: Buffer): number[] {
    const embedding: number[] = [];
    for (let i = 0; i < buf.length; i += 4) {
      embedding.push(buf.readFloatLE(i));
    }
    return embedding;
  }
}
