// Extractor -> store bridge — Phase 1 integration (2027-01-01).
//
// Slices A (typed-records/typed-store) and B (typed-extractors)
// were built in parallel on the same spec; this is the minimal
// wiring between them. Scan-time only: the scanner callbacks call
// syncTypedRecordsFromTexts next to the legacy catalogue sync.
// Chat time never extracts and never writes.
//
// Flag discipline (spec §5.6): BURFLOW_TYPED_PLAN_MODE defaults
// OFF and off is a strict no-op — the extractor does not even run,
// so rollback is a flag flip with zero behaviour change. Shadow
// and live both write records (shadow = legacy answers, new path
// measured; records written stay valid for legacy surfaces). No
// answer path reads these records yet (Phase 2-3 executor).
//
// Batch discipline mirrors writeTypedRecords: an empty extraction
// writes NOTHING (a partial/failed scan must never stale existing
// records). Records the store would reject are counted as skips
// here instead of rejecting the whole scan batch — the extractor
// is best-effort over arbitrary page text, and one malformed
// record must not lose the rest. Owner-review queue items are
// never written as records; they are counted for the owner
// surface (Phase 4).

import type { SqlDatabase } from '../db/types';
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
import { writeTypedRecords, type TypedWriteResult } from './typed-store';
import {
  resolveTypedPlanMode,
  type TypedPlanMode,
} from './typed-plan-mode';

export interface TypedExtractWriteResult extends TypedWriteResult {
  /** Records dropped before the store, with the reason. */
  skipped: Array<{ kind: string; title: string; reason: string }>;
  /** Owner-review items from extraction (never written). */
  ownerReview: number;
  /** Extractor-reported conflicts (store recomputes its own). */
  extractConflicts: number;
}

export function writeExtractedTypedRecords(
  db: SqlDatabase,
  tenantId: string,
  result: ExtractTypedResult,
): TypedExtractWriteResult {
  assertTenantId(tenantId);
  const extracted = [
    ...result.plans, ...result.policies, ...result.bookingOptions,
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

  const records = valid.filter((r) => kept.has(r));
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

export interface TypedSyncResult extends TypedExtractWriteResult {
  mode: TypedPlanMode;
  /** Records extracted across all sources (before skips). */
  extracted: number;
}

const EMPTY: TypedExtractWriteResult = {
  written: 0, records: 0, staleMarked: 0, conflicts: [],
  skipped: [], ownerReview: 0, extractConflicts: 0,
};

/**
 * Scan entry: extract Plan/Policy/BookingOption records from
 * crawled page texts and write them as one batch. Flag off
 * (default) is a strict no-op. Sources are extracted separately
 * (per-page sourceUrl provenance) and written together so stale
 * marking sees the whole scan.
 */
export function syncTypedRecordsFromTexts(
  db: SqlDatabase,
  tenantId: string,
  sources: Array<{ text: string; sourceUrl?: string | null }>,
  opts: Omit<ExtractTypedOptions, 'tenantId' | 'sourceUrl'> & {
    /** Test/override hook; defaults to the env flag reader. */
    mode?: TypedPlanMode;
  } = {},
): TypedSyncResult {
  const mode = opts.mode ?? resolveTypedPlanMode();
  if (mode === 'off') {
    return { ...EMPTY, mode, extracted: 0 };
  }
  assertTenantId(tenantId);
  const merged: ExtractTypedResult = {
    plans: [], policies: [], bookingOptions: [],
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
    merged.ownerReviewQueue.push(...r.ownerReviewQueue);
    merged.conflicts.push(...r.conflicts);
  }
  const extracted = merged.plans.length + merged.policies.length
    + merged.bookingOptions.length;
  if (!extracted) {
    return {
      ...EMPTY, mode, extracted: 0,
      ownerReview: merged.ownerReviewQueue.length,
      extractConflicts: merged.conflicts.length,
    };
  }
  return {
    ...writeExtractedTypedRecords(db, tenantId, merged),
    mode,
    extracted,
  };
}
