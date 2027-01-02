// Typed records storage — Phase 1 slice A (2027-01-01).
//
// Writer/reader/owner-queue for all five record kinds on the
// existing tenant_catalogue table family (spec §2: same table
// family, additive fields only — kind/confidence/source_kind/
// payload columns, migration 030). Conflict/approve/dismiss
// reuse the catalogue pattern (listCatalogueConflicts /
// approveCataloguePrice / dismissCatalogueRow) generalised to
// every kind via markTypedConflicts.
//
// Semantics mirror writeCatalogueScan exactly:
// - upsert by deterministic row id; rescan refreshes
//   observed_at/hash/confidence/payload and NEVER resets owner
//   approval;
// - rows of a touched kind+identity that the batch no longer
//   observes go stale (owner-approved rows exempt);
// - conflict status recomputed over fresh + approved rows;
// - an empty batch writes NOTHING (a partial/failed scan must
//   never stale existing records);
// - every query binds tenant_id; a row id belonging to another
//   tenant is an error / null, never a cross-tenant write.
//
// Chat time never writes records. Nothing in the answer path
// reads this yet (BURFLOW_TYPED_PLAN_MODE defaults off).

import type { AsyncSqlDatabase, SqlDatabase } from '../db/types';
import { isPostgresDatabase } from '../db/types';
import { assertTenantId } from '../db/repositories';
import {
  chunked,
  ensureCatalogueSchema,
  mapTypedCatalogueRow,
  updateCatalogueStatusesAsync,
} from './catalogue-store';
import {
  RecordKind,
  RecordStatus,
  TypedConflict,
  TypedRecord,
  TypedRecordInput,
  TypedRecordRow,
  flattenTypedRecord,
  markTypedConflicts,
  recordIdentityId,
  regroupTypedRows,
  typedRowValueSignature,
  validateTypedRecord,
} from './typed-records';

export interface TypedWriteResult {
  /** Option rows written (one record may flatten to several). */
  written: number;
  records: number;
  staleMarked: number;
  conflicts: TypedConflict[];
}

/**
 * Write one scan/owner-entry batch of typed records. Invalid
 * records reject the whole batch before any write (extractors
 * count skips upstream; a half-written batch would stale-mark
 * good rows).
 */
export function writeTypedRecords(
  db: SqlDatabase,
  tenantId: string,
  records: TypedRecordInput[],
): TypedWriteResult {
  assertTenantId(tenantId);
  for (const record of records) {
    if (record.tenantId !== tenantId) {
      throw new Error('typed record tenant mismatch — refusing cross-tenant write');
    }
    const errors = validateTypedRecord(record);
    if (errors.length) {
      throw new Error(
        `invalid typed record (${record.kind} "${record.title}"): ${errors.join('; ')}`);
    }
  }
  if (!records.length) {
    return { written: 0, records: 0, staleMarked: 0, conflicts: [] };
  }
  ensureCatalogueSchema(db);
  const rows = records.flatMap(flattenTypedRecord);
  // Same fact observed twice in one batch: one row.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const fresh = [...byId.values()];
  const touched = new Map<string, { kind: RecordKind; identityId: string }>();
  for (const record of records) {
    const identityId = recordIdentityId(record);
    touched.set(`${record.kind}|${identityId}`,
      { kind: record.kind, identityId });
  }
  const now = new Date().toISOString();
  const bool = (v: boolean) => (isPostgresDatabase(db) ? v : v ? 1 : 0);
  let staleMarked = 0;
  let conflicts: TypedConflict[] = [];

  const run = db.transaction(() => {
    const upsert = db.prepare(`
      INSERT INTO tenant_catalogue (
        id, tenant_id, product_id, title, form, variant, price_cents,
        currency, compare_at_cents, source_url, source_hash,
        observed_at, valid_until, approved_by_owner, status,
        kind, confidence, source_kind, payload,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active',
              ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        compare_at_cents = excluded.compare_at_cents,
        source_url = excluded.source_url,
        source_hash = excluded.source_hash,
        observed_at = excluded.observed_at,
        valid_until = excluded.valid_until,
        confidence = excluded.confidence,
        source_kind = excluded.source_kind,
        payload = excluded.payload,
        updated_at = excluded.updated_at
      WHERE tenant_catalogue.tenant_id = excluded.tenant_id`);
    for (const r of fresh) {
      const result = upsert.run(
        r.id, r.tenantId, r.identityId, r.title, r.form, r.variant,
        r.priceCents, r.currency, r.compareAtCents, r.sourceUrl,
        r.sourceHash, r.observedAt, r.validUntil,
        bool(r.ownerApproved), r.kind, r.confidence, r.sourceKind,
        r.payload ? JSON.stringify(r.payload) : null, now, now);
      if (!result || result.changes === 0) {
        throw new Error('typed record row id belongs to another tenant — refusing cross-tenant write');
      }
    }

    const freshIds = new Set(fresh.map((r) => r.id));
    const staleStmt = db.prepare(
      `UPDATE tenant_catalogue SET status = 'stale', updated_at = ?
        WHERE tenant_id = ? AND id = ?`);
    const statusStmt = db.prepare(
      `UPDATE tenant_catalogue SET status = ?, updated_at = ?
        WHERE tenant_id = ? AND id = ?`);
    for (const { kind, identityId } of touched.values()) {
      const existing = getTypedRows(db, tenantId, {
        kind, identityId, limit: 5000,
      }).filter((r) => r.status !== 'stale');
      const live: TypedRecordRow[] = [];
      for (const row of existing) {
        if (!freshIds.has(row.id) && !row.ownerApproved) {
          staleStmt.run(now, tenantId, row.id);
          staleMarked++;
        } else {
          live.push(row);
        }
      }
      const marked = markTypedConflicts(live);
      conflicts = [...conflicts, ...marked.conflicts];
      for (const row of marked.rows) {
        statusStmt.run(row.status, now, tenantId, row.id);
      }
    }
  });
  run();
  return { written: fresh.length, records: records.length, staleMarked, conflicts };
}

