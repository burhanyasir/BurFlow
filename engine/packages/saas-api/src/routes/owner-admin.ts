import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import {
  UserRepository, TenantRepository, ConversationRepository,
  UsageRepository, KnowledgeBaseRepository, KbDocumentRepository,
  ApiKeyRepository, AnalyticsRepository, SubscriptionRepository,
  MessageRepository, LeadRepository, HandoffRequestRepository,
  TeamMemberRepository, WidgetConfigRepository, AuditLogRepository,
  WebsiteScannerService, WebsiteScanRepository, listCatalogueConflicts,
  findPlanByWhopPlanId, normalizePlanId, effectivePlanId, getPlanLimits,
  getTierById, getTierWhopPlanId, whopVariantId,
  PAST_DUE_GRACE_DAYS, PAST_DUE_GRACE_ACTION, hashPasswordAsync,
  parseTypedPlanMode, resolveTypedPlanMode, TYPED_PLAN_MODE_FLAG_KEY,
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
import { summarizeOrderFeed } from '../services/order-feed';
import { qualitySummary } from '../services/knowledge-quality/knowledge-quality-store';
import { randomUUID } from 'crypto';

/** Optional power-admin wiring (dashAB dec31): appended so existing
 *  positional callers/tests keep working. Absent scanner = rescan
 *  answers an honest 501; absent auditRepo = platform audit table
 *  only (tenant audit view just misses the mirror row). */
export interface OwnerPowerDeps {
  auditRepo?: AuditLogRepository;
  scanner?: WebsiteScannerService;
  scanRepo?: WebsiteScanRepository;
}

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
  powerDeps?: OwnerPowerDeps,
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

  // ─── OWNER POWER ADMIN helpers (dashAB dec31) ─────────────────────
  // Platform-scope audit: audit_logs.tenant_id is NOT NULL REFERENCES
  // tenants, so platform actions (export, announcement-to-all) cannot
  // land there. owner_audit_logs (migration 029) carries every owner
  // power action; tenant-scoped ones also mirror into audit_logs via
  // the audit repo so the tenant's own audit view shows them.
  // Summaries carry tenant id/name + before/after values only — no
  // emails or other PII. Schema is lazily ensured (same pattern as
  // knowledge-quality) so a deploy ahead of migration 029 still
  // works; a failed ensure/audit write is reported as
  // auditLogged:false, never silently claimed.
  let powerSchemaReady = false;
  function ensurePowerSchema(): boolean {
    if (powerSchemaReady) return true;
    try {
      try { db.exec('ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS chat_limit_override INTEGER'); }
      catch { try { db.exec('ALTER TABLE subscriptions ADD COLUMN chat_limit_override INTEGER'); } catch {} }
      db.exec(`
        CREATE TABLE IF NOT EXISTS owner_announcements (
          id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
          audience TEXT NOT NULL DEFAULT 'all', created_by TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tenant_feature_flag_overrides (
          tenant_id TEXT NOT NULL, flag_key TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0, value TEXT,
          updated_by TEXT, updated_at TEXT NOT NULL,
          PRIMARY KEY (tenant_id, flag_key)
        );
        CREATE TABLE IF NOT EXISTS owner_audit_logs (
          id TEXT PRIMARY KEY, actor_email TEXT, action TEXT NOT NULL,
          tenant_id TEXT, tenant_name TEXT,
          before_summary TEXT, after_summary TEXT, created_at TEXT NOT NULL
        );
      `);
      // Mode value column (migration 031) on a pre-031 table.
      try { db.exec('ALTER TABLE tenant_feature_flag_overrides ADD COLUMN IF NOT EXISTS value TEXT'); }
      catch { try { db.exec('ALTER TABLE tenant_feature_flag_overrides ADD COLUMN value TEXT'); } catch {} }
      powerSchemaReady = true;
      return true;
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner power schema ensure failed');
      return false;
    }
  }

  function auditOwner(
    req: Request,
    action: string,
    tenant: { id: string; name?: string } | null,
    before: unknown,
    after: unknown,
  ): boolean {
    const actor = (req as any).user?.email || OWNER_EMAIL || null;
    let logged = false;
    if (ensurePowerSchema()) {
      try {
        db.prepare(
          `INSERT INTO owner_audit_logs
             (id, actor_email, action, tenant_id, tenant_name, before_summary, after_summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          randomUUID(), actor, action, tenant?.id || null, tenant?.name || null,
          before === undefined ? null : JSON.stringify(before),
          after === undefined ? null : JSON.stringify(after),
          new Date().toISOString(),
        );
        logged = true;
      } catch (err: any) {
        createContextLogger(logger).error({ err, action }, 'Owner audit write failed');
      }
    }
    if (tenant && powerDeps?.auditRepo) {
      try {
        powerDeps.auditRepo.record(tenant.id, {
          userId: (req as any).user?.sub,
          userName: actor || 'owner',
          eventType: action,
          resourceType: 'tenant',
          resourceId: tenant.id,
          details: `Owner action ${action} on ${tenant.name || tenant.id}: ${JSON.stringify({ before, after })}`.slice(0, 500),
        });
      } catch (err: any) {
        createContextLogger(logger).error({ err, action }, 'Owner audit mirror write failed');
      }
    }
    return logged;
  }

  /** Real per-tenant signals for list/impersonate; null when the
   *  source is unavailable — never an invented number. */
  function tenantSignals(tenantId: string) {
    let conflictsCount: number | null = null;
    try { conflictsCount = listCatalogueConflicts(db, tenantId).length; } catch { conflictsCount = null; }
    let boughtCount: number | null = null;
    try {
      boughtCount = summarizeOrderFeed(db, tenantId, '1970-01-01T00:00:00.000Z').orders;
    } catch { boughtCount = null; }
    let knowledgeQuality: { avgScore: number; turnCount: number; knowledgeGapTurns: number; days: number } | null = null;
    try {
      const q = qualitySummary(db, tenantId, { days: 30, worstLimit: 1 });
      knowledgeQuality = q.turnCount > 0
        ? { avgScore: q.avgScore, turnCount: q.turnCount, knowledgeGapTurns: q.knowledgeGapTurns, days: q.days }
        : null;
    } catch { knowledgeQuality = null; }
    let widgetPaused: boolean | null = null;
    try {
      const cfg: any = widgetConfigRepo ? widgetConfigRepo.get(tenantId) : null;
      widgetPaused = cfg ? cfg.widgetPaused === true : null;
    } catch { widgetPaused = null; }
    return { conflictsCount, boughtCount, knowledgeQuality, widgetPaused };
  }

  function effectiveChatLimit(sub: any): number {
    return typeof sub?.chatLimitOverride === 'number'
      ? sub.chatLimitOverride
      : getPlanLimits(effectivePlanId(sub)).conversations;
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
        // dashAB dec31: real health signals, null when unavailable.
        const signals = tenantSignals(tenant.id);
        const status = s?.status || tenant.subscriptionStatus || 'none';
        const healthStatus = signals.widgetPaused === true ? 'paused'
          : status === 'past_due' ? 'past_due'
          : docStatus.failed > 0 ? 'failed_documents'
          : (signals.conflictsCount ?? 0) > 0 ? 'knowledge_conflicts'
          : 'ok';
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
          usageLimit: effectiveChatLimit(s),
          chatLimitOverride: typeof s?.chatLimitOverride === 'number' ? s.chatLimitOverride : null,
          widgetPaused: signals.widgetPaused,
          conflictsCount: signals.conflictsCount,
          boughtCount: signals.boughtCount,
          knowledgeQuality: signals.knowledgeQuality,
          healthStatus,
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

  // ─── TENANTS EXPORT CSV (owner, no PII) ─────────────────────────────
  // Registered before /tenants/:tenantId so "export.csv" is never
  // read as a tenant id. Columns are id/name/plan/status/usage/
  // quota/created only — no owner email or other PII leaves here.
  router.get('/tenants/export.csv', ownerOnly, (req: Request, res: Response) => {
    try {
      const esc = (v: unknown) => {
        const s = String(v ?? '');
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const rows = listAllTenants(tenantRepo).map((tenant: any) => {
        const s = subRepo.findByTenant(tenant.id);
        return [
          tenant.id,
          tenant.name || 'Unknown',
          normalizePlanId(s?.plan || tenant.plan || 'free'),
          s?.status || tenant.subscriptionStatus || 'none',
          usageRepo.getCurrentMonthConversations(tenant.id),
          effectiveChatLimit(s),
          tenant.createdAt || '',
        ].map(esc).join(',');
      });
      const auditLogged = auditOwner(req, 'owner.tenants_exported', null, undefined, { rows: rows.length });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="burflow-tenants.csv"');
      res.setHeader('X-Audit-Logged', auditLogged ? 'true' : 'false');
      res.send(['id,name,plan,status,usage,quota,created', ...rows].join('\n') + '\n');
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner tenants export failed');
      res.status(500).json({ error: 'Failed to export tenants' });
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

  // ─── OWNER POWER ADMIN (dashAB dec31) ─────────────────────────────
  // Every route below is ownerOnly and every mutation (plus the
  // read-only impersonate snapshot and the CSV export) is
  // audit-logged via auditOwner with before/after summaries.

  // Kill-switch: widget_configs.widget_paused is the real gate —
  // evaluateOrigin (middleware/auth) refuses widget token mint and
  // chat with 403 WIDGET_PAUSED regardless of the domain allowlist,
  // and the widget config route surfaces the same flag. Subscription
  // status 'paused' alone does not stop chat, so this flips the
  // widget flag (creating the config row when a legacy tenant has
  // none) and busts the auth/tenant caches so it bites immediately.
  router.post('/tenants/:tenantId/kill-switch', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });
      const { on, confirm } = req.body || {};
      if (typeof on !== 'boolean') {
        return res.status(400).json({ error: 'on (boolean) is required' });
      }
      if (confirm !== true) {
        return res.status(400).json({
          error: 'confirm:true is required — the kill-switch stops this tenant\'s chat immediately',
          code: 'CONFIRM_REQUIRED',
        });
      }
      const tenant = tenantRepo.findById(req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const before = tenantSignals(tenant.id).widgetPaused;
      if (widgetConfigRepo) {
        widgetConfigRepo.upsert(tenant.id, { companyName: tenant.name, widgetPaused: on });
      } else {
        // Mounts without the repo (tests/legacy): same row, raw SQL.
        const now = new Date().toISOString();
        const existing = db.prepare('SELECT id FROM widget_configs WHERE tenant_id = ?').get(tenant.id);
        if (existing) {
          db.prepare('UPDATE widget_configs SET widget_paused = ?, updated_at = ? WHERE tenant_id = ?')
            .run(on ? 1 : 0, now, tenant.id);
        } else {
          db.prepare(
            `INSERT INTO widget_configs (id, tenant_id, company_name, widget_paused, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(randomUUID(), tenant.id, tenant.name || 'My Company', on ? 1 : 0, now, now);
        }
      }
      invalidateTenantCaches(tenant.id);
      const auditLogged = auditOwner(req, on ? 'owner.kill_switch_on' : 'owner.kill_switch_off',
        { id: tenant.id, name: tenant.name }, { widgetPaused: before }, { widgetPaused: on });
      res.json({ ok: true, tenantId: tenant.id, widgetPaused: on, auditLogged });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner kill-switch failed');
      res.status(500).json({ error: 'Failed to change kill-switch' });
    }
  });

  // Impersonate (read-only snapshot): deliberately mints NO tenant
  // session/token and grants no write path — it is the owner's
  // at-a-glance view of one business, audit-logged like a mutation
  // because it exposes that business's numbers.
  router.post('/tenants/:tenantId/impersonate', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });
      const tenant = tenantRepo.findById(req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const sub = subRepo.findByTenant(tenant.id);
      const docStatus = docRepo.countByStatus(tenant.id);
      const signals = tenantSignals(tenant.id);
      const auditLogged = auditOwner(req, 'owner.impersonate_snapshot',
        { id: tenant.id, name: tenant.name }, undefined, { readOnly: true });
      res.json({
        ok: true,
        readOnly: true,
        auditLogged,
        snapshot: {
          tenantId: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          plan: normalizePlanId(sub?.plan || tenant.plan || 'free'),
          effectivePlan: effectivePlanId(sub),
          subscriptionStatus: sub?.status || tenant.subscriptionStatus || 'none',
          currentPeriodEnd: sub?.currentPeriodEnd || tenant.subscriptionPeriodEnd || null,
          usageThisMonth: usageRepo.getCurrentMonthConversations(tenant.id),
          chatLimit: effectiveChatLimit(sub),
          chatLimitOverride: typeof sub?.chatLimitOverride === 'number' ? sub.chatLimitOverride : null,
          leadsCount: leadRepo.findByTenant(tenant.id, 1, 1).total,
          boughtCount: signals.boughtCount,
          knowledgeBasesCount: kbRepo.listByTenant(tenant.id).length,
          documentsCount: docStatus.total,
          failedDocuments: docStatus.failed,
          chunksCount: docStatus.totalChunks,
          conflictsCount: signals.conflictsCount,
          knowledgeQuality: signals.knowledgeQuality,
          widgetPaused: signals.widgetPaused,
          conversationsCount: conversationRepo.listByTenant(
            tenant.id, 1, 1, undefined, undefined, { includeLastMessage: false },
          ).total,
          teamMembersCount: teamMemberRepo.findByTenant(tenant.id).length,
          createdAt: tenant.createdAt || null,
        },
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner impersonate snapshot failed');
      res.status(500).json({ error: 'Failed to load tenant snapshot' });
    }
  });

  // Rescan: triggers the real WebsiteScannerService against the
  // tenant's latest scanned root URL. No scanner wired, or no scan
  // on record to take a URL from, is an honest refusal — never a
  // fake success.
  router.post('/tenants/:tenantId/rescan', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });
      const tenant = tenantRepo.findById(req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!powerDeps?.scanner || !powerDeps?.scanRepo) {
        const auditLogged = auditOwner(req, 'owner.rescan_unavailable',
          { id: tenant.id, name: tenant.name }, undefined, { reason: 'scanner_not_wired' });
        return res.status(501).json({
          error: 'Website scanner is not wired into the owner panel on this deployment',
          code: 'RESCAN_NOT_WIRED',
          auditLogged,
        });
      }
      const latest = powerDeps.scanRepo.findLatestByTenant(tenant.id);
      const url = typeof req.body?.url === 'string' && req.body.url.trim()
        ? req.body.url.trim()
        : latest?.rootUrl;
      if (!url) {
        const auditLogged = auditOwner(req, 'owner.rescan_unavailable',
          { id: tenant.id, name: tenant.name }, undefined, { reason: 'no_website_on_record' });
        return res.status(422).json({
          error: 'No website scan on record for this tenant — pass { url } or run a first scan from their dashboard',
          code: 'NO_WEBSITE_ON_RECORD',
          auditLogged,
        });
      }
      const scan = powerDeps.scanner.startScan(tenant.id, url, { crawlMode: 'update' });
      const auditLogged = auditOwner(req, 'owner.rescan_started',
        { id: tenant.id, name: tenant.name }, { rootUrl: latest?.rootUrl || null },
        { rootUrl: url, scanId: (scan as any)?.id || null });
      res.status(202).json({ ok: true, tenantId: tenant.id, scan, auditLogged });
    } catch (err: any) {
      const message = err instanceof Error ? err.message : String(err);
      if (/url|http|https|private network|hostname/i.test(message)) {
        return res.status(400).json({ error: message });
      }
      createContextLogger(logger).error({ err }, 'Owner rescan failed');
      res.status(500).json({ error: 'Failed to start rescan' });
    }
  });

  // Quota override: subscriptions.chat_limit_override (migration
  // 029) replaces the plan limit in the quota guard, which reads the
  // subscription fresh per chat POST. null clears back to the plan.
  router.post('/tenants/:tenantId/quota-override', ownerOnly, (req: Request, res: Response) => {
    try {
      const uuidErr = validateUUID(req.params.tenantId, 'tenantId');
      if (uuidErr) return res.status(400).json({ error: uuidErr.message, field: uuidErr.field });
      const { chatLimit } = req.body || {};
      if (chatLimit !== null && (!Number.isInteger(chatLimit) || chatLimit < 0 || chatLimit > 1_000_000)) {
        return res.status(400).json({ error: 'chatLimit must be an integer 0-1000000, or null to clear the override' });
      }
      const tenant = tenantRepo.findById(req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!requireTenant(tenant.id, res)) return;
      ensurePowerSchema();
      const before = subRepo.findByTenant(tenant.id)?.chatLimitOverride ?? null;
      subRepo.update(tenant.id, { chatLimitOverride: chatLimit } as any);
      invalidateTenantCaches(tenant.id);
      const sub = subRepo.findByTenant(tenant.id);
      const auditLogged = auditOwner(req, 'owner.quota_override',
        { id: tenant.id, name: tenant.name }, { chatLimitOverride: before }, { chatLimitOverride: chatLimit });
      res.json({
        ok: true,
        tenantId: tenant.id,
        chatLimitOverride: chatLimit,
        effectiveChatLimit: effectiveChatLimit(sub),
        usageThisMonth: usageRepo.getCurrentMonthConversations(tenant.id),
        auditLogged,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner quota override failed');
      res.status(500).json({ error: 'Failed to set quota override' });
    }
  });

  // Announcements: owner posts to all tenants or one tenant;
  // persisted in owner_announcements (migration 029). GET returns
  // the newest first, optionally filtered to one audience.
  router.post('/announcement', ownerOnly, (req: Request, res: Response) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      const audience = typeof req.body?.audience === 'string' && req.body.audience.trim()
        ? req.body.audience.trim() : 'all';
      if (title.length < 2 || title.length > 200) {
        return res.status(400).json({ error: 'title must be 2-200 characters' });
      }
      if (body.length < 2 || body.length > 5000) {
        return res.status(400).json({ error: 'body must be 2-5000 characters' });
      }
      let audienceTenant: any = null;
      if (audience !== 'all') {
        audienceTenant = tenantRepo.findById(audience);
        if (!audienceTenant) {
          return res.status(400).json({ error: "audience must be 'all' or an existing tenant id" });
        }
      }
      if (!ensurePowerSchema()) {
        return res.status(503).json({ error: 'Announcement storage unavailable' });
      }
      const announcement = {
        id: randomUUID(),
        title,
        body,
        audience,
        createdBy: (req as any).user?.email || OWNER_EMAIL || null,
        createdAt: new Date().toISOString(),
      };
      db.prepare(
        'INSERT INTO owner_announcements (id, title, body, audience, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(announcement.id, title, body, audience, announcement.createdBy, announcement.createdAt);
      const auditLogged = auditOwner(req, 'owner.announcement_posted',
        audienceTenant ? { id: audienceTenant.id, name: audienceTenant.name } : null,
        undefined, { announcementId: announcement.id, audience, title });
      res.status(201).json({ ok: true, announcement, auditLogged });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner announcement post failed');
      res.status(500).json({ error: 'Failed to post announcement' });
    }
  });

  router.get('/announcement', ownerOnly, (req: Request, res: Response) => {
    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
      const audience = typeof req.query.audience === 'string' ? req.query.audience : undefined;
      if (!ensurePowerSchema()) return res.json({ announcements: [], total: 0 });
      const where = audience ? 'WHERE audience = ?' : '';
      const params = audience ? [audience] : [];
      const total = Number((db.prepare(
        `SELECT COUNT(*) AS c FROM owner_announcements ${where}`,
      ).get(...params) as any)?.c) || 0;
      const rows = db.prepare(
        `SELECT id, title, body, audience, created_by, created_at
           FROM owner_announcements ${where}
          ORDER BY created_at DESC LIMIT ?`,
      ).all(...params, limit) as any[];
      res.json({
        announcements: rows.map((r) => ({
          id: r.id, title: r.title, body: r.body, audience: r.audience,
          createdBy: r.created_by, createdAt: r.created_at,
        })),
        total,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner announcement list failed');
      res.status(500).json({ error: 'Failed to list announcements' });
    }
  });

  // Feature flags: known env/code flags are READ-ONLY state here —
  // the API never flips a global env flag. Per-tenant overrides are
  // persisted (tenant_feature_flag_overrides); a feature honours an
  // override only where its code reads one, so the response labels
  // overrides as stored state, not a global switch.
  const KNOWN_ENV_FLAGS: Array<{ key: string; read: () => string | boolean | number }> = [
    { key: 'BURFLOW_KNOWLEDGE_QUALITY', read: () => ['1', 'true', 'yes', 'on'].includes((process.env.BURFLOW_KNOWLEDGE_QUALITY || '').trim().toLowerCase()) },
    { key: 'BURFLOW_ASYNC_DB_POOL', read: () => ['1', 'true', 'yes', 'on'].includes((process.env.BURFLOW_ASYNC_DB_POOL || '').trim().toLowerCase()) },
    { key: 'WIDGET_LEGACY_ALLOWLIST_MODE', read: () => (process.env.WIDGET_LEGACY_ALLOWLIST_MODE || '').trim().toLowerCase() === 'deny' ? 'deny' : 'log' },
    { key: 'BURFLOW_CATALOGUE_QUOTE_MODE', read: () => (process.env.BURFLOW_CATALOGUE_QUOTE_MODE || 'live').trim().toLowerCase() },
    { key: 'REQUIRE_EMAIL_VERIFICATION', read: () => (process.env.REQUIRE_EMAIL_VERIFICATION || '').trim().toLowerCase() === 'true' },
    { key: 'DEMO_DAILY_CHAT_CAP', read: () => Number(process.env.DEMO_DAILY_CHAT_CAP) || 2000 },
    // Env level only; a tenant override (below) wins over this.
    { key: 'BURFLOW_TYPED_PLAN_MODE', read: () => resolveTypedPlanMode() },
  ];

  router.get('/feature-flags', ownerOnly, (req: Request, res: Response) => {
    try {
      const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
      let overrides: Array<{ tenantId: string; flagKey: string; enabled: boolean; value: string | null; updatedBy: string | null; updatedAt: string }> = [];
      if (ensurePowerSchema()) {
        const rows = (tenantId
          ? db.prepare('SELECT * FROM tenant_feature_flag_overrides WHERE tenant_id = ? ORDER BY flag_key').all(tenantId)
          : db.prepare('SELECT * FROM tenant_feature_flag_overrides ORDER BY updated_at DESC LIMIT 500').all()) as any[];
        overrides = rows.map((r) => ({
          tenantId: r.tenant_id,
          flagKey: r.flag_key,
          enabled: r.enabled === true || r.enabled === 1 || r.enabled === '1' || r.enabled === 't',
          value: typeof r.value === 'string' ? r.value : null,
          updatedBy: r.updated_by,
          updatedAt: r.updated_at,
        }));
      }
      res.json({
        globalFlags: KNOWN_ENV_FLAGS.map((f) => ({ key: f.key, value: f.read(), readOnly: true })),
        tenantOverrides: overrides,
        note: 'Global flags are env-controlled and read-only here. Per-tenant overrides are stored state; a feature honours one only where its code reads it. typed_plan_mode value (off|shadow|live) IS honoured: tenant > env > off. Tenant live is the canary serve switch for that tenant only (typed answer serves when grounded/clarify, legacy otherwise); env live still fail-safes to shadow for everyone. Set tenant shadow/off to kill the canary next turn.',
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner feature flags list failed');
      res.status(500).json({ error: 'Failed to list feature flags' });
    }
  });

  router.post('/feature-flags', ownerOnly, (req: Request, res: Response) => {
    try {
      const { tenantId, flagKey, enabled, value } = req.body || {};
      if (!tenantId || typeof tenantId !== 'string') {
        return res.status(400).json({ error: 'tenantId is required — global env flags cannot be flipped from the API' });
      }
      if (typeof flagKey !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(flagKey)) {
        return res.status(400).json({ error: 'flagKey must be 1-64 chars of letters, digits, _ . -' });
      }
      if (enabled !== undefined && enabled !== null && typeof enabled !== 'boolean') {
        return res.status(400).json({ error: 'enabled must be a boolean, or null to remove the override' });
      }
      if (value !== undefined && value !== null
        && (typeof value !== 'string' || value.length > 64)) {
        return res.status(400).json({ error: 'value must be a string of at most 64 chars, or null to clear it' });
      }
      // The one honoured value flag: only real modes may be stored,
      // so a typo can never reach the reader as a silent no-op.
      const modeValue = flagKey === TYPED_PLAN_MODE_FLAG_KEY && typeof value === 'string'
        ? parseTypedPlanMode(value) : undefined;
      if (flagKey === TYPED_PLAN_MODE_FLAG_KEY
        && typeof value === 'string' && !modeValue) {
        return res.status(400).json({ error: 'typed_plan_mode value must be off, shadow or live' });
      }
      if (enabled === undefined && value === undefined) {
        return res.status(400).json({ error: 'enabled must be a boolean, or null to remove the override' });
      }
      const tenant = tenantRepo.findById(tenantId);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!ensurePowerSchema()) {
        return res.status(503).json({ error: 'Feature-flag storage unavailable' });
      }
      const existing = db.prepare(
        'SELECT enabled, value FROM tenant_feature_flag_overrides WHERE tenant_id = ? AND flag_key = ?',
      ).get(tenant.id, flagKey) as any;
      const before = existing
        ? (existing.enabled === true || existing.enabled === 1 || existing.enabled === '1' || existing.enabled === 't')
        : null;
      const beforeValue = typeof existing?.value === 'string' ? existing.value : null;
      const now = new Date().toISOString();
      // Removal contract unchanged: enabled:null with no value
      // deletes the row. A value-only write mirrors enabled from
      // the mode (off=false, shadow/live=true) so the boolean
      // listing never contradicts the honoured value; an omitted
      // value preserves the stored one, value:null clears it.
      const removing = enabled === null && (value === undefined || value === null);
      const nextValue = removing ? null
        : value === undefined ? beforeValue
        : value === null ? null
        : (modeValue ?? value);
      const nextEnabled = removing ? null
        : typeof enabled === 'boolean' ? enabled
        : nextValue !== null && nextValue !== 'off';
      if (removing) {
        db.prepare('DELETE FROM tenant_feature_flag_overrides WHERE tenant_id = ? AND flag_key = ?')
          .run(tenant.id, flagKey);
      } else {
        db.prepare(
          `INSERT INTO tenant_feature_flag_overrides (tenant_id, flag_key, enabled, value, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(tenant_id, flag_key) DO UPDATE SET
             enabled = excluded.enabled, value = excluded.value,
             updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        ).run(tenant.id, flagKey, nextEnabled ? 1 : 0, nextValue,
          (req as any).user?.email || OWNER_EMAIL || null, now);
      }
      const auditLogged = auditOwner(req, 'owner.feature_flag_override',
        { id: tenant.id, name: tenant.name },
        { flagKey, enabled: before, value: beforeValue },
        { flagKey, enabled: nextEnabled, value: nextValue });
      res.json({
        ok: true, tenantId: tenant.id, flagKey,
        enabled: nextEnabled, value: nextValue, auditLogged,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner feature flag override failed');
      res.status(500).json({ error: 'Failed to set feature flag override' });
    }
  });

  // Platform audit log: owner power actions, PII-minimal fields.
  router.get('/audit-log', ownerOnly, (req: Request, res: Response) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      const action = typeof req.query.action === 'string' ? req.query.action : undefined;
      const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
      if (!ensurePowerSchema()) return res.json({ entries: [], total: 0 });
      const conditions: string[] = [];
      const params: any[] = [];
      if (action) { conditions.push('action = ?'); params.push(action); }
      if (tenantId) { conditions.push('tenant_id = ?'); params.push(tenantId); }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const total = Number((db.prepare(
        `SELECT COUNT(*) AS c FROM owner_audit_logs ${where}`,
      ).get(...params) as any)?.c) || 0;
      const rows = db.prepare(
        `SELECT id, actor_email, action, tenant_id, tenant_name, before_summary, after_summary, created_at
           FROM owner_audit_logs ${where}
          ORDER BY created_at DESC LIMIT ?`,
      ).all(...params, limit) as any[];
      const parse = (v: any) => {
        if (v === null || v === undefined) return null;
        try { return JSON.parse(v); } catch { return v; }
      };
      res.json({
        entries: rows.map((r) => ({
          id: r.id,
          actor: r.actor_email,
          action: r.action,
          tenantId: r.tenant_id,
          tenantName: r.tenant_name,
          before: parse(r.before_summary),
          after: parse(r.after_summary),
          createdAt: r.created_at,
        })),
        total,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner audit log list failed');
      res.status(500).json({ error: 'Failed to list audit log' });
    }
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
