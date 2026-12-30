// Typed catalogue storage — Phase 1 (2026-12-30).
//
// Scan-time writer + indexed tenant reader for tenant_catalogue
// (migration 027; SQLite schema ensured here, same pattern as
// knowledge-quality-store). Chat time never writes catalogue rows
// and never parses price text: Phase 2 reads rows through
// getCatalogueRows (tenant_id-bound, indexed, outside the ranked
// retrieval budget) and quotes with quoteFromCatalogue.
//
// Tenant isolation: no RLS in this schema (house pattern) — every
// query below binds tenant_id and assertTenantId guards entry.

import type { SqlDatabase } from '../db/types';
import { isPostgresDatabase } from '../db/types';
import { assertTenantId } from '../db/repositories';
import {
  CatalogueConflict,
  CatalogueForm,
  CatalogueQuote,
  CatalogueRow,
  CatalogueStatus,
  ParsedCatalogueRow,
  QuoteOptions,
  formUnits,
  isCatalogueForm,
  markCatalogueConflicts,
  quoteFromCatalogue,
} from './catalogue';

const schemaReady = new WeakSet<object>();

/** Idempotent SQLite schema (PostgreSQL: migration 027). */
export function ensureCatalogueSchema(db: SqlDatabase): void {
  if (schemaReady.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_catalogue (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      title TEXT NOT NULL,
      form TEXT NOT NULL CHECK (
        form IN ('single', 'service', 'menu')
        OR (form LIKE 'pack%' AND CAST(substr(form, 5) AS INTEGER) >= 2)
      ),
      variant TEXT,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      currency TEXT NOT NULL,
      compare_at_cents INTEGER CHECK (compare_at_cents IS NULL OR compare_at_cents >= 0),
      source_url TEXT,
      source_hash TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      valid_until TEXT,
      approved_by_owner INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'conflict', 'stale')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_product_status
      ON tenant_catalogue (tenant_id, product_id, status);
    CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_status
      ON tenant_catalogue (tenant_id, status);
  `);
  schemaReady.add(db);
}

function mapRow(r: any): CatalogueRow {
  const form = (isCatalogueForm(r.form) ? r.form : 'single') as CatalogueForm;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    productId: r.product_id,
    title: r.title,
    form,
    units: formUnits(form),
    variant: r.variant ?? null,
    priceCents: Number(r.price_cents),
    currency: r.currency,
    compareAtCents: r.compare_at_cents === null || r.compare_at_cents === undefined
      ? null : Number(r.compare_at_cents),
    sourceUrl: r.source_url ?? null,
    sourceHash: r.source_hash,
    observedAt: r.observed_at,
    validUntil: r.valid_until ?? null,
    // PG BOOLEAN or SQLite INTEGER.
    approvedByOwner: r.approved_by_owner === true || Number(r.approved_by_owner) === 1,
    status: (['active', 'conflict', 'stale'].includes(r.status)
      ? r.status : 'stale') as CatalogueStatus,
  };
}

export interface CatalogueScanResult {
  written: number;
  staleMarked: number;
  conflicts: CatalogueConflict[];
}

/**
 * Write one scan/rescan batch for a tenant. Semantics:
 * - upsert by deterministic row id; a rescan refreshes
 *   observed_at/hash and NEVER resets owner approval;
 * - rows for scanned products that this scan no longer observes
 *   go stale (owner-approved rows are exempt — approval is
 *   resolved truth until the owner changes it);
 * - conflict status is recomputed over the fresh + approved rows
 *   of every touched product: one form, two prices = conflict,
 *   no canonical guess (markCatalogueConflicts).
 * Products absent from the batch are untouched, so a partial
 * rescan cannot stale the rest of the catalogue.
 */
export function writeCatalogueScan(
  db: SqlDatabase,
  tenantId: string,
  parsed: ParsedCatalogueRow[],
): CatalogueScanResult {
  assertTenantId(tenantId);
  for (const r of parsed) {
    if (r.tenantId !== tenantId) {
      throw new Error('catalogue row tenant mismatch — refusing cross-tenant write');
    }
  }
  ensureCatalogueSchema(db);
  const now = new Date().toISOString();
  const bool = (v: boolean) => (isPostgresDatabase(db) ? v : v ? 1 : 0);
  const productIds = [...new Set(parsed.map((r) => r.productId))];
  let staleMarked = 0;
  let conflicts: CatalogueConflict[] = [];

  const run = db.transaction(() => {
    const upsert = db.prepare(`
      INSERT INTO tenant_catalogue (
        id, tenant_id, product_id, title, form, variant, price_cents,
        currency, compare_at_cents, source_url, source_hash,
        observed_at, valid_until, approved_by_owner, status,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        compare_at_cents = excluded.compare_at_cents,
        source_url = excluded.source_url,
        source_hash = excluded.source_hash,
        observed_at = excluded.observed_at,
        valid_until = excluded.valid_until,
        updated_at = excluded.updated_at
      WHERE tenant_catalogue.tenant_id = excluded.tenant_id`);
    for (const r of parsed) {
      // Tenant predicate on conflict (hunt1953 M1): without it, a
      // write reusing another tenant's row id overwrote that
      // tenant's title/valid_until — isolation rested on id secrecy.
      // With it, a cross-tenant conflict updates zero rows; that is
      // an error (whole batch rolls back), never a silent write.
      const result = upsert.run(
        r.id, r.tenantId, r.productId, r.title, r.form, r.variant,
        r.priceCents, r.currency, r.compareAtCents, r.sourceUrl,
        r.sourceHash, r.observedAt, r.validUntil,
        bool(r.approvedByOwner), now, now);
      if (!result || result.changes === 0) {
        throw new Error('catalogue row id belongs to another tenant — refusing cross-tenant write');
      }
    }

    if (productIds.length) {
      const freshIds = new Set(parsed.map((r) => r.id));
      const placeholders = productIds.map(() => '?').join(', ');
      const existing = (db.prepare(
        `SELECT * FROM tenant_catalogue
          WHERE tenant_id = ? AND product_id IN (${placeholders})
            AND status != 'stale'`).all(tenantId, ...productIds) as any[])
        .map(mapRow);
      const staleStmt = db.prepare(
        `UPDATE tenant_catalogue SET status = 'stale', updated_at = ?
          WHERE tenant_id = ? AND id = ?`);
      const live: CatalogueRow[] = [];
      for (const row of existing) {
        if (!freshIds.has(row.id) && !row.approvedByOwner) {
          staleStmt.run(now, tenantId, row.id);
          staleMarked++;
        } else {
          live.push(row);
        }
      }
      const marked = markCatalogueConflicts(live);
      conflicts = marked.conflicts;
      const statusStmt = db.prepare(
        `UPDATE tenant_catalogue SET status = ?, updated_at = ?
          WHERE tenant_id = ? AND id = ?`);
      for (const row of marked.rows) {
        statusStmt.run(row.status, now, tenantId, row.id);
      }
    }
  });
  run();
  return { written: parsed.length, staleMarked, conflicts };
}

export interface GetCatalogueRowsOptions {
  productId?: string;
  status?: CatalogueStatus;
  limit?: number;
}

/**
 * Indexed tenant catalogue read — the Phase 2 chat path. One
 * tenant_id-bound query on idx_catalogue_tenant_product_status;
 * ranked KB chunks and dump budgets are not involved, so pack
 * forms cannot be evicted by retrieval.
 */
export function getCatalogueRows(
  db: SqlDatabase,
  tenantId: string,
  opts: GetCatalogueRowsOptions = {},
): CatalogueRow[] {
  assertTenantId(tenantId);
  ensureCatalogueSchema(db);
  const limit = Math.min(Math.max(opts.limit ?? 500, 1), 5000);
  const clauses = ['tenant_id = ?'];
  const params: unknown[] = [tenantId];
  if (opts.productId) { clauses.push('product_id = ?'); params.push(opts.productId); }
  if (opts.status) { clauses.push('status = ?'); params.push(opts.status); }
  params.push(limit);
  const rows = db.prepare(
    `SELECT * FROM tenant_catalogue WHERE ${clauses.join(' AND ')}
      ORDER BY product_id, form, price_cents LIMIT ?`).all(...params) as any[];
  return rows.map(mapRow);
}

/** Convenience: tenant + product rows -> quote (Phase 2 entry). */
export function quoteTenantProduct(
  db: SqlDatabase,
  tenantId: string,
  productId: string,
  qty: number,
  opts: QuoteOptions = {},
): CatalogueQuote | null {
  const rows = getCatalogueRows(db, tenantId, { productId });
  return quoteFromCatalogue(rows, qty, { ...opts, productId });
}
