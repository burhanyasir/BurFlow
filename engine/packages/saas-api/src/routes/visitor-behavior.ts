import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  getVisitorFunnelSummary,
  recordVisitorEvents,
  validateVisitorBatch,
} from '../services/visitor-behavior';

const logger = createLogger('saas-api:visitor-behavior');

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
    try {
      return res.json(getVisitorFunnelSummary(
        db, tenantId, Number.isFinite(days) ? days : 30, new Date(), { compare },
      ));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Visitor funnel summary failed');
      return res.status(500).json({ error: 'Failed to load visitor funnel' });
    }
  };
}