/**
 * Async-pool twin of writeTypedRecords (speed/ops group D jan2):
 * identical validation/stale/conflict semantics, but multi-row
 * VALUES upserts + batched status UPDATEs on one pinned pool
 * connection instead of per-row sync-bridge ops freezing the API
 * process during a scan. No DDL (migration/boot-gate owned).
 */
export async function writeTypedRecordsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  records: TypedRecordInput[],
): Promise<TypedWriteResult> {
  assertTenantId(tenantId);
  for (const record of records) {
    if (record.tenantId !== tenantId) {
      throw new Error('typed record tenant mismatch — refusing cross-tenant write');
    }
    const errors = validateTypedRecord(record);
    if (errors.length) {
      throw new Error(
        `invalid typed record (${record.kind} "${record.title}"): ${errors.join('; ')}`);
    }
  }
  if (!records.length) {
    return { written: 0, records: 0, staleMarked: 0, conflicts: [] };
  }
  const rows = records.flatMap(flattenTypedRecord);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const fresh = [...byId.values()];
  const touched = new Map<string, { kind: RecordKind; identityId: string }>();
  for (const record of records) {
    const identityId = recordIdentityId(record);
    touched.set(`${record.kind}|${identityId}`,
      { kind: record.kind, identityId });
  }
  const now = new Date().toISOString();
  const bool = (v: boolean) => (asyncDb.dialect === 'postgres' ? v : v ? 1 : 0);
  let staleMarked = 0;
  let conflicts: TypedConflict[] = [];

  await asyncDb.withTransaction(async (tx) => {
    for (const part of chunked(fresh)) {
      const values = part.map(() =>
        `(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`)
        .join(', ');
      const params: unknown[] = [];
      for (const r of part) {
        params.push(
          r.id, r.tenantId, r.identityId, r.title, r.form, r.variant,
          r.priceCents, r.currency, r.compareAtCents, r.sourceUrl,
          r.sourceHash, r.observedAt, r.validUntil,
          bool(r.ownerApproved), r.kind, r.confidence, r.sourceKind,
          r.payload ? JSON.stringify(r.payload) : null, now, now);
      }
      const result = await tx.run(`
        INSERT INTO tenant_catalogue (
          id, tenant_id, product_id, title, form, variant, price_cents,
          currency, compare_at_cents, source_url, source_hash,
          observed_at, valid_until, approved_by_owner, status,
          kind, confidence, source_kind, payload,
          created_at, updated_at)
        VALUES ${values}
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          compare_at_cents = excluded.compare_at_cents,
          source_url = excluded.source_url,
          source_hash = excluded.source_hash,
          observed_at = excluded.observed_at,
          valid_until = excluded.valid_until,
          confidence = excluded.confidence,
          source_kind = excluded.source_kind,
          payload = excluded.payload,
          updated_at = excluded.updated_at
        WHERE tenant_catalogue.tenant_id = excluded.tenant_id`, params);
      if (!result || result.changes !== part.length) {
        throw new Error('typed record row id belongs to another tenant — refusing cross-tenant write');
      }
    }

    const freshIds = new Set(fresh.map((r) => r.id));
    for (const { kind, identityId } of touched.values()) {
      const existing = (await getTypedRowsAsync(tx, tenantId, {
        kind, identityId, limit: 5000,
      })).filter((r) => r.status !== 'stale');
      const staleIds: string[] = [];
      const live: TypedRecordRow[] = [];
      for (const row of existing) {
        if (!freshIds.has(row.id) && !row.ownerApproved) staleIds.push(row.id);
        else live.push(row);
      }
      staleMarked += staleIds.length;
      await updateCatalogueStatusesAsync(
        tx, tenantId, staleIds.map((id) => ({ id, status: 'stale' })), now);
      const marked = markTypedConflicts(live);
      conflicts = [...conflicts, ...marked.conflicts];
      await updateCatalogueStatusesAsync(tx, tenantId, marked.rows, now);
    }
  });
  return { written: fresh.length, records: records.length, staleMarked, conflicts };
}

