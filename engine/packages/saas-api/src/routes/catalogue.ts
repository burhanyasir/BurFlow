// Owner catalogue conflict queue (fasttrack basket/catalogue
// dec30). Typed catalogue rows that disagree on price never
// quote; this is where the owner resolves them — pick the
// true price (approve) or dismiss a wrong duplicate row.
// Tenant comes from the authenticated session only, never the
// body: a foreign row id resolves to 404, not a cross-tenant
// write. Mounted under /api/knowledge behind auth+tenantGuard.

import { Router, Request, Response } from 'express';
import {
  approveCataloguePrice,
  dismissCatalogueRow,
  formatCatalogueCents,
  getCatalogueRows,
  listCatalogueConflicts,
  syncCatalogueFromTexts,
  syncCatalogueFromTextsAsync,
  type AsyncSqlDatabase,
  type CatalogueRow,
} from '@conversation-engine/saas-core';
import { adminOrOwner } from '../middleware/roles';

export interface CatalogueRouteDeps {
  db: any;
  /** Async pool (group D jan2): backfill writes batched/async
   *  when wired instead of freezing chat on the sync bridge. */
  asyncDb?: AsyncSqlDatabase | null;
  /** Stored typed-record chunks for the owner backfill. */
  listProductRecordChunks?: (tenantId: string, limit?: number) => string[];
}

function publicRow(row: CatalogueRow) {
  return {
    id: row.id,
    productId: row.productId,
    title: row.title,
    form: row.form,
    variant: row.variant,
    priceCents: row.priceCents,
    priceText: formatCatalogueCents(row.currency, row.priceCents),
    currency: row.currency,
    compareAtCents: row.compareAtCents,
    sourceUrl: row.sourceUrl,
    observedAt: row.observedAt,
    approvedByOwner: row.approvedByOwner,
    status: row.status,
  };
}

export function createCatalogueRoutes(deps: CatalogueRouteDeps): Router {
  const router = Router();

  // GET /api/knowledge/catalogue/conflicts — owner queue +
  // catalogue coverage so the dashboard can show quote health.
  router.get('/catalogue/conflicts', adminOrOwner(), (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const conflicts = listCatalogueConflicts(deps.db, tenantId).map((g) => ({
        productId: g.productId,
        title: g.title,
        form: g.form,
        currency: g.currency,
        rows: g.rows.map(publicRow),
      }));
      const rows = getCatalogueRows(deps.db, tenantId, { limit: 5000 });
      res.json({
        conflicts,
        coverage: {
          rowsTotal: rows.length,
          rowsActive: rows.filter((r) => r.status === 'active').length,
          rowsConflict: rows.filter((r) => r.status === 'conflict').length,
          rowsStale: rows.filter((r) => r.status === 'stale').length,
          products: new Set(rows.map((r) => r.productId)).size,
        },
      });
    } catch {
      res.status(500).json({ error: 'Failed to load catalogue conflicts' });
    }
  });

  const rowIdFrom = (req: Request): string | null => {
    const rowId = req.body?.rowId;
    return typeof rowId === 'string' && rowId.trim() ? rowId.trim() : null;
  };

  // POST /api/knowledge/catalogue/approve { rowId } — this
  // price is the true one; it becomes quotable immediately.
  router.post('/catalogue/approve', adminOrOwner(), (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const rowId = rowIdFrom(req);
      if (!rowId) return res.status(400).json({ error: 'rowId is required' });
      const row = approveCataloguePrice(deps.db, tenantId, rowId);
      if (!row) return res.status(404).json({ error: 'Catalogue row not found' });
      res.json({ row: publicRow(row) });
    } catch {
      res.status(500).json({ error: 'Failed to approve catalogue price' });
    }
  });

  // POST /api/knowledge/catalogue/dismiss { rowId } — wrong /
  // duplicate row; it goes stale and never quotes.
  router.post('/catalogue/dismiss', adminOrOwner(), (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const rowId = rowIdFrom(req);
      if (!rowId) return res.status(400).json({ error: 'rowId is required' });
      const row = dismissCatalogueRow(deps.db, tenantId, rowId);
      if (!row) return res.status(404).json({ error: 'Catalogue row not found' });
      res.json({ row: publicRow(row) });
    } catch {
      res.status(500).json({ error: 'Failed to dismiss catalogue row' });
    }
  });

  // POST /api/knowledge/catalogue/backfill — build catalogue
  // rows from the tenant's already-scanned typed records, so
  // existing tenants get quotes/conflicts without a rescan.
  // Owner-triggered; a rescan refreshes the same rows.
  router.post('/catalogue/backfill', adminOrOwner(), async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
      if (!deps.listProductRecordChunks) {
        return res.status(503).json({ error: 'Catalogue backfill is not available' });
      }
      const chunks = deps.listProductRecordChunks(tenantId, 1000);
      const sources = chunks.map((text) => ({ text }));
      const result = deps.asyncDb
        ? await syncCatalogueFromTextsAsync(deps.asyncDb, tenantId, sources)
        : syncCatalogueFromTexts(deps.db, tenantId, sources);
      res.json({
        parsed: result.parsed,
        written: result.written,
        skipped: result.skipped,
        conflicts: listCatalogueConflicts(deps.db, tenantId).length,
      });
    } catch {
      res.status(500).json({ error: 'Failed to backfill catalogue' });
    }
  });

  return router;
}
