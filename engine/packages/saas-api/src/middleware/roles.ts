import { Request, Response, NextFunction } from 'express';
import { isConfiguredOwnerEmail } from '../utils/owner-email';
import type { AsyncSqlDatabase, TenantRepository } from '@conversation-engine/saas-core';

/**
 * Team-role authorization gates.
 *
 * Role hierarchy for a workspace: owner > admin > support_agent > viewer.
 * - owner: everything, including billing cancellation and ownership transfer.
 * - admin: configuration, API keys, webhooks, knowledge, team invites
 *   (never ownership itself — that only moves via transfer).
 * - support_agent: day-to-day customer work (agent inbox, lead updates).
 * - viewer: read-only. Every mutating or bulk-PII route must reject it.
 *
 * The database role wins over the JWT claim. Tokens minted before team
 * roles were honoured carry role 'owner' for every member, and a member
 * demoted or removed since login must lose access immediately, not at
 * token expiry. Callers that have a TenantRepository pass it so the gate
 * re-reads membership; routes mounted behind the tenant guard in
 * index.ts already have req.user.role refreshed from the database by
 * that guard, so the claim is trustworthy there.
 */

export const ADMIN_OR_OWNER = ['owner', 'admin'] as const;
export const STAFF_OR_ABOVE = ['owner', 'admin', 'support_agent'] as const;
export const OWNER_ONLY = ['owner'] as const;

function isOwnerPanelUser(user: any): boolean {
  return !!user && user.role === 'owner' && user.panel === 'owner'
    && isConfiguredOwnerEmail(user.email);
}

/**
 * The caller's real role in the request tenant. Returns '' when there is
 * no authenticated user, and fails closed ('viewer' at best) when the
 * database has no membership for the caller or the lookup throws.
 */
export function effectiveRole(req: Request, tenantRepo?: TenantRepository): string {
  const user: any = req.user;
  if (!user?.sub) return '';
  if (isOwnerPanelUser(user)) return 'owner';
  const tenantId = req.tenantId || user.tenantId;
  if (tenantRepo && tenantId) {
    try {
      const role = tenantRepo.roleForUser(tenantId, user.sub) || 'viewer';
      user.role = role;
      return role;
    } catch {
      // Fail closed: a role we cannot verify is not an admin role.
      user.role = 'viewer';
      return 'viewer';
    }
  }
  return typeof user.role === 'string' ? user.role : '';
}

/**
 * Async-pool twin of effectiveRole (latency-1832): identical verdicts,
 * order and fail-closed viewer on lookup error, but the membership
 * re-read rides roleForUserAsync instead of freezing the event loop
 * on the sync bridge. No cache added — a demotion/removal still
 * applies on the very next request. Exact sync fallback when no pool
 * is wired or the repo has no async twin (structural fakes, SQLite).
 */
export async function effectiveRoleAsync(
  req: Request,
  tenantRepo?: TenantRepository,
  asyncDb?: AsyncSqlDatabase | null,
): Promise<string> {
  const user: any = req.user;
  if (!user?.sub) return '';
  if (isOwnerPanelUser(user)) return 'owner';
  const tenantId = req.tenantId || user.tenantId;
  if (tenantRepo && tenantId) {
    if (!asyncDb || typeof tenantRepo.roleForUserAsync !== 'function') {
      return effectiveRole(req, tenantRepo);
    }
    try {
      const role = await tenantRepo.roleForUserAsync(asyncDb, tenantId, user.sub) || 'viewer';
      user.role = role;
      return role;
    } catch {
      // Fail closed: a role we cannot verify is not an admin role.
      user.role = 'viewer';
      return 'viewer';
    }
  }
  return typeof user.role === 'string' ? user.role : '';
}

export function requireRoles(
  roles: readonly string[],
  tenantRepo?: TenantRepository,
  asyncDb?: AsyncSqlDatabase | null,
) {
  const deny = (res: Response) => {
    const error = roles.length === 1 && roles[0] === 'owner'
      ? 'Owner access required'
      : roles.includes('admin')
        ? 'Admin access required'
        : 'Insufficient permissions';
    return res.status(403).json({ error });
  };
  // No pool (or no async twin on a structural fake): the exact
  // synchronous middleware as before, timing included.
  if (!asyncDb || !tenantRepo || typeof tenantRepo.roleForUserAsync !== 'function') {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (!roles.includes(effectiveRole(req, tenantRepo))) return deny(res);
      next();
    };
  }
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    // effectiveRoleAsync never rejects on a lookup error (viewer,
    // fail-closed), so this async middleware cannot leak an Express 4
    // unhandled rejection from the role read.
    if (!roles.includes(await effectiveRoleAsync(req, tenantRepo, asyncDb))) return deny(res);
    next();
  };
}

/** Owner or admin: configuration, keys, webhooks, knowledge, billing. */
export function adminOrOwner(tenantRepo?: TenantRepository, asyncDb?: AsyncSqlDatabase | null) {
  return requireRoles(ADMIN_OR_OWNER, tenantRepo, asyncDb);
}

/** Workspace owner only: ownership transfer, billing cancellation. */
export function ownerOnly(tenantRepo?: TenantRepository, asyncDb?: AsyncSqlDatabase | null) {
  return requireRoles(OWNER_ONLY, tenantRepo, asyncDb);
}

/** Owner, admin or support_agent: customer-facing write actions. */
export function staffOrAbove(tenantRepo?: TenantRepository, asyncDb?: AsyncSqlDatabase | null) {
  return requireRoles(STAFF_OR_ABOVE, tenantRepo, asyncDb);
}

/**
 * Assigned-only scoping for sales agents (support_agent). Hiding UI is
 * not security: an agent's token must not read or mutate a lead/chat
 * assigned to a teammate, even by guessing its id — those resolve to
 * 404, exactly like another tenant's row, so existence never leaks.
 * Unassigned rows stay visible to agents: that is the shared pickup
 * queue, and claiming one (assign to self) is the agent workflow.
 * Owner/admin are unscoped (they run the whole workspace). Relies on
 * the tenant guard having refreshed req.user.role from the database,
 * like every staffOrAbove() gate mounted behind it.
 */
export function isAgentScoped(req: Request): boolean {
  return effectiveRole(req) === 'support_agent';
}

export function agentCanAccess(
  req: Request,
  assignedToUserId: string | null | undefined,
): boolean {
  if (!isAgentScoped(req)) return true;
  return !assignedToUserId || assignedToUserId === req.user?.sub;
}