export interface GetTypedRowsOptions {
  kind?: RecordKind;
  identityId?: string;
  status?: RecordStatus;
  limit?: number;
}

function typedRowsQuery(
  tenantId: string,
  opts: GetTypedRowsOptions,
): { sql: string; params: unknown[] } {
  const limit = Math.min(Math.max(opts.limit ?? 5000, 1), 20000);
  const clauses = ['tenant_id = ?'];
  const params: unknown[] = [tenantId];
  if (opts.kind) {
    // Legacy service/menu rows may still carry kind='product'
    // (pre-backfill PostgreSQL); the mapper derives the kind.
    if (opts.kind === 'service') {
      clauses.push(`(kind = 'service' OR form IN ('service', 'menu'))`);
    } else if (opts.kind === 'product') {
      clauses.push(`kind = 'product' AND form NOT IN ('service', 'menu')`);
    } else {
      clauses.push('kind = ?');
      params.push(opts.kind);
    }
  }
  if (opts.identityId) {
    clauses.push('product_id = ?');
    params.push(opts.identityId);
  }
  if (opts.status) { clauses.push('status = ?'); params.push(opts.status); }
  params.push(limit);
  return {
    sql: `SELECT * FROM tenant_catalogue WHERE ${clauses.join(' AND ')}
      ORDER BY kind, product_id, form, price_cents LIMIT ?`,
    params,
  };
}

/** Tenant-bound option-row read (owner queue / executor input). */
export function getTypedRows(
  db: SqlDatabase,
  tenantId: string,
  opts: GetTypedRowsOptions = {},
): TypedRecordRow[] {
  assertTenantId(tenantId);
  ensureCatalogueSchema(db);
  const { sql, params } = typedRowsQuery(tenantId, opts);
  const rows = db.prepare(sql).all(...params) as any[];
  return rows.map(mapTypedCatalogueRow);
}

/**
 * Async-pool twin of getTypedRows (lag jan1): typed shadow runs
 * after every legacy turn while shadow mode is on, and the sync
 * reader froze the event loop on the Atomics.wait bridge for the
 * whole Neon round-trip — fire-and-forget for the answering
 * visitor, a stall for everyone else. Same SQL/params/mapping
 * via typedRowsQuery. No ensureCatalogueSchema (see
 * getCatalogueRowsAsync); a missing table throws into the
 * shadow's existing never-fails-the-turn catch.
 */
export async function getTypedRowsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  opts: GetTypedRowsOptions = {},
): Promise<TypedRecordRow[]> {
  assertTenantId(tenantId);
  const { sql, params } = typedRowsQuery(tenantId, opts);
  const rows = await asyncDb.query(sql, params);
  return rows.map(mapTypedCatalogueRow);
}

export interface GetTypedRecordsOptions {
  kind?: RecordKind;
  identityId?: string;
  /** Default false: stale rows are superseded scans. */
  includeStale?: boolean;
  limit?: number;
}

/**
 * Options-regrouping reader: storage option-rows (including
 * legacy catalogue rows) regrouped into logical records with
 * typed options — the shape the Phase 2 executor consumes.
 */
export function getTypedRecords(
  db: SqlDatabase,
  tenantId: string,
  opts: GetTypedRecordsOptions = {},
): TypedRecord[] {
  const rows = getTypedRows(db, tenantId, {
    kind: opts.kind,
    identityId: opts.identityId,
    limit: opts.limit,
  }).filter((r) => opts.includeStale || r.status !== 'stale');
  return regroupTypedRows(rows);
}

