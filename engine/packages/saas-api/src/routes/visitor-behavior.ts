import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  getVisitorFunnelSummary,
  recordVisitorEvents,
  validateVisitorBatch,
} from '../services/visitor-behavior';
import { createTtlCache } from '../utils/ttl-cache';
import { createRateLimit } from '../middleware/rate-limit';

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
 * Keyed by tenant|days|compare so tenants never share an entry,
 * and invalidated for a tenant on every ingest so freshly recorded
 * visits are never hidden behind a stale entry. (Recorded
 * lead/booking/sale changes can lag by at most the TTL.)
 */
const FUNNEL_CACHE_TTL_MS = 15_000;
const funnelCache = createTtlCache<unknown>(FUNNEL_CACHE_TTL_MS);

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
export function createVisitorBehaviorIngestRoutes(db: BehaviorDb): Router {
  const router = Router();
  router.post('/', (req: Request, res: Response) => {
    const tenantId = req.tenantId;
    if (!tenantId) return res.status(403).json({ error: 'Tenant context required' });
    const result = validateVisitorBatch(req.body, tenantId);
    if (!result.ok) return res.status(400).json({ error: result.error });
    try {
      const recorded = recordVisitorEvents(db, tenantId, result.batch);
      funnelCache.deletePrefix(`${tenantId}|`);
      return res.status(202).json({ recorded });
    } catch (err: any) {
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
    // Same normalization getVisitorFunnelSummary applies, so
    // ?days=30 and no days share one cache entry.
    const windowDays = Math.max(1, Math.min(90, Math.floor(days) || 30));
    const cacheKey = `${tenantId}|${windowDays}|${compare ? 1 : 0}`;
    try {
      const cached = funnelCache.get(cacheKey);
      if (cached !== undefined) return res.json(cached);
      const summary = getVisitorFunnelSummary(db, tenantId, windowDays, new Date(), { compare });
      funnelCache.set(cacheKey, summary);
      return res.json(summary);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Visitor funnel summary failed');
      return res.status(500).json({ error: 'Failed to load visitor funnel' });
    }
  };
}
