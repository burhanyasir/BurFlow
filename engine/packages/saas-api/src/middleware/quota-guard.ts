import { Request, Response, NextFunction, RequestHandler } from 'express';
import { getPlanConfig, isUnlimited, effectivePlanId, type EntitlementSubscription } from '@conversation-engine/saas-core';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { recordChatAdmissionFailure } from '../utils/chat-turn-stats';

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
    if (opts.isQuotaExemptTenant?.(tenantId, req)) return next();

    const failClosed = (err: unknown) => {
      // Fail closed — reject if we can't verify quota. Ops 1853:
      // on the chat mount the visitor is rejected pre-route, so
      // count it in checks.chat (the 429 quota-exceeded path below
      // is a plan state and deliberately stays uncounted).
      recordChatAdmissionFailure('quota_check', req);
      console.error(`[QuotaGuard] DB error checking quota for tenant ${tenantId}:`, err);
      return res.status(503).json({
        error: 'Unable to verify conversation quota',
        code: 'QUOTA_CHECK_FAILED',
        message: 'The service is temporarily unable to verify your plan limits. Please try again shortly.',
      });
    };

    const withCount = (plan: string, limit: number, used: number) => {
      if (used >= limit) {
        return res.status(429).json({
          error: 'Conversation limit reached for this billing period',
          code: 'CONVERSATION_QUOTA_EXCEEDED',
          limit,
          used,
          plan,
          upgradeUrl: '/dashboard/billing',
          message: fallbackMessage,
          // Same graceful copy under the chat `response` key so any
          // widget/client rendering response shows the limit message
          // instead of a raw error/unavailable bubble.
          response: fallbackMessage,
        });
      }
      return next();
    };

    const withPlan = (plan: string) => {
      const limit = getLimit(plan);
      if (isUnlimited(limit)) return next();
      const cached = countCacheTtlMs > 0 ? countCache.get(tenantId) : undefined;
      if (cached && Date.now() - cached.ts < countCacheTtlMs && cached.used < limit) {
        return withCount(plan, limit, cached.used);
      }
      const usedOrPromise = opts.getCurrentMonthConversations(tenantId);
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
      const subOrPromise = opts.getSubscription(tenantId);
      return isPromise(subOrPromise)
        ? subOrPromise.then(
            (sub) => { try { return withPlan(effectivePlanId(sub)); } catch (err) { return failClosed(err); } },
            failClosed,
          )
        : withPlan(effectivePlanId(subOrPromise));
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
