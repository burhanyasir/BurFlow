import { Request, Response, NextFunction } from 'express';
import { isConfiguredOwnerEmail } from '../utils/owner-email';
import { TenantRepository } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createLogger } from '@conversation-engine/logger';
import { recordChatAdmissionFailure } from '../utils/chat-turn-stats';
import {
  raceChatMountStage,
  isChatMountBudgetExceeded,
  sendChatMountBusy,
} from './chat-load';

const logger = createLogger('saas-api:tenant');

/**
 * Public demo tenants that are allowed to operate even before their tenant
 * row has been seeded (first-run bootstrap). The landing-page widget boots
 * with `burflow-saas` and the legacy demo widget used `demo-tenant`; their
 * conversations, messages and usage are keyed by the tenant id string, so no
 * tenant row is required for chat to work.
 */
export const DEMO_TENANT_IDS = new Set([
  'burflow-saas',
  'demo-tenant',
  'demo-dental',
  'demo-ecommerce',
  'bright-smile-dental-4b7e29',
  'burflow-store-212de6',
]);

/**
 * Owner-panel tokens are the only JWTs allowed to select a tenant via
 * params/query/header: they are issued by the owner panel login with
 * role 'owner' + panel 'owner' and deliberately carry no tenantId, so the
 * panel can work across tenants. This mirrors the check in the owner
 * admin routes.
 */
function isOwnerPanelUser(user: any): boolean {
  return !!user && user.role === 'owner' && user.panel === 'owner'
    && isConfiguredOwnerEmail(user.email);
}

// Short-TTL positive cache for the upstream-authenticated (widget token
// / API key) path only: publicChatAuth already resolved the tenant via
// its own 60s cache, then requireTenant re-read the row with a sync
// blocking DB op on every chat turn AND every history poll (load P1-1).
// JWT requests bypass the cache — membership/role must stay fresh.
// Positive hits only, so a newly created tenant is never masked.
const tenantRowCache = new Map<string, { tenant: any; ts: number }>();
const TENANT_ROW_CACHE_TTL_MS = 30_000;
const TENANT_ROW_CACHE_MAX = 1000;
// freeze-dec30: in-flight dedupe for the cacheable public path
// only (JWT path stays uncached/undeduped for freshness).
const tenantRowInflight = new Map<string, Promise<any>>();

/** Drop cached tenant rows (tenant delete/suspend, tests). */
export function invalidateTenantCache(tenantId?: string): void {
  if (tenantId) {
    for (const [key, entry] of tenantRowCache) {
      if (key === tenantId || entry.tenant?.id === tenantId
        || entry.tenant?.slug === tenantId) tenantRowCache.delete(key);
    }
  } else tenantRowCache.clear();
}

