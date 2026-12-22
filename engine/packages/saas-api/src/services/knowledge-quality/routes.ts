/**
 * Team 4 — P0 Phase 1 routes. Wired DARK by Team 8 (2026-12-21):
 * index.ts mounts the async factory via services/knowledge-quality/
 * wiring.ts only when BURFLOW_KNOWLEDGE_QUALITY is ON and the async
 * pool exists, behind auth + tenantGuard with adminOrOwner(tenantRepo)
 * as ownerGate — only the tenant owner/admin sees gaps and can approve
 * KB writes. Flag OFF (default) mounts nothing: these routes 404.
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

/** Path ids are system-generated UUIDs (36 chars). Anything far longer is
 *  not a real id: 404 with the same shape as not-found, before any DB
 *  work, instead of sending an unbounded string into an indexed lookup
 *  (and echoing it back on draft/approve). 128 leaves generous headroom
 *  for non-UUID ids other writers may have stored. */
const MAX_ID_PARAM_LENGTH = 128;

function idParam(req: Request, name: string): string | null {
  const value = req.params[name];
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_PARAM_LENGTH
    ? value
    : null;
}

/** Single finite numeric query value, else undefined (store default).
 *  `Number(raw) || undefined` also swallowed an explicit 0, so limit=0 /
 *  days=0 silently became the default page/window instead of reaching
 *  the store clamp minimum; array/object query shapes (?limit[]=1)
 *  likewise fall back to the default rather than NaN. */
function numericQueryParam(req: Request, name: string): number | undefined {
  const raw = req.query[name];
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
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
    try {
      const limit = numericQueryParam(req, 'limit');
      res.json({ gaps: rankedKnowledgeGaps(db, tenantId, { limit }) });
    } catch {
      res.status(500).json({ error: 'Failed to load knowledge gaps' });
    }
  });

  // One-click draft suggestion for a gap. Never writes the KB.
  router.post('/gaps/:clusterId/draft', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const clusterId = idParam(req, 'clusterId');
    if (!clusterId) return res.status(404).json({ error: 'Knowledge gap not found' });
    try {
      res.status(201).json(draftKbSuggestion(db, tenantId, clusterId));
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
    const suggestionId = idParam(req, 'id');
    if (!suggestionId) return res.status(404).json({ error: 'Suggestion not found' });
    try {
      const result = await approveKbSuggestion(db, {
        tenantId,
        suggestionId,
        ownerAnswer,
        kbWriter: deps.kbWriter,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('not found')) return res.status(404).json({ error: 'Suggestion not found' });
      if (msg.includes('not active')) return res.status(409).json({ error: 'Suggestion already handled' });
      if (err?.code === 'OWNER_ANSWER_TOO_LARGE') {
        return res.status(413).json({ error: msg, code: 'OWNER_ANSWER_TOO_LARGE', limit: err.limit, current: err.current });
      }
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
    const suggestionId = idParam(req, 'id');
    if (!suggestionId) return res.status(404).json({ error: 'Suggestion not found' });
    try {
      dismissKbSuggestion(db, tenantId, suggestionId);
      res.json({ success: true });
    } catch (err: any) {
      if (String(err?.message || '').includes('not active')) {
        return res.status(409).json({ error: 'Suggestion already handled' });
      }
      res.status(404).json({ error: 'Suggestion not found' });
    }
  });

  // Weekly quality summary + worst conversations.
  router.get('/quality/summary', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const days = numericQueryParam(req, 'days');
      res.json(qualitySummary(db, tenantId, { days }));
    } catch {
      res.status(500).json({ error: 'Failed to load quality summary' });
    }
  });

  // Per-chat quality badge.
  router.get('/quality/conversations/:conversationId', (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const conversationId = idParam(req, 'conversationId');
    if (!conversationId) return res.status(404).json({ error: 'Conversation quality not found' });
    try {
      const quality = conversationQuality(db, tenantId, conversationId);
      if (!quality) return res.status(404).json({ error: 'Conversation quality not found' });
      res.json(quality);
    } catch {
      res.status(500).json({ error: 'Failed to load conversation quality' });
    }
  });

  return router;
}

/**
 * Async-pool twin of createKnowledgeQualityRoutes — the factory the
 * production wiring uses (asyncDb), mounted by wiring.ts only behind
 * knowledgeQualityEnabled() + auth + tenantGuard + ownerGate
 * (adminOrOwner). Flag OFF / no pool = not mounted at all.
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
      const limit = numericQueryParam(req, 'limit');
      res.json({ gaps: await rankedKnowledgeGapsAsync(db, tenantId, { limit }) });
    } catch {
      res.status(500).json({ error: 'Failed to load knowledge gaps' });
    }
  });

  router.post('/gaps/:clusterId/draft', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const clusterId = idParam(req, 'clusterId');
      if (!clusterId) return res.status(404).json({ error: 'Knowledge gap not found' });
      res.status(201).json(await draftKbSuggestionAsync(db, tenantId, clusterId));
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
      const suggestionId = idParam(req, 'id');
      if (!suggestionId) return res.status(404).json({ error: 'Suggestion not found' });
      const result = await approveKbSuggestionAsync(db, {
        tenantId,
        suggestionId,
        ownerAnswer,
        kbWriter: deps.kbWriter,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('not found')) return res.status(404).json({ error: 'Suggestion not found' });
      if (msg.includes('not active')) return res.status(409).json({ error: 'Suggestion already handled' });
      if (err?.code === 'OWNER_ANSWER_TOO_LARGE') {
        return res.status(413).json({ error: msg, code: 'OWNER_ANSWER_TOO_LARGE', limit: err.limit, current: err.current });
      }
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
      const suggestionId = idParam(req, 'id');
      if (!suggestionId) return res.status(404).json({ error: 'Suggestion not found' });
      await dismissKbSuggestionAsync(db, tenantId, suggestionId);
      res.json({ success: true });
    } catch (err: any) {
      if (String(err?.message || '').includes('not active')) {
        return res.status(409).json({ error: 'Suggestion already handled' });
      }
      res.status(404).json({ error: 'Suggestion not found' });
    }
  });

  router.get('/quality/summary', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const days = numericQueryParam(req, 'days');
      res.json(await qualitySummaryAsync(db, tenantId, { days }));
    } catch {
      res.status(500).json({ error: 'Failed to load quality summary' });
    }
  });

  router.get('/quality/conversations/:conversationId', async (req: Request, res: Response) => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
    try {
      const conversationId = idParam(req, 'conversationId');
      if (!conversationId) return res.status(404).json({ error: 'Conversation quality not found' });
      const quality = await conversationQualityAsync(db, tenantId, conversationId);
      if (!quality) return res.status(404).json({ error: 'Conversation quality not found' });
      res.json(quality);
    } catch {
      res.status(500).json({ error: 'Failed to load conversation quality' });
    }
  });

  return router;
}
