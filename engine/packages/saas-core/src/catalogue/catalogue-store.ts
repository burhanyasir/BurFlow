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

import type { AsyncSqlDatabase, SqlDatabase } from '../db/types';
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
  parseCatalogueRecords,
  quoteFromCatalogue,
} from './catalogue';
import {
  LEGACY_CATALOGUE_CONFIDENCE,
  RecordKind,
  SourceKind,
  TypedRecordRow,
  isRecordKind,
  isSourceKind,
} from './typed-records';

const schemaReady = new WeakSet<object>();

// Phase 1 typed records (2027-01-01, spec §2): tenant_catalogue
// gains additive kind/confidence/source_kind/payload columns and
// its form/price constraints relax so plan/policy/booking-option
// option-rows (period forms, unpriced policy/booking rows) share
// the table family. Existing rows read unchanged: kind backfills
// from form (service|menu => 'service', else 'product'),
// confidence/source_kind stay NULL for legacy rows and the typed
// reader assigns the labelled-record defaults. PostgreSQL:
// migration 030 (constraint surgery lives there, not in ensure).
const CATALOGUE_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS tenant_catalogue (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    title TEXT NOT NULL,
    form TEXT NOT NULL CHECK (
      form IN ('single', 'service', 'menu', 'monthly', 'annual',
               'one-time', 'policy', 'booking-option', 'feature')
      OR (form LIKE 'pack%' AND CAST(substr(form, 5) AS INTEGER) >= 2)
    ),
    variant TEXT,
    price_cents INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
    currency TEXT,
    compare_at_cents INTEGER CHECK (compare_at_cents IS NULL OR compare_at_cents >= 0),
    source_url TEXT,
    source_hash TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    valid_until TEXT,
    approved_by_owner INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'conflict', 'stale')),
    kind TEXT NOT NULL DEFAULT 'product'
      CHECK (kind IN ('product', 'service', 'plan', 'policy', 'booking-option', 'feature')),
    confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
    source_kind TEXT CHECK (
      source_kind IS NULL OR source_kind IN (
        'shopify-feed', 'json-ld', 'page-text', 'whop-page',
        'owner-entry', 'import')),
    payload TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;

const CATALOGUE_INDEX_DDL = `
  CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_product_status
    ON tenant_catalogue (tenant_id, product_id, status);
  CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_status
    ON tenant_catalogue (tenant_id, status);
  CREATE INDEX IF NOT EXISTS idx_catalogue_tenant_kind_status
    ON tenant_catalogue (tenant_id, kind, status);
`;

/** Idempotent schema (PostgreSQL: migrations 027 + 030). */
export function ensureCatalogueSchema(db: SqlDatabase): void {
  if (schemaReady.has(db)) return;
  if (isPostgresDatabase(db)) {
    db.exec(`${CATALOGUE_TABLE_DDL};`);
    // Additive columns for a pre-030 table; form/price constraint
    // relaxation is migration 030 (boot-gated by
    // LATEST_REQUIRED_MIGRATION), never improvised here.
    db.exec(`
      ALTER TABLE tenant_catalogue
        ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'product';
      ALTER TABLE tenant_catalogue
        ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION;
      ALTER TABLE tenant_catalogue
        ADD COLUMN IF NOT EXISTS source_kind TEXT;
      ALTER TABLE tenant_catalogue
        ADD COLUMN IF NOT EXISTS payload TEXT;
    `);
    db.exec(CATALOGUE_INDEX_DDL);
    schemaReady.add(db);
    return;
  }
  // SQLite: rebuild only when a legacy table still carries the
  // pre-typed constraints (form CHECK without plan/policy forms,
  // price_cents/currency NOT NULL) or lacks the new columns.
  // Same additive-rebuild pattern as the leads table in
  // db/database.ts; every existing row is copied across.
  const existing = db.prepare(
    `SELECT sql FROM sqlite_master WHERE type='table' AND name='tenant_catalogue'`,
  ).get() as { sql?: string } | undefined;
  const ddl = existing?.sql || '';
  const needsRebuild = !!existing
    && (!ddl.includes("'monthly'") || ddl.includes('price_cents INTEGER NOT NULL')
      || !ddl.includes('source_kind'));
  if (needsRebuild) {
    const columns = (db.prepare(
      `PRAGMA table_info(tenant_catalogue)`,
    ).all() as Array<{ name: string }>).map((c) => c.name);
    const shared = [
      'id', 'tenant_id', 'product_id', 'title', 'form', 'variant',
      'price_cents', 'currency', 'compare_at_cents', 'source_url',
      'source_hash', 'observed_at', 'valid_until', 'approved_by_owner',
      'status', 'created_at', 'updated_at',
    ].filter((c) => columns.includes(c));
    const kindExpr = columns.includes('kind')
      ? 'kind'
      : `CASE WHEN form IN ('service', 'menu') THEN 'service' ELSE 'product' END`;
    const extra = ['confidence', 'source_kind', 'payload']
      .filter((c) => columns.includes(c));
    db.exec(`
      ALTER TABLE tenant_catalogue RENAME TO tenant_catalogue_legacy;
      ${CATALOGUE_TABLE_DDL};
      INSERT INTO tenant_catalogue (${shared.join(', ')}, kind${extra.length ? `, ${extra.join(', ')}` : ''})
        SELECT ${shared.join(', ')}, ${kindExpr}${extra.length ? `, ${extra.join(', ')}` : ''}
        FROM tenant_catalogue_legacy;
      DROP TABLE tenant_catalogue_legacy;
    `);
  } else {
    db.exec(`${CATALOGUE_TABLE_DDL};`);
  }
  db.exec(CATALOGUE_INDEX_DDL);
  schemaReady.add(db);
}

