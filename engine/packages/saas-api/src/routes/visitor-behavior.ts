import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import {
  getVisitorFunnelSummary,
  recordVisitorEvents,
  recordVisitorEventsAsync,
  validateVisitorBatch,
} from '../services/visitor-behavior';
import { createTtlCache } from '../utils/ttl-cache';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { createRateLimit } from '../middleware/rate-limit';
import {
  raceChatMountStage, isChatMountBudgetExceeded, sendChatMountBusy,
} from '../middleware/chat-load';

/**
 * Ingest bounds (security64). Per IP+tenant alone is not a bound:
 * rotating source IPs wrote unbounded analytics_events rows for one
 * tenant (up to 20 events per batch) and poisoned the owner's
 * visitor funnel with fake page_view/add_to_cart/checkout_view.
 * Twins chat (100/min per tenant) and widget handoff (30/min per
 * tenant) already carry per-tenant caps; behavior batches are
 * cheaper and more frequent than chat messages, so the tenant cap
 * is a generous 300 batches/min — finite, and one tenant's flood
 * never consumes another tenant's budget. Mounted in index.ts
 * after widget-token auth + tenant + origin checks, so invalid
 * requests burn no budget; exported so the limits are unit-testable.
 */
export const VISITOR_BEHAVIOR_TENANT_MAX_PER_MIN = 300;
export const visitorBehaviorIpLimiter = createRateLimit({
  windowMs: 60_000,
  max: 60,
  keyFn: (req) => `visitor-behavior:${req.ip || 'unknown'}:${req.tenantId || ''}`,
  message: 'Too many visitor events. Please wait a moment.',
});
export const visitorBehaviorTenantLimiter = createRateLimit({
  windowMs: 60_000,
  max: VISITOR_BEHAVIOR_TENANT_MAX_PER_MIN,
  keyFn: (req) => `visitor-behavior-tenant:${req.tenantId || 'unknown'}`,
  message: 'Too many visitor events. Please wait a moment.',
});

const logger = createLogger('saas-api:visitor-behavior');

/**
 * 15s TTL cache for the funnel summary, like /analytics/summary.
 * Results loads the funnel twice (headline + VisitorInsights) and
 * each uncached read runs ~10 queries including 20k-row scans.
 * Keyed by tenant|days|compare|tz so tenants never share an entry,
 * and invalidated for a tenant on every ingest so freshly recorded
 * visits are never hidden behind a stale entry. (Recorded
 * lead/booking/sale changes can lag by at most the TTL.)
 */
const FUNNEL_CACHE_TTL_MS = 15_000;
const funnelCache = createTtlCache<unknown>(FUNNEL_CACHE_TTL_MS);
// security97: tenant deletion drops its cached visitor funnel.
registerTenantDeletionCacheClearer((tenantId) => {
  funnelCache.deletePrefix(`${tenantId}|`);
});

/** Drop a tenant's cached funnel (order-feed ingest calls this so a
 *  just-reported order is visible on the next dashboard read). */
export function invalidateVisitorFunnelCache(tenantId: string): void {
  funnelCache.deletePrefix(`${tenantId}|`);
}

interface BehaviorDb {
  dialect?: string;
  prepare(sql: string): {
    get(...params: unknown[]): any;
    all(...params: unknown[]): any[];
    run(...params: unknown[]): unknown;
  };
}

/**
 * Public ingest for widget behavior events. Mounted behind the same widget
 * token auth + tenant + allowed-origin checks as /api/chat, plus its own
 * rate limit in index.ts. The tenant always comes from the verified token
 * (req.tenantId) — a tenant id in the body is ignored.
 */
