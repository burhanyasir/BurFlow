import { isPostgresDatabase } from '@conversation-engine/saas-core';
import type { SqlDatabase } from '@conversation-engine/saas-core';

export interface WidgetKnowledgeChunk {
  content?: string;
  metadata?: Record<string, unknown>;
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
export function loadWidgetKnowledgeChunks(
  primaryDb: SqlDatabase | undefined,
  knowledgeDb: SqlDatabase | undefined,
  tenantId: string,
): WidgetKnowledgeChunk[] {
  // 1. Durable chunks from the primary db (works on PostgreSQL and SQLite).
  if (primaryDb) {
    try {
      const rows = primaryDb.prepare(
        `SELECT content, metadata FROM kb_chunks
         WHERE tenant_id = ? AND content IS NOT NULL AND LENGTH(content) > 0
         ORDER BY created_at DESC LIMIT 50`,
      ).all(tenantId) as Array<{ content: string; metadata: string | null }>;
      const chunks = rows
        .filter((r) => typeof r.content === 'string' && r.content.length > 0)
        .map((r) => {
          let metadata: Record<string, unknown> | undefined;
          try { metadata = r.metadata ? JSON.parse(r.metadata) : undefined; } catch { metadata = undefined; }
          return { content: r.content, metadata };
        });
      if (chunks.length > 0) return chunks;
    } catch {
      // Table may not exist on a fresh install — fall through to snapshots.
    }
  }

  // 2. Pipeline snapshots from the SQLite knowledge store. When there is no
  //    dedicated knowledge db, snapshots live on the primary SQLite db; a
  //    PostgreSQL primary never holds them, so skip it in that case.
  const snapshotDb = knowledgeDb || (primaryDb && !isPostgresDatabase(primaryDb) ? primaryDb : undefined);
  if (snapshotDb && !isPostgresDatabase(snapshotDb)) {
    try {
      const rows = snapshotDb.prepare(
        `SELECT chunk_data FROM knowledge_snapshots WHERE tenant_id = ? ORDER BY published_at DESC LIMIT 10`,
      ).all(tenantId) as Array<{ chunk_data: string }>;
      const chunks = rows.flatMap((row) => {
        try { return JSON.parse(row.chunk_data || '[]'); } catch { return []; }
      });
      return chunks.filter((c: any) => c && typeof c.content === 'string');
    } catch {
      return [];
    }
  }

  return [];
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