export function requireTenant(tenantRepo: TenantRepository, opts?: { allowDemoTenants?: boolean; asyncDb?: AsyncSqlDatabase | null }) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestedTenantId = req.params.tenantId
      || (typeof req.query?.tenantId === 'string' ? req.query.tenantId : undefined)
      || req.headers['x-tenant-id'] as string | undefined;
    const user: any = (req as any).user;
    const panel = isOwnerPanelUser(user);

    // secops0432: conflicting tenant identifiers in one request
    // (params vs query vs header naming different tenants) were
    // first-wins — the guard validated the first while a handler
    // reading another source would act on the second. For JWT/panel
    // requests every supplied identifier must agree; the public
    // upstream-authenticated path keeps ignoring client selection
    // entirely (widget token / API key stays authoritative).
    if (user) {
      const supplied = [
        req.params.tenantId,
        typeof req.query?.tenantId === 'string' ? req.query.tenantId : undefined,
        typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'] : undefined,
      ].filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (new Set(supplied).size > 1) {
        logger.warn({ userId: user.sub, supplied }, 'Conflicting tenant identifiers in one request');
        res.status(403).json({ error: 'Cross-tenant access denied' });
        return;
      }
    }

    let tenantId: string | undefined;
    if (panel) {
      // Owner panel: cross-tenant selection via params/query/header.
      tenantId = requestedTenantId || req.tenantId || user.tenantId;
    } else if (user) {
      // Regular JWT: tenant comes from the signed claim only. A
      // client-supplied tenant that differs from the claim (including a
      // tenant-less token trying to select one) is rejected outright —
      // previously any authenticated user could pick any tenant this way.
      const claimTenantId = user.tenantId || req.tenantId;
      if (requestedTenantId && requestedTenantId !== claimTenantId) {
        logger.warn({ userId: user.sub, requestedTenantId }, 'Tenant selection does not match JWT claim');
        res.status(403).json({ error: 'Cross-tenant access denied' });
        return;
      }
      tenantId = claimTenantId;
    } else {
      // No JWT user: req.tenantId was set by an upstream authenticator
      // (widget token / API key in publicChatAuth). That server-side value
      // is authoritative; client-supplied tenant selection is ignored.
      tenantId = req.tenantId;
    }

    if (!tenantId) {
      res.status(400).json({ error: 'Tenant context required' });
      return;
    }
    // Ensure req.tenantId is set for downstream handlers (e.g. agent-chat).
    req.tenantId = tenantId;
    const cacheable = !user && !panel;
    let tenant: any = null;
    if (cacheable) {
      const cached = tenantRowCache.get(tenantId);
      if (cached && Date.now() - cached.ts < TENANT_ROW_CACHE_TTL_MS) tenant = cached.tenant;
    }
    if (!tenant) {
      // Latency-0632: the public (cacheable) path reads through the
      // async pool when present — a cold-cache sync findById froze the
      // loop on the Atomics.wait bridge between publicChatAuth and
      // requireAllowedOrigin. Latency-1553: the JWT path joins it —
      // an async-pool read is equally fresh (same DB, JWT path still
      // uncached), so membership/role freshness below is unchanged;
      // only the event-loop block goes. Exact-id read both ways
      // (findById parity: a slug-only match is not this tenant id).
      try {
        // Lat2153: on the chat mount the row read races the shared
        // mount budget (no-op on unstamped mounts).
        if (cacheable && opts?.asyncDb) {
          tenant = await raceChatMountStage(req, 'tenant row', () => {
            const existing = tenantRowInflight.get(tenantId);
            if (existing) return existing;
            const p = Promise.resolve().then(
              () => tenantRepo.findByIdOrSlugAsync(opts.asyncDb!, tenantId));
            tenantRowInflight.set(tenantId, p);
            const clear = () => { if (tenantRowInflight.get(tenantId) === p) tenantRowInflight.delete(tenantId); };
            p.then(clear, clear);
            return p;
          });
          // findById parity: a slug-only match is not this tenant id.
          if (tenant && tenant.id !== tenantId) tenant = null;
        } else if (opts?.asyncDb) {
          tenant = await raceChatMountStage(req, 'tenant row',
            () => tenantRepo.findByIdAsync(opts.asyncDb!, tenantId));
        } else {
          tenant = tenantRepo.findById(tenantId);
        }
      } catch (err) {
        // Ops 1853: on the chat mount this 500 rejects a visitor
        // pre-route — count it in checks.chat (gate inside the
        // recorder keeps dashboard mounts out of the signal).
        recordChatAdmissionFailure('account_lookup', req);
        // Lat2153: budget expiry is the coded busy terminal, not a
        // generic next(err) 500 the widget renders unavailable.
        if (isChatMountBudgetExceeded(err)) {
          sendChatMountBusy(res);
          return;
        }
        next(err);
        return;
      }
      if (tenant && cacheable) {
        if (tenantRowCache.size >= TENANT_ROW_CACHE_MAX) tenantRowCache.clear();
        tenantRowCache.set(tenantId, { tenant, ts: Date.now() });
      }
    }
    if (!tenant) {
      // Public demo tenants may operate before their row is seeded (e.g. the
      // landing-page widget talking to the `burflow-saas` demo tenant on a
      // fresh database). Bootstrap the demo row on first use so conversations
      // can be persisted (the conversations.tenant_id FK requires the row),
      // then proceed. Admin routes keep the strict behavior — a missing
      // tenant row still 404s there.
      if (opts?.allowDemoTenants && DEMO_TENANT_IDS.has(tenantId)) {
        try {
          if (typeof (tenantRepo as any).ensureDemoTenant === 'function') {
            (tenantRepo as any).ensureDemoTenant(tenantId);
          }
        } catch (err) {
          logger.warn({ tenantId, err }, 'Demo tenant bootstrap failed — continuing with stub tenant');
        }
        tenant = tenantRepo.findById(tenantId);
        if (tenant) {
          (req as any).tenant = tenant;
          next();
          return;
        }
        (req as any).tenant = { id: tenantId };
        next();
        return;
      }
      logger.warn({ tenantId }, 'Tenant not found');
      res.status(404).json({ error: 'Tenant not found' });
      return;
    }

    // Membership/ownership verification for regular JWTs: the claim alone
    // is not enough (e.g. a removed team member's still-valid token, or a
    // token minted for a tenant the user no longer belongs to). Owner-panel
    // tokens and upstream-authenticated widget/API-key requests skip this.
    // Public demo tenants are exempt on demo-enabled routes — they are
    // intentionally reachable by widget visitors.
    const isPublicDemo = !!opts?.allowDemoTenants && DEMO_TENANT_IDS.has(tenantId);
    if (user && !panel && !isPublicDemo) {
      const repo: any = tenantRepo as any;
      // Latency-1553: membership + role reads ride the async pool
      // when wired (same SQL/freshness, no cache); sync twins remain
      // the fallback for pool-less deployments and test doubles.
      // A DB error here goes to next(err) like the tenant read above
      // instead of an unhandled rejection (Express 4 async handler).
      let hasAccess: boolean;
      let repoRole: string | null;
      try {
        hasAccess = opts?.asyncDb && typeof repo.hasTenantAccessAsync === 'function'
          ? await raceChatMountStage(req, 'tenant membership',
              () => repo.hasTenantAccessAsync(opts.asyncDb, tenantId, user.sub))
          : typeof repo.hasTenantAccess === 'function'
            ? repo.hasTenantAccess(tenantId, user.sub)
            : (tenant as any).ownerId === user.sub;
        if (!hasAccess) {
          logger.warn({ userId: user.sub, tenantId }, 'User is not a member of the claimed tenant');
          res.status(403).json({ error: 'Cross-tenant access denied' });
          return;
        }
        // Refresh the role from the database: tokens minted before team
        // roles were honoured carry role 'owner' for every member, and a
        // member demoted since login must lose the old role immediately,
        // not at token expiry.
        repoRole = opts?.asyncDb && typeof repo.roleForUserAsync === 'function'
          ? await raceChatMountStage(req, 'tenant role',
              () => repo.roleForUserAsync(opts.asyncDb, tenantId, user.sub))
          : typeof repo.roleForUser === 'function'
            ? repo.roleForUser(tenantId, user.sub)
            : null;
      } catch (err) {
        recordChatAdmissionFailure('account_lookup', req);
        if (isChatMountBudgetExceeded(err)) {
          sendChatMountBusy(res);
          return;
        }
        next(err);
        return;
      }
      user.role = repoRole || 'viewer';
    }

    (req as any).tenant = tenant;
    next();
  };
}

export function enforceTenantAccess(paramName = 'tenantId') {
  return (req: Request, res: Response, next: NextFunction): void => {
    // secops0432: param and body are independent identifier sources —
    // checking only the first let param=A + body=B through, so a
    // handler reading the body would act cross-tenant behind a guard
    // that validated A. Every supplied identifier (including
    // non-string body values, which can never equal a tenant id)
    // must match the authenticated tenant.
    const supplied: unknown[] = [req.params[paramName], req.body?.tenantId]
      .filter((v) => v !== undefined && v !== null && v !== '');
    const userTenantId = req.tenantId;
    for (const resourceTenantId of supplied) {
      if (!userTenantId && (req as any).user && !isOwnerPanelUser((req as any).user)) {
        res.status(403).json({ error: 'Cross-tenant access denied' });
        return;
      }
      if (userTenantId && resourceTenantId !== userTenantId) {
        res.status(403).json({ error: 'Cross-tenant access denied' });
        return;
      }
    }
    next();
  };
}
