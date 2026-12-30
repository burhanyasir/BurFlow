import { Router, Request, Response } from 'express';
import {
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository, TenantRepository, UsageRepository,
  SubscriptionRepository, ConversationRepository, MessageRepository,
  getPlanConfig, effectivePlanId, isUnlimited,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { computeInsightOverview, computeInsightTrends, insightTrendWindows } from '../services/conversation-intel';
import { resolveTenantBusinessKind } from '../services/order-feed';
import { validateUUID, requireJsonObject, isValidEntityId } from '../middleware/validate';
import { adminOrOwner } from '../middleware/roles';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { scanTenantConversations, messagesByConversationChunkedWithCoverage, CONVERSATION_SCAN_BOUND } from '../services/conversation-scan';

const logger = createLogger('saas-api:activation');

/**
 * Bounded insights scan (sup0432): paged newest-first to
 * CONVERSATION_SCAN_BOUND instead of page 1 at 500 only. The old
 * cap silently undercounted the 30-day volume and erased the
 * trend's previous period once 500 newer chats existed; the
 * `sampled` flag was returned by overview, dropped by trend, and
 * rendered by neither. Past the bound, `sampled`/`truncated` say
 * so on both surfaces and the dashboard banners it.
 */
export const INSIGHTS_SCAN_LIMIT = CONVERSATION_SCAN_BOUND;
function listRecentEntries(
  conversationRepo: ConversationRepository,
  messageRepo: MessageRepository,
  tenantId: string,
): { entries: { conversation: any; messages: any[]; lead: null }[]; total: number; sampled: boolean; truncated: boolean; messageCappedConversations: number; perConversationMessageLimit: number } {
  const { conversations, total, sampled, truncated } =
    scanTenantConversations(conversationRepo, tenantId);
  const { messages: messagesByConv, messageCappedConversations, perConversationMessageLimit } =
    messagesByConversationChunkedWithCoverage(messageRepo, conversations.map(c => c.id), 500, tenantId);
  return {
    entries: conversations.map(conv => ({
      conversation: conv,
      messages: messagesByConv.get(conv.id) || [],
      lead: null,
    })),
    total,
    sampled,
    truncated,
    messageCappedConversations,
    perConversationMessageLimit,
  };
}

export function createActivationRoutes(
  unansweredRepo: UnansweredQuestionRepository,
  clusterRepo: UnansweredQuestionClusterRepository,
  suggestionRepo: KnowledgeSuggestionRepository,
  citationRepo: CitationAnalyticsRepository,
  insightsRepo: ConversationInsightsRepository,
  tenantRepo: TenantRepository,
  usageRepo: UsageRepository,
  subRepo: SubscriptionRepository,
  conversationRepo: ConversationRepository,
  messageRepo: MessageRepository,
  // Optional raw db for per-kind owner wording; absent = unknown.
  db?: any,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();

  const adminOnly = adminOrOwner(tenantRepo, asyncDb);

  // ── Unanswered Questions ──

  router.post('/unanswered/record', adminOnly, requireJsonObject, (req: Request, res: Response) => {
    try {
      const { conversationId, question, confidence } = req.body;
      const tenantId = req.tenantId!;
      // Security38: this write had no validation at all — question was
      // unbounded (echoed by the un-LIMITed GET /unanswered, fed to
      // topic derivation), missing/object question 500'd, confidence
      // accepted 999/-5 (skewing cluster/stats averages) or a string/
      // object (binder 500), and conversationId was any string, so a
      // foreign tenant's conversation id could be planted in this
      // tenant's gap list. The only real producer is internal
      // (chat.ts capture: question sliced to 500, confidence 0.15,
      // real conversation); no frontend caller exists, so these
      // generous bounds cannot break a real caller.
      if (typeof question !== 'string' || !question.trim() || question.length > 2000) {
        return res.status(400).json({ error: 'question must be a non-empty string of at most 2000 characters', field: 'question' });
      }
      if (confidence !== undefined && confidence !== null
        && (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
        return res.status(400).json({ error: 'confidence must be a number between 0 and 1', field: 'confidence' });
      }
      if (!isValidEntityId(conversationId)) {
        return res.status(400).json({ error: 'conversationId must be a valid id', field: 'conversationId' });
      }
      const conversation = conversationRepo.findById(conversationId, tenantId);
      if (!conversation || conversation.tenantId !== tenantId) {
        return res.status(400).json({ error: 'conversationId does not belong to this workspace', field: 'conversationId' });
      }
      const uq = unansweredRepo.capture({ tenantId, conversationId, question, confidence: confidence ?? 0 });
      res.status(201).json(uq);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Record unanswered failed');
      res.status(500).json({ error: 'Failed to record unanswered question' });
    }
  });

  router.get('/unanswered', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const period = req.query.period as 'today' | 'week' | 'month' | undefined;
      const resolved = req.query.resolved === 'true' ? true : req.query.resolved === 'false' ? false : undefined;
      const questions = unansweredRepo.listByTenant(tenantId, { period, resolved });
      res.json(questions);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List unanswered failed');
      res.status(500).json({ error: 'Failed to list unanswered questions' });
    }
  });

  router.get('/unanswered/stats', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const period = req.query.period as 'today' | 'week' | 'month' | undefined;
      const stats = unansweredRepo.getStats(tenantId, period);
      res.json(stats);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Unanswered stats failed');
      res.status(500).json({ error: 'Failed to fetch stats' });
    }
  });

  router.get('/unanswered/clusters', adminOnly, (req: Request, res: Response) => {
    try {
      // dash0153: forward the dashboard's period — dropping it made
      // the Similar-questions panel all-time under Today/Week/Month.
      const period = req.query.period as 'today' | 'week' | 'month' | undefined;
      const clusters = clusterRepo.listByTenant(req.tenantId!, undefined, undefined, period);
      res.json(clusters);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List clusters failed');
      res.status(500).json({ error: 'Failed to list clusters' });
    }
  });

  router.put('/unanswered/:id/resolve', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const target = unansweredRepo.findById(req.params.id, req.tenantId!); // security114: scoped read
      if (!target || target.tenantId !== req.tenantId) return res.status(404).json({ error: 'Question not found' });
      unansweredRepo.resolve(req.params.id, req.tenantId);
      res.json({ success: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Resolve unanswered failed');
      res.status(500).json({ error: 'Failed to resolve question' });
    }
  });

  // ── Knowledge Suggestions ──

  router.get('/knowledge/suggestions', adminOnly, (req: Request, res: Response) => {
    try {
      const status = req.query.status as string | undefined;
      const suggestions = suggestionRepo.listByTenant(req.tenantId!, status);
      res.json(suggestions);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List suggestions failed');
      res.status(500).json({ error: 'Failed to list suggestions' });
    }
  });

  router.post('/knowledge/suggestions/generate', adminOnly, (req: Request, res: Response) => {
    try {
      const suggestions = suggestionRepo.generateFromClusters(req.tenantId!);
      res.json(suggestions);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Generate suggestions failed');
      res.status(500).json({ error: 'Failed to generate suggestions' });
    }
  });

  router.put('/knowledge/suggestions/:id/dismiss', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const target = suggestionRepo.findById(req.params.id, req.tenantId!);
      if (!target || target.tenantId !== req.tenantId) return res.status(404).json({ error: 'Suggestion not found' });
      if (!suggestionRepo.dismiss(req.params.id, req.tenantId!)) {
        return res.status(409).json({ error: 'Suggestion already handled' });
      }
      res.json({ success: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Dismiss suggestion failed');
      res.status(500).json({ error: 'Failed to dismiss suggestion' });
    }
  });

  router.put('/knowledge/suggestions/:id/apply', adminOnly, (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const target = suggestionRepo.findById(req.params.id, req.tenantId!);
      if (!target || target.tenantId !== req.tenantId) return res.status(404).json({ error: 'Suggestion not found' });
      if (!suggestionRepo.apply(req.params.id, req.tenantId!)) {
        return res.status(409).json({ error: 'Suggestion already handled' });
      }
      res.json({ success: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Apply suggestion failed');
      res.status(500).json({ error: 'Failed to apply suggestion' });
    }
  });

  // ── Citation Analytics ──

  router.get('/citations/overview', adminOnly, (req: Request, res: Response) => {
    try {
      const overview = citationRepo.getOverview(req.tenantId!);
      res.json(overview);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Citation overview failed');
      res.status(500).json({ error: 'Failed to fetch citation overview' });
    }
  });

  router.get('/citations/confidence-distribution', adminOnly, (req: Request, res: Response) => {
    try {
      const raw = citationRepo.getConfidenceDistribution(req.tenantId!);
      const total = raw.reduce((sum, r) => sum + r.count, 0);
      const distribution = raw.map(r => ({ ...r, percentage: total > 0 ? Math.round((r.count / total) * 100) : 0 }));
      res.json({ distribution });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Confidence dist failed');
      res.status(500).json({ error: 'Failed to fetch confidence distribution' });
    }
  });

  router.get('/citations/top-documents', adminOnly, (req: Request, res: Response) => {
    try {
      const overview = citationRepo.getOverview(req.tenantId!);
      res.json({ documents: overview.topDocuments });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Top documents failed');
      res.status(500).json({ error: 'Failed to fetch top cited documents' });
    }
  });

  // ── Conversation Insights ──

  router.get('/insights/overview', adminOnly, (req: Request, res: Response) => {
    try {
      const days = Math.min(Math.max(parseInt(req.query.days as string || '30', 10), 1), 365);
      const { entries, total, sampled, truncated, messageCappedConversations, perConversationMessageLimit } =
        listRecentEntries(conversationRepo, messageRepo, req.tenantId!);
      // The insights table was never populated; compute real insights from the
      // stored conversations so the InsightsDashboard renders actual data in
      // the contract it expects ({ insights: InsightItem[] }).
      res.json({
        insights: computeInsightOverview(entries, days, db ? resolveTenantBusinessKind(db, req.tenantId!) : 'unknown'),
        scannedConversations: entries.length, totalConversations: total, sampled, truncated, messageCappedConversations, perConversationMessageLimit,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Insights overview failed');
      res.status(500).json({ error: 'Failed to fetch insights' });
    }
  });

  router.get('/insights/trend', adminOnly, (req: Request, res: Response) => {
    try {
      const days = Math.min(Math.max(parseInt(req.query.days as string || '30', 10), 1), 365);
      const { entries, total, sampled, truncated, messageCappedConversations, perConversationMessageLimit } =
        listRecentEntries(conversationRepo, messageRepo, req.tenantId!);
      // Trends keep the TrendItem shape ({ metric, currentPeriod,
      // previousPeriod, change }) under `trends`, with the scan
      // honesty flags beside them — the old bare array had nowhere
      // to say the previous period was capped away (sup0432). The
      // dashboard accepts both shapes during rollout.
      // dash1353: each period is half the requested window, so
      // ship the exact window lengths beside the rows — the page
      // labelled them only "this period / previous" beside 30-day
      // notes the half-window counts could never reconcile with.
      const windows = insightTrendWindows(days);
      res.json({
        trends: computeInsightTrends(entries, days, db ? resolveTenantBusinessKind(db, req.tenantId!) : 'unknown'),
        currentPeriodDays: windows.currentDays,
        previousPeriodDays: windows.previousDays,
        scannedConversations: entries.length, totalConversations: total, sampled, truncated, messageCappedConversations, perConversationMessageLimit,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Insights trend failed');
      res.status(500).json({ error: 'Failed to fetch insights trend' });
    }
  });

  // ── Usage Dashboard (customer-facing) ──

  router.get('/usage/current', adminOnly, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const tenant = tenantRepo.findById(tenantId);
      const sub = subRepo.findByTenant(tenantId);
      const today = new Date().toISOString().slice(0, 7);
      const usage = usageRepo.getOrCreate(tenantId, today);
      const convs = conversationRepo.listByTenant(
        tenantId, 1, 1, undefined, undefined, { includeLastMessage: false },
      ); // security91: count only

      // Quota unit is conversations, end to end: the meter's numerator,
      // quota, percent and alerts must all count the same thing. This
      // used to pair a conversation count with a messages limit and a
      // messages-based percent from a hardcoded limit table that had
      // drifted from the canonical plan config (and mapped enterprise
      // down to advanced). Plan comes from the subscription first,
      // matching /billing/current.
      // Entitled plan, matching quota-guard enforcement: a cancelled or
      // period-ended paid row meters (and limits) as free; past_due
      // grace keeps the paid limit. Stored-plan metering showed a
      // cancelled Pro workspace a 10,000 quota the guard denied at 100.
      const plan = effectivePlanId(sub);
      const conversationLimit = getPlanConfig(plan).conversationLimit;
      const currentMonthConversations = usageRepo.getCurrentMonthConversations(tenantId);
      const pct = (used: number, limit: number) =>
        isUnlimited(limit) || limit <= 0 ? 0 : Math.round((used / limit) * 1000) / 10;
      const convPct = pct(currentMonthConversations, conversationLimit);

      // Live queue depth, not an escalation total (dash0953):
      // countTakeovers counts conversations currently in
      // human_takeover; release clears takeover_at (last_takeover_at
      // keeps the history for period counts, dash1253). Ship it under its
      // real name instead of `humanEscalations`, which read as a
      // period/all-time count that went down as chats resolved.
      const currentHumanTakeovers = conversationRepo.countTakeovers(tenantId);
      // Exact distinct visitor-session count (dash0753): no +1, no
      // floor — a tenant nobody has chatted with yet has 0, and the
      // old Math.max(1, count + 1) invented a user for every tenant.
      // All-time, like convs.total below (dash1053): neither count
      // has a time filter, so beside this payload's current-month
      // window (periodStart/periodEnd, messages, aiResponses) the
      // bare names `conversations`/`activeUsers` read as month
      // figures that could never reconcile with
      // currentMonthConversations — and a session from last year
      // is not an "active user". Ship both under all-time names.
      const allTimeVisitorSessions = conversationRepo.countActiveUsers(tenantId);

      const alerts: any[] = [];
      if (convPct >= 100) alerts.push({ type: 'exceeded', metric: 'conversations', used: currentMonthConversations, limit: conversationLimit, percentage: convPct });
      else if (convPct >= 90) alerts.push({ type: 'critical', metric: 'conversations', used: currentMonthConversations, limit: conversationLimit, percentage: convPct });
      else if (convPct >= 80) alerts.push({ type: 'warning', metric: 'conversations', used: currentMonthConversations, limit: conversationLimit, percentage: convPct });

      // Current-month window for the InsightsDashboard usage meter.
      const monthStart = new Date(today + '-01T00:00:00.000Z').toISOString();
      const nextMonth = new Date(monthStart);
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
      const monthEnd = nextMonth.toISOString();
      // Stored AI replies this month (dash0853), not a copy of the
      // metered turn count: the meter increments where no reply was
      // stored, and human operator replies (sender='agent') are not
      // AI responses.
      const aiResponses = messageRepo.countAiResponses(tenantId, monthStart, monthEnd);

      res.json({
        allTimeConversations: convs.total,
        messages: usage.messagesUsed,
        allTimeVisitorSessions,
        aiResponses,
        currentHumanTakeovers,
        // Conversation-quota fields (same unit as monthlyQuota below).
        monthlyUsage: currentMonthConversations,
        planLimit: conversationLimit,
        planUsagePct: convPct,
        remainingQuota: isUnlimited(conversationLimit) ? null : Math.max(0, conversationLimit - currentMonthConversations),
        alerts,
        // InsightsDashboard Usage Meter contract.
        currentMonthConversations,
        monthlyQuota: conversationLimit,
        usagePercent: convPct,
        quotaUnit: 'conversations',
        periodStart: monthStart,
        periodEnd: monthEnd,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Usage current failed');
      res.status(500).json({ error: 'Failed to fetch usage' });
    }
  });

  router.get('/usage/history', adminOnly, (req: Request, res: Response) => {
    try {
      const result = usageRepo.listByTenant(req.tenantId!);
      // Map raw usage records to the InsightsDashboard UsageHistoryItem
      // contract ({ month, conversations, quota, percent }). Quota and
      // percent are conversation-based like the current meter — they
      // used to be the record's messages limit / messages percent,
      // which did not describe the conversation count beside them.
      // dash1453: no per-period conversation limit is stored
      // (usage_records has no plan column; subscriptions keep only
      // the current row), so the current plan's limit is only a
      // fact about the current period. Stamping it on past months
      // re-judged them after every upgrade/downgrade — a month
      // that blew the Free limit read "Within limit" once the
      // tenant reached Pro. Only the current period (same UTC
      // month convention as getCurrentMonthConversations) carries
      // quota/percent; every other period ships explicit nulls,
      // and currentPeriod names the one row the quota belongs to.
      const tenant = tenantRepo.findById(req.tenantId!);
      const sub = subRepo.findByTenant(req.tenantId!);
      const quota = getPlanConfig(effectivePlanId(sub)).conversationLimit;
      const currentPeriod = new Date().toISOString().slice(0, 7);
      const history = result.records.map(record => {
        const conversations = usageRepo.countByMonth(req.tenantId!, record.period);
        const isCurrent = record.period === currentPeriod;
        return {
          month: record.period,
          conversations,
          quota: isCurrent ? quota : null,
          percent: !isCurrent
            ? null
            : isUnlimited(quota) || quota <= 0 ? 0 : Math.round((conversations / quota) * 1000) / 10,
        };
      });
      // dash1153-dec29: listByTenant pages the newest 12 months;
      // ship the full month total beside the rows (dash1353 did
      // this for billing/owner, this route was missed) so the
      // Insights history can disclose the cut instead of reading
      // as complete past 12 months.
      res.json({ history, totalMonths: result.total, currentPeriod });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Usage history failed');
      res.status(500).json({ error: 'Failed to fetch usage history' });
    }
  });

  return router;
}
