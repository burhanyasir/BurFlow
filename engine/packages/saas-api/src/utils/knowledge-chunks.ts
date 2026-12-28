import { isPostgresDatabase } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';

/** Clearers for route-closure knowledge caches (widget chunksCache).
 *  clearTenantKnowledgeCache only knew the provider registry, so a
 *  knowledge deletion never reached the widget derivation cache and
 *  deleted products kept appearing in public starter options. */
const knowledgeCacheClearers = new Set<(tenantId: string) => void>();

export function registerKnowledgeCacheClearer(clear: (tenantId: string) => void): void {
  knowledgeCacheClearers.add(clear);
}

export function clearRegisteredKnowledgeCaches(tenantId: string): void {
  for (const clear of knowledgeCacheClearers) {
    try { clear(tenantId); } catch { /* one cache must not block the rest */ }
  }
}

export interface WidgetKnowledgeChunk {
  content?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Snapshots are per-document versions, newest first. Flattening the
 * last 10 mixed old and new versions of the same page (stale price
 * beside the current one, both answering). Keep only the newest
 * snapshot's chunks per source identity; unkeyed chunks dedupe on
 * exact content.
 */
export function dedupeSnapshotChunks<T extends Record<string, any>>(snapshots: T[][]): T[] {
  const seenSources = new Set<string>();
  const seenContent = new Set<string>();
  const out: T[] = [];
  for (const chunks of snapshots) {
    const freshSources = new Set<string>();
    for (const chunk of chunks) {
      if (!chunk || typeof chunk.content !== 'string' || !chunk.content.trim()) continue;
      const source = String(
        chunk.metadata?.sourceUrl || chunk.sourceUrl
        || chunk.metadata?.originalName || chunk.documentId || '',
      ).trim().toLowerCase();
      if (source) {
        if (seenSources.has(source)) continue;
        freshSources.add(source);
      }
      const contentKey = chunk.content.trim();
      if (seenContent.has(contentKey)) continue;
      seenContent.add(contentKey);
      out.push(chunk);
    }
    for (const source of freshSources) seenSources.add(source);
  }
  return out;
}

/**
 * Knowledge chunk loading for widget starter-option / business-profile
 * derivation.
 *
 * There are two stores, and they live on different databases in production:
 *   - `kb_chunks`            — primary SaaS db (PostgreSQL in production,
 *                              SQLite locally). This is the durable source
 *                              of truth; crawls persist here.
 *   - `knowledge_snapshots`  — knowledge-pipeline SQLite store. When the
 *                              primary db is PostgreSQL this is a dedicated
 *                              SQLite file (`knowledgeDb`); locally it is the
 *                              primary SQLite db itself.
 *
 * The previous widget wiring passed only the primary db and then bailed out
 * whenever that db was PostgreSQL, so derivation silently never ran in
 * production. Loaders here take both handles explicitly and query each
 * store on the database that actually holds it.
 */
/** Shared by the sync loader and its async-pool twin so the two can
 *  never drift (latency 1853). */
const WIDGET_CHUNKS_SQL = `SELECT kb_chunks.content, kb_chunks.metadata FROM kb_chunks
         LEFT JOIN kb_documents ON kb_documents.id = kb_chunks.document_id
           AND kb_documents.tenant_id = kb_chunks.tenant_id
         WHERE kb_chunks.tenant_id = ? AND kb_chunks.content IS NOT NULL AND LENGTH(kb_chunks.content) > 0
           AND (kb_documents.id IS NULL OR kb_documents.status NOT IN
             ('deleted', 'failed', 'error', 'queued', 'pending', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding'))
         ORDER BY kb_chunks.created_at DESC LIMIT 50`;

function mapChunkRows(
  rows: Array<{ content: string; metadata: unknown }>,
): WidgetKnowledgeChunk[] {
  return rows
    .filter((r) => typeof r.content === 'string' && r.content.length > 0)
    .map((r) => {
      let metadata: Record<string, unknown> | undefined;
      if (typeof r.metadata === 'string' && r.metadata) {
        try { metadata = JSON.parse(r.metadata); } catch { metadata = undefined; }
      } else if (r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)) {
        // The async pool returns jsonb already parsed; the sync bridge
        // returned the JSON text. Same value either way.
        metadata = r.metadata as Record<string, unknown>;
      }
      return { content: r.content, metadata };
    });
}

function loadSnapshotChunks(
  knowledgeDb: SqlDatabase | undefined,
  primaryDb: SqlDatabase | undefined,
  tenantId: string,
): WidgetKnowledgeChunk[] {
  // Pipeline snapshots from the SQLite knowledge store. When there is no
  // dedicated knowledge db, snapshots live on the primary SQLite db; a
  // PostgreSQL primary never holds them, so skip it in that case.
  const snapshotDb = knowledgeDb || (primaryDb && !isPostgresDatabase(primaryDb) ? primaryDb : undefined);
  if (snapshotDb && !isPostgresDatabase(snapshotDb)) {
    try {
      const rows = snapshotDb.prepare(
        `SELECT chunk_data FROM knowledge_snapshots WHERE tenant_id = ? ORDER BY published_at DESC LIMIT 10`,
      ).all(tenantId) as Array<{ chunk_data: string }>;
      const snapshots = rows.map((row) => {
        try { const parsed = JSON.parse(row.chunk_data || '[]'); return Array.isArray(parsed) ? parsed : []; }
        catch { return []; }
      });
      return dedupeSnapshotChunks(snapshots);
    } catch {
      return [];
    }
  }
  return [];
}

