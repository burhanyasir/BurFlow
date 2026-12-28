import { Router, Request, Response } from 'express';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { getActionInbox, getActionInboxAsync } from '../services/action-inbox';
import { staffOrAbove } from '../middleware/roles';

const logger = createLogger('saas-api:action-inbox');

/**
 * Unified Action Inbox for the dashboard bell. Mounted behind auth +
 * tenantGuard in index.ts; the tenant always comes from the verified
 * token (req.tenantId), never from the query string.
 */
export function createActionInboxRoutes(db: any, asyncDb?: AsyncSqlDatabase | null): Router {
  const router = Router();
  // Handoff/lead PII queue: staff and above, not viewer.
  router.get('/', staffOrAbove(), async (req: Request, res: Response) => {
    const tenantId = req.tenantId;
    if (!tenantId) return res.status(403).json({ error: 'Tenant context required' });
    try {
      const limit = Number(req.query.limit);
      const options = { limit: Number.isFinite(limit) ? limit : undefined };
      // lat0232: pool when wired (30s bell poll must not freeze
      // visitors on the sync bridge); exact sync fallback otherwise.
      return res.json(asyncDb
        ? await getActionInboxAsync(asyncDb, tenantId, options)
        : getActionInbox(db, tenantId, options));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Action inbox failed');
      return res.status(500).json({ error: 'Failed to load action inbox' });
    }
  });
  return router;
}
