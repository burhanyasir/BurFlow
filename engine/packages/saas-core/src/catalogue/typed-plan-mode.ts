// Typed-plan rollback flag (spec §5.6) — Phase 1 slice A.
//
// One flag, one reader: BURFLOW_TYPED_PLAN_MODE=off|shadow|live,
// global default OFF at introduction. off = legacy answers, new
// path not invoked; shadow = legacy answers, new path measured;
// live = new path answers for that tenant (no mid-turn mixing).
// Rollback is a flag flip to off/shadow — records written by the
// new path stay valid for legacy surfaces.
//
// Slice A ships the env reader + precedence rule only; nothing
// in the chat path consults it yet (shadow wiring is Phase 2,
// per-tenant override via tenant_feature_flag_overrides is
// Phase 4 — the table's existence alone proves nothing, so the
// honoured DB reader lands with the canary, not here).
// Precedence: tenant override > env > default(off). An
// unrecognised value resolves to off — a typo must never enable
// the new path.

export type TypedPlanMode = 'off' | 'shadow' | 'live';

export const TYPED_PLAN_MODE_ENV = 'BURFLOW_TYPED_PLAN_MODE';
export const TYPED_PLAN_MODE_FLAG_KEY = 'typed_plan_mode';

export function parseTypedPlanMode(
  value: string | null | undefined,
): TypedPlanMode | null {
  const v = value?.trim().toLowerCase();
  return v === 'off' || v === 'shadow' || v === 'live' ? v : null;
}

export function resolveTypedPlanMode(opts: {
  env?: Record<string, string | undefined>;
  /** Per-tenant override value (Phase 4 DB reader supplies it). */
  tenantOverride?: string | null;
} = {}): TypedPlanMode {
  const override = parseTypedPlanMode(opts.tenantOverride);
  if (override) return override;
  const env = opts.env ?? process.env;
  return parseTypedPlanMode(env[TYPED_PLAN_MODE_ENV]) ?? 'off';
}

/** Read per turn (no restart to roll back). */
export function typedPlanModeFromEnv(): TypedPlanMode {
  return resolveTypedPlanMode();
}
