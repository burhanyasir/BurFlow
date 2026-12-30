import { Router, Request, Response } from 'express';
import {
  UserRepository, TenantRepository, ConversationRepository, Conversation,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  SessionNote, INDEXED_KB_DOCUMENT_STATUSES, PROCESSING_KB_DOCUMENT_STATUSES, normalizePlanId,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { parsePagination, requireJsonObject, validationError, validateRequiredString, validateRequiredEnum, validateUUID } from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import { createTtlCache } from '../utils/ttl-cache';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { billingPeriodFromBody, approvalPeriodEnd } from '../utils/billing-period';
import { buildSessionSummary, aggregateAnalytics, computeConversationIntel, buildLeadSummary, buildFollowUpSummary, isFollowUpExcluded, isClosedPipelineLead, sortFollowUpQueue } from '../services/conversation-intel';
import type { KbJobQueue } from '../workers/kb-job-queue';
import { parseCrmFilter, hasCrmFilter, matchesCrmFilter } from '../services/lead-crm';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import { deleteKnowledgeEverywhere } from '../utils/knowledge-indexing';
import { resolveTenantBusinessKind, resolveTenantBusinessKindAsync, intentWordForKind } from '../services/order-feed';
import { isConfiguredOwnerEmail } from '../utils/owner-email';
import { scanTenantConversations, messagesByConversationChunkedWithCoverage, CONVERSATION_SCAN_BOUND } from '../services/conversation-scan';
import { claimHeavyScan } from '../services/heavy-scan-budget';
import { publicImageUrl } from '../utils/branding-validation';
import { isPublicHttpUrl, publicHttpUrl } from '../utils/website-url';

const logger = createLogger('saas-api:admin');

/**
 * Visitor-behavior rows carry a hashed ephemeral session id for aggregate
 * counting. It must never surface in the admin log viewer, where it would
 * turn an aggregate signal into a per-visitor trail — strip it (and any
 * raw session key, defensively) from log properties before responding.
 */
export function redactLogProperties(properties: unknown): unknown {
  if (typeof properties === 'string') {
    try {
      return redactLogProperties(JSON.parse(properties));
    } catch {
      return properties;
    }
  }
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    return properties;
  }
  const { sessionHash: _sessionHash, sessionKey: _sessionKey, ...rest } =
    properties as Record<string, unknown>;
  return rest;
}

/** 15s TTL cache for the session list + analytics — the dashboard polls at 15s. */
const SESSIONS_CACHE_TTL_MS = 15_000;
const sessionsCache = createTtlCache<unknown>(SESSIONS_CACHE_TTL_MS);
const analyticsCache = createTtlCache<unknown>(SESSIONS_CACHE_TTL_MS);
// security97: tenant deletion drops its cached session/analytics payloads.
registerTenantDeletionCacheClearer((tenantId) => {
  sessionsCache.deletePrefix(`${tenantId}|`);
  analyticsCache.deletePrefix(`analytics:${tenantId}`);
});

/**
 * Bounded analytics scan (sup0432): paged newest-first to
 * CONVERSATION_SCAN_BOUND instead of page 1 at 500 only, which
 * silently capped every aggregate past 500 chats while the
 * `sampled` flag it did return was never rendered. Past the bound,
 * `sampled`/`truncated` say so and the dashboard banners it.
 */
export const ANALYTICS_SCAN_LIMIT = CONVERSATION_SCAN_BOUND;
function listRecentTenantConversations(
  repo: ConversationRepository, tenantId: string,
): { conversations: Conversation[]; total: number; sampled: boolean; truncated: boolean } {
  return scanTenantConversations(repo, tenantId);
}

// Conversation status mixes the engine lifecycle (active/ended/escalated) with
// the CRM pipeline statuses the detail page lets agents set (new/working/
// qualified/won/lost). Accept both so the status PUT never 400s on a valid
// agent action.
const VALID_SESSION_STATUSES = ['active', 'ended', 'escalated', 'new', 'working', 'qualified', 'won', 'lost'] as const;

function sessionTimeline(conversation: any, messages: any[], notes: SessionNote[], handoff: any) {
  const events: any[] = messages.map((m: any) => ({
    type: 'message' as const,
    role: m.role,
    content: m.content,
    createdAt: m.createdAt || m.sequenceNumber,
    actor: m.role === 'user' ? 'Visitor' : 'Assistant',
  }));
  if (handoff) {
    events.push({
      type: 'handoff' as const,
      status: handoff.status,
      visitorEmail: handoff.visitorEmail,
      createdAt: handoff.createdAt,
      actor: 'System',
      content: 'Visitor requested a human agent',
    });
  }
  // dash1253: lastTakeoverAt survives release, so the takeover
  // event stays on the timeline after the chat is handed back.
  const takeoverAt = conversation.lastTakeoverAt || conversation.takeoverAt;
  if (takeoverAt) {
    events.push({
      type: 'takeover' as const,
      createdAt: takeoverAt,
      actor: conversation.assignedAgentId || 'Agent',
      content: 'Human agent took over the conversation',
    });
  }
  for (const n of notes) {
    events.push({ type: 'note' as const, createdAt: n.createdAt, actor: n.authorName, content: n.content });
  }
  return events.sort((a: any, b: any) =>
    new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );
}

