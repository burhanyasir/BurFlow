import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { getActionInbox } from '../services/action-inbox';
import { staffOrAbove } from '../middleware/roles';

const logger = createLogger('saas-api:action-inbox');

/**
 * Unified Action Inbox for the dashboard bell. Mounted behind auth +
 * tenantGuard in index.ts; the tenant always comes from the verified
 * token (req.tenantId), never from the query string.
 */
export function createActionInboxRoutes(db: any): Router {
  const router = Router();
  // Handoff/lead PII queue: staff and above, not viewer.
  router.get('/', staffOrAbove(), (req: Request, res: Response) => {
    const tenantId = req.tenantId;
    if (!tenantId) return res.status(403).json({ error: 'Tenant context required' });
    try {
      const limit = Number(req.query.limit);
      return res.json(getActionInbox(db, tenantId, {
        limit: Number.isFinite(limit) ? limit : undefined,
      }));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Action inbox failed');
      return res.status(500).json({ error: 'Failed to load action inbox' });
    }
  });
  return router;
}
