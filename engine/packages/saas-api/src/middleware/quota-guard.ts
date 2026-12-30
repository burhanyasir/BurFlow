import { Request, Response, NextFunction, RequestHandler } from 'express';
import { getPlanConfig, isUnlimited, effectivePlanId, type EntitlementSubscription } from '@conversation-engine/saas-core';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { recordChatAdmissionFailure } from '../utils/chat-turn-stats';
import {
  raceChatMountStage,
  hasChatMountBudget,
  isChatMountBudgetExceeded,
  sendChatMountBusy,
} from './chat-load';

export interface QuotaGuardOptions {
  /** May be async (async DB pool): freshness/fail-closed semantics
   * are identical either way; async avoids freezing the event loop
   * on the sync Atomics.wait bridge on every chat POST. */
  getCurrentMonthConversations: (tenantId: string) => number | Promise<number>;
  getPlan?: (tenantId: string) => string | null;
  /** Preferred: full subscription so entitlement can check status +
   * period end, not just the stored plan. May be async (pool). */
  getSubscription?: (tenantId: string) => EntitlementSubscription | null | Promise<EntitlementSubscription | null>;
  getConversationLimit?: (plan: string) => number;
  fallbackMessage?: string;
  /**
   * Server-side quota exemption (BurFlow's own demo tenants — see
   * isQuotaExemptDemoTenant). Receives the server-resolved tenant id
   * and request so wiring can check the resolved tenant row; visitor
   * input must never feed this. Exempt tenants skip the subscription
   * + count reads entirely. Unset = nobody exempt (old behaviour).
   */
  isQuotaExemptTenant?: (tenantId: string, req: Request) => boolean;
  /**
   * Separate daily cap for quota-exempt (demo) tenants
   * (platform-dec30, problem 29): exemption from the monthly plan
   * quota must not mean unbounded model spend from a public demo
   * widget. Per-tenant UTC-day POST counter, in-memory (a restart
   * resets the day count — this bounds abuse, it is not billing).
   * Unset/<=0 = no daily cap (old behaviour).
   */
  demoDailyCap?: number;
  /**
   * TTL for the per-tenant monthly-count cache. Default 45s (the
   * 30-60s band from the 2026-12-20 load hunt, mirroring the 30s
   * tenant-row cache). 0 disables caching (every POST re-reads).
   */
  countCacheTtlMs?: number;
}

export const DEFAULT_QUOTA_COUNT_CACHE_TTL_MS = 45_000;
const QUOTA_COUNT_CACHE_MAX = 1000;

export type QuotaGuardHandler = RequestHandler & {
  /** Drop cached counts (plan change, month reset, tests). */
  invalidateQuotaCache: (tenantId?: string) => void;
};

/**
 * Blocks chat traffic with HTTP 429 when the tenant's current-month
 * conversation count has reached the active plan's conversation limit.
 * Unlimited plans (limit >= UNLIMITED_THRESHOLD) pass through.
 */