export function createAdminRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  conversationRepo: ConversationRepository,
  usageRepo: UsageRepository,
  kbRepo: KnowledgeBaseRepository,
  docRepo: KbDocumentRepository,
  apiKeyRepo: ApiKeyRepository,
  analyticsRepo: AnalyticsRepository,
  subRepo: SubscriptionRepository,
  messageRepo: MessageRepository,
  leadRepo: LeadRepository,
  handoffReqRepo: HandoffRequestRepository,
  kbJobQueue?: KbJobQueue,
  knowledgeDeps?: { primaryDb: SqlDatabase; knowledgeDb?: SqlDatabase; asyncDb?: AsyncSqlDatabase | null },
): Router {
  const router = Router();
  // Per-kind owner wording (intentLabel parity): resolve from the raw
  // db when wired; absent = unknown = recorded-data rescue wording.
  const kindOf = (tenantId: string) => knowledgeDeps?.primaryDb
    ? resolveTenantBusinessKind(knowledgeDeps.primaryDb as any, tenantId)
    : 'unknown' as const;

  // Workspace owner OR admin (DB role wins). Previously tenant-owner
  // only, which 403'd invited admins on Home/Results/Knowledge/Leads
  // even though the UI shows those pages to admins.
  const adminOnly = adminOrOwner(tenantRepo, knowledgeDeps?.asyncDb);

  // Admin lead reads (sup1232, hunt1153 residual): GET /leads (CRM
  // scan 50 pages x 1000, plain findByTenant page, qualifiedTotal
  // x2) and GET /followups (scanAllLeadsPaged 50k) still paged sync
  // on the bridge even though prod wires asyncDb here via
  // knowledgeDeps and searchLeadsAsync exists since sup1032 — an
  // owner opening Lead Inbox/follow-ups froze every visitor. Same
  // seam shape as routes/leads.ts: pool only when asyncDb get+query
  // twins AND the repo twin exist, exact sync fallback otherwise
  // (plain list keeps findByTenant there; on the pool it rides
  // searchLeadsAsync, whose no-filter SQL/order is findByTenant's,
  // maxLimit raised to this route's 200 ceiling). A pool error
  // lands in the handler catch (500), never a sync retry.
  // enrichLeadsBatched + kind resolved on these two routes ride
  // the pool since hunt1353 (below); kindOf's other callers
  // (sessions list/detail) stay sync — residual, not claimed.
  const asyncDb = knowledgeDeps?.asyncDb;
  const leadSearchOnPool = () => !!(asyncDb
    && typeof (asyncDb as any).get === 'function'
    && typeof (asyncDb as any).query === 'function'
    && typeof leadRepo.searchLeadsAsync === 'function');
  const searchLeads = async (
    tenantId: string,
    params: Parameters<LeadRepository['searchLeads']>[1],
  ) => (leadSearchOnPool()
    ? leadRepo.searchLeadsAsync(asyncDb!, tenantId, params)
    : leadRepo.searchLeads(tenantId, params));
  // Async twin of scanAllLeadsPaged (lead-crm): identical page
  // size, 50-page cap, break condition and truncated flag, driven
  // by the seam above so the fallback pages sync exactly as before.
  const scanAllLeads = async (tenantId: string) => {
    const all: Awaited<ReturnType<typeof searchLeads>>['leads'] = [];
    let total = 0;
    for (let page = 1; page <= 50; page++) {
      const result = await searchLeads(tenantId, { page, limit: 1000, maxLimit: 1000 });
      total = result.total;
      all.push(...result.leads);
      if (!result.leads.length || all.length >= total) break;
    }
    return { leads: all, total, truncated: total > all.length };
  };
  // Lead enrichment + business kind (hunt1353, lat1232 residual):
  // enrichLeadsBatched's three batch reads (up to 200 leads x 500
  // messages a page) and kindOf still ran sync on the bridge, and
  // /followups resolved the kind once PER lead. Same seam shape:
  // pool only when asyncDb get+query AND all three batch twins
  // exist, exact sync fallback otherwise (partial pool included);
  // kind resolved once per request. An enrich pool error lands in
  // the handler catch (500), never a sync retry; a kind pool
  // failure keeps the twin's honest-'unknown' verdict, like the
  // sync unreadable-table path (leads.ts precedent).
  const enrichOnPool = () => !!(asyncDb
    && typeof (asyncDb as any).get === 'function'
    && typeof (asyncDb as any).query === 'function'
    && typeof conversationRepo.findByIdsAsync === 'function'
    && typeof conversationRepo.findBySessionsAsync === 'function'
    && typeof messageRepo.listByConversationsAsync === 'function');
  const resolveKind = async (tenantId: string) => (enrichOnPool()
    ? resolveTenantBusinessKindAsync(asyncDb as any, tenantId)
    : kindOf(tenantId));

  // Cross-tenant platform operations (listing every tenant, activating any
  // tenant's plan) are NOT workspace-admin actions: every fresh signup owns
  // their own tenant, so adminOnly above would let any customer enumerate
  // all tenants/owner emails and grant themselves a paid plan. These routes
  // require the platform-owner panel identity instead — role + panel claims
  // plus the configured OWNER_EMAIL, mirroring owner-admin.ts. Fail closed
  // when OWNER_EMAIL is unset. The supported owner surface is /api/owner/*;
  // these legacy paths stay gated rather than silently open.
  const platformOwnerOnly = (req: Request, res: Response, next: Function) => {
    const user: any = req.user;
    if (
      !user || user.role !== 'owner' || user.panel !== 'owner' ||
      !isConfiguredOwnerEmail(user.email)
    ) {
      return res.status(403).json({ error: 'Owner panel access required' });
    }
    next();
  };

  router.get('/overview', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const convs = conversationRepo.listByTenant(
        tenantId, 1, 1, undefined, undefined, { includeLastMessage: false },
      ); // security91: count only
      // dash2153: the newest usage record (period DESC, limit 1) is
      // NOT the current month for a workspace inactive this month,
      // and it is not a total either — last month's numbers were
      // shipped as totalMessages/totalTokens/current usage, and a
      // future-period row would have won outright. Name the window:
      // total* is the exact all-time sum through the current month,
      // currentMonth* / usage cover usagePeriod only (0 / null when
      // this month has no record yet; the read mints nothing).
      const usagePeriod = new Date().toISOString().slice(0, 7);
      const currentUsage = usageRepo.findByPeriod(tenantId, usagePeriod);
      const usageTotals = usageRepo.getTotals(tenantId, usagePeriod);
      const kbs = kbRepo.listByTenant(tenantId);
      res.json({
        totalConversations: convs.total,
        totalMessages: usageTotals.messagesUsed,
        totalTokens: usageTotals.tokensUsed,
        currentMonthMessages: currentUsage?.messagesUsed || 0,
        currentMonthTokens: currentUsage?.tokensUsed || 0,
        usagePeriod,
        totalKnowledgeBases: kbs.length,
        totalDocuments: kbs.reduce((sum: number, kb: any) => sum + (kb.documentCount || 0), 0),
        usage: currentUsage || null,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Admin overview failed');
      res.status(500).json({ error: 'Failed to fetch overview' });
    }
  });

  router.get('/analytics', adminOnly, (req: Request, res: Response) => {
    try {
      // Tenant-scoped 15s cache — the dashboard polls this endpoint every 15s.
      const cacheKey = `analytics:${req.tenantId}`;
      const cached = analyticsCache.get(cacheKey);
      if (cached !== undefined) {
        return res.json(cached);
      }

      const { conversations, total, sampled, truncated } =
        listRecentTenantConversations(conversationRepo, req.tenantId!);
      const { messages: messagesByConv, messageCappedConversations, perConversationMessageLimit } =
        messagesByConversationChunkedWithCoverage(messageRepo, conversations.map(c => c.id), 500, req.tenantId!);
      const leadsBySession = leadRepo.findBySessions(
        req.tenantId!, conversations.map(c => c.sessionId));
      const entries = conversations.map(conv => ({
        conversation: conv,
        messages: messagesByConv.get(conv.id) || [],
        lead: leadsBySession.get(conv.sessionId) || null,
      }));
      const payload = {
        ...aggregateAnalytics(entries),
        scannedConversations: conversations.length,
        totalConversations: total,
        sampled,
        truncated,
        // dash1232: chats past the per-conversation message window.
        messageCappedConversations,
        perConversationMessageLimit,
      };
      analyticsCache.set(cacheKey, payload);
      res.json(payload);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Analytics query failed');
      res.status(500).json({ error: 'Failed to query analytics' });
    }
  });

  router.get('/users', adminOnly, (req: Request, res: Response) => {
    try {
      const { page, limit } = parsePagination(req.query as any, { limit: 20, maxLimit: 100 });
      const tenant = tenantRepo.findById(req.tenantId!);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const owner = userRepo.findById(tenant.ownerId);
      if (!owner) return res.status(404).json({ error: 'Owner not found' });
      // Never serialize credential material (password hash, verification /
      // reset tokens) — allowlist the public profile fields only.
      const safeOwner = {
        id: owner.id,
        email: owner.email,
        name: owner.name,
        // security135: never hand a legacy private-host avatar to a
        // tenant admin's browser for auto-load.
        avatarUrl: publicImageUrl(owner.avatarUrl) ?? null,
        emailVerified: owner.emailVerified,
        createdAt: owner.createdAt,
        updatedAt: owner.updatedAt,
      };
      res.json({ users: [safeOwner], total: 1, page, limit });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Admin users fetch failed');
      res.status(500).json({ error: 'Failed to fetch users' });
    }
  });

  router.get('/subscription', adminOnly, (req: Request, res: Response) => {
    try {
      const sub = subRepo.findByTenant(req.tenantId!);
      res.json({ subscription: sub || { plan: 'free', status: 'active', tenantId: req.tenantId } });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Subscription fetch failed');
      res.status(500).json({ error: 'Failed to fetch subscription' });
    }
  });

  const VALID_MANUAL_PLANS = ['free', 'starter', 'pro', 'professional', 'advanced', 'enterprise'];

  router.post('/billing/activate', platformOwnerOnly, (req: Request, res: Response) => {
    try {
      const { plan, tenantId: targetTenantId } = req.body;
      if (!plan || !VALID_MANUAL_PLANS.includes(plan)) {
        return res.status(400).json({ error: `Invalid plan. Must be one of: ${VALID_MANUAL_PLANS.join(', ')}` });
      }
      const billingPeriod = billingPeriodFromBody(req.body);
      if (!billingPeriod) {
        return res.status(400).json({ error: 'Invalid billingPeriod. Must be month or year' });
      }
      const tid = targetTenantId || req.tenantId!;
      if (!tenantRepo.findById(tid)) return res.status(404).json({ error: 'Tenant not found' });
      const now = new Date().toISOString();
      const periodEnd = approvalPeriodEnd(billingPeriod);
      const normalizedPlan = normalizePlanId(plan);
      if (!subRepo.findByTenant(tid)) subRepo.init(tid, 'free');
      subRepo.update(tid, {
        plan: normalizedPlan as any,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        trialEnd: null,
        cancelledAt: null,
      });
      tenantRepo.update(tid, { plan: normalizedPlan as any, subscriptionStatus: 'active', subscriptionPeriodEnd: periodEnd });
      createContextLogger(logger).info({ tenantId: tid, plan: normalizedPlan }, 'Manual plan activation');
      res.json({ ok: true, plan: normalizedPlan, status: 'active', billingPeriod, periodEnd });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Manual activation failed');
      res.status(500).json({ error: 'Failed to activate plan' });
    }
  });

  router.get('/tenants', platformOwnerOnly, (_req: Request, res: Response) => {
    try {
      const page = Math.max(1, Number(_req.query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(_req.query.limit) || 50));
      const result = subRepo.list(page, limit);
      const tenants = result.subscriptions.map(s => {
        const tenant = tenantRepo.findById(s.tenantId);
        const owner = tenant ? userRepo.findById(tenant.ownerId) : null;
        return {
          tenantId: s.tenantId,
          tenantName: tenant?.name || 'Unknown',
          ownerEmail: owner?.email || 'Unknown',
          plan: s.plan,
          status: s.status,
          currentPeriodEnd: s.currentPeriodEnd,
        };
      });
      res.json({ tenants, total: result.total, page, limit });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Tenant list failed');
      res.status(500).json({ error: 'Failed to list tenants' });
    }
  });

  router.get('/api-keys', adminOnly, (req: Request, res: Response) => {
    try {
      const keys = apiKeyRepo.findByTenant(req.tenantId!);
      res.json({ apiKeys: keys.map(k => ({ id: k.id, label: k.label, keyPrefix: k.keyPrefix, role: k.role, lastUsedAt: k.lastUsedAt, createdAt: k.createdAt })) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'API keys fetch failed');
      res.status(500).json({ error: 'Failed to fetch API keys' });
    }
  });

  router.get('/logs', adminOnly, (req: Request, res: Response) => {
    try {
      const { page, limit } = parsePagination(req.query as any, { limit: 20, maxLimit: 100 });
      const result = analyticsRepo.query(req.tenantId!, undefined, undefined, undefined, page, limit);
      res.json({ ...result, events: result.events.map(e => ({
        id: e.id, event: e.event, properties: redactLogProperties(e.properties), occurredAt: e.occurredAt,
      })) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Logs fetch failed');
      res.status(500).json({ error: 'Failed to fetch logs' });
    }
  });

  router.get('/knowledge/monitoring', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const stats = docRepo.countByStatus(tenantId);
      const kbs = kbRepo.listByTenant(tenantId);
      const totalChunks = kbs.reduce((sum: number, kb: any) => sum + (kb.totalChunks || 0), 0);
      const embeddingProgress = stats.total > 0 ? stats.published / stats.total : 0;
      res.json({
        totalDocuments: stats.total,
        indexedDocuments: stats.published,
        failedDocuments: stats.failed,
        processingDocuments: stats.processing,
        queuedDocuments: stats.queued,
        totalChunks: stats.totalChunks || totalChunks,
        websiteDocuments: stats.websiteDocuments,
        embeddingProgress,
        knowledgeBases: kbs.length,
        coveragePercent: Math.round(embeddingProgress * 100),
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Knowledge monitoring failed');
      res.status(500).json({ error: 'Failed to fetch knowledge monitoring' });
    }
  });

  router.get('/knowledge/embedding-status', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const kbs = kbRepo.listByTenant(tenantId);
      const docs = docRepo.listByTenant(tenantId);
      const publishedDocs = docs.filter(d => (INDEXED_KB_DOCUMENT_STATUSES as readonly string[]).includes(d.status));
      const lastPublished = publishedDocs.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
      res.json({
        embeddingModel: process.env.EMBEDDING_MODEL || 'default',
        activeChunks: kbs.reduce((sum: number, kb: any) => sum + (kb.totalChunks || 0), 0),
        currentKnowledgeVersion: kbs.length,
        lastPublishedAt: lastPublished?.updatedAt || null,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Embedding status fetch failed');
      res.status(500).json({ error: 'Failed to fetch embedding status' });
    }
  });

  router.get('/knowledge/documents', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const limit = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10), 1), 200);
      const offset = Math.max(parseInt(String(req.query.offset || '0'), 10), 0);
      const status = req.query.status as string | undefined;
      const q = req.query.q as string | undefined;
      let allDocs = docRepo.listByTenant(tenantId);
      if (status) {
        // Tab names are buckets, not raw row statuses: 'published' (and its
        // 'completed'/'indexed' aliases) must include legacy scanner rows,
        // and 'processing' spans every in-flight ingestion status. Exact
        // matching here made scanned pages disappear from the Published
        // tab even though the stats counted them as indexed.
        const bucket: readonly string[] | null =
          status === 'published' || status === 'completed' || status === 'indexed'
            ? INDEXED_KB_DOCUMENT_STATUSES
            : status === 'processing'
              ? PROCESSING_KB_DOCUMENT_STATUSES
              : null;
        allDocs = bucket
          ? allDocs.filter(d => bucket.includes(d.status))
          : allDocs.filter(d => d.status === status);
      }
      if (q) {
        const lower = q.toLowerCase();
        allDocs = allDocs.filter(d => (d.filename && d.filename.toLowerCase().includes(lower)) || (d.sourceUrl && d.sourceUrl.toLowerCase().includes(lower)));
      }
      // security136: legacy private sourceUrls are dropped, not
      // handed back as clickable dashboard links.
      const docs = allDocs.slice(offset, offset + limit)
        .map(d => ({ ...d, sourceUrl: publicHttpUrl(d.sourceUrl) ?? null }));
      res.json({ documents: docs, total: allDocs.length, limit, offset });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to list documents');
      res.status(500).json({ error: 'Failed to list documents' });
    }
  });

  router.delete('/knowledge/documents/:documentId', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.documentId, 'documentId');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const { documentId } = req.params;
      const doc = docRepo.findById(documentId, req.tenantId!);
      if (!doc || doc.tenantId !== req.tenantId) return res.status(404).json({ error: 'Document not found' });
      if (knowledgeDeps?.primaryDb) {
        // Delete from EVERY store: kb_chunks/kb_documents plus the
        // pipeline snapshots/vectors/queue. Deleting only kb_chunks
        // let the document resurrect through the snapshot fallback
        // (and /search vectors) once durable chunks ran empty.
        deleteKnowledgeEverywhere({
          primaryDb: knowledgeDeps.primaryDb,
          knowledgeDb: knowledgeDeps.knowledgeDb || knowledgeDeps.primaryDb,
          tenantId: req.tenantId!,
          documentIds: [documentId],
          sourceUrls: doc.sourceUrl ? [doc.sourceUrl] : [],
          originalNames: doc.filename ? [doc.filename] : [],
          purgeCacheIfUnmatched: true,
        });
      } else {
        docRepo.deleteChunks(documentId, req.tenantId!);
        docRepo.updateStatus(documentId, 'deleted' as any, undefined, req.tenantId!);
      }
      import('../orchestrator/knowledge-base-db-provider')
        .then((m) => m.clearTenantKnowledgeCache(req.tenantId!))
        .catch(() => { /* cache TTL will expire */ });
      res.json({ status: 'deleted' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to delete document');
      res.status(500).json({ error: 'Failed to delete document' });
    }
  });

  // Retry a failed document. The dashboard sends
  // PATCH /knowledge/documents/:id { status: 'queued' }; the original
  // POST .../retry shape is kept as an alias. For a crawled page the
  // retry is real work: a crawl job is enqueued for its source URL
  // (durable queue, survives deploys). An uploaded document's content is
  // not retained server-side, so it cannot be reprocessed — say so with
  // a 409 instead of marking it queued and reporting fake success.
  const retryDocument = (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.documentId, 'documentId');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const { documentId } = req.params;
      const doc = docRepo.findById(documentId, req.tenantId!);
      if (!doc || doc.tenantId !== req.tenantId) return res.status(404).json({ error: 'Document not found' });
      // security136: never enqueue a crawl of a legacy private
      // sourceUrl stored before the write-side fence.
      if (!isPublicHttpUrl(doc.sourceUrl)) {
        return res.status(409).json({
          error: 'This document cannot be retried automatically because its content is not stored. Please upload it again.',
          code: 'RETRY_REQUIRES_REUPLOAD',
        });
      }
      if (!kbJobQueue) {
        return res.status(503).json({ error: 'Knowledge indexing is not available right now. Please try again shortly.' });
      }
      const job = kbJobQueue.enqueueCrawl({
        tenantId: req.tenantId!,
        websiteUrl: doc.sourceUrl,
        maxDepth: 1,
        maxPages: 5,
        payload: { retryDocumentId: documentId, partial: true, sweepStale: false },
      });
      docRepo.updateStatus(documentId, 'queued' as any, undefined, req.tenantId!);
      res.status(202).json({ status: 'queued', documentId, jobId: job.id });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to retry document');
      res.status(500).json({ error: 'Failed to retry document' });
    }
  };

  router.post('/knowledge/documents/:documentId/retry', adminOnly, retryDocument);

  router.patch('/knowledge/documents/:documentId', adminOnly, (req: Request, res: Response) => {
    const status = (req.body || {}).status;
    if (status !== 'queued') {
      return res.status(400).json({ error: "Only { status: 'queued' } (retry) is supported" });
    }
    return retryDocument(req, res);
  });

  router.get('/sessions', adminOnly, (req: Request, res: Response) => {
    try {
      const { page = '1', limit = '50' } = req.query as Record<string, string>;
      const pageNum = Math.max(1, parseInt(page, 10) || 1);
      const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
      // Cache key is tenant-scoped so reads never leak across tenants.
      const cacheKey = `${req.tenantId}|${pageNum}|${limitNum}`;
      const cached = sessionsCache.get(cacheKey);
      if (cached !== undefined) {
        return res.json(cached);
      }
      // security91: session intel is rebuilt from the transcript;
      // lastMessage is never read here.
      const result = conversationRepo.listByTenant(
        req.tenantId!, pageNum, limitNum, undefined, undefined,
        { includeLastMessage: false },
      );
      // Enrich each conversation with intelligence derived from its stored
      // transcript + captured lead so the dashboard's hasIntel gate passes and
      // persona/funnel/buying-intent fields render real values.
      // security94: tenant-scoped batch load — a planted
      // cross-tenant row inside this tenant's conversation must
      // not flip its session intel (security92 pattern).
      const messagesByConv = messageRepo.listByConversations(
        result.conversations.map(c => c.id), 500, req.tenantId!);
      const leadsBySession = leadRepo.findBySessions(
        req.tenantId!, result.conversations.map(c => c.sessionId));
      const kind = kindOf(req.tenantId!);
      const sessions = result.conversations.map(conv =>
        buildSessionSummary(
          conv, messagesByConv.get(conv.id) || [], leadsBySession.get(conv.sessionId) || null, kind));
      const payload = { sessions, total: result.total || 0, limit: limitNum, offset: (pageNum - 1) * limitNum };
      sessionsCache.set(cacheKey, payload);
      res.json(payload);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to list sessions');
      res.status(500).json({ error: 'Failed to list sessions' });
    }
  });

  router.get('/sessions/:id', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = conversationRepo.findById(req.params.id, req.tenantId);
      if (!conversation || conversation.tenantId !== req.tenantId) {
        return res.status(404).json({ error: 'Session not found' });
      }
      // security95: tenant-scoped transcript (detail + intel).
      const { messages } = messageRepo.listByConversation(conversation.id, 1, 500, req.tenantId!);

      // Build the turn transcript from stored messages. Per-turn intelligence
      // (polarity, strategy) is computed at runtime by the brain and not
      // persisted, so those fields default to neutral/empty values.
      const turns = (messages || []).map(m => ({
        role: m.role,
        content: m.content,
        message: m.role === 'user' ? m.content : '',
        response: m.role === 'assistant' ? m.content : '',
        polarity: 0,
        frustration: 0.1,
        urgency: 0.1,
        timestamp: new Date(m.createdAt).getTime(),
        metadata: m.safetyFlags && m.safetyFlags.length > 0 ? { safetyFlags: m.safetyFlags } : undefined,
      }));

      const notes = (conversation.notes || []).map(n => ({
        id: n.id,
        tenantId: conversation.tenantId,
        sessionId: conversation.id,
        author: n.authorName || n.authorId,
        message: n.content,
        createdAt: n.createdAt,
        updatedAt: n.createdAt,
      }));

      // Derive intelligence from the stored transcript + captured lead so the
      // detail page shows real funnel stage, buying intent, objections, and score.
      const lead = leadRepo.findBySession(req.tenantId!, conversation.sessionId);
      const kind = kindOf(req.tenantId!);
      const intel = computeConversationIntel(conversation, messages, lead, kind);
      // Score on a 0-10 scale: prefer the captured lead score when present,
      // otherwise a composite of buying intent + conversation depth.
      const score = lead
        ? Math.round(lead.leadScore / 10)
        : Math.min(10, (intel.buyingIntentDetected ? 3 : 0) + Math.min(intel.turnCount * 2, 7));
      const qualificationProgress = lead ? 'completed' : intel.turnCount >= 3 ? 'in_progress' : 'not_started';
      const personaReason = lead
        ? `Captured lead (score ${lead.leadScore}, ${lead.buyingIntent} ${intentWordForKind(kind)} intent)`
        : intel.buyingIntentReason || (intel.turnCount > 0 ? 'Multi-turn conversation with stored transcript' : 'No substantive conversation yet');

      res.json({
        sessionId: conversation.id,
        tenantId: conversation.tenantId,
        createdAt: conversation.startedAt,
        updatedAt: conversation.startedAt,
        stateMachine: conversation.sessionState,
        sequenceCounter: conversation.messageCount,
        turnCount: intel.turnCount,
        persona: intel.persona,
        funnelStage: intel.funnelStage,
        buyingIntentDetected: intel.buyingIntentDetected,
        buyingIntentReason: intel.buyingIntentReason,
        hasIntel: intel.hasIntel,
        status: conversation.status,
        owner: conversation.assignedAgentId || null,
        flagged: !!conversation.flagged,
        archived: !!conversation.archived,
        tags: conversation.tags || [],
        turns,
        objections: intel.objections,
        qualificationState: {},
        repeatedPhraseCount: 0,
        topics: [],
        state: JSON.stringify(conversation),
        conversationIntelligence: {
          score,
          personaReason,
          qualificationProgress,
          topObjections: intel.objections,
          sentiment: { polarity: 0, frustration: 0.1, urgency: 0.1 },
        },
        notes,
        timeline: [],
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Failed to get session');
      res.status(500).json({ error: 'Failed to get session' });
    }
  });

  const requireSession = (req: Request, res: Response): ReturnType<ConversationRepository['findById']> | null => {
    const conversation = conversationRepo.findById(req.params.id, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId) {
      res.status(404).json({ error: 'Session not found' });
      return null;
    }
    return conversation;
  };

  router.put('/sessions/:id/status', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      const statusError = validateRequiredEnum(req.body.status, 'status', VALID_SESSION_STATUSES);
      if (statusError) return validationError(res, [statusError]);
      conversationRepo.updateStatus(conversation.id, req.body.status, req.tenantId!);
      res.json({ message: 'Status updated', sessionId: conversation.id, status: req.body.status });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Session status update failed');
      res.status(500).json({ error: 'Failed to update session status' });
    }
  });

  router.put('/sessions/:id/owner', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      const ownerId = req.body.ownerId === 'me' ? req.user!.sub : req.body.ownerId;
      if (ownerId !== null && (typeof ownerId !== 'string' || ownerId.length === 0)) {
        return res.status(400).json({ error: 'ownerId must be a string or null' });
      }
      conversationRepo.updateSessionMeta(conversation.id, { assignedAgentId: ownerId }, req.tenantId!);
      res.json({ message: 'Owner updated', sessionId: conversation.id, ownerId: ownerId || null });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Session owner update failed');
      res.status(500).json({ error: 'Failed to update session owner' });
    }
  });

  router.put('/sessions/:id/flag', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      const flagged = req.body.flagged;
      if (typeof flagged !== 'boolean') return res.status(400).json({ error: 'flagged must be a boolean' });
      conversationRepo.updateSessionMeta(conversation.id, { flagged }, req.tenantId!);
      res.json({ message: 'Flag toggled', sessionId: conversation.id, flagged });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Session flag update failed');
      res.status(500).json({ error: 'Failed to update session flag' });
    }
  });

  router.put('/sessions/:id/archive', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      const archived = req.body.archived;
      if (typeof archived !== 'boolean') return res.status(400).json({ error: 'archived must be a boolean' });
      conversationRepo.updateSessionMeta(conversation.id, { archived }, req.tenantId!);
      res.json({ message: 'Archive toggled', sessionId: conversation.id, archived });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Session archive update failed');
      res.status(500).json({ error: 'Failed to update session archive' });
    }
  });

  router.post('/sessions/:id/notes', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      const error = validateRequiredString(req.body.content, 'content', { maxLength: 4000 });
      if (error) return validationError(res, [error]);
      // Storage bound (security52): notes append forever at 4000 chars
      // each with no count cap — one session row could grow without
      // limit. 200 notes is far beyond real triage use.
      if ((conversation.notes || []).length >= 200) {
        return res.status(400).json({ error: 'This session already has the maximum of 200 notes' });
      }
      const note: SessionNote = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        authorId: req.user!.sub,
        authorName: req.user!.name || req.user!.sub,
        content: req.body.content,
        createdAt: new Date().toISOString(),
      };
      const notes = [...(conversation.notes || []), note];
      conversationRepo.updateSessionMeta(conversation.id, { notes }, req.tenantId!);
      res.status(201).json({ message: 'Note added', sessionId: conversation.id, note });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Add session note failed');
      res.status(500).json({ error: 'Failed to add note' });
    }
  });

  router.get('/sessions/:id/notes', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      res.json({ notes: conversation.notes || [], sessionId: conversation.id });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List session notes failed');
      res.status(500).json({ error: 'Failed to list notes' });
    }
  });

  router.put('/sessions/:id/tags', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      const { tags } = req.body;
      // Count cap matches lead-CRM tags (MAX_TAGS 20, security52):
      // per-tag length alone let one request store ~20k tags.
      if (!Array.isArray(tags) || tags.length > 20 || tags.some(t => typeof t !== 'string' || t.length > 50)) {
        return res.status(400).json({ error: 'tags must be an array of at most 20 strings (max 50 chars each)' });
      }
      conversationRepo.updateSessionMeta(conversation.id, { tags }, req.tenantId!);
      res.json({ message: 'Tags updated', sessionId: conversation.id, tags });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Session tags update failed');
      res.status(500).json({ error: 'Failed to update session tags' });
    }
  });

  router.get('/sessions/:id/tags', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      res.json({ tags: conversation.tags || [], sessionId: conversation.id });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List session tags failed');
      res.status(500).json({ error: 'Failed to list tags' });
    }
  });

  router.get('/sessions/:id/timeline', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const conversation = requireSession(req, res);
      if (!conversation) return;
      // security95: tenant-scoped transcript (timeline).
      const messages = (messageRepo.listByConversation(conversation.id, 1, 500, req.tenantId!).messages || []);
      const handoff = handoffReqRepo.findBySession(conversation.tenantId, conversation.sessionId);
      res.json({ timeline: sessionTimeline(conversation, messages, conversation.notes || [], handoff), sessionId: conversation.id });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Session timeline fetch failed');
      res.status(500).json({ error: 'Failed to fetch timeline' });
    }
  });

  // Enrich each lead with intelligence derived from its conversation transcript
  // so the Lead Inbox renders persona/funnel/intent/turns instead of blanks, and
  // sessionId points at the conversation id (the detail page + status/owner
  // actions resolve by conversation id).
  // Batched enrichment: 3 queries total for a page of leads instead of
  // up to 3 queries per lead. Only enrich from a conversation owned by
  // this tenant — a lead row pointing at another tenant's conversation
  // (legacy/bad data) must not leak that transcript, or even its id.
  const enrichLeadsBatched = async <T,>(
    tenantId: string,
    leads: import('@conversation-engine/saas-core').Lead[],
    build: (conv: Conversation | null, messages: any[], lead: any) => T,
  ): Promise<T[]> => {
    const onPool = enrichOnPool();
    const linkedById = onPool
      ? await conversationRepo.findByIdsAsync(asyncDb!,
        leads.map(l => l.conversationId).filter(Boolean) as string[], tenantId)
      : conversationRepo.findByIds(
        leads.map(l => l.conversationId).filter(Boolean) as string[], tenantId);
    const convBySession = onPool
      ? await conversationRepo.findBySessionsAsync(asyncDb!,
        tenantId, leads.map(l => l.sessionId))
      : conversationRepo.findBySessions(
        tenantId, leads.map(l => l.sessionId));
    const convFor = (lead: import('@conversation-engine/saas-core').Lead) => {
      const linked = lead.conversationId ? linkedById.get(lead.conversationId) : undefined;
      const conversation = linked && linked.tenantId === tenantId ? linked : null;
      return {
        conversation,
        conv: conversation || convBySession.get(lead.sessionId) || null,
      };
    };
    // security94: tenant-scoped batch load, as in GET /sessions.
    const messagesByConv = onPool
      ? await messageRepo.listByConversationsAsync(asyncDb!,
        leads.map(l => convFor(l).conv?.id).filter(Boolean) as string[], 500, tenantId)
      : messageRepo.listByConversations(
        leads.map(l => convFor(l).conv?.id).filter(Boolean) as string[], 500, tenantId);
    return leads.map(lead => {
      const { conversation, conv } = convFor(lead);
      const safeLead = conversation || !lead.conversationId
        ? lead
        : { ...lead, conversationId: undefined };
      return build(conv, conv ? (messagesByConv.get(conv.id) || []) : [], safeLead);
    });
  };

  router.get('/leads', adminOnly, async (req: Request, res: Response) => {
    try {
      const { page, limit } = parsePagination(req.query as any, { limit: 50, maxLimit: 200 });
      const { filter: crmFilter, error: crmError } = parseCrmFilter(req.query as Record<string, any>);
      if (crmError) return res.status(400).json({ error: crmError });
      // CRM fields live in lead metadata: filter before paginating.
      // Heavy-scan budget (security82): only the CRM branch scans
      // 50k leads; claimed after validation, plain list stays free.
      if (hasCrmFilter(crmFilter) && !claimHeavyScan(req, res)) return;
      const result = hasCrmFilter(crmFilter)
        ? await (async () => {
            // Page through every lead (dash0153): a newest-1000 scan
            // dropped older stage/overdue matches from list and total.
            // Past the 50k bound truncated/scannedLeads/totalLeads say
            // the filtered total covers the newest leads only instead
            // of posing as exact (hunt0553).
            const scan = await scanAllLeads(req.tenantId!);
            const matched = scan.leads
              .filter(l => matchesCrmFilter(l, crmFilter, (req.user as any)?.sub));
            return {
              leads: matched.slice((page - 1) * limit, page * limit),
              total: matched.length,
              truncated: scan.truncated,
              scannedLeads: scan.leads.length,
              totalLeads: scan.total,
            };
          })()
        : {
            ...(leadSearchOnPool()
              ? await searchLeads(req.tenantId!, { page, limit, maxLimit: 200 })
              : leadRepo.findByTenant(req.tenantId!, page, limit)),
            truncated: false, scannedLeads: 0, totalLeads: 0,
          };
      // The header must not call every lead "qualified": report the real
      // qualified count (sales + marketing qualified) alongside the total.
      const qualifiedTotal =
        (await searchLeads(req.tenantId!, { status: 'sales_qualified', page: 1, limit: 1 })).total +
        (await searchLeads(req.tenantId!, { status: 'marketing_qualified', page: 1, limit: 1 })).total;
      const kind = await resolveKind(req.tenantId!);
      res.json({ leads: await enrichLeadsBatched(req.tenantId!, result.leads, (conv, msgs, lead) => buildLeadSummary(conv, msgs, lead, kind)), total: result.total, qualifiedTotal, limit, offset: (page - 1) * limit, truncated: result.truncated, scannedLeads: result.truncated ? result.scannedLeads : result.total, totalLeads: result.truncated ? result.totalLeads : result.total });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Admin leads fetch failed');
      res.status(500).json({ error: 'Failed to fetch leads' });
    }
  });



  router.get('/followups', adminOnly, async (req: Request, res: Response) => {
    try {
      const { page, limit } = parsePagination(req.query as any, { limit: 50, maxLimit: 200 });
      // Filter before paginating so total and pages describe the queue the
      // team actually sees: disqualified, completed and still-snoozed
      // leads are out (an expired snooze resurfaces by itself), and so
      // are CRM-closed (won/lost) leads — closing the deal closes the
      // follow-up (dash0153, same rule as the bell sup0032), except a
      // pending booking request that still awaits a team decision.
      // Urgency-sort before paginating too (dash0053): the page groups
      // only the rows it receives, so newest-first pagination buried
      // overdue follow-ups behind fresh no-date rows on later pages
      // under a "most urgent first" heading.
      // Scan every lead, paged (sup0232): the newest-1000 scan dropped
      // older open follow-ups — the most overdue ones — from the queue
      // and its total with no truncated flag once a tenant passed 1000
      // leads. Past the 50-page bound, truncated says so honestly.
      if (!claimHeavyScan(req, res)) return;
      const scan = await scanAllLeads(req.tenantId!);
      const queue = sortFollowUpQueue(scan.leads.filter(l =>
        l.qualificationStatus !== 'disqualified' && !isFollowUpExcluded(l)
        && !isClosedPipelineLead(l)));
      const pageLeads = queue.slice((page - 1) * limit, page * limit);
      const kind = await resolveKind(req.tenantId!);
      res.json({
        followups: await enrichLeadsBatched(req.tenantId!, pageLeads, (conv, msgs, lead) => buildFollowUpSummary(conv, msgs, lead, kind)),
        total: queue.length,
        scanned: scan.leads.length,
        truncated: scan.truncated,
        limit,
        offset: (page - 1) * limit,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Followups fetch failed');
      res.status(500).json({ error: 'Failed to fetch followups' });
    }
  });

  // Complete / snooze / reopen a follow-up. The state lives on the lead's
  // metadata (merged, not overwritten, by later widget upserts), and the
  // queue above excludes completed and unexpired-snoozed leads — so the
  // action really removes the row instead of flipping a session status
  // the queue never read.
  router.patch('/followups/:leadId', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.leadId, 'leadId');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const lead = leadRepo.findById(String(req.params.leadId), req.tenantId!); // security108: scoped read
      if (!lead || lead.tenantId !== req.tenantId) {
        return res.status(404).json({ error: 'Lead not found' });
      }
      const { action, snoozeDays } = req.body || {};
      if (!['complete', 'snooze', 'reopen'].includes(action)) {
        return res.status(400).json({ error: 'action must be one of: complete, snooze, reopen' });
      }
      const now = new Date();
      const actor = (req.user as any)?.email || (req.user as any)?.sub || null;
      let followUp: Record<string, unknown>;
      if (action === 'complete') {
        followUp = { status: 'completed', completedAt: now.toISOString(), snoozedUntil: null, updatedAt: now.toISOString(), by: actor };
      } else if (action === 'snooze') {
        const days = snoozeDays === undefined ? 3 : Number(snoozeDays);
        if (!Number.isFinite(days) || days < 1 || days > 30) {
          return res.status(400).json({ error: 'snoozeDays must be a number between 1 and 30' });
        }
        followUp = {
          status: 'snoozed',
          completedAt: null,
          snoozedUntil: new Date(now.getTime() + days * 86_400_000).toISOString(),
          updatedAt: now.toISOString(),
          by: actor,
        };
      } else {
        followUp = { status: 'open', completedAt: null, snoozedUntil: null, updatedAt: now.toISOString(), by: actor };
      }
      const metadata = { ...((lead.metadata as any) || {}), followUp };
      const updated = leadRepo.updateLead(lead.id, req.tenantId!, { metadata });
      if (!updated) return res.status(404).json({ error: 'Lead not found' });
      res.json({ leadId: lead.id, followUp });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Follow-up update failed');
      res.status(500).json({ error: 'Failed to update follow-up' });
    }
  });

  return router;
}