/** Async-pool twin of getTypedRecords (lag jan1, see above). */
export async function getTypedRecordsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  opts: GetTypedRecordsOptions = {},
): Promise<TypedRecord[]> {
  const rows = (await getTypedRowsAsync(asyncDb, tenantId, {
    kind: opts.kind,
    identityId: opts.identityId,
    limit: opts.limit,
  })).filter((r) => opts.includeStale || r.status !== 'stale');
  return regroupTypedRows(rows);
}

// ─── Owner conflict queue, all kinds ─────────────────────────────

export interface TypedConflictGroup {
  kind: RecordKind;
  identityId: string;
  title: string;
  form: string;
  currency: string | null;
  /** Every non-stale row in the group, cheapest first. */
  rows: TypedRecordRow[];
}

/**
 * Groups that still disagree (a conflict-status row, or two live
 * values with no owner approval resolving them). One approved
 * value resolves the group; two approved values is an owner data
 * error and stays queued. Mirrors listCatalogueConflicts.
 */
export function listTypedConflicts(
  db: SqlDatabase,
  tenantId: string,
): TypedConflictGroup[] {
  assertTenantId(tenantId);
  const rows = getTypedRows(db, tenantId, { limit: 20000 })
    .filter((r) => r.status !== 'stale');
  const groups = new Map<string, TypedRecordRow[]>();
  for (const r of rows) {
    const currencyKey = r.kind === 'policy' || r.kind === 'booking-option'
      ? '' : r.currency ?? '';
    const key = `${r.kind}|${r.identityId}|${r.form}|${currencyKey}`;
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  const out: TypedConflictGroup[] = [];
  for (const group of groups.values()) {
    const values = new Set(group.map(typedRowValueSignature));
    if (values.size < 2) continue;
    // Variant-disjoint rows (XS vs XL at different prices) are
    // not a disagreement — reuse the marker to decide.
    const marked = markTypedConflicts(group);
    if (!marked.conflicts.length) continue;
    const approvedValues = new Set(
      group.filter((r) => r.ownerApproved).map(typedRowValueSignature));
    if (approvedValues.size === 1) continue;
    out.push({
      kind: group[0].kind,
      identityId: group[0].identityId,
      title: group[0].title,
      form: group[0].form,
      currency: group[0].currency,
      rows: [...group].sort(
        (a, b) => (a.priceCents ?? 0) - (b.priceCents ?? 0)),
    });
  }
  return out.sort((a, b) =>
    a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
}

function recomputeTypedStatuses(
  db: SqlDatabase,
  tenantId: string,
  kind: RecordKind,
  identityId: string,
): void {
  const rows = getTypedRows(db, tenantId, { kind, identityId, limit: 5000 })
    .filter((r) => r.status !== 'stale');
  const marked = markTypedConflicts(rows);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE tenant_catalogue SET status = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ?`);
  for (const row of marked.rows) stmt.run(row.status, now, tenantId, row.id);
}

function findTypedRow(
  db: SqlDatabase, tenantId: string, rowId: string,
): TypedRecordRow | null {
  return getTypedRows(db, tenantId, { limit: 20000 })
    .find((r) => r.id === rowId) || null;
}

/**
 * Owner picks the true value: approve one row (tenant-bound — a
 * foreign row id resolves to null, never a cross-tenant write).
 * Stored confidence is untouched (audit); effective confidence
 * becomes 1.0 via ownerApproved. Mirrors approveCataloguePrice.
 */
export function approveTypedRecord(
  db: SqlDatabase,
  tenantId: string,
  rowId: string,
): TypedRecordRow | null {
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
  const row = findTypedRow(db, tenantId, rowId);
  if (row) recomputeTypedStatuses(db, tenantId, row.kind, row.identityId);
  return findTypedRow(db, tenantId, rowId);
}

/** Owner dismisses a wrong/duplicate row: stale, never grounds. */
export function dismissTypedRecord(
  db: SqlDatabase,
  tenantId: string,
  rowId: string,
): TypedRecordRow | null {
  assertTenantId(tenantId);
  ensureCatalogueSchema(db);
  const existing = findTypedRow(db, tenantId, rowId);
  if (!existing) return null;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE tenant_catalogue SET status = 'stale', updated_at = ?
      WHERE tenant_id = ? AND id = ?`,
  ).run(now, tenantId, rowId);
  recomputeTypedStatuses(db, tenantId, existing.kind, existing.identityId);
  return { ...existing, status: 'stale' };
}
