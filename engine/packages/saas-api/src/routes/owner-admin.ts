import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import {
  UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, WidgetConfigRepository, findPlanByWhopPlanId, normalizePlanId, effectivePlanId, getPlanLimits,
  getTierById, getTierWhopPlanId, whopVariantId,
  PAST_DUE_GRACE_DAYS, PAST_DUE_GRACE_ACTION, hashPasswordAsync,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { parseWhopEvent, whopEventAction } from './whop-webhooks';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { validateUUID } from '../middleware/validate';
import { billingPeriodFromBody, approvalPeriodEnd } from '../utils/billing-period';
import { purgeTenantKnowledgePipeline } from '../utils/knowledge-indexing';
import { clearTenantDeletionCaches } from '../utils/tenant-deletion-caches';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';
import { initialAllowedDomains, invalidateWidgetAuthCache } from '../middleware/auth';
import { invalidateTenantCache } from '../middleware/tenant';
import { configuredOwnerEmail } from '../utils/owner-email';
import { revokeTenantKeysInPipeline } from '../services/pipeline-key-sync';
import { collectTenantDeletionIds } from '../utils/tenant-deletion';
import { resolveAppVersion, isEnvValueConfigured } from '../utils/env-config';

const logger = createLogger('saas-api:owner-admin');

/** A status change/delete must take effect now, not at cache TTL:
 *  a suspended tenant kept minting widget tokens from the cached row
 *  (security7). */
function invalidateTenantCaches(tenantId: string): void {
  invalidateWidgetAuthCache(tenantId);
  invalidateTenantCache(tenantId);
}

const VALID_PLANS = ['free', 'starter', 'pro', 'professional', 'advanced', 'enterprise'];
const VALID_STATUSES = ['active', 'trialing', 'past_due', 'cancelled', 'expired', 'paused'];

// dash1753: owner aggregates used to scan only the newest 1,000
// tenants (usage, filtered tenant list) or 10,000 tenants/subs
// (overview) and present the truncated scan as the whole platform —
// totals, near/over-limit counts, MRR and search silently missed
// older businesses. Page through every row instead; the repo list
// total is the stop condition, an empty page guards a shrinking
// table. Page size bounds each query, never the result.
const OWNER_SCAN_PAGE = 1000;

function listAllTenants(tenantRepo: TenantRepository): ReturnType<TenantRepository['list']>['tenants'] {
  const all: ReturnType<TenantRepository['list']>['tenants'] = [];
  for (let page = 1; ; page++) {
    const { tenants, total } = tenantRepo.list(page, OWNER_SCAN_PAGE);
    all.push(...tenants);
    if (all.length >= total || tenants.length === 0) return all;
  }
}

function listAllSubscriptions(subRepo: SubscriptionRepository): ReturnType<SubscriptionRepository['list']>['subscriptions'] {
  const all: ReturnType<SubscriptionRepository['list']>['subscriptions'] = [];
  for (let page = 1; ; page++) {
    const { subscriptions, total } = subRepo.list(page, OWNER_SCAN_PAGE);
    all.push(...subscriptions);
    if (all.length >= total || subscriptions.length === 0) return all;
  }
}

export function createOwnerAdminRoutes(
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
  teamMemberRepo: TeamMemberRepository,
  jwtSecret: string,
  signupEventRepo: any,
  db: any,
  knowledgeDb?: any,
  widgetConfigRepo?: WidgetConfigRepository,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();

  // No hardcoded fallback identity — see owner-auth.
  // Normalised single mailbox (whitespace/display-name paste forms
  // included); whitespace-only is unset and fails closed at boot
  // like a missing value, malformed shapes never match a token.
  const OWNER_EMAIL = configuredOwnerEmail();
  if (!(process.env.OWNER_EMAIL || '').trim()) {
    throw new Error('OWNER_EMAIL environment variable is required for owner authentication');
  }

  // latency-1832: token-version re-read rides the async pool when
  // wired (same SQL/freshness, revocation still next-request); exact
  // sync fallback otherwise. The await stays inside the same try, so
  // a pool error keeps the old 401 'Invalid or expired token' verdict.
  const ownerOnly = async (req: Request, res: Response, next: Function) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      if (payload.role !== 'owner' || payload.panel !== 'owner') {
        return res.status(403).json({ error: 'Owner panel access required' });
      }
      if (!OWNER_EMAIL || typeof payload.email !== 'string' || payload.email.trim().toLowerCase() !== OWNER_EMAIL) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      // Token-version revocation applies to owner-panel tokens too.
      const ownerUser = asyncDb && typeof userRepo.findByIdAsync === 'function'
        ? await userRepo.findByIdAsync(asyncDb, payload.sub)
        : userRepo.findById(payload.sub);
      if (!ownerUser || (payload.tv ?? 0) !== Number(ownerUser.tokenVersion ?? 0)) {
        return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
      }
      req.user = payload;
      req.tenantId = payload.tenantId;
      next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  };

  // Owner actions on a tenant that does not exist used to return ok:true
  // (both UPDATEs no-op'd), and on a tenant with no subscription row they
  // updated only the tenant row — split state the billing page then
  // contradicted. Every action now 404s on a missing tenant and inits
  // the subscription row first when one is missing.
  function requireTenant(tenantId: string, res: Response): boolean {
    if (!tenantRepo.findById(tenantId)) {
      res.status(404).json({ error: 'Tenant not found' });
      return false;
    }
    if (!subRepo.findByTenant(tenantId)) subRepo.init(tenantId, 'free');
    return true;
  }

  // ─── TENANT LIST with full details ───────────────────────────────────
  router.get('/tenants', ownerOnly, (req: Request, res: Response) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const search = (req.query.search as string || '').toLowerCase();
      const planFilter = (req.query.plan as string || '').toLowerCase();
      const statusFilter = (req.query.status as string || '').toLowerCase();
      const sort = (req.query.sort as string || 'newest').toLowerCase();

      // Drive the list from tenants, not subscriptions: a tenant without a
      // subscription row (seeded/manually created, or signup sub-init
      // skipped) was invisible here. Subscription is a left join.
      // Search must run before pagination, so fetch wide when searching.
      const filtering = Boolean(search || planFilter || statusFilter || sort !== 'newest');

      // Full summary row; the six count queries run only for rows
      // actually shipped (the page slice), never for the whole scan.
      const summarise = (tenant: any, s: any, owner: any) => {
        const convs = conversationRepo.listByTenant(
          tenant.id, 1, 1, undefined, undefined, { includeLastMessage: false },
        ); // security91: count only
        const docStatus = docRepo.countByStatus(tenant.id);
        const leads = leadRepo.findByTenant(tenant.id, 1, 1);
        return {
          id: tenant.id,
          name: tenant.name || 'Unknown',
          slug: tenant.slug || '',
          ownerEmail: owner?.email || 'Unknown',
          ownerName: owner?.name || 'Unknown',
          plan: normalizePlanId(s?.plan || tenant.plan || 'free'),
          subscriptionStatus: s?.status || tenant.subscriptionStatus || 'none',
          currentPeriodEnd: s?.currentPeriodEnd || tenant.subscriptionPeriodEnd || null,
          trialEnd: s?.trialEnd || tenant.trialEndsAt || null,
          conversationsCount: convs.total,
          teamMembersCount: teamMemberRepo.findByTenant(tenant.id).length,
          knowledgeBasesCount: kbRepo.listByTenant(tenant.id).length,
          leadsCount: leads.total,
          documentsCount: docStatus.total,
          chunksCount: docStatus.totalChunks,
          failedDocuments: docStatus.failed,
          usageThisMonth: usageRepo.getCurrentMonthConversations(tenant.id),
          usageLimit: getPlanLimits(effectivePlanId(s)).conversations,
          createdAt: tenant.createdAt || null,
        };
      };

      let tenants: ReturnType<typeof summarise>[];
      let total: number;
      if (!filtering) {
        const result = tenantRepo.list(page, limit);
        total = result.total;
        tenants = result.tenants.map((tenant: any) =>
          summarise(tenant, subRepo.findByTenant(tenant.id), userRepo.findById(tenant.ownerId)));
      } else {
        // dash1753: filtering scans every tenant, not the newest
        // 1,000 — an older business was unsearchable and the
        // filtered total undercounted with no disclosure. Filter
        // and sort on light rows (tenant + subscription + owner);
        // a count sort reads only its own count per tenant.
        let rows = listAllTenants(tenantRepo).map((tenant: any) => {
          const s = subRepo.findByTenant(tenant.id);
          const owner = userRepo.findById(tenant.ownerId);
          return {
            tenant, s, owner,
            name: tenant.name || 'Unknown',
            slug: tenant.slug || '',
            ownerEmail: owner?.email || 'Unknown',
            ownerName: owner?.name || 'Unknown',
            plan: normalizePlanId(s?.plan || tenant.plan || 'free'),
            subscriptionStatus: s?.status || tenant.subscriptionStatus || 'none',
            createdAt: tenant.createdAt || null,
            sortKey: 0,
          };
        }).filter((t: any) =>
          (!search || t.name.toLowerCase().includes(search) ||
            t.ownerEmail.toLowerCase().includes(search) ||
            t.ownerName.toLowerCase().includes(search) ||
            t.tenant.id.toLowerCase().includes(search) ||
            t.slug.toLowerCase().includes(search)) &&
          (!planFilter || t.plan.toLowerCase() === planFilter) &&
          (!statusFilter || t.subscriptionStatus.toLowerCase() === statusFilter)
        );
        if (sort === 'conversations') {
          for (const r of rows) {
            r.sortKey = conversationRepo.listByTenant(
              r.tenant.id, 1, 1, undefined, undefined, { includeLastMessage: false },
            ).total;
          }
          rows.sort((a: any, b: any) => b.sortKey - a.sortKey);
        } else if (sort === 'leads') {
          for (const r of rows) r.sortKey = leadRepo.findByTenant(r.tenant.id, 1, 1).total;
          rows.sort((a: any, b: any) => b.sortKey - a.sortKey);
        } else if (sort === 'usage') {
          for (const r of rows) r.sortKey = usageRepo.getCurrentMonthConversations(r.tenant.id);
          rows.sort((a: any, b: any) => b.sortKey - a.sortKey);
        } else if (sort === 'name') {
          rows.sort((a: any, b: any) => a.name.localeCompare(b.name));
        } else {
          rows.sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        }
        total = rows.length;
        tenants = rows
          .slice((page - 1) * limit, page * limit)
          .map((r: any) => summarise(r.tenant, r.s, r.owner));
      }

      res.json({ tenants, total, page, limit });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner tenant list failed');
      res.status(500).json({ error: 'Failed to list tenants' });
    }
  });

  // ─── TENANT DETAIL ───────────────────────────────────────────────────
  router.get('/tenants/:tenantId', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      const tenant = tenantRepo.findById(tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

      const owner = userRepo.findById(tenant.ownerId);
      const sub = subRepo.findByTenant(tenantId);
      const teamMembers = teamMemberRepo.findByTenant(tenantId);
      const kbs = kbRepo.listByTenant(tenantId);
      const docs = docRepo.listByTenant(tenantId);
      const docStatus = docRepo.countByStatus(tenantId);
      const convs = conversationRepo.listByTenant(
        tenantId, 1, 1, undefined, undefined, { includeLastMessage: false },
      ); // security91: count only
      const activeConvs = conversationRepo.listActiveByTenant(tenantId);
      const currentUsage = usageRepo.getCurrentMonthConversations(tenantId);
      const usageHistory = usageRepo.listByTenant(tenantId, 1, 12);
      const leads = leadRepo.findByTenant(tenantId, 1, 1);
      const apiKeys = apiKeyRepo.findByTenant(tenantId);

      const planLimits = getPlanLimits(effectivePlanId(sub));

      res.json({
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          plan: normalizePlanId(tenant.plan),
          subscriptionStatus: tenant.subscriptionStatus,
          subscriptionPeriodEnd: tenant.subscriptionPeriodEnd,
          customDomain: tenant.customDomain,
          notificationEmail: tenant.notificationEmail,
          createdAt: (tenant as any).createdAt || (tenant as any).created_at || null,
          updatedAt: (tenant as any).updatedAt || (tenant as any).updated_at || null,
        },
        owner: owner ? { id: owner.id, email: owner.email, name: owner.name, emailVerified: owner.emailVerified } : null,
        subscription: sub ? {
          plan: normalizePlanId(sub.plan),
          status: sub.status,
          currentPeriodStart: sub.currentPeriodStart,
          currentPeriodEnd: sub.currentPeriodEnd,
          trialStart: sub.trialStart,
          trialEnd: sub.trialEnd,
          cancelledAt: sub.cancelledAt,
        } : null,
        planLimits,
        usage: {
          currentMonth: currentUsage,
          history: usageHistory.records,
          // dash1353: history is the newest 12 months only — ship the
          // full month total so the panel discloses the cut.
          historyTotal: usageHistory.total,
        },
        stats: {
          totalConversations: convs.total,
          activeConversations: activeConvs.length,
          totalLeads: leads.total,
          totalKnowledgeBases: kbs.length,
          totalDocuments: docs.length,
          documentsByStatus: docStatus,
          teamMembers: teamMembers.length,
          apiKeys: apiKeys.length,
        },
        teamMembers: teamMembers.map(tm => ({
          id: tm.id,
          userId: tm.userId,
          email: tm.email,
          name: tm.name,
          role: tm.role,
          joinedAt: tm.joinedAt,
        })),
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner tenant detail failed');
      res.status(500).json({ error: 'Failed to get tenant details' });
    }
  });

  // ─── TENANT VISITOR BEHAVIOUR (owner view of any business) ───
  router.get('/tenants/:tenantId/visitors', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });
      if (!tenantRepo.findById(req.params.tenantId)) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      const days = Number(req.query.days);
      // Daily chart in the viewer's timezone, like the tenant
      // dashboard (dash2153); summary validates, UTC when absent.
      const timezone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
      return res.json(getVisitorFunnelSummary(
        db, req.params.tenantId, Number.isFinite(days) ? days : 30, new Date(), { compare: true, timezone },
      ));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner tenant visitors failed');
      return res.status(500).json({ error: 'Failed to load visitor activity' });
    }
  });

  // ─── PLATFORM HEALTH (owner) ───
  router.get('/platform-health', ownerOnly, (_req: Request, res: Response) => {
    const count = (sql: string, ...params: any[]): number | null => {
      try { return Number((db.prepare(sql).get(...params) as any)?.c) || 0; } catch { return null; }
    };
    const since24h = new Date(Date.now() - 86_400_000).toISOString();
    res.json({
      generatedAt: new Date().toISOString(),
      businesses: count('SELECT COUNT(*) AS c FROM tenants'),
      users: count('SELECT COUNT(*) AS c FROM users'),
      // conversations has started_at, not created_at: the old query
      // always errored and this stat rendered as a dash forever.
      chats24h: count('SELECT COUNT(*) AS c FROM conversations WHERE started_at >= ?', since24h),
      visitorEvents24h: count("SELECT COUNT(*) AS c FROM analytics_events WHERE event LIKE 'visitor_%' AND occurred_at >= ?", since24h),
      signups24h: count('SELECT COUNT(*) AS c FROM signup_events WHERE created_at >= ?', since24h),
      leads24h: count('SELECT COUNT(*) AS c FROM leads WHERE created_at >= ?', since24h),
      failedDocuments: count("SELECT COUNT(*) AS c FROM kb_documents WHERE status = 'failed'"),
      unmatchedBilling: count("SELECT COUNT(*) AS c FROM billing_events WHERE status LIKE 'dead_letter:%'"),
      pastDue: count("SELECT COUNT(*) AS c FROM subscriptions WHERE status = 'past_due'"),
      checkoutConfigured: Boolean(process.env.WHOP_API_KEY && process.env.WHOP_ACCOUNT_ID),
    });
  });

  // ─── USAGE ACROSS BUSINESSES (owner) ───
  // Chats this month against each plan limit, closest to the limit
  // first, so the owner can spot who needs a plan change before their
  // agent stops answering. Same count the quota guard enforces.
  router.get('/usage', ownerOnly, (req: Request, res: Response) => {
    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
      // dash1753: every tenant, not the newest 1,000 — total and
      // near/over-limit counts undercounted and the business
      // closest to its limit could be missing from the top.
      const tenants = listAllTenants(tenantRepo);
      const items = tenants.map((tenant: any) => {
        const sub = subRepo.findByTenant(tenant.id);
        const plan = normalizePlanId(sub?.plan || tenant.plan || 'free');
        const used = usageRepo.getCurrentMonthConversations(tenant.id);
        const cap = getPlanLimits(effectivePlanId(sub)).conversations;
        return {
          tenantId: tenant.id,
          name: tenant.name || 'Unknown',
          plan,
          subscriptionStatus: sub?.status || tenant.subscriptionStatus || 'none',
          chatsThisMonth: used,
          chatLimit: cap,
          percentUsed: cap > 0 ? Math.round((used / cap) * 1000) / 10 : null,
        };
      }).sort((a: any, b: any) => (b.percentUsed ?? -1) - (a.percentUsed ?? -1));
      res.json({
        items: items.slice(0, limit),
        total: items.length,
        nearLimit: items.filter((i: any) => (i.percentUsed ?? 0) >= 80).length,
        overLimit: items.filter((i: any) => (i.percentUsed ?? 0) >= 100).length,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner usage list failed');
      res.status(500).json({ error: 'Failed to load usage' });
    }
  });

  // ─── PLAN OVERRIDE (owner-set plan + explicit expiry) ───────────────
  // The mechanism behind the homepage tenant's hand-set Advanced
  // override, exposed: demo tenants are real rows whose period ended,
  // so quota meters them as free and chat 429s. Plan-change alone
  // defaults to 30 days and extend-days never reactivates a
  // cancelled/expired status, so neither could revive them in one
  // action. Override sets plan + status active + a validated future
  // expiry in one owner-only call, addressable by slug (how demo
  // tenants are known) or UUID. Same-plan re-apply is the point.
  const MAX_OVERRIDE_MS = 2 * 365 * 24 * 60 * 60 * 1000;
  function parseOverrideExpiry(raw: unknown): { iso: string } | { error: string } {
    if (typeof raw !== 'string' || !raw.trim()) {
      return { error: 'expiresAt is required (ISO date the override runs until)' };
    }
    const ms = new Date(raw).getTime();
    if (!Number.isFinite(ms)) return { error: 'expiresAt must be a valid date' };
    if (ms <= Date.now()) return { error: 'expiresAt must be in the future — a past expiry would leave the tenant quota-dead' };
    if (ms - Date.now() > MAX_OVERRIDE_MS) return { error: 'expiresAt must be within 2 years' };
    return { iso: new Date(ms).toISOString() };
  }

  router.post('/tenants/:tenantId/plan-override', ownerOnly, (req: Request, res: Response) => {
    try {
      const { plan } = req.body || {};
      if (!plan || !VALID_PLANS.includes(plan)) {
        return res.status(400).json({ error: `Invalid plan. Must be one of: ${VALID_PLANS.join(', ')}` });
      }
      const expiry = parseOverrideExpiry(req.body?.expiresAt ?? req.body?.periodEnd);
      if ('error' in expiry) return res.status(400).json({ error: expiry.error });

      const tenant = tenantRepo.findById(req.params.tenantId) || tenantRepo.findBySlug(req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!requireTenant(tenant.id, res)) return;

      const normalizedPlan = normalizePlanId(plan);
      const now = new Date().toISOString();
      subRepo.update(tenant.id, {
        plan: normalizedPlan as any,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: expiry.iso,
        trialEnd: null,
        cancelledAt: null,
        scheduledChangeAction: null,
        scheduledChangeAt: null,
      } as any);
      tenantRepo.update(tenant.id, {
        plan: normalizedPlan as any,
        subscriptionStatus: 'active',
        subscriptionPeriodEnd: expiry.iso,
      });
      invalidateTenantCaches(tenant.id);

      const sub = subRepo.findByTenant(tenant.id);
      createContextLogger(logger).info(
        { tenantId: tenant.id, slug: tenant.slug, plan: normalizedPlan, periodEnd: expiry.iso, by: (req as any).user?.email },
        'Owner applied plan override',
      );
      res.json({
        ok: true,
        tenantId: tenant.id,
        slug: tenant.slug,
        plan: normalizedPlan,
        status: 'active',
        periodEnd: expiry.iso,
        effectivePlan: effectivePlanId(sub),
        conversationLimit: getPlanLimits(effectivePlanId(sub)).conversations,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner plan override failed');
      res.status(500).json({ error: 'Failed to apply plan override' });
    }
  });

  // ─── UPDATE PLAN ─────────────────────────────────────────────────────
  router.post('/tenants/:tenantId/plan', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      const { plan, periodEnd } = req.body;

      if (!plan || !VALID_PLANS.includes(plan)) {
        return res.status(400).json({ error: `Invalid plan. Must be one of: ${VALID_PLANS.join(', ')}` });
      }

      const billingPeriod = billingPeriodFromBody(req.body);
      if (!billingPeriod) {
        return res.status(400).json({ error: 'Invalid billingPeriod. Must be month or year' });
      }
      // An explicit periodEnd used to be stored unvalidated: a past or
      // garbage value returned ok:true while entitlement stayed free.
      let end: string;
      if (periodEnd !== undefined && periodEnd !== null && periodEnd !== '') {
        const expiry = parseOverrideExpiry(periodEnd);
        if ('error' in expiry) return res.status(400).json({ error: expiry.error.replace('expiresAt', 'periodEnd') });
        end = expiry.iso;
      } else {
        end = approvalPeriodEnd(billingPeriod);
      }
      if (!requireTenant(tenantId, res)) return;
      const normalizedPlan = normalizePlanId(plan);
      const now = new Date().toISOString();

      subRepo.update(tenantId, {
        plan: normalizedPlan as any,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: end,
        trialEnd: null,
        cancelledAt: null,
      });
      tenantRepo.update(tenantId, {
        plan: normalizedPlan as any,
        subscriptionStatus: 'active',
        subscriptionPeriodEnd: end,
      });
      invalidateTenantCaches(tenantId);

      createContextLogger(logger).info({ tenantId, plan: normalizedPlan, periodEnd: end }, 'Owner updated plan');
      res.json({ ok: true, plan: normalizedPlan, status: 'active', periodEnd: end });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner plan update failed');
      res.status(500).json({ error: 'Failed to update plan' });
    }
  });

  // ─── UPDATE SUBSCRIPTION STATUS ──────────────────────────────────────
  router.post('/tenants/:tenantId/status', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      const { status } = req.body;

      if (!status || !VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` });
      }

      if (!requireTenant(tenantId, res)) return;
      // Keep cancelledAt in step with status: cancelling stamps it,
      // returning to active/trialing clears it (null, not undefined).
      const cancelledAt = status === 'cancelled'
        ? new Date().toISOString()
        : (status === 'active' || status === 'trialing') ? null : undefined;
      subRepo.update(tenantId, { status, ...(cancelledAt !== undefined ? { cancelledAt } : {}) });
      tenantRepo.update(tenantId, { subscriptionStatus: status });
      invalidateTenantCaches(tenantId);

      createContextLogger(logger).info({ tenantId, status }, 'Owner updated subscription status');
      res.json({ ok: true, status });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner status update failed');
      res.status(500).json({ error: 'Failed to update status' });
    }
  });

  // ─── EXTEND PERIOD ──────────────────────────────────────────────────
  router.post('/tenants/:tenantId/extend', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      const { days } = req.body;
      const addDays = Math.max(1, Math.min(365, Number(days) || 30));

      if (!requireTenant(tenantId, res)) return;
      const sub = subRepo.findByTenant(tenantId);
      // Extending an already-expired period must count from now, or the
      // extension can land in the past and change nothing.
      const currentEnd = sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : new Date();
      const base = Math.max(currentEnd.getTime(), Date.now());
      const newEnd = new Date(base + addDays * 24 * 60 * 60 * 1000).toISOString();

      subRepo.update(tenantId, { currentPeriodEnd: newEnd });
      tenantRepo.update(tenantId, { subscriptionPeriodEnd: newEnd });
      invalidateTenantCaches(tenantId);

      createContextLogger(logger).info({ tenantId, days: addDays, newEnd }, 'Owner extended period');
      res.json({ ok: true, newPeriodEnd: newEnd, daysAdded: addDays });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner extend period failed');
      res.status(500).json({ error: 'Failed to extend period' });
    }
  });

  // ─── CANCEL SUBSCRIPTION ─────────────────────────────────────────────
  router.post('/tenants/:tenantId/cancel', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      if (!requireTenant(tenantId, res)) return;
      const now = new Date().toISOString();

      subRepo.update(tenantId, { status: 'cancelled', cancelledAt: now });
      tenantRepo.update(tenantId, { subscriptionStatus: 'cancelled' });
      invalidateTenantCaches(tenantId);

      createContextLogger(logger).info({ tenantId }, 'Owner cancelled subscription');
      res.json({ ok: true, status: 'cancelled', cancelledAt: now });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner cancel failed');
      res.status(500).json({ error: 'Failed to cancel subscription' });
    }
  });

  // ─── REACTIVATE ─────────────────────────────────────────────────────
  router.post('/tenants/:tenantId/reactivate', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      if (!requireTenant(tenantId, res)) return;
      const now = new Date().toISOString();
      const end = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      const sub = subRepo.findByTenant(tenantId);
      const stored = normalizePlanId(sub?.plan);
      const plan = stored !== 'free' ? stored : 'starter';

      subRepo.update(tenantId, { plan: plan as any, status: 'active', currentPeriodStart: now, currentPeriodEnd: end, trialEnd: null, cancelledAt: null });
      tenantRepo.update(tenantId, { plan: plan as any, subscriptionStatus: 'active', subscriptionPeriodEnd: end });
      invalidateTenantCaches(tenantId);

      createContextLogger(logger).info({ tenantId, plan }, 'Owner reactivated subscription');
      res.json({ ok: true, plan, status: 'active', periodEnd: end });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner reactivate failed');
      res.status(500).json({ error: 'Failed to reactivate subscription' });
    }
  });

  // ─── DELETE TENANT ──────────────────────────────────────────────────
  router.delete('/tenants/:tenantId', ownerOnly, async (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      // security143/144: capture live keys before the cascade destroys
      // their prefixes; revoke the synced pipeline copies after.
      // Agency children cascade-delete with the parent, so every
      // purge runs for each descendant too.
      const deletionIds = collectTenantDeletionIds(tenantRepo, [tenantId]);
      const liveKeysByTenant = new Map(deletionIds.map((id) => [
        id, apiKeyRepo.findByTenant(id),
      ]));
      const deleted = tenantRepo.delete(tenantId);
      if (!deleted) return res.status(404).json({ error: 'Tenant not found' });
      for (const id of deletionIds) {
        await revokeTenantKeysInPipeline(id, liveKeysByTenant.get(id) || []);
        purgeTenantKnowledgePipeline(knowledgeDb || db, id);
        invalidateTenantCaches(id);
        clearTenantDeletionCaches(id); // security97
      }

      createContextLogger(logger).info({ tenantId }, 'Owner deleted tenant');
      res.json({ ok: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner delete tenant failed');
      res.status(500).json({ error: 'Failed to delete tenant' });
    }
  });

  // ─── RENAME TENANT ──────────────────────────────────────────────────
  router.post('/tenants/:tenantId/rename', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });

      const { tenantId } = req.params;
      const { name } = req.body;
      if (!name || name.trim().length < 2) {
        return res.status(400).json({ error: 'Name must be at least 2 characters' });
      }
      if (!tenantRepo.findById(tenantId)) return res.status(404).json({ error: 'Tenant not found' });
      tenantRepo.update(tenantId, { name: name.trim() });
      res.json({ ok: true, name: name.trim() });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to rename tenant' });
    }
  });

  // ─── CREATE TENANT ──────────────────────────────────────────────────
  router.post('/tenants', ownerOnly, async (req: Request, res: Response) => {
    try {
      const { name, email, password, plan } = req.body;

      if (!name || name.trim().length < 2) {
        return res.status(400).json({ error: 'Workspace name must be at least 2 characters' });
      }
      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Valid email is required' });
      }
      if (!password || password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }

      const existing = userRepo.findByEmail(email);
      if (existing) {
        return res.status(409).json({ error: 'Email already registered' });
      }

      const user = userRepo.create({ email, password, name: name.trim(), passwordHash: await hashPasswordAsync(password) });
      const tenant = tenantRepo.create({ name: name.trim(), ownerId: user.id });
      // Operator-created tenant: same fail-closed default as signup —
      // app-host-only seed + allowlistRequired until the owner adds
      // their domain (dashboard banner prompts them).
      if (widgetConfigRepo) {
        try {
          widgetConfigRepo.upsert(tenant.id, {
            companyName: tenant.name,
            allowedDomains: initialAllowedDomains(undefined),
            allowlistRequired: true,
            widgetPaused: false,
          });
          invalidateWidgetAuthCache(tenant.id);
        } catch { /* seed must not fail tenant creation */ }
      }

      const normalizedPlan = plan && VALID_PLANS.includes(plan) ? normalizePlanId(plan) : 'free';
      const now = new Date().toISOString();
      const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      subRepo.init(tenant.id, normalizedPlan as any);
      if (normalizedPlan !== 'free') {
        subRepo.update(tenant.id, { plan: normalizedPlan as any, status: 'active', currentPeriodStart: now, currentPeriodEnd: periodEnd, trialEnd: null, cancelledAt: null });
        tenantRepo.update(tenant.id, { plan: normalizedPlan as any, subscriptionStatus: 'active', subscriptionPeriodEnd: periodEnd });
      }

      createContextLogger(logger).info({ tenantId: tenant.id, email, plan: normalizedPlan }, 'Owner created tenant');
      res.json({
        ok: true,
        tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
        user: { id: user.id, email: user.email, name: user.name },
        plan: normalizedPlan,
        message: 'Tenant created successfully. Credentials should be shared via a secure channel.',
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner create tenant failed');
      res.status(500).json({ error: 'Failed to create tenant' });
    }
  });

  // ─── PLATFORM STATS ─────────────────────────────────────────────────
  router.get('/stats', ownerOnly, (_req: Request, res: Response) => {
    try {
      res.json(buildOverview(db, tenantRepo, subRepo, conversationRepo, leadRepo, teamMemberRepo));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner stats failed');
      res.status(500).json({ error: 'Failed to get stats' });
    }
  });

  router.get('/overview', ownerOnly, (_req: Request, res: Response) => {
    try {
      res.json(buildOverview(db, tenantRepo, subRepo, conversationRepo, leadRepo, teamMemberRepo));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner overview failed');
      res.status(500).json({ error: 'Failed to get overview' });
    }
  });

  // ─── SIGNUP MONITORING ─────────────────────────────────────────
  router.get('/signups', ownerOnly, (req: Request, res: Response) => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const search = (req.query.search as string) || undefined;
      const result = signupEventRepo.list({ page, limit, search });
      // Link each signup to the business it became, so the owner can
      // act (plan, status, manage) instead of only emailing. A signup
      // whose user/business is gone stays null, never guessed.
      const items = (result.items || []).map((item: any) => {
        const user = item.userId ? userRepo.findById(item.userId)
          : (item.email ? userRepo.findByEmail(item.email) : null);
        const tenant = user ? tenantRepo.findByOwner(user.id)[0] : undefined;
        const sub = tenant ? subRepo.findByTenant(tenant.id) : null;
        return {
          ...item,
          emailVerified: user ? Boolean(user.emailVerified) : null,
          tenantId: tenant?.id || null,
          tenantName: tenant?.name || null,
          currentPlan: tenant ? normalizePlanId(sub?.plan || tenant.plan || 'free') : null,
          subscriptionStatus: tenant ? (sub?.status || tenant.subscriptionStatus || 'none') : null,
        };
      });
      res.json({ ...result, items });
    } catch (err: any) {
      // Table may not exist yet on PostgreSQL — return empty result instead of 500
      const page = parseInt(req.query.page as string) || 1;
      res.json({ items: [], total: 0, page, totalPages: 0 });
    }
  });

  router.get('/signups/stats', ownerOnly, (req: Request, res: Response) => {
    let total = 0;
    let today = 0;
    try { total = signupEventRepo.getTotalCount(); } catch {}
    try { today = signupEventRepo.getTodayCount(); } catch {}
    let scannedWebsites = 0;
    try {
      // dash1753: numerator and denominator must be the same
      // population. Counting every widget_configs row with a colour
      // (owner-created/demo businesses, second businesses) over
      // signup_events read as e.g. "167% of all signups". Count
      // signups whose own business has a detected colour, once per
      // signup; legacy rows link by email, same as GET /signups.
      scannedWebsites = (db.prepare(`
        SELECT COUNT(DISTINCT se.id) as c
        FROM signup_events se
        JOIN users u ON u.id = se.user_id OR LOWER(u.email) = LOWER(se.email)
        JOIN tenants t ON t.owner_id = u.id
        JOIN widget_configs wc ON wc.tenant_id = t.id
        WHERE wc.detected_primary_color IS NOT NULL
          AND TRIM(wc.detected_primary_color) <> ''
      `).get() as any).c || 0;
    } catch {}
    res.json({ total, today, scannedWebsites, conversionRate: total > 0 ? Math.round((scannedWebsites / total) * 100) : 0 });
  });

  // ─── WHOP RECONCILIATION ─────────────────────────────────────────────
  // Payments/memberships the webhook could not attribute (or could not map
  // to a tier) are dead-lettered in billing_events instead of dropped.
  // The owner lists them here and resolves one by naming the workspace it
  // belongs to; resolution applies the same activate/downgrade rules as
  // the webhook and marks the event resolved so it leaves the list.
  function deadLetterRows(limit: number): any[] {
    try {
      return db.prepare(
        "SELECT * FROM billing_events WHERE status LIKE 'dead_letter:%' ORDER BY created_at DESC LIMIT ?"
      ).all(limit) as any[];
    } catch { return []; }
  }

  function summariseDeadLetter(row: any) {
    let parsed: ReturnType<typeof parseWhopEvent> | null = null;
    let amount: number | null = null;
    try {
      const event = JSON.parse(row.payload || '{}');
      parsed = parseWhopEvent(event);
      amount = parsed.amount;
    } catch { /* payload unreadable — surface the row anyway */ }
    return {
      id: row.id,
      eventId: row.paddle_event_id,
      eventType: row.event_type,
      reason: String(row.status || '').replace(/^dead_letter:/, ''),
      tenantId: row.tenant_id || null,
      customerEmail: parsed?.customerEmail || '',
      variantId: parsed?.variantId || '',
      planId: parsed ? findPlanByWhopPlanId(parsed.variantId) : null,
      membershipId: parsed?.membershipId || '',
      customerId: parsed?.customerId || '',
      metadataTenantId: parsed?.metadataTenantId || '',
      amount,
      createdAt: row.created_at,
    };
  }

  router.get('/billing/unmatched', ownerOnly, (req: Request, res: Response) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const items = deadLetterRows(limit).map(summariseDeadLetter);
    // dash1753: total is the real dead-letter count, not the page
    // size — past the limit the panel heading undercounted the
    // payments waiting and contradicted platform-health.
    let total = items.length;
    try {
      total = Number((db.prepare(
        "SELECT COUNT(*) AS c FROM billing_events WHERE status LIKE 'dead_letter:%'",
      ).get() as any)?.c) || 0;
    } catch { /* table absent: page length is all that is known */ }
    res.json({ items, total });
  });

  router.post('/billing/unmatched/:eventId/resolve', ownerOnly, (req: Request, res: Response) => {
    const tenantId = String(req.body?.tenantId || '');
    if (!tenantId) return res.status(400).json({ error: 'tenantId is required' });
    const tenant = tenantRepo.findById(tenantId);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    let row: any = null;
    try {
      row = db.prepare(
        "SELECT * FROM billing_events WHERE (id = ? OR paddle_event_id = ?) AND status LIKE 'dead_letter:%'"
      ).get(req.params.eventId, req.params.eventId);
    } catch { /* fall through to 404 */ }
    if (!row) return res.status(404).json({ error: 'Unmatched billing event not found (already resolved?)' });

    let event: any = {};
    try { event = JSON.parse(row.payload || '{}'); } catch { /* parsed fields empty */ }
    const parsed = parseWhopEvent(event);
    const type = parsed.type || row.event_type;
    // Same status-based classification as the webhook: a dead-lettered
    // membership.updated resolves by its payload status, not its name.
    const action = whopEventAction(parsed);

    if (action === 'activate') {
      const planId = findPlanByWhopPlanId(parsed.variantId);
      if (!planId) {
        return res.status(409).json({ error: 'Variant does not map to a configured tier — fix WHOP_PLAN_*/WHOP_VARIANT_* env first, then resolve' });
      }
      if (!subRepo.findByTenant(tenantId)) subRepo.init(tenantId, 'free');
      const existingEnd = subRepo.findByTenant(tenantId)?.currentPeriodEnd;
      const periodEnd = existingEnd && new Date(existingEnd).getTime() > Date.now()
        ? existingEnd
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      subRepo.update(tenantId, {
        plan: planId as any, status: 'active',
        currentPeriodEnd: periodEnd,
        paddleSubscriptionId: parsed.membershipId || undefined,
        paddleCustomerId: parsed.customerId || undefined,
        paddlePriceId: parsed.variantId || undefined,
        trialEnd: null,
        cancelledAt: null,
      } as any);
      tenantRepo.update(tenantId, {
        plan: planId as any, subscriptionStatus: 'active', subscriptionPeriodEnd: periodEnd,
        paddleCustomerId: parsed.customerId || undefined,
      } as any);
    } else if (action === 'deactivate' || action === 'past_due' || action === 'refund' || action === 'dispute') {
      const sub = subRepo.findByTenant(tenantId);
      const bound = sub?.paddleSubscriptionId || '';
      if (bound && parsed.membershipId && bound !== parsed.membershipId) {
        return res.status(409).json({ error: 'Membership does not match the workspace bound membership — refusing to downgrade' });
      }
      if (!sub) subRepo.init(tenantId, 'free');
      if (action === 'past_due') {
        if (sub && sub.plan !== 'free') {
          // Same bounded grace as the webhook (Phase 1C): stamp the
          // deadline, never extend an existing one.
          const alreadyStamped = sub.status === 'past_due'
            && sub.scheduledChangeAction === PAST_DUE_GRACE_ACTION && !!sub.scheduledChangeAt;
          const anchorMs = (sub.currentPeriodEnd && Number.isFinite(Date.parse(sub.currentPeriodEnd))
            ? Date.parse(sub.currentPeriodEnd) : parsed.eventTimeMs ?? Date.now());
          subRepo.update(tenantId, {
            status: 'past_due',
            ...(alreadyStamped ? {} : {
              scheduledChangeAction: PAST_DUE_GRACE_ACTION,
              scheduledChangeAt: new Date(anchorMs + PAST_DUE_GRACE_DAYS * 86400000).toISOString(),
            }),
          } as any);
          tenantRepo.update(tenantId, { subscriptionStatus: 'past_due' } as any);
        }
      } else if (action === 'refund' || action === 'dispute') {
        // Owner manually attributing a dead-lettered refund/dispute:
        // only a terminal full refund / lost dispute revokes; partial,
        // pending and open-dispute records resolve without downgrading
        // (invoice marking happens on the webhook path; here the
        // owner is confirming attribution, not re-deciding the money).
        const terminal = action === 'dispute'
          ? parsed.status === 'lost' || parsed.status === 'prevented'
          : !['pending', 'processing', 'refund_processing', 'failed', 'refund_failed', 'canceled', 'cancelled'].includes(parsed.status);
        if (terminal && sub && sub.plan !== 'free') {
          subRepo.update(tenantId, {
            status: 'cancelled', plan: 'free', cancelledAt: new Date().toISOString(),
            scheduledChangeAction: null, scheduledChangeAt: null,
          } as any);
          tenantRepo.update(tenantId, { plan: 'free', subscriptionStatus: 'cancelled' } as any);
        }
      } else {
        subRepo.update(tenantId, { status: 'cancelled', plan: 'free', cancelledAt: new Date().toISOString() } as any);
        tenantRepo.update(tenantId, { plan: 'free', subscriptionStatus: 'cancelled' } as any);
      }
    } else {
      return res.status(409).json({ error: `Event type ${type} cannot be resolved into a plan change` });
    }

    try {
      db.prepare("UPDATE billing_events SET status = 'resolved:manual', tenant_id = ?, processed_at = ? WHERE id = ?")
        .run(tenantId, new Date().toISOString(), row.id);
    } catch (err: any) {
      createContextLogger(logger).error({ err, eventId: row.id }, 'Whop reconciliation mark-resolved failed');
    }
    createContextLogger(logger).info({ eventId: row.paddle_event_id, tenantId, type }, 'Whop dead letter resolved by owner');
    res.json({ resolved: true, eventId: row.paddle_event_id, tenantId, plan: subRepo.findByTenant(tenantId)?.plan || 'free' });
  });

  return router;
}

function getPlanPrice(plan: string): number {
  const normalizedPlan = normalizePlanId(plan);
  const prices: Record<string, number> = { free: 0, starter: 29, pro: 49, advanced: 99 };
  return prices[normalizedPlan] || 0;
}

/**
 * Monthly value of one active plan (dash1753-dec29): an annual
 * subscriber was priced at the MONTHLY list price, so a $950/year
 * Advanced plan read as $99/month instead of ~$79.17 — the yearly
 * price never divided by its 12 months. The bound Whop variant id
 * recorded on the subscription identifies the interval (the same
 * signal billing's currentInterval reads, variant-alias env
 * included); a known annual variant counts at yearly/12 from the
 * tier catalog. Monthly, unknown-variant and variant-less rows
 * (manual overrides) keep the monthly list price — an interval is
 * never invented for a row that does not record one.
 */
function getMonthlyPlanValue(plan: string, paddlePriceId?: string): number {
  const tier = getTierById(normalizePlanId(plan));
  if (tier && paddlePriceId
    && (paddlePriceId === getTierWhopPlanId(tier.id, 'year')
      || paddlePriceId === whopVariantId(tier.id, 'year'))) {
    return tier.yearly.price / 12;
  }
  return getPlanPrice(plan);
}

/**
 * dash1853: whether the row's billing interval is actually recorded.
 * A variant-less row (manual override) or a variant id absent from
 * env (rotated/unset Whop plan env) is priced at the monthly list
 * price by getMonthlyPlanValue even when the subscriber is annual,
 * while the panel claimed "annual plans at yearly price ÷ 12"
 * unqualified. The interval cannot be inferred instead — period span
 * is not evidence, since webhook renewals keep the original
 * currentPeriodStart and a loyal monthly row's span grows past a
 * year — so the overview counts these rows and the panel names the
 * count beside the estimate.
 */
function hasRecordedInterval(plan: string, paddlePriceId?: string): boolean {
  const tier = getTierById(normalizePlanId(plan));
  if (!tier || !paddlePriceId) return false;
  return (['month', 'year'] as const).some(interval =>
    paddlePriceId === getTierWhopPlanId(tier.id, interval)
    || paddlePriceId === whopVariantId(tier.id, interval));
}

// Aggregate owner overview from live rows only — every number below is a
// COUNT/SUM over tenant data or an env-config boolean. No placeholders.
function buildOverview(db: any, tenantRepo: any, subRepo: any, conversationRepo: any, leadRepo: any, teamMemberRepo: any) {
  const count = (sql: string, ...params: any[]): number => {
    try { return Number((db.prepare(sql).get(...params) as any)?.c || 0); } catch { return 0; }
  };
  const rows = (sql: string, ...params: any[]): any[] => {
    try { return db.prepare(sql).all(...params) as any[]; } catch { return []; }
  };
  const day = 24 * 60 * 60 * 1000;
  const since7 = new Date(Date.now() - 7 * day).toISOString();
  const since30 = new Date(Date.now() - 30 * day).toISOString();

  // dash1753: every tenant/subscription, not the newest 10,000 —
  // totalTenants, MRR and plan distribution undercounted past it.
  const tenants = listAllTenants(tenantRepo);
  const subs = listAllSubscriptions(subRepo);
  const subByTenant = new Map(subs.map((s: any) => [s.tenantId, s]));
  let mrr = 0, mrrUnknownIntervalCount = 0, activeSubscriptions = 0, trialSubscriptions = 0, pastDue = 0, cancelled = 0;
  const planDistribution: Record<string, number> = {};
  for (const t of tenants) {
    const s: any = subByTenant.get(t.id);
    const plan = normalizePlanId((s?.plan || t.plan || 'free').toLowerCase());
    const status = (s?.status || t.subscriptionStatus || 'none').toLowerCase();
    planDistribution[plan] = (planDistribution[plan] || 0) + 1;
    // Modelled MRR: list price x active-status rows, annual plans
    // at yearly/12 (dash1753-dec29). Not collected revenue — no
    // payment/invoice amount is read here.
    if (status === 'active') {
      activeSubscriptions++;
      mrr += getMonthlyPlanValue(plan, s?.paddlePriceId);
      // dash1853: paid rows priced at monthly list without a recorded
      // interval — named on the panel, never silently annual-priced.
      if (getPlanPrice(plan) > 0 && !hasRecordedInterval(plan, s?.paddlePriceId)) {
        mrrUnknownIntervalCount++;
      }
    }
    if (status === 'trialing') trialSubscriptions++;
    if (status === 'past_due') pastDue++;
    if (status === 'cancelled' || status === 'expired') cancelled++;
  }

  const totalConversations = count('SELECT COUNT(*) as c FROM conversations');
  const totalLeads = count('SELECT COUNT(*) as c FROM leads');
  const documentsTotal = count('SELECT COUNT(*) as c FROM kb_documents');
  const documentsFailed = count("SELECT COUNT(*) as c FROM kb_documents WHERE status = 'failed'");
  const documentsProcessing = count("SELECT COUNT(*) as c FROM kb_documents WHERE status IN ('queued','processing','parsing','embedding','pending')");
  const chunksTotal = count('SELECT COUNT(*) as c FROM kb_chunks');
  const tenantsWithKnowledge = count('SELECT COUNT(DISTINCT tenant_id) as c FROM kb_chunks');
  const tenantsWithoutKnowledge = Math.max(0, tenants.length - tenantsWithKnowledge);

  const whopKeys = ['STARTER_MONTHLY','STARTER_YEARLY','PRO_MONTHLY','PRO_YEARLY','ADVANCED_MONTHLY','ADVANCED_YEARLY'];
  // Blank/whitespace-only is not configured (ops 0032): a blank
  // paste counted toward whop.ready while checkout/webhook
  // consumers got an unusable value.
  const checkoutConfigured = whopKeys.filter(k => isEnvValueConfigured(process.env[`WHOP_CHECKOUT_${k}`])).length;
  const planIdsConfigured = whopKeys.filter(k => isEnvValueConfigured(process.env[`WHOP_PLAN_${k}`])).length;
  const webhookSecretSet = isEnvValueConfigured(process.env.WHOP_WEBHOOK_SECRET);

  // Owner ops (Burhan 2026-12-30: owner dashboard mein aur features).
  // Measured-or-null: a missing table/column yields null, never 0.
  const maybeRows = (sql: string, ...params: any[]): any[] | null => {
    try { return db.prepare(sql).all(...params) as any[]; } catch { return null; }
  };
  const maybeOne = (sql: string, ...params: any[]): any | null => {
    try { return db.prepare(sql).get(...params) ?? null; } catch { return null; }
  };
  const period = new Date().toISOString().slice(0, 7);
  const usageRow = maybeOne(
    'SELECT COALESCE(SUM(messages_used),0) as messages, COALESCE(SUM(tokens_used),0) as tokens, COALESCE(SUM(cost_usd),0) as cost FROM usage_records WHERE period = ?', period);
  const usageByBusiness = maybeRows(
    `SELECT u.tenant_id as id, t.name as name, u.messages_used as messages, u.tokens_used as tokens, u.cost_usd as cost
     FROM usage_records u LEFT JOIN tenants t ON t.id = u.tenant_id WHERE u.period = ?
     ORDER BY u.cost_usd DESC, u.messages_used DESC LIMIT 5`, period);
  const latencyRow = maybeOne(
    `SELECT COUNT(*) as samples, AVG(latency_ms) as avg_ms, MAX(latency_ms) as max_ms FROM messages
     WHERE role = 'assistant' AND latency_ms IS NOT NULL AND created_at >= ?`, since7);
  const unavailableRow = maybeOne(
    `SELECT COUNT(*) as c FROM messages WHERE role = 'assistant' AND created_at >= ?
     AND (LOWER(content) LIKE '%temporarily unavailable%' OR COALESCE(safety_flags,'') LIKE '%fallback%')`, since7);
  const assistantRow = maybeOne(
    "SELECT COUNT(*) as c FROM messages WHERE role = 'assistant' AND created_at >= ?", since7);
  const gapTotal = maybeOne('SELECT COUNT(*) as c FROM unanswered_questions WHERE resolved_at IS NULL');
  const gapsByBusiness = maybeRows(
    `SELECT u.tenant_id as id, t.name as name, COUNT(*) as gaps FROM unanswered_questions u
     LEFT JOIN tenants t ON t.id = u.tenant_id WHERE u.resolved_at IS NULL
     GROUP BY u.tenant_id, t.name ORDER BY gaps DESC LIMIT 5`);
  const topQuestions = maybeRows(
    `SELECT LOWER(TRIM(content)) as question, COUNT(*) as asks FROM messages
     WHERE role = 'user' AND created_at >= ? AND LENGTH(TRIM(content)) BETWEEN 3 AND 160
     GROUP BY LOWER(TRIM(content)) ORDER BY asks DESC LIMIT 5`, since30);
  const leadsByBusiness = maybeRows(
    `SELECT l.tenant_id as id, t.name as name, COUNT(*) as leads FROM leads l
     LEFT JOIN tenants t ON t.id = l.tenant_id WHERE l.created_at >= ?
     GROUP BY l.tenant_id, t.name ORDER BY leads DESC LIMIT 5`, since30);
  const supportRow = maybeOne(
    `SELECT COUNT(*) as open_tickets, MIN(created_at) as oldest_open FROM support_tickets WHERE status = 'open'`);
  const supportOld = maybeOne(
    `SELECT COUNT(*) as c FROM support_tickets WHERE status = 'open' AND created_at < ?`,
    new Date(Date.now() - day).toISOString());
  const auditRecent = maybeRows(
    `SELECT a.event_type as event_type, a.resource_type as resource_type, a.created_at as created_at, t.name as tenant_name
     FROM audit_logs a LEFT JOIN tenants t ON t.id = a.tenant_id ORDER BY a.created_at DESC LIMIT 8`);
  const ops = {
    period,
    usage: usageRow ? { messages: Number(usageRow.messages || 0), tokens: Number(usageRow.tokens || 0),
      costUsd: Math.round(Number(usageRow.cost || 0) * 10000) / 10000 } : null,
    usageByBusiness: usageByBusiness?.map(r => ({ id: r.id, name: r.name, messages: Number(r.messages || 0),
      tokens: Number(r.tokens || 0), costUsd: Math.round(Number(r.cost || 0) * 10000) / 10000 })) ?? null,
    latency7d: latencyRow && Number(latencyRow.samples || 0) > 0 ? { samples: Number(latencyRow.samples),
      avgMs: Math.round(Number(latencyRow.avg_ms || 0)), maxMs: Number(latencyRow.max_ms || 0) } : null,
    unavailable7d: unavailableRow ? Number(unavailableRow.c || 0) : null,
    assistantReplies7d: assistantRow ? Number(assistantRow.c || 0) : null,
    knowledgeGaps: gapTotal ? Number(gapTotal.c || 0) : null,
    gapsByBusiness: gapsByBusiness?.map(r => ({ id: r.id, name: r.name, gaps: Number(r.gaps || 0) })) ?? null,
    topQuestions: topQuestions?.map(r => ({ question: String(r.question).slice(0, 120), asks: Number(r.asks || 0) })) ?? null,
    leadsByBusiness: leadsByBusiness?.map(r => ({ id: r.id, name: r.name, leads: Number(r.leads || 0) })) ?? null,
    support: supportRow ? { open: Number(supportRow.open_tickets || 0), oldestOpenAt: supportRow.oldest_open || null,
      openOver24h: supportOld ? Number(supportOld.c || 0) : null } : null,
    auditRecent: auditRecent?.map(r => ({ event: r.event_type, resource: r.resource_type,
      tenantName: r.tenant_name, createdAt: r.created_at })) ?? null,
  };

  const bridgeDead = (db as any)?.bridgeDead === true;
  let dbLatencyMs: number | null = null;
  if (!bridgeDead) {
    const start = Date.now();
    try { db.prepare('SELECT 1').get(); dbLatencyMs = Date.now() - start; } catch { dbLatencyMs = null; }
  }

  return {
    totalTenants: tenants.length,
    // Cents: yearly/12 fractions must not ship as 108.16666666666667.
    mrr: Math.round(mrr * 100) / 100,
    mrrUnknownIntervalCount,
    activeSubscriptions,
    trialSubscriptions,
    pastDueSubscriptions: pastDue,
    cancelledSubscriptions: cancelled,
    planDistribution,
    totalConversations,
    conversations7d: count('SELECT COUNT(*) as c FROM conversations WHERE started_at >= ?', since7),
    conversations30d: count('SELECT COUNT(*) as c FROM conversations WHERE started_at >= ?', since30),
    // "Active now" = touched in the last 30 minutes; status alone
    // counts every conversation that was never closed.
    activeConversations: count(
      "SELECT COUNT(*) as c FROM conversations WHERE status = 'active' AND COALESCE(updated_at, started_at) >= ?",
      new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    ),
    totalLeads,
    leads7d: count('SELECT COUNT(*) as c FROM leads WHERE created_at >= ?', since7),
    leads30d: count('SELECT COUNT(*) as c FROM leads WHERE created_at >= ?', since30),
    totalTeamMembers: tenants.reduce((n: number, t: any) => n + teamMemberRepo.findByTenant(t.id).length, 0),
    knowledge: {
      documentsTotal, documentsFailed, documentsProcessing, chunksTotal,
      tenantsWithKnowledge, tenantsWithoutKnowledge,
      healthy: documentsFailed === 0,
    },
    recentLeads: rows(
      `SELECT l.id, l.email, l.phone, l.name, l.lead_score, l.buying_intent, l.created_at, t.name as tenant_name
       FROM leads l LEFT JOIN tenants t ON t.id = l.tenant_id ORDER BY l.created_at DESC LIMIT 8`,
    ).map(r => ({ id: r.id, email: r.email, phone: r.phone, name: r.name, leadScore: r.lead_score, buyingIntent: r.buying_intent, createdAt: r.created_at, tenantName: r.tenant_name })),
    recentConversations: rows(
      `SELECT c.id, c.status, c.message_count, c.started_at, t.name as tenant_name,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.tenant_id = c.tenant_id ORDER BY m.sequence_number DESC LIMIT 1) as last_message
       FROM conversations c LEFT JOIN tenants t ON t.id = c.tenant_id ORDER BY c.started_at DESC LIMIT 8`,
    ).map(r => ({ id: r.id, status: r.status, messageCount: r.message_count, startedAt: r.started_at, tenantName: r.tenant_name, lastMessage: r.last_message ? String(r.last_message).slice(0, 140) : null })),
    topTenants: rows(
      `SELECT t.id, t.name, COUNT(c.id) as conversations FROM tenants t
       LEFT JOIN conversations c ON c.tenant_id = t.id GROUP BY t.id, t.name
       ORDER BY conversations DESC LIMIT 5`,
    ).map(r => ({ id: r.id, name: r.name, conversations: Number(r.conversations || 0) })),
    whop: {
      checkoutConfigured,
      checkoutTotal: whopKeys.length,
      planIdsConfigured,
      webhookSecretSet,
      portalUrl: process.env.WHOP_PORTAL_URL || 'https://whop.com/hub',
      ready: checkoutConfigured === whopKeys.length && planIdsConfigured === whopKeys.length && webhookSecretSet,
    },
    system: {
      status: bridgeDead || dbLatencyMs === null ? 'degraded' : 'ok',
      database: bridgeDead || dbLatencyMs === null ? 'disconnected' : 'connected',
      dbLatencyMs,
      uptimeSeconds: Math.round(process.uptime()),
      nodeEnv: process.env.NODE_ENV || 'development',
      version: resolveAppVersion(), // canonical, ops 0232
    },
    ops,
    generatedAt: new Date().toISOString(),
  };
}