function mapRow(r: any): CatalogueRow {
  const form = (isCatalogueForm(r.form) ? r.form : 'single') as CatalogueForm;
  // GroupC jan2: the scanned photo rides the payload column (the
  // same slot typed-records regroup reads), so one stored shape
  // serves legacy catalogue rows and typed product records.
  let payloadImage: string | null = null;
  try {
    const payload = typeof r.payload === 'string' && r.payload
      ? JSON.parse(r.payload) : r.payload;
    if (payload && typeof payload.imageUrl === 'string' && payload.imageUrl) {
      payloadImage = payload.imageUrl;
    }
  } catch { payloadImage = null; }
  // PG BOOLEAN or SQLite INTEGER.
  const approved = r.approved_by_owner === true || Number(r.approved_by_owner) === 1;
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
    imageUrl: payloadImage,
    sourceHash: r.source_hash,
    observedAt: r.observed_at,
    validUntil: r.valid_until ?? null,
    approvedByOwner: approved,
    // Spec §2.9 alias: logical ownerApproved, storage unchanged.
    ownerApproved: approved,
    kind: form === 'service' || form === 'menu' ? 'service' : 'product',
    confidence: r.confidence === null || r.confidence === undefined
      ? LEGACY_CATALOGUE_CONFIDENCE : Number(r.confidence),
    sourceKind: isSourceKind(r.source_kind) ? r.source_kind : 'page-text',
    status: (['active', 'conflict', 'stale'].includes(r.status)
      ? r.status : 'stale') as CatalogueStatus,
  };
}

/**
 * Typed-records row mapper (all kinds). Legacy rows (kind column
 * defaulted, confidence/source_kind NULL) read as product/service
 * with labelled-record defaults — never invented provenance.
 * product_id column carries the identity for every kind.
 */
