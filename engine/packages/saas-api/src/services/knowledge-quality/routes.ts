/**
 * Team 4 — P0 Phase 1 routes (NOT yet wired into saas-api index.ts).
 *
 * Deliberately a standalone factory so this slice does not touch the hot
 * files other teams are editing (index.ts / chat.ts / admin-activation.ts).
 * Wiring is three lines, specified in the Team 4 report:
 *   app.use('/api/knowledge-quality', authMiddleware, requireTenant,
 *           createKnowledgeQualityRoutes(db, { kbWriter, ownerGate }));
 * ownerGate must be the existing adminOrOwner(tenantRepo) middleware so only
 * the tenant owner/admin sees gaps and can approve KB writes.
 */
import { Router, Request, Response, NextFunction } from 'express';
import {
  QualityDb,
  KbWriter,
  rankedKnowledgeGaps,
  qualitySummary,
  conversationQuality,
  draftKbSuggestion,
  approveKbSuggestion,
  dismissKbSuggestion,
} from './knowledge-quality-store';
import {
  QualityAsyncDb,
  rankedKnowledgeGapsAsync,
  qualitySummaryAsync,
  conversationQualityAsync,
  draftKbSuggestionAsync,
  approveKbSuggestionAsync,
  dismissKbSuggestionAsync,
} from './knowledge-quality-store';


export interface KnowledgeQualityRouteDeps {
  /** Existing KB document pipeline writer; called only on owner approval. */
  kbWriter: KbWriter;
  /** adminOrOwner(tenantRepo) from middleware/roles. */
  ownerGate: (req: Request, res: Response, next: NextFunction) => void;
}

function tenantIdOf(req: Request): string | null {
  const id = (req as any).tenantId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export function createKnowledgeQualityRoutes(
  db: QualityDb,
  deps: KnowledgeQualityRouteDeps,
): Router {
  const router = Router();
  router.use(deps.ownerGate);

  // Ranked knowledge gaps for the owner dashboard panel.
  router.get('/gaps', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const limit = Number(req.query.limit) || undefined;
    res.json({ gaps: rankedKnowledgeGaps(db, tenantId, { limit }) });
  });

  // One-click draft suggestion for a gap. Never writes the KB.
  router.post('/gaps/:clusterId/draft', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      res.status(201).json(draftKbSuggestion(db, tenantId, req.params.clusterId));
    } catch {
      res.status(404).json({ error: 'Knowledge gap not found' });
    }
  });

  // Owner approval — the only KB-writing route. Owner answer is mandatory.
  router.post('/suggestions/:id/approve', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const ownerAnswer = typeof req.body?.answer === 'string' ? req.body.answer : '';
    if (ownerAnswer.trim().length < 3) {
      return res
        .status(400)
        .json({ error: 'Write the answer first — nothing is added to your knowledge base without it.' });
    }
    try {
      const result = await approveKbSuggestion(db, {
        tenantId,
        suggestionId: req.params.id,
        ownerAnswer,
        kbWriter: deps.kbWriter,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('not found')) return res.status(404).json({ error: 'Suggestion not found' });
      if (msg.includes('not active')) return res.status(409).json({ error: 'Suggestion already handled' });
      if (err?.code === 'PLAN_LIMIT_EXCEEDED') {
        return res.status(402).json({
          error: msg,
          code: 'PLAN_LIMIT_EXCEEDED',
          metric: err.metric,
          plan: err.plan,
          limit: err.limit,
          current: err.current,
          upgradeUrl: '/dashboard/billing',
        });
      }
      res.status(500).json({ error: 'Failed to apply suggestion' });
    }
  });

  router.post('/suggestions/:id/dismiss', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      dismissKbSuggestion(db, tenantId, req.params.id);
      res.json({ success: true });
    } catch {
      res.status(404).json({ error: 'Suggestion not found' });
    }
  });

  // Weekly quality summary + worst conversations.
  router.get('/quality/summary', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const days = Number(req.query.days) || undefined;
    res.json(qualitySummary(db, tenantId, { days }));
  });

  // Per-chat quality badge.
  router.get('/quality/conversations/:conversationId', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const quality = conversationQuality(db, tenantId, req.params.conversationId);
    if (!quality) return res.status(404).json({ error: 'Conversation quality not found' });
    res.json(quality);
  });

  return router;
}

/**
 * Async-pool twin of createKnowledgeQualityRoutes — the factory the
 * production wiring must use (asyncDb). Still UNWIRED: mount only behind
 * knowledgeQualityEnabled() + authMiddleware + requireTenant + ownerGate:
 *   if (knowledgeQualityEnabled()) app.use('/api/knowledge-quality',
 *     authMiddleware, requireTenant,
 *     createKnowledgeQualityRoutesAsync(asyncDb, { kbWriter, ownerGate }));
 * Every handler is tenant-scoped via req.tenantId; a store error becomes
 * a 500/404 JSON, never a thrown request or another tenant's data.
 */
export function createKnowledgeQualityRoutesAsync(
  db: QualityAsyncDb,
  deps: KnowledgeQualityRouteDeps,
): Router {
  const router = Router();
  router.use(deps.ownerGate);

  router.get('/gaps', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const limit = Number(req.query.limit) || undefined;
      res.json({ gaps: await rankedKnowledgeGapsAsync(db, tenantId, { limit }) });
    } catch {
      res.status(500).json({ error: 'Failed to load knowledge gaps' });
    }
  });

  router.post('/gaps/:clusterId/draft', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      res.status(201).json(await draftKbSuggestionAsync(db, tenantId, req.params.clusterId));
    } catch {
      res.status(404).json({ error: 'Knowledge gap not found' });
    }
  });

  router.post('/suggestions/:id/approve', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const ownerAnswer = typeof req.body?.answer === 'string' ? req.body.answer : '';
    if (ownerAnswer.trim().length < 3) {
      return res
        .status(400)
        .json({ error: 'Write the answer first — nothing is added to your knowledge base without it.' });
    }
    try {
      const result = await approveKbSuggestionAsync(db, {
        tenantId,
        suggestionId: req.params.id,
        ownerAnswer,
        kbWriter: deps.kbWriter,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('not found')) return res.status(404).json({ error: 'Suggestion not found' });
      if (msg.includes('not active')) return res.status(409).json({ error: 'Suggestion already handled' });
      if (err?.code === 'PLAN_LIMIT_EXCEEDED') {
        return res.status(402).json({
          error: msg,
          code: 'PLAN_LIMIT_EXCEEDED',
          metric: err.metric,
          plan: err.plan,
          limit: err.limit,
          current: err.current,
          upgradeUrl: '/dashboard/billing',
        });
      }
      res.status(500).json({ error: 'Failed to apply suggestion' });
    }
  });

  router.post('/suggestions/:id/dismiss', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      await dismissKbSuggestionAsync(db, tenantId, req.params.id);
      res.json({ success: true });
    } catch {
      res.status(404).json({ error: 'Suggestion not found' });
    }
  });

  router.get('/quality/summary', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const days = Number(req.query.days) || undefined;
      res.json(await qualitySummaryAsync(db, tenantId, { days }));
    } catch {
      res.status(500).json({ error: 'Failed to load quality summary' });
    }
  });

  router.get('/quality/conversations/:conversationId', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const quality = await conversationQualityAsync(db, tenantId, req.params.conversationId);
      if (!quality) return res.status(404).json({ error: 'Conversation quality not found' });
      res.json(quality);
    } catch {
      res.status(500).json({ error: 'Failed to load conversation quality' });
    }
  });

  return router;
}