export function createQuotaGuard(opts: QuotaGuardOptions): QuotaGuardHandler {
  const getLimit = opts.getConversationLimit || ((plan: string) => getPlanConfig(plan).conversationLimit);
  // Visitor-facing: the person reading this is on the business's
  // site, not the account owner — no billing/upgrade instruction.
  const fallbackMessage = opts.fallbackMessage
    || 'This chat has reached its monthly conversation limit, so I can\'t reply right now. Please contact the business directly, or try again next month.';
  const countCacheTtlMs = opts.countCacheTtlMs ?? DEFAULT_QUOTA_COUNT_CACHE_TTL_MS;

  // Monthly-count cache, mirroring the tenant-row cache pattern
  // (middleware/tenant.ts): the count was a sync DB op on every chat
  // POST, queueing on the bridge behind every other turn (load P1-3,
  // 2026-12-20 hunt). Only the count is cached — the subscription is
  // still read fresh, so plan upgrades/downgrades and entitlement
  // changes apply immediately. A cached count below the limit may
  // understate usage by the turns started inside the TTL window
  // (bounded by the per-tenant chat limiter); a cached count at/over
  // the limit is always revalidated fresh below, so a month reset or
  // limit raise unblocks immediately and blocked tenants never wait
  // out the TTL. Errors are never cached and still fail closed.
  const countCache = new Map<string, { used: number; ts: number }>();
  const demoDayCounts = new Map<string, { day: string; used: number }>();

  const isPromise = (v: unknown): v is Promise<unknown> =>
    !!v && typeof (v as any).then === 'function';

  const handler = ((req: Request, res: Response, next: NextFunction) => {
    const tenantId = req.tenantId;
    if (!tenantId) return next();
    // Quota counts conversations, which only a chat turn (POST) can
    // create. GET history/events polls must not pay the subscription +
    // count sync DB ops — at a 4-20s poll per visitor they were the
    // dominant blocking load (load P1-1/P1-2, 2026-12-19 hunt).
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (opts.isQuotaExemptTenant?.(tenantId, req)) {
      const cap = opts.demoDailyCap ?? 0;
      if (cap > 0) {
        const day = new Date().toISOString().slice(0, 10);
        const entry = demoDayCounts.get(tenantId);
        const used = entry && entry.day === day ? entry.used : 0;
        if (used >= cap) {
          const message = "This demo chat has reached today's limit, so I can't reply right now. Please try again tomorrow, or contact the business directly.";
          return res.status(429).json({
            error: 'Demo daily limit reached',
            code: 'DEMO_DAILY_CAP_REACHED',
            message,
            response: message,
          });
        }
        if (demoDayCounts.size >= QUOTA_COUNT_CACHE_MAX) demoDayCounts.clear();
        demoDayCounts.set(tenantId, { day, used: used + 1 });
      }
      return next();
    }

    const failClosed = (err: unknown) => {
      // Fail closed — reject if we can't verify quota. Ops 1853:
      // on the chat mount the visitor is rejected pre-route, so
      // count it in checks.chat (the 429 quota-exceeded path below
      // is a plan state and deliberately stays uncounted).
      recordChatAdmissionFailure('quota_check', req);
      // Lat2153: shared mount-budget expiry is the coded busy
      // terminal, not the generic quota-verification 503.
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      console.error(`[QuotaGuard] DB error checking quota for tenant ${tenantId}:`, err);
      return res.status(503).json({
        error: 'Unable to verify conversation quota',
        code: 'QUOTA_CHECK_FAILED',
        message: 'The service is temporarily unable to verify availability. Please try again shortly.',
      });
    };

    const withCount = (_plan: string, limit: number, used: number) => {
      if (used >= limit) {
        // security115: visitor-facing mount (public widget token, no
        // owner session) — plan/limit/used/upgradeUrl leaked the
        // tenant's plan and exact usage volume to any visitor, the
        // same class ops1953 closed for the spend-cap 429. Owner
        // surfaces (billing, plan-enforcement 402) keep plan detail.
        return res.status(429).json({
          error: 'Monthly conversation limit reached',
          code: 'CONVERSATION_QUOTA_EXCEEDED',
          message: fallbackMessage,
          // Same graceful copy under the chat `response` key so any
          // widget/client rendering response shows the limit message
          // instead of a raw error/unavailable bubble.
          response: fallbackMessage,
        });
      }
      return next();
    };

    const withPlan = (plan: string, chatLimitOverride?: number | null) => {
      // Owner-set cap (migration 029) replaces the plan limit; the
      // subscription row is already read fresh per POST, so an
      // override applies on the next chat with no cache to bust.
      const limit = typeof chatLimitOverride === 'number' && Number.isFinite(chatLimitOverride)
        ? chatLimitOverride
        : getLimit(plan);
      if (isUnlimited(limit)) return next();
      const cached = countCacheTtlMs > 0 ? countCache.get(tenantId) : undefined;
      if (cached && Date.now() - cached.ts < countCacheTtlMs && cached.used < limit) {
        return withCount(plan, limit, cached.used);
      }
      // Lat2153: on the budgeted chat mount the count read races
      // the remaining shared budget (thunk: an exhausted budget
      // dispatches nothing). Unstamped mounts keep the exact
      // sync/async behaviour below.
      const usedOrPromise = hasChatMountBudget(req)
        ? raceChatMountStage(req, 'quota count',
            () => opts.getCurrentMonthConversations(tenantId))
        : opts.getCurrentMonthConversations(tenantId);
      const store = (used: number) => {
        if (countCacheTtlMs > 0) {
          if (countCache.size >= QUOTA_COUNT_CACHE_MAX) countCache.clear();
          countCache.set(tenantId, { used, ts: Date.now() });
        }
        return withCount(plan, limit, used);
      };
      // Sync wiring keeps the exact synchronous behaviour; only pool
      // wiring (Promise) defers, so the loop never freezes on it.
      return isPromise(usedOrPromise)
        ? usedOrPromise.then(store, failClosed)
        : store(usedOrPromise);
    };

    try {
      if (!opts.getSubscription) return withPlan(opts.getPlan?.(tenantId) || 'free');
      const subOrPromise = hasChatMountBudget(req)
        ? raceChatMountStage(req, 'quota subscription',
            () => opts.getSubscription!(tenantId))
        : opts.getSubscription(tenantId);
      return isPromise(subOrPromise)
        ? subOrPromise.then(
            (sub) => { try { return withPlan(effectivePlanId(sub), sub?.chatLimitOverride); } catch (err) { return failClosed(err); } },
            failClosed,
          )
        : withPlan(effectivePlanId(subOrPromise), subOrPromise?.chatLimitOverride);
    } catch (err) {
      return failClosed(err);
    }
  }) as QuotaGuardHandler;

  handler.invalidateQuotaCache = (tenantId?: string) => {
    if (tenantId) countCache.delete(tenantId);
    else countCache.clear();
  };
  // security97: tenant deletion drops its cached quota count.
  registerTenantDeletionCacheClearer((tenantId) => countCache.delete(tenantId));
  return handler;
}
