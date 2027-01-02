// Extractor -> store bridge — Phase 1 integration (2027-01-01).
//
// Slices A (typed-records/typed-store) and B (typed-extractors)
// were built in parallel on the same spec; this is the minimal
// wiring between them. Scan-time only: the scanner callbacks call
// syncTypedRecordsFromTexts next to the legacy catalogue sync.
// Chat time never extracts and never writes.
//
// Flag discipline (spec §5.6): mode resolves per tenant —
// tenant_feature_flag_overrides value (migration 031) > env
// BURFLOW_TYPED_PLAN_MODE > default OFF, same precedence and
// fail-safe rules as the chat path (typed-plan-mode.ts). Off is a
// strict no-op — the extractor does not even run, so rollback is
// a flag flip with zero behaviour change. Shadow and live both
// write records (shadow = legacy answers, new path measured;
// records written stay valid for legacy surfaces; live cutover
// deferral is an answer-path concern, scan writes are identical).
// A tenant set to shadow via override therefore gets typed
// plan/policy records from a scan even while env is off, and a
// tenant set to off writes nothing even while env is shadow.
//
// Batch discipline mirrors writeTypedRecords: an empty extraction
// writes NOTHING (a partial/failed scan must never stale existing
// records). Records the store would reject are counted as skips
// here instead of rejecting the whole scan batch — the extractor
// is best-effort over arbitrary page text, and one malformed
// record must not lose the rest. Owner-review queue items are
// never written as records; they are counted for the owner
// surface (Phase 4).

import type { AsyncSqlDatabase, SqlDatabase } from '../db/types';
import { assertTenantId } from '../db/repositories';
import {
  flattenTypedRecord,
  typedRowValueSignature,
  validateTypedRecord,
  type TypedRecordInput,
} from './typed-records';
import {
  extractTypedRecords,
  type ExtractTypedOptions,
  type ExtractTypedResult,
} from './typed-extractors';
import {
  writeTypedRecords,
  writeTypedRecordsAsync,
  type TypedWriteResult,
} from './typed-store';
import {
  readTypedPlanModeOverride,
  readTypedPlanModeOverrideAsync,
  resolveTypedPlanModeWithSource,
  type TypedPlanMode,
  type TypedPlanModeSource,
} from './typed-plan-mode';

export interface TypedExtractWriteResult extends TypedWriteResult {
  /** Records dropped before the store, with the reason. */
  skipped: Array<{ kind: string; title: string; reason: string }>;
  /** Owner-review items from extraction (never written). */
  ownerReview: number;
  /** Extractor-reported conflicts (store recomputes its own). */
  extractConflicts: number;
}

function prepareExtractedTypedRecords(
  tenantId: string,
  result: ExtractTypedResult,
): {
  records: TypedRecordInput[];
  skipped: TypedExtractWriteResult['skipped'];
} {
  assertTenantId(tenantId);
  const extracted = [
    ...result.plans, ...result.policies, ...result.bookingOptions,
    ...(result.features ?? []),
  ];
  const skipped: TypedExtractWriteResult['skipped'] = [];
  const valid: TypedRecordInput[] = [];
  for (const record of extracted) {
    if (record.tenantId !== tenantId) {
      skipped.push({
        kind: record.kind, title: record.title,
        reason: 'tenant mismatch',
      });
      continue;
    }
    const errors = validateTypedRecord(record);
    if (errors.length) {
      skipped.push({
        kind: record.kind, title: record.title,
        reason: errors.join('; '),
      });
      continue;
    }
    valid.push(record);
  }

  // Row-id collision guard: two records of one identity (e.g. two
  // shipping policies under different titles — identity is
  // policy:topic) can flatten to the same storage row id with
  // different payloads. The store dedupes by row id, which would
  // silently keep the last statement. Keep the higher-confidence
  // record and count the other as a skip instead — never a silent
  // winner (spec §2.7 conflict discipline; differing prices keep
  // distinct row ids and reach the store as a real conflict).
  const byRowId = new Map<string, { record: TypedRecordInput; signature: string }>();
  const kept = new Set<TypedRecordInput>();
  for (const record of valid) {
    let collision: TypedRecordInput | null = null;
    for (const row of flattenTypedRecord(record)) {
      const signature = typedRowValueSignature(row);
      const prior = byRowId.get(row.id);
      if (prior && prior.signature !== signature
        && prior.record !== record) {
        collision = prior.record;
        break;
      }
      if (!prior) byRowId.set(row.id, { record, signature });
    }
    if (!collision) {
      kept.add(record);
      continue;
    }
    const winner = record.confidence > collision.confidence
      ? record : collision;
    const loser = winner === record ? collision : record;
    kept.delete(loser);
    kept.add(winner);
    skipped.push({
      kind: loser.kind, title: loser.title,
      reason: 'row-id collision with differing payload',
    });
    // Re-point the collided row ids at the winner.
    for (const row of flattenTypedRecord(winner)) {
      byRowId.set(row.id, {
        record: winner, signature: typedRowValueSignature(row),
      });
    }
  }

  return { records: valid.filter((r) => kept.has(r)), skipped };
}

