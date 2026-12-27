import { Router, Request, Response } from 'express';
import type { SqlDatabase } from '@conversation-engine/saas-core';
import type { KbJobQueue } from '../workers/kb-job-queue';

// ─── Response Types ───────────────────────────────────────────────

export type KbReadinessStatus = 'indexing' | 'ready' | 'stuck' | 'failed' | 'unconfigured';

/**
 * A document still in an in-progress status this long after its last
 * update is stuck (e.g. writer crashed between chunk insert and the
 * status flip): retrieval excludes it, so without this surface the
 * owner sees "ready" while that document silently serves nothing.
 */
export const STUCK_INDEXING_THRESHOLD_MS = 30 * 60 * 1000;

/** In-progress document statuses retrieval deliberately excludes. */
const IN_PROGRESS_DOC_STATUSES = [
  'queued', 'pending', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding',
] as const;

/** Document statuses whose chunks retrieval never serves (mirror of
 *  DbKnowledgeBaseProvider's exclusion list). */
const UNSERVABLE_DOC_STATUSES = [
  'deleted', 'failed', 'error', ...IN_PROGRESS_DOC_STATUSES,
] as const;

export interface KbStuckDocument {
  documentId: string;
  filename: string;
  status: string;
  /** Chunks already written for this document (none are served). */
  chunkCount: number;
  updatedAt: string;
}

export interface KbLatestJob {
  jobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  progress: Record<string, unknown> | null;
  updatedAt: string;
  errorMessage: string | null;
}

export interface KbStatusResponse {
  /** Unified readiness status for the dashboard. */
  status: KbReadinessStatus;
  /** `true` when the tenant has indexed content ready for chat retrieval. */
  is_kb_indexed: boolean;
  /** Active chunk count in `kb_chunks` for this tenant. */
  chunk_count: number;
  /** Chunks retrieval can actually serve (document not in an excluded status). */
  servable_chunk_count: number;
  /** Documents stuck in an in-progress status past the threshold. */
  stuck_document_count: number;
  /** Oldest stuck documents first, capped; see stuck_document_count for the total. */
  stuck_documents: KbStuckDocument[];
  /** Details of the most recent crawl/index job, if any. */
  latest_job: KbLatestJob | null;
}

// ─── Route Factory ────────────────────────────────────────────────

export interface KbStatusDeps {
  db: SqlDatabase;
  kbJobQueue: KbJobQueue;
}

export function createKbStatusRoutes(deps: KbStatusDeps): Router {
  const router = Router();

  /**
   * GET /api/tenants/:tenantId/kb-status
   *
   * Returns a unified knowledge-base readiness status for the dashboard.
   * The response aggregates chunk counts from `kb_chunks` and the latest
   * job from `kb_jobs` to derive a single `status` enum the frontend can
   * render directly.
   *
   * Status logic (evaluated in order):
   *   1. "indexing"    – latest active job is pending/running, or a
   *                      document is freshly in-progress
   *   2. "ready"       – servable chunks > 0 AND no active job
   *                      (stuck documents are still listed)
   *   3. "stuck"       – nothing servable and a document has been
   *                      in-progress past the stuck threshold
   *   4. "failed"      – latest job failed AND zero chunks, or chunks
   *                      exist but none are servable
   *   5. "unconfigured" – zero chunks, no jobs at all
   */
  router.get('/:tenantId/kb-status', (req: Request, res: Response) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      const tenantId = req.params.tenantId;
      // enforceTenantAccess is mounted at /api/tenants where req.params is
      // still empty, so it cannot see :tenantId — enforce here. req.tenantId
      // is the JWT claim (or owner-panel selection via header/query).
      if (!req.tenantId || tenantId !== req.tenantId) {
        return res.status(403).json({ error: 'Cross-tenant access denied' });
      }

      // The path tenant must match the authenticated tenant. The mount-level
      // guard cannot see :tenantId (route params are not parsed yet when it
      // runs), so enforce the match here. Owner-panel tokens deliberately
      // carry no tenant claim and may select a tenant explicitly.
      const user: any = req.user;
      const isOwnerPanel = user.role === 'owner' && user.panel === 'owner';
      const claimTenantId = req.tenantId || user.tenantId;
      if (!isOwnerPanel && (!claimTenantId || tenantId !== claimTenantId)) {
        return res.status(403).json({ error: 'Cross-tenant access denied' });
      }

      // ── 1. Chunk counts (indexed SQL lookup) ─────────────────
      const chunkCount = countChunks(deps.db, tenantId);
      const servableChunkCount = countServableChunks(deps.db, tenantId);
      const stuck = listStuckDocuments(deps.db, tenantId);

      // ── 2. Latest job ────────────────────────────────────────
      const jobs = deps.kbJobQueue.listByTenant(tenantId, 1);
      const latestJob = jobs.length > 0 ? jobs[0] : null;

      // ── 3. Derive status ─────────────────────────────────────
      const { status, is_kb_indexed } = deriveStatus(chunkCount, servableChunkCount, stuck, latestJob);

      const latestJobResponse: KbLatestJob | null = latestJob
        ? {
            jobId: latestJob.id,
            status: latestJob.status,
            progress: latestJob.result,
            updatedAt: latestJob.updatedAt,
            errorMessage: latestJob.errorMessage,
          }
        : null;

      res.json({
        status,
        is_kb_indexed,
        chunk_count: chunkCount,
        servable_chunk_count: servableChunkCount,
        stuck_document_count: stuck.total,
        stuck_documents: stuck.documents,
        latest_job: latestJobResponse,
      } satisfies KbStatusResponse);
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to fetch KB status' });
    }
  });

  return router;
}

