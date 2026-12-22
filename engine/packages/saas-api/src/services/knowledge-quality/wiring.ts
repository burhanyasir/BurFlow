/**
 * Team 8 — P0 Phase 1 wiring (flag default OFF, migrate-first).
 *
 * The single seam index.ts and chat.ts call, so the flag decision lives
 * in exactly one place and can be integration-tested without booting
 * the whole API:
 *
 *  - Flag OFF (BURFLOW_KNOWLEDGE_QUALITY unset/anything but 1/true/yes/on,
 *    the default): mountKnowledgeQualityRoutes mounts NOTHING — the
 *    routes 404 exactly as before this slice existed — and
 *    recordTurnQualityFireAndForget returns false without touching the
 *    DB. Chat behaviour is unchanged (proven by
 *    team8-p0-phase1-wiring.test.ts: zero quality SQL, same answer).
 *  - Flag ON but no async pool (BURFLOW_ASYNC_DB_POOL off): still
 *    nothing mounts and nothing records. The async factory is the only
 *    production path; there is deliberately no sync-bridge fallback, so
 *    enabling the flag can never add sync DB work to the chat hot path.
 *  - Flag ON + async pool: routes mount behind the caller's
 *    auth + tenantGuard, with adminOrOwner inside the router (ownerGate),
 *    and chat turns record fire-and-forget after the answer is on its
 *    way — a recording failure is reported via onError, never thrown
 *    into the chat path and never awaited.
 *
 * Deploy order stays migrate-first: migration 025 must be applied
 * (db:migrate) BEFORE any deploy that requires it at boot, and the flag
 * stays OFF until the sell-ready gates pass. Wiring alone changes no
 * live behaviour while the flag is off.
 */
import type { Express, Request, Response, NextFunction } from 'express';
import {
  knowledgeQualityEnabled,
  recordTurnQualityAsync,
  type KbWriter,
  type QualityAsyncDb,
  type RecordTurnInput,
} from './knowledge-quality-store';
import { createKnowledgeQualityRoutesAsync } from './routes';

type Middleware = (req: Request, res: Response, next: NextFunction) => void;

export interface KnowledgeQualityMountDeps {
  /** authMiddleware(JWT_SECRET, userRepo) instance from index.ts. */
  auth: Middleware;
  /** requireTenant(tenantRepo) instance from index.ts. */
  tenantGuard: Middleware;
  /**
   * enforceTenantAccess() from middleware/tenant — same body/param
   * tenant-mismatch 403 the other tenant-scoped mounts (tenants,
   * data-sources) apply. Handlers only ever read req.tenantId, so a
   * mismatched body tenantId could never act cross-tenant, but it was
   * silently ignored (404) instead of refused like everywhere else.
   */
  tenantAccessGuard: Middleware;
  /** adminOrOwner(tenantRepo) from middleware/roles. */
  ownerGate: Middleware;
  /** Async pool; null/undefined = pool flag off = mount nothing. */
  asyncDb: QualityAsyncDb | null | undefined;
  /** createKbWriter(...) adapter on the existing KB pipeline. */
  kbWriter: KbWriter;
  env?: Record<string, string | undefined>;
}

/**
 * Mount /api/knowledge-quality behind auth + tenantGuard + enforceTenantAccess + adminOrOwner,
 * but only when the flag is ON and the async pool exists.
 * Returns whether anything was mounted.
 */
export function mountKnowledgeQualityRoutes(
  app: Pick<Express, 'use'>,
  deps: KnowledgeQualityMountDeps,
): boolean {
  if (!knowledgeQualityEnabled(deps.env)) return false;
  if (!deps.asyncDb) return false;
  app.use(
    '/api/knowledge-quality',
    deps.auth,
    deps.tenantGuard,
    deps.tenantAccessGuard,
    createKnowledgeQualityRoutesAsync(deps.asyncDb, {
      kbWriter: deps.kbWriter,
      ownerGate: deps.ownerGate,
    }),
  );
  return true;
}

export interface RecordTurnFireAndForgetDeps {
  asyncDb: QualityAsyncDb | null | undefined;
  env?: Record<string, string | undefined>;
  /** Recording failures land here (log), never in the chat path. */
  onError?: (err: unknown) => void;
}

/**
 * Record one finished chat turn without ever slowing or failing the
 * reply: flag OFF / no pool = synchronous false, zero DB work; flag ON =
 * the async write is started, not awaited, and both sync throws and
 * async rejections are funnelled to onError. Returns whether recording
 * was started.
 */
export function recordTurnQualityFireAndForget(
  deps: RecordTurnFireAndForgetDeps,
  input: RecordTurnInput,
): boolean {
  if (!knowledgeQualityEnabled(deps.env)) return false;
  if (!deps.asyncDb) return false;
  try {
    const pending = recordTurnQualityAsync(deps.asyncDb, input);
    pending.catch((err) => {
      try { deps.onError?.(err); } catch { /* logging must not throw either */ }
    });
  } catch (err) {
    try { deps.onError?.(err); } catch { /* ditto */ }
  }
  return true;
}
