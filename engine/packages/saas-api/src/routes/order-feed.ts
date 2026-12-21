import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  kindMayRecordOrders,
  recordOrderEvent,
  resolveTenantBusinessKind,
  validateOrderEvent,
} from '../services/order-feed';
import { invalidateVisitorFunnelCache } from './visitor-behavior';

const logger = createLogger('saas-api:order-feed');

interface OrderDb {
  dialect?: string;
  prepare(sql: string): {
    get(...params: unknown[]): any;
    all(...params: unknown[]): any[];
    run(...params: unknown[]): unknown;
  };
}

/**
 * Store order-feed ingest: POST /api/analytics/order-events
 *
 * Mounted behind serverToServerAuth (staff JWT or write-permission
 * API key — never the public widget token) + the tenant guard, so
 * the tenant always comes from the verified credential; a tenant id
 * in the body is ignored. Body: { orderId, amount, currency,
 * status?, itemCount?, occurredAt?, source?, leadId? }.
 *
 * Per-type gate: a known booking/SaaS workspace is refused here as
 * well as in the funnel summary, so "bought" data cannot even be
 * recorded for a clinic/SaaS tenant. Unknown/store kinds ingest.
 * JWT callers must be staff-or-above (the tenant guard has already
 * refreshed req.user.role from the database); viewers are read-only.
 */
export function createOrderFeedRoutes(db: OrderDb): Router {
  const router = Router();
  router.post('/', (req: Request, res: Response) => {
    const tenantId = req.tenantId;
    if (!tenantId) return res.status(403).json({ error: 'Tenant context required' });
    if (req.user && !(req as any).apiKeyAuth) {
      const role = (req.user as any).role;
      if (!['owner', 'admin', 'support_agent'].includes(role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
    }
    const kind = resolveTenantBusinessKind(db, tenantId);
    if (!kindMayRecordOrders(kind)) {
      return res.status(422).json({
        error: 'Order feed is for store businesses; this workspace is not set up as a store, so orders are not recorded for it.',
        code: 'ORDER_FEED_NOT_FOR_BUSINESS_TYPE',
        businessKind: kind,
      });
    }
    const result = validateOrderEvent(req.body, tenantId);
    if (!result.ok) {
      return res.status(400).json({ error: result.error, ...(result.field ? { field: result.field } : {}) });
    }
    try {
      const outcome = recordOrderEvent(db, tenantId, result.event);
      if (outcome.recorded) invalidateVisitorFunnelCache(tenantId);
      return res.status(outcome.duplicate ? 200 : 202).json({
        recorded: outcome.recorded,
        duplicate: outcome.duplicate,
        status: result.event.status,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Order feed ingest failed');
      return res.status(500).json({ error: 'Failed to record order event' });
    }
  });
  return router;
}