export function mapTypedCatalogueRow(r: any): TypedRecordRow {
  const form = String(r.form || 'single');
  let kind: RecordKind = isRecordKind(r.kind) ? r.kind : 'product';
  if (kind === 'product' && (form === 'service' || form === 'menu')) {
    kind = 'service';
  }
  let payload: Record<string, unknown> | null = null;
  if (typeof r.payload === 'string' && r.payload) {
    try {
      const parsed = JSON.parse(r.payload);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch { payload = null; }
  } else if (r.payload && typeof r.payload === 'object') {
    payload = r.payload as Record<string, unknown>;
  }
  return {
    id: r.id,
    tenantId: r.tenant_id,
    kind,
    identityId: r.product_id,
    title: r.title,
    form,
    variant: r.variant ?? null,
    priceCents: r.price_cents === null || r.price_cents === undefined
      ? null : Number(r.price_cents),
    currency: r.currency ?? null,
    compareAtCents: r.compare_at_cents === null || r.compare_at_cents === undefined
      ? null : Number(r.compare_at_cents),
    sourceUrl: r.source_url ?? null,
    sourceHash: r.source_hash,
    sourceKind: (isSourceKind(r.source_kind)
      ? r.source_kind : 'page-text') as SourceKind,
    observedAt: r.observed_at,
    validUntil: r.valid_until ?? null,
    confidence: r.confidence === null || r.confidence === undefined
      ? LEGACY_CATALOGUE_CONFIDENCE : Number(r.confidence),
    ownerApproved: r.approved_by_owner === true
      || Number(r.approved_by_owner) === 1,
    status: (['active', 'conflict', 'stale'].includes(r.status)
      ? r.status : 'stale') as CatalogueStatus,
    payload,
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
        kind, confidence, source_kind, payload,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        compare_at_cents = excluded.compare_at_cents,
        source_url = excluded.source_url,
        payload = CASE WHEN excluded.payload IS NOT NULL
          THEN excluded.payload ELSE tenant_catalogue.payload END,
        source_hash = excluded.source_hash,
        observed_at = excluded.observed_at,
        valid_until = excluded.valid_until,
        kind = excluded.kind,
        confidence = excluded.confidence,
        source_kind = excluded.source_kind,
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
        bool(r.approvedByOwner),
        r.kind ?? (r.form === 'service' || r.form === 'menu'
          ? 'service' : 'product'),
        r.confidence ?? LEGACY_CATALOGUE_CONFIDENCE,
        r.sourceKind ?? 'page-text',
        r.imageUrl ? JSON.stringify({ imageUrl: r.imageUrl }) : null,
        now, now);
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
            AND kind IN ('product', 'service')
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

/** Chunk size for batched IN (...) / multi-row VALUES writes:
 *  40 rows x 20 params stays under SQLite's 999-variable floor. */
export const CATALOGUE_WRITE_CHUNK = 40;

export function chunked<T>(items: T[], size = CATALOGUE_WRITE_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Batched status write shared by the async writers: one UPDATE
 *  per (status, chunk) instead of one sync-bridge op per row. */
export async function updateCatalogueStatusesAsync(
  tx: AsyncSqlDatabase,
  tenantId: string,
  rows: Array<{ id: string; status: string }>,
  now: string,
): Promise<void> {
  const byStatus = new Map<string, string[]>();
  for (const row of rows) {
    byStatus.set(row.status, [...(byStatus.get(row.status) || []), row.id]);
  }
  for (const [status, ids] of byStatus) {
    for (const part of chunked(ids, 400)) {
      await tx.run(
        `UPDATE tenant_catalogue SET status = ?, updated_at = ?
          WHERE tenant_id = ? AND id IN (${part.map(() => '?').join(', ')})`,
        [status, now, tenantId, ...part]);
    }
  }
}

/**
 * Async-pool twin of writeCatalogueScan (speed/ops group D jan2).
 * The sync writer ran per-row upsert + per-row status UPDATE on
 * the Atomics.wait bridge inside the API process: a rescan during
 * traffic froze every visitor for 100s of bridge ops (lag spike
 * class, recentMax 5.8s live 1 Jan). Same semantics — upsert by
 * id, owner approval never reset, stale/conflict recompute over
 * touched products, cross-tenant id is an error rolling the whole
 * batch back — but multi-row VALUES upserts + batched status
 * UPDATEs on one pinned pool connection, so the event loop never
 * blocks and a scan is a handful of round-trips. No DDL (see
 * getCatalogueRowsAsync): schema is migration/boot-gate owned,
 * callers ensure it once at boot for SQLite.
 */
export async function writeCatalogueScanAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  parsed: ParsedCatalogueRow[],
): Promise<CatalogueScanResult> {
  assertTenantId(tenantId);
  for (const r of parsed) {
    if (r.tenantId !== tenantId) {
      throw new Error('catalogue row tenant mismatch — refusing cross-tenant write');
    }
  }
  // Same fact twice in one batch: last wins (sync per-row order),
  // and multi-row ON CONFLICT cannot touch one id twice.
  const fresh = [...new Map(parsed.map((r) => [r.id, r])).values()];
  const now = new Date().toISOString();
  const bool = (v: boolean) => (asyncDb.dialect === 'postgres' ? v : v ? 1 : 0);
  const productIds = [...new Set(fresh.map((r) => r.productId))];
  let staleMarked = 0;
  let conflicts: CatalogueConflict[] = [];

  await asyncDb.withTransaction(async (tx) => {
    for (const part of chunked(fresh)) {
      const values = part.map(() =>
        `(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`)
        .join(', ');
      const params: unknown[] = [];
      for (const r of part) {
        params.push(
          r.id, r.tenantId, r.productId, r.title, r.form, r.variant,
          r.priceCents, r.currency, r.compareAtCents, r.sourceUrl,
          r.sourceHash, r.observedAt, r.validUntil,
          bool(r.approvedByOwner),
          r.kind ?? (r.form === 'service' || r.form === 'menu'
            ? 'service' : 'product'),
          r.confidence ?? LEGACY_CATALOGUE_CONFIDENCE,
          r.sourceKind ?? 'page-text',
          now, now);
      }
      const result = await tx.run(`
        INSERT INTO tenant_catalogue (
          id, tenant_id, product_id, title, form, variant, price_cents,
          currency, compare_at_cents, source_url, source_hash,
          observed_at, valid_until, approved_by_owner, status,
          kind, confidence, source_kind,
          created_at, updated_at)
        VALUES ${values}
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          compare_at_cents = excluded.compare_at_cents,
          source_url = excluded.source_url,
          source_hash = excluded.source_hash,
          observed_at = excluded.observed_at,
          valid_until = excluded.valid_until,
          kind = excluded.kind,
          confidence = excluded.confidence,
          source_kind = excluded.source_kind,
          updated_at = excluded.updated_at
        WHERE tenant_catalogue.tenant_id = excluded.tenant_id`, params);
      // Tenant predicate on conflict (hunt1953 M1, same as sync):
      // a foreign row id updates zero rows, so changes < batch
      // size means cross-tenant reuse — error, whole batch rolls
      // back, never a silent partial write.
      if (!result || result.changes !== part.length) {
        throw new Error('catalogue row id belongs to another tenant — refusing cross-tenant write');
      }
    }

    if (productIds.length) {
      const freshIds = new Set(fresh.map((r) => r.id));
      const existing: CatalogueRow[] = [];
      for (const part of chunked(productIds, 400)) {
        const rows = await tx.query(
          `SELECT * FROM tenant_catalogue
            WHERE tenant_id = ? AND product_id IN (${part.map(() => '?').join(', ')})
              AND kind IN ('product', 'service')
              AND status != 'stale'`, [tenantId, ...part]);
        existing.push(...rows.map(mapRow));
      }
      const staleIds: string[] = [];
      const live: CatalogueRow[] = [];
      for (const row of existing) {
        if (!freshIds.has(row.id) && !row.approvedByOwner) staleIds.push(row.id);
        else live.push(row);
      }
      staleMarked = staleIds.length;
      await updateCatalogueStatusesAsync(
        tx, tenantId, staleIds.map((id) => ({ id, status: 'stale' })), now);
      const marked = markCatalogueConflicts(live);
      conflicts = marked.conflicts;
      await updateCatalogueStatusesAsync(tx, tenantId, marked.rows, now);
    }
  });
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
function catalogueRowsQuery(
  tenantId: string,
  opts: GetCatalogueRowsOptions,
): { sql: string; params: unknown[] } {
  const limit = Math.min(Math.max(opts.limit ?? 500, 1), 5000);
  // Legacy catalogue surface only: plan/policy/booking-option
  // rows share the table (Phase 1) but must never enter the
  // quote path — typed readers go through typed-store.ts.
  const clauses = ['tenant_id = ?', `kind IN ('product', 'service')`];
  const params: unknown[] = [tenantId];
  if (opts.productId) { clauses.push('product_id = ?'); params.push(opts.productId); }
  if (opts.status) { clauses.push('status = ?'); params.push(opts.status); }
  params.push(limit);
  return {
    sql: `SELECT * FROM tenant_catalogue WHERE ${clauses.join(' AND ')}
      ORDER BY product_id, form, price_cents LIMIT ?`,
    params,
  };
}

export function getCatalogueRows(
  db: SqlDatabase,
  tenantId: string,
  opts: GetCatalogueRowsOptions = {},
): CatalogueRow[] {
  assertTenantId(tenantId);
  ensureCatalogueSchema(db);
  const { sql, params } = catalogueRowsQuery(tenantId, opts);
  const rows = db.prepare(sql).all(...params) as any[];
  return rows.map(mapRow);
}

/**
 * Async-pool twin of getCatalogueRows (lag jan1): the chat
 * catalogue gate runs this on EVERY turn, and the sync reader
 * blocks the event loop on the Atomics.wait bridge for the whole
 * Neon round-trip (up to the 3.5s op watchdog on a cold/stalled
 * connection), freezing every other visitor. Same SQL/params/
 * mapping via catalogueRowsQuery, so results cannot drift.
 * Deliberately no ensureCatalogueSchema: DDL through the sync
 * bridge would defeat the point, and production schema is
 * migration/boot-gate owned (027/030). A missing table throws
 * here and the chat gate's existing fail-open catch keeps the
 * legacy answer.
 */
export async function getCatalogueRowsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  opts: GetCatalogueRowsOptions = {},
): Promise<CatalogueRow[]> {
  assertTenantId(tenantId);
  const { sql, params } = catalogueRowsQuery(tenantId, opts);
  const rows = await asyncDb.query(sql, params);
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

// ─── Live wiring (fasttrack basket/catalogue dec30) ─────────────
// Until now nothing called the writer/reader: catalogue was a
// tested island. These are the entry points the scanner, the
// owner conflict queue and the chat quote path use.


export interface CatalogueTextSource {
  text: string;
  sourceUrl?: string | null;
}

/**
 * Scan/backfill entry: parse typed records out of crawled page
 * texts (or stored KB chunks for a backfill) and write them as
 * one scan batch. An empty parse writes NOTHING — a partial or
 * failed crawl must never stale the existing catalogue.
 */
function parseCatalogueSources(
  tenantId: string,
  sources: CatalogueTextSource[],
  opts: { currencyHint?: string; sourceKind?: string; confidence?: number },
): { rows: ParsedCatalogueRow[]; skipped: number } {
  const byId = new Map<string, ParsedCatalogueRow>();
  let skipped = 0;
  for (const source of sources) {
    if (!source?.text) continue;
    const parsed = parseCatalogueRecords(source.text, {
      tenantId,
      currencyHint: opts.currencyHint,
      sourceUrl: source.sourceUrl || undefined,
      sourceKind: opts.sourceKind,
      confidence: opts.confidence,
    });
    skipped += parsed.skipped;
    for (const row of parsed.rows) {
      // Same record seen from two sources (feed + page): the copy
      // carrying the scanned photo must not lose to a photo-less
      // twin parsed later (groupC jan2 placeholder cards).
      const prev = byId.get(row.id);
      byId.set(row.id, prev && !row.imageUrl && prev.imageUrl
        ? { ...row, imageUrl: prev.imageUrl } : row);
    }
  }
  return { rows: [...byId.values()], skipped };
}

export function syncCatalogueFromTexts(
  db: SqlDatabase,
  tenantId: string,
  sources: CatalogueTextSource[],
  opts: { currencyHint?: string; sourceKind?: string; confidence?: number } = {},
): CatalogueScanResult & { parsed: number; skipped: number } {
  assertTenantId(tenantId);
  const { rows, skipped } = parseCatalogueSources(tenantId, sources, opts);
  if (!rows.length) {
    return { written: 0, staleMarked: 0, conflicts: [], parsed: 0, skipped };
  }
  const result = writeCatalogueScan(db, tenantId, rows);
  return { ...result, parsed: rows.length, skipped };
}

/** Async-pool twin (group D jan2): same parse + empty-writes-
 *  nothing discipline, batched async writer. Preferred wherever
 *  the pool is wired so a scan never freezes chat. */
export async function syncCatalogueFromTextsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  sources: CatalogueTextSource[],
  opts: { currencyHint?: string; sourceKind?: string; confidence?: number } = {},
): Promise<CatalogueScanResult & { parsed: number; skipped: number }> {
  assertTenantId(tenantId);
  const { rows, skipped } = parseCatalogueSources(tenantId, sources, opts);
  if (!rows.length) {
    return { written: 0, staleMarked: 0, conflicts: [], parsed: 0, skipped };
  }
  const result = await writeCatalogueScanAsync(asyncDb, tenantId, rows);
  return { ...result, parsed: rows.length, skipped };
}

export interface CatalogueConflictGroup {
  productId: string;
  title: string;
  form: CatalogueForm;
  currency: string;
  /** Every non-stale row in the group, cheapest first. */
  rows: CatalogueRow[];
}

/**
 * Owner conflict queue: product+form+currency groups that still
 * disagree (a conflict-status row, or two live prices with no
 * owner approval resolving them). Approved groups drop out —
 * the disagreeing row stays conflict-status for audit but the
 * quote path already resolves through the approved price.
 */
export function listCatalogueConflicts(
  db: SqlDatabase,
  tenantId: string,
): CatalogueConflictGroup[] {
  assertTenantId(tenantId);
  const rows = getCatalogueRows(db, tenantId, { limit: 5000 })
    .filter((r) => r.status !== 'stale');
  const groups = new Map<string, CatalogueRow[]>();
  for (const r of rows) {
    const key = `${r.productId}|${r.form}|${r.currency}`;
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  const out: CatalogueConflictGroup[] = [];
  for (const group of groups.values()) {
    const prices = new Set(group.map((r) => r.priceCents));
    if (prices.size < 2) continue;
    const approvedPrices = new Set(
      group.filter((r) => r.approvedByOwner).map((r) => r.priceCents));
    // One approved price resolves the group; two approved
    // prices is an owner data error and stays queued.
    if (approvedPrices.size === 1) continue;
    out.push({
      productId: group[0].productId,
      title: group[0].title,
      form: group[0].form,
      currency: group[0].currency,
      rows: [...group].sort((a, b) => a.priceCents - b.priceCents),
    });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

function recomputeGroupStatuses(
  db: SqlDatabase,
  tenantId: string,
  productId: string,
): void {
  const rows = getCatalogueRows(db, tenantId, { productId, limit: 5000 })
    .filter((r) => r.status !== 'stale');
  const marked = markCatalogueConflicts(rows);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE tenant_catalogue SET status = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ?`);
  for (const row of marked.rows) stmt.run(row.status, now, tenantId, row.id);
}

/**
 * Owner picks the true price: approve one row (tenant-bound —
 * a foreign row id resolves to null, never a cross-tenant
 * write). The approved price becomes quotable immediately;
 * disagreeing rows stay conflict-status until a rescan drops
 * them or the owner dismisses them.
 */
export function approveCataloguePrice(
  db: SqlDatabase,
  tenantId: string,
  rowId: string,
): CatalogueRow | null {
  assertTenantId(tenantId);
  ensureCatalogueSchema(db);
  const bool = isPostgresDatabase(db) ? true : 1;
  const now = new Date().toISOString();
  const result = db.prepare(
    `UPDATE tenant_catalogue
        SET approved_by_owner = ?, status = 'active', updated_at = ?
      WHERE tenant_id = ? AND id = ? AND status != 'stale'`,
  ).run(bool, now, tenantId, rowId);
  if (!result || result.changes === 0) return null;
  const row = getCatalogueRows(db, tenantId, { limit: 5000 })
    .find((r) => r.id === rowId) || null;
  if (row) recomputeGroupStatuses(db, tenantId, row.productId);
  return getCatalogueRows(db, tenantId, { limit: 5000 })
    .find((r) => r.id === rowId) || null;
}

/** Owner dismisses a wrong/duplicate row: stale, never quotes. */
export function dismissCatalogueRow(
  db: SqlDatabase,
  tenantId: string,
  rowId: string,
): CatalogueRow | null {
  assertTenantId(tenantId);
  ensureCatalogueSchema(db);
  const now = new Date().toISOString();
  const existing = getCatalogueRows(db, tenantId, { limit: 5000 })
    .find((r) => r.id === rowId);
  if (!existing) return null;
  db.prepare(
    `UPDATE tenant_catalogue SET status = 'stale', updated_at = ?
      WHERE tenant_id = ? AND id = ?`,
  ).run(now, tenantId, rowId);
  recomputeGroupStatuses(db, tenantId, existing.productId);
  return { ...existing, status: 'stale' };
}