// ─── Internal Helpers ─────────────────────────────────────────────

/**
 * Optimised single-query chunk count using the existing `idx_kb_chunks_tenant`
 * index. Returns 0 for tenants with no rows (avoids NULL propagation).
 */
function countChunks(db: SqlDatabase, tenantId: string): number {
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM kb_chunks WHERE tenant_id = ?'
  ).get(tenantId) as { c: number } | undefined;
  return row?.c ?? 0;
}

/**
 * Derive the unified `KbReadinessStatus` from chunk count and latest job state.
 *
 * Evaluation order matters — an active job always surfaces as "indexing"
 * regardless of chunk count so the dashboard shows a spinner while
 * re-indexing an existing tenant.
 */
function countServableChunks(db: SqlDatabase, tenantId: string): number {
  const placeholders = UNSERVABLE_DOC_STATUSES.map(() => '?').join(', ');
  const row = db.prepare(
    `SELECT COUNT(*) AS c FROM kb_chunks c
     JOIN kb_documents d ON d.id = c.document_id
     WHERE c.tenant_id = ? AND d.tenant_id = ?
       AND COALESCE(d.status, 'pending') NOT IN (${placeholders})`,
  ).get(tenantId, tenantId, ...UNSERVABLE_DOC_STATUSES) as { c: number } | undefined;
  return row?.c ?? 0;
}

const STUCK_DOCUMENTS_CAP = 20;

function listStuckDocuments(
  db: SqlDatabase,
  tenantId: string,
  now: Date = new Date(),
): { total: number; documents: KbStuckDocument[]; freshInProgress: number } {
  const cutoff = new Date(now.getTime() - STUCK_INDEXING_THRESHOLD_MS).toISOString();
  const placeholders = IN_PROGRESS_DOC_STATUSES.map(() => '?').join(', ');
  const counts = db.prepare(
    `SELECT
       SUM(CASE WHEN updated_at < ? THEN 1 ELSE 0 END) AS stuck,
       SUM(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS fresh
     FROM kb_documents
     WHERE tenant_id = ? AND COALESCE(status, 'pending') IN (${placeholders})`,
  ).get(cutoff, cutoff, tenantId, ...IN_PROGRESS_DOC_STATUSES) as
    { stuck: number | null; fresh: number | null } | undefined;
  const rows = db.prepare(
    `SELECT d.id, d.filename, d.status, d.updated_at,
            (SELECT COUNT(*) FROM kb_chunks c WHERE c.document_id = d.id AND c.tenant_id = d.tenant_id) AS chunk_count
     FROM kb_documents d
     WHERE d.tenant_id = ? AND COALESCE(d.status, 'pending') IN (${placeholders})
       AND d.updated_at < ?
     ORDER BY d.updated_at ASC
     LIMIT ${STUCK_DOCUMENTS_CAP}`,
  ).all(tenantId, ...IN_PROGRESS_DOC_STATUSES, cutoff) as Array<{
    id: string; filename: string; status: string; updated_at: string; chunk_count: number;
  }>;
  return {
    total: counts?.stuck ?? 0,
    freshInProgress: counts?.fresh ?? 0,
    documents: rows.map((r) => ({
      documentId: r.id,
      filename: r.filename,
      status: r.status,
      chunkCount: r.chunk_count,
      updatedAt: r.updated_at,
    })),
  };
}

function deriveStatus(
  chunkCount: number,
  servableChunkCount: number,
  stuck: { total: number; freshInProgress: number },
  latestJob: { status: string; errorMessage: string | null } | null,
): { status: KbReadinessStatus; is_kb_indexed: boolean } {
  // Active crawl in flight → indexing
  if (latestJob && (latestJob.status === 'pending' || latestJob.status === 'running')) {
    return { status: 'indexing', is_kb_indexed: false };
  }

  // Servable content ready for retrieval → ready (stuck docs still listed)
  if (servableChunkCount > 0) {
    return { status: 'ready', is_kb_indexed: true };
  }

  // Nothing servable and a document is stuck in-progress → stuck,
  // never a false "ready" from unservable chunks.
  if (stuck.total > 0) {
    return { status: 'stuck', is_kb_indexed: false };
  }

  // A document is freshly in-progress → indexing
  if (stuck.freshInProgress > 0) {
    return { status: 'indexing', is_kb_indexed: false };
  }

  // Latest job failed and nothing indexed, or chunks exist but none
  // are servable (e.g. every document failed/deleted) → failed
  if ((latestJob?.status === 'failed' && chunkCount === 0) || chunkCount > 0) {
    return { status: 'failed', is_kb_indexed: false };
  }

  // No content, no jobs → unconfigured
  return { status: 'unconfigured', is_kb_indexed: false };
}
