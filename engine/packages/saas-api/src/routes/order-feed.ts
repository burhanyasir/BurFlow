import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  kindMayRecordOrders,
  recordOrderEvent,
  resolveTenantBusinessKind,
  testOrderIgnoredReason,
  validateOrderEvent,
} from '../services/order-feed';
import { invalidateVisitorFunnelCache } from './visitor-behavior';
import { mapShopifyOrderPayload } from '../services/shopify-order-bridge';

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
 * status?, itemCount?, occurredAt?, source?, leadId?, sessionKey? }
 * (sessionKey = optional opaque widget session key captured at
 * checkout; hashed tenant-scoped, never stored raw).
 *
 * Per-type gate: a known booking/SaaS workspace is refused here as
 * well as in the funnel summary, so "bought" data cannot even be
 * recorded for a clinic/SaaS tenant. Unknown/store kinds ingest.
 * JWT callers must be staff-or-above (the tenant guard has already
 * refreshed req.user.role from the database); viewers are read-only.
 * A counted payload marked `test: true` is acknowledged as ignored
 * (200, nothing recorded) so testing the connection never inflates
 * Bought; its refund/cancel still records to clean up a test order
 * recorded before that guard.
 */
export function createOrderFeedRoutes(db: OrderDb): Router {
  const router = Router();
  const handle = (req: Request, res: Response, body: unknown) => {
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
    // After the per-type gate (clinic/SaaS still get 422), before
    // validation: a counted test order is acknowledged, not
    // recorded and not a 400 for missing amount/currency.
    const testReason = testOrderIgnoredReason(body);
    if (testReason) {
      return res.status(200).json({ recorded: false, duplicate: false, ignored: true, reason: testReason });
    }
    const result = validateOrderEvent(body, tenantId);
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
  };
  router.post('/', (req: Request, res: Response) => handle(req, res, req.body));
  // Shopify bridge: same auth/gate/storage, raw Shopify order JSON
  // mapped server-side (see services/shopify-order-bridge). Not a
  // native Shopify webhook receiver — the owner's automation still
  // forwards with the write key; no checkout/payment handling.
  router.post('/shopify', (req: Request, res: Response) => {
    // Same per-type gate before even an ignored acknowledgement, so
    // a booking/SaaS workspace gets the same 422 as the plain feed.
    if (req.tenantId && !kindMayRecordOrders(resolveTenantBusinessKind(db, req.tenantId))) {
      return res.status(422).json({
        error: 'Order feed is for store businesses; this workspace is not set up as a store, so orders are not recorded for it.',
        code: 'ORDER_FEED_NOT_FOR_BUSINESS_TYPE',
      });
    }
    const mapped = mapShopifyOrderPayload(req.body, req.header('x-shopify-topic'));
    if (!mapped.ok) {
      return res.status(400).json({ error: mapped.error, ...(mapped.field ? { field: mapped.field } : {}) });
    }
    if (mapped.ignored) {
      return res.status(200).json({ recorded: false, duplicate: false, ignored: true, reason: mapped.reason });
    }
    return handle(req, res, mapped.body);
  });
  return router;
}