export function writeExtractedTypedRecords(
  db: SqlDatabase,
  tenantId: string,
  result: ExtractTypedResult,
): TypedExtractWriteResult {
  const { records, skipped } = prepareExtractedTypedRecords(tenantId, result);
  const written = records.length
    ? writeTypedRecords(db, tenantId, records)
    : { written: 0, records: 0, staleMarked: 0, conflicts: [] };
  return {
    ...written,
    skipped,
    ownerReview: result.ownerReviewQueue.length,
    extractConflicts: result.conflicts.length,
  };
}

/** Async-pool twin (group D jan2): same skip/collision discipline,
 *  batched async writer so a scan never freezes chat. */
export async function writeExtractedTypedRecordsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  result: ExtractTypedResult,
): Promise<TypedExtractWriteResult> {
  const { records, skipped } = prepareExtractedTypedRecords(tenantId, result);
  const written = records.length
    ? await writeTypedRecordsAsync(asyncDb, tenantId, records)
    : { written: 0, records: 0, staleMarked: 0, conflicts: [] };
  return {
    ...written,
    skipped,
    ownerReview: result.ownerReviewQueue.length,
    extractConflicts: result.conflicts.length,
  };
}

export interface TypedSyncResult extends TypedExtractWriteResult {
  mode: TypedPlanMode;
  /** Where the mode came from ('explicit' = test/override hook). */
  modeSource: TypedPlanModeSource | 'explicit';
  /** Records extracted across all sources (before skips). */
  extracted: number;
}

const EMPTY: TypedExtractWriteResult = {
  written: 0, records: 0, staleMarked: 0, conflicts: [],
  skipped: [], ownerReview: 0, extractConflicts: 0,
};

/**
 * Scan entry: extract Plan/Policy/BookingOption/Feature records from
 * crawled page texts and write them as one batch. Mode resolves
 * tenant override > env > default(off) via the honoured reader
 * (tenant_id bound in the lookup; missing table/column, DB error,
 * boolean-only row, or invalid value all fail-safe to env, never
 * enable). Resolved off is a strict no-op: extractor not run,
 * nothing written, result identical to the pre-override shape
 * plus modeSource. Sources are extracted separately (per-page
 * sourceUrl provenance) and written together so stale marking
 * sees the whole scan. Both scanner call sites (saas-api
 * on-demand scan, pipeline scheduled scan) pass db + tenantId and
 * ignore the result, so wiring here covers both.
 */
