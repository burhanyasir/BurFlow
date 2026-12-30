import { Router, Request, Response } from 'express';
import { AnalyticsService } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { createTtlCache } from '../utils/ttl-cache';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { visitorFunnelHandler } from './visitor-behavior';
import { resolveTenantBusinessKind } from '../services/order-feed';
import { validateDateRange } from '../services/date-range';
import { staffOrAbove } from '../middleware/roles';

const logger = createLogger('saas-api:analytics');

/** 15s TTL cache — the dashboard polls at 15s, so reads are served from memory. */
const ANALYTICS_CACHE_TTL_MS = 15_000;
const summaryCache = createTtlCache<unknown>(ANALYTICS_CACHE_TTL_MS);
// security97: tenant deletion drops its cached analytics summary.
registerTenantDeletionCacheClearer((tenantId) => {
  summaryCache.deletePrefix(`${tenantId}|`);
});

function timeframeFromQuery(req: Request): { startDate?: string; endDate?: string } {
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate
    : typeof req.query.from === 'string' ? req.query.from : undefined;
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate
    : typeof req.query.to === 'string' ? req.query.to : undefined;
  const timeframe: { startDate?: string; endDate?: string } = {};
  if (startDate) timeframe.startDate = startDate;
  if (endDate) timeframe.endDate = endDate;
  return timeframe;
}

function cacheKeyFor(tenantId: string, timeframe: { startDate?: string; endDate?: string }): string {
  return `${tenantId}|${timeframe.startDate || ''}|${timeframe.endDate || ''}`;
}

export function createAnalyticsRoutes(analyticsService: AnalyticsService, db?: any): Router {
  const router = Router();

  router.get('/summary', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const timeframe = timeframeFromQuery(req);
      const invalid = validateDateRange(timeframe.startDate, timeframe.endDate);
      if (invalid) return res.status(400).json(invalid);
      const cacheKey = cacheKeyFor(tenantId, timeframe);
      const cached = summaryCache.get(cacheKey);
      if (cached !== undefined) {
        return res.json(cached);
      }
      const metrics = analyticsService.getSummaryMetrics(tenantId, timeframe);
      summaryCache.set(cacheKey, metrics);
      res.json(metrics);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Analytics summary failed');
      res.status(500).json({ error: 'Failed to load analytics summary' });
    }
  });

  // Visitor behavior funnel (aggregate only; see services/visitor-behavior).
  // Revenue totals ride this payload (orderFeed.revenueByCurrency):
  // staff-or-above, same class as the security6 /leads/pipeline gate
  // this surface bypassed (security7).
  if (db) router.get('/visitor-funnel', staffOrAbove(), visitorFunnelHandler(db));

  // Intercom-style resolution analytics: rate, AI-vs-human split,
  // median/p90 resolution + first response, backlog, per-assignee.
  // Assignee ids ride this payload: staff-or-above like visitor-funnel.
  router.get('/resolution', staffOrAbove(), (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const timeframe = timeframeFromQuery(req);
      const invalid = validateDateRange(timeframe.startDate, timeframe.endDate);
      if (invalid) return res.status(400).json(invalid);
      res.json(analyticsService.getResolutionAnalytics(tenantId, timeframe));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Analytics resolution failed');
      res.status(500).json({ error: 'Failed to load resolution analytics' });
    }
  });

  router.get('/topics', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const timeframe = timeframeFromQuery(req);
      const invalid = validateDateRange(timeframe.startDate, timeframe.endDate);
      if (invalid) return res.status(400).json(invalid);
      // Known store: no booking topic in the aggregate report
      // (appointment signal; same gate as ROI/action-inbox counts).
      // No db = unknown kind = recorded-data rescue.
      const breakdown = analyticsService.getTopicBreakdown(tenantId, timeframe, {
        includeBookingTopic: !db || resolveTenantBusinessKind(db, tenantId) !== 'store',
      });
      res.json(breakdown);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Analytics topics failed');
      res.status(500).json({ error: 'Failed to load topic breakdown' });
    }
  });

  router.get('/starter-chips', (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const stats = analyticsService.getStarterOptionStats(tenantId);
      res.json(stats);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Analytics starter chips failed');
      res.status(500).json({ error: 'Failed to load starter chip stats' });
    }
  });

  return router;
}