export function loadWidgetKnowledgeChunks(
  primaryDb: SqlDatabase | undefined,
  knowledgeDb: SqlDatabase | undefined,
  tenantId: string,
): WidgetKnowledgeChunk[] {
  // 1. Durable chunks from the primary db (works on PostgreSQL and SQLite).
  if (primaryDb) {
    try {
      const rows = primaryDb.prepare(WIDGET_CHUNKS_SQL)
        .all(tenantId) as Array<{ content: string; metadata: string | null }>;
      const chunks = mapChunkRows(rows);
      if (chunks.length > 0) return chunks;
    } catch {
      // Table may not exist on a fresh install — fall through to snapshots.
    }
  }
  return loadSnapshotChunks(knowledgeDb, primaryDb, tenantId);
}

/**
 * Async-pool twin of loadWidgetKnowledgeChunks (latency 1853): the
 * kb_chunks read rides the pool instead of blocking the event loop on
 * the sync Atomics.wait bridge during a public widget-config cache
 * miss. Same SQL/params/order, same empty/error fall-through to the
 * local SQLite snapshot store — that store is a different database,
 * not a sync-bridge retry of the pool query, which must never happen
 * during a Neon stall. Callers without a pool keep the sync loader.
 */
export async function loadWidgetKnowledgeChunksAsync(
  asyncDb: AsyncSqlDatabase,
  knowledgeDb: SqlDatabase | undefined,
  tenantId: string,
  primaryDb?: SqlDatabase,
): Promise<WidgetKnowledgeChunk[]> {
  try {
    const rows = await asyncDb.query(WIDGET_CHUNKS_SQL, [tenantId]) as Array<{
      content: string; metadata: unknown;
    }>;
    const chunks = mapChunkRows(rows);
    if (chunks.length > 0) return chunks;
  } catch {
    // Table may not exist on a fresh install — fall through to snapshots,
    // exactly like the sync loader's catch.
  }
  return loadSnapshotChunks(knowledgeDb, primaryDb, tenantId);
}

/**
 * Total knowledge available to a tenant across both stores. Used by the
 * startup no-knowledge health check, which previously counted `kb_chunks`
 * on the SQLite knowledge db (where that table does not exist in
 * production) and therefore warned for every tenant.
 */
export function countTenantKnowledgeChunks(
  primaryDb: SqlDatabase | undefined,
  knowledgeDb: SqlDatabase | undefined,
  tenantId: string,
): number {
  let count = 0;
  if (primaryDb) {
    try {
      const row = primaryDb.prepare(
        'SELECT COUNT(*) as c FROM kb_chunks WHERE tenant_id = ?',
      ).get(tenantId) as any;
      count += Number(row?.c || 0);
    } catch { /* table missing on fresh install */ }
  }
  if (count > 0) return count;
  // No durable chunks — snapshots may still serve the tenant locally.
  return loadWidgetKnowledgeChunks(undefined, knowledgeDb || primaryDb, tenantId).length;
}

/**
 * Boot reindex-if-empty: a tenant with a known website but zero durable
 * kb_chunks (e.g. indexed before chunks were persisted to the primary
 * db, so its knowledge lived only in the ephemeral SQLite snapshot
 * store) gets a fresh crawl enqueued at startup instead of silently
 * answering with no knowledge after a deploy. The queue dedupes
 * pending/running jobs for the same tenant+URL, so repeated boots do
 * not pile up duplicate crawls. Returns the job id, or null when no
 * reindex was needed/possible.
 */
export function enqueueReindexIfKnowledgeEmpty(opts: {
  primaryDb: SqlDatabase;
  tenantId: string;
  websiteUrl?: string | null;
  queue: { enqueueCrawl: (o: { tenantId: string; websiteUrl: string; maxDepth?: number; maxPages?: number; payload?: Record<string, unknown> }) => { id: string } };
}): string | null {
  const raw = typeof opts.websiteUrl === 'string' ? opts.websiteUrl.trim() : '';
  // Onboarding stores bare hosts ("shop.example.com") as often as full
  // URLs; rejecting those silently disabled boot reindex for exactly
  // the tenants whose knowledge was missing.
  const url = /^https?:\/\//i.test(raw) ? raw : raw ? `https://${raw.replace(/^\/+/, '')}` : '';
  if (!url || !/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url)) return null;
  let durable = 0;
  try {
    const row = opts.primaryDb.prepare(
      'SELECT COUNT(*) AS c FROM kb_chunks WHERE tenant_id = ? AND LENGTH(content) > 0',
    ).get(opts.tenantId) as any;
    durable = Number(row?.c || 0);
  } catch {
    return null; // kb_chunks table absent — schema problem, not a reindex case
  }
  if (durable > 0) return null;
  const job = opts.queue.enqueueCrawl({
    tenantId: opts.tenantId,
    websiteUrl: url,
    maxDepth: 2,
    maxPages: 20,
    payload: { bootReindex: true },
  });
  return job.id;
}