export function syncTypedRecordsFromTexts(
  db: SqlDatabase,
  tenantId: string,
  sources: Array<{ text: string; sourceUrl?: string | null }>,
  opts: Omit<ExtractTypedOptions, 'tenantId' | 'sourceUrl'> & {
    /** Test/override hook; bypasses tenant+env resolution. */
    mode?: TypedPlanMode;
    /** Test hook for the env level; defaults to process.env. */
    env?: Record<string, string | undefined>;
  } = {},
): TypedSyncResult {
  const resolved = opts.mode
    ? { mode: opts.mode, source: 'explicit' as const }
    : resolveTypedPlanModeWithSource({
      env: opts.env,
      tenantOverride: readTypedPlanModeOverride(db, tenantId),
    });
  const { mode } = resolved;
  if (mode === 'off') {
    return { ...EMPTY, mode, modeSource: resolved.source, extracted: 0 };
  }
  assertTenantId(tenantId);
  const merged = extractFromSources(tenantId, sources, opts);
  const extracted = merged.plans.length + merged.policies.length
    + merged.bookingOptions.length + merged.features.length;
  if (!extracted) {
    return {
      ...EMPTY, mode, modeSource: resolved.source, extracted: 0,
      ownerReview: merged.ownerReviewQueue.length,
      extractConflicts: merged.conflicts.length,
    };
  }
  return {
    ...writeExtractedTypedRecords(db, tenantId, merged),
    mode,
    modeSource: resolved.source,
    extracted,
  };
}

function extractFromSources(
  tenantId: string,
  sources: Array<{ text: string; sourceUrl?: string | null }>,
  opts: Omit<ExtractTypedOptions, 'tenantId' | 'sourceUrl'>,
): ExtractTypedResult {
  const merged: ExtractTypedResult = {
    plans: [], policies: [], bookingOptions: [], features: [],
    ownerReviewQueue: [], conflicts: [],
    fragments: { merged: 0, dropped: 0, byReason: {} },
    skipped: { count: 0, byReason: {} },
  };
  for (const source of sources) {
    if (!source?.text) continue;
    const r = extractTypedRecords(source.text, {
      ...opts,
      tenantId,
      sourceUrl: source.sourceUrl || undefined,
    });
    merged.plans.push(...r.plans);
    merged.policies.push(...r.policies);
    merged.bookingOptions.push(...r.bookingOptions);
    merged.features.push(...r.features);
    merged.ownerReviewQueue.push(...r.ownerReviewQueue);
    merged.conflicts.push(...r.conflicts);
  }
  return merged;
}

/**
 * Async-pool twin of syncTypedRecordsFromTexts (group D jan2):
 * mode override read + record writes on the pool, same
 * tenant-override > env > off precedence and strict off no-op
 * (extractor not run). Preferred wherever the pool is wired.
 */
export async function syncTypedRecordsFromTextsAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  sources: Array<{ text: string; sourceUrl?: string | null }>,
  opts: Omit<ExtractTypedOptions, 'tenantId' | 'sourceUrl'> & {
    mode?: TypedPlanMode;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<TypedSyncResult> {
  const resolved = opts.mode
    ? { mode: opts.mode, source: 'explicit' as const }
    : resolveTypedPlanModeWithSource({
      env: opts.env,
      tenantOverride: await readTypedPlanModeOverrideAsync(asyncDb, tenantId),
    });
  const { mode } = resolved;
  if (mode === 'off') {
    return { ...EMPTY, mode, modeSource: resolved.source, extracted: 0 };
  }
  assertTenantId(tenantId);
  const merged = extractFromSources(tenantId, sources, opts);
  const extracted = merged.plans.length + merged.policies.length
    + merged.bookingOptions.length + merged.features.length;
  if (!extracted) {
    return {
      ...EMPTY, mode, modeSource: resolved.source, extracted: 0,
      ownerReview: merged.ownerReviewQueue.length,
      extractConflicts: merged.conflicts.length,
    };
  }
  return {
    ...(await writeExtractedTypedRecordsAsync(asyncDb, tenantId, merged)),
    mode,
    modeSource: resolved.source,
    extracted,
  };
}
