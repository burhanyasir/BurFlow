// Typed-plan rollback flag (spec §5.6) — Phase 1 slice A, per-tenant
// override honoured from Phase 4 prep (2027-01-01).
//
// One flag, one reader: BURFLOW_TYPED_PLAN_MODE=off|shadow|live,
// global default OFF at introduction. off = legacy answers, new
// path not invoked; shadow = legacy answers, new path measured;
// live = new path answers for that tenant (no mid-turn mixing).
// Rollback is a flag flip to off/shadow — records written by the
// new path stay valid for legacy surfaces.
//
// Precedence: tenant override > env > default(off). The tenant
// override is the `value` column (migration 031) on the
// tenant_feature_flag_overrides row with flag_key='typed_plan_mode';
// the legacy boolean `enabled` alone NEVER selects a mode (a boolean
// cannot express off|shadow|live, and pre-031 rows must keep reading
// as "no override"). An unrecognised value at any level falls
// through to the next level — a typo must never enable the new path,
// and a bad tenant value must not mask a deliberate env setting.
// Live serving is caller-gated (typed-shadow.ts canary, jan2):
// env mode=live fail-safes to shadow for every tenant; ONLY a
// per-tenant override of 'live' may serve that tenant's typed
// answers, with shadow/off as the per-turn kill switch.

import type { AsyncSqlDatabase, SqlDatabase } from '../db/types';

export type TypedPlanMode = 'off' | 'shadow' | 'live';

export const TYPED_PLAN_MODE_ENV = 'BURFLOW_TYPED_PLAN_MODE';
export const TYPED_PLAN_MODE_FLAG_KEY = 'typed_plan_mode';

export function parseTypedPlanMode(
  value: string | null | undefined,
): TypedPlanMode | null {
  const v = value?.trim().toLowerCase();
  return v === 'off' || v === 'shadow' || v === 'live' ? v : null;
}

export type TypedPlanModeSource = 'tenant' | 'env' | 'default';

export function resolveTypedPlanModeWithSource(opts: {
  env?: Record<string, string | undefined>;
  /** Per-tenant override value (DB reader below supplies it). */
  tenantOverride?: string | null;
} = {}): { mode: TypedPlanMode; source: TypedPlanModeSource } {
  const override = parseTypedPlanMode(opts.tenantOverride);
  if (override) return { mode: override, source: 'tenant' };
  const env = opts.env ?? process.env;
  const fromEnv = parseTypedPlanMode(env[TYPED_PLAN_MODE_ENV]);
  if (fromEnv) return { mode: fromEnv, source: 'env' };
  return { mode: 'off', source: 'default' };
}

export function resolveTypedPlanMode(opts: {
  env?: Record<string, string | undefined>;
  /** Per-tenant override value (DB reader below supplies it). */
  tenantOverride?: string | null;
} = {}): TypedPlanMode {
  return resolveTypedPlanModeWithSource(opts).mode;
}

/** Read per turn (no restart to roll back). */
export function typedPlanModeFromEnv(): TypedPlanMode {
  return resolveTypedPlanMode();
}

// ─── Honoured per-tenant override reader (Phase 4 prep) ──────────
// One indexed PK lookup, tenant_id bound in the WHERE (isolation is
// the query shape, not a post-filter). Fail-safe by contract: a
// missing table/column (deploy ahead of migration 031), any DB
// error, or a boolean-only legacy row all read as "no override"
// (null) so resolution falls back to env > default — the reader
// never throws into a chat turn and never invents a mode.

const OVERRIDE_SQL =
  'SELECT value FROM tenant_feature_flag_overrides WHERE tenant_id = ? AND flag_key = ?';

function overrideValue(row: unknown): string | null {
  const v = (row as { value?: unknown } | undefined)?.value;
  return typeof v === 'string' && v.trim() ? v : null;
}

export function readTypedPlanModeOverride(
  db: SqlDatabase,
  tenantId: string,
): string | null {
  try {
    return overrideValue(
      db.prepare(OVERRIDE_SQL).get(tenantId, TYPED_PLAN_MODE_FLAG_KEY));
  } catch {
    return null;
  }
}

/** Async-pool twin: same SQL, off the sync bridge (chat hot path). */
export async function readTypedPlanModeOverrideAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
): Promise<string | null> {
  try {
    return overrideValue(
      await asyncDb.get(OVERRIDE_SQL, [tenantId, TYPED_PLAN_MODE_FLAG_KEY]));
  } catch {
    return null;
  }
}