export function createVisitorBehaviorIngestRoutes(
  db: BehaviorDb,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();
  router.post('/', async (req: Request, res: Response) => {
    const tenantId = req.tenantId;
    if (!tenantId) return res.status(403).json({ error: 'Tenant context required' });
    // fe0753 + fe0832: honour browser opt-out signals server-side.
    // The widget stops sending when navigator.globalPrivacyControl
    // is true (fe0632) or navigator.doNotTrack === '1', but
    // browsers also send `Sec-GPC: 1` / `DNT: 1` on every request
    // when those are on — a stale cached widget, third-party embed
    // or tampered client must not get journey signals recorded for
    // a visitor who explicitly opted out, whatever consent flag
    // the body claims. Drop before validation/record (both sync
    // and asyncDb paths) and answer the normal 202 shape with
    // recorded: 0 so a flushing widget clears its queue instead of
    // requeueing the opted-out batch. Only the spec value "1"
    // (whitespace-tolerant, mirroring the widget's === '1' DNT
    // check) is an opt-out; either signal alone drops the batch,
    // and absent/"0"/non-"1" values ingest exactly as before.
    const headerOptedOut = (value: string | string[] | undefined): boolean =>
      Array.isArray(value)
        ? value.some((v) => typeof v === 'string' && v.trim() === '1')
        : typeof value === 'string' && value.trim() === '1';
    if (headerOptedOut(req.headers['sec-gpc']) || headerOptedOut(req.headers['dnt'])) {
      return res.status(202).json({ recorded: 0 });
    }
    const result = validateVisitorBatch(req.body, tenantId);
    if (!result.ok) return res.status(400).json({ error: result.error });
    try {
      // lat0032: pool when wired (one dedupe read + one multi-row
      // insert, event loop never frozen); exact sync fallback when
      // no pool. A pool failure lands in the catch below as the
      // same 500 the sync path always returned.
      // Lat2253: the behaviour mount is stamped with the shared
      // mount budget (index.ts), so the ingest races the remaining
      // budget like the auth/tenant/origin stages in front of it.
      // Expiry answers coded CHAT_BUSY — the widget treats 5xx as
      // transient and requeues (server dedupes replays by
      // session+type+seq, so a late-landing insert cannot
      // double-count). An already-exhausted budget dispatches
      // nothing into the pool. Unstamped mounts no-op.
      const recorded = await raceChatMountStage(req, 'visitor behavior ingest', () => (asyncDb
        ? recordVisitorEventsAsync(asyncDb, tenantId, result.batch)
        : recordVisitorEvents(db, tenantId, result.batch)));
      funnelCache.deletePrefix(`${tenantId}|`);
      return res.status(202).json({ recorded });
    } catch (err: any) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Visitor behavior ingest failed');
      return res.status(500).json({ error: 'Failed to record visitor events' });
    }
  });
  return router;
}

/** Owner/tenant funnel summary handler (mounted under /api/analytics auth). */
export function visitorFunnelHandler(db: BehaviorDb) {
  return (req: Request, res: Response) => {
    const tenantId = req.tenantId;
    if (!tenantId) return res.status(403).json({ error: 'Tenant context required' });
    const days = Number(req.query.days);
    const compare = req.query.compare === '1' || req.query.compare === 'true';
    // Owner's browser timezone buckets the daily chart by local
    // day (dash2153); the summary validates it, UTC when absent.
    const timezone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    // Same normalization getVisitorFunnelSummary applies, so
    // ?days=30 and no days share one cache entry. The timezone is
    // part of the key: two members in different zones must never
    // share a cached daily chart.
    const windowDays = Math.max(1, Math.min(90, Math.floor(days) || 30));
    const cacheKey = `${tenantId}|${windowDays}|${compare ? 1 : 0}|${timezone || ''}`;
    try {
      const cached = funnelCache.get(cacheKey);
      if (cached !== undefined) return res.json(cached);
      const summary = getVisitorFunnelSummary(db, tenantId, windowDays, new Date(), { compare, timezone });
      funnelCache.set(cacheKey, summary);
      return res.json(summary);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Visitor funnel summary failed');
      return res.status(500).json({ error: 'Failed to load visitor funnel' });
    }
  };
}
