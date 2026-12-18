import { Request, Response, NextFunction } from 'express';
import type { TenantRepository } from '@conversation-engine/saas-core';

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
  const ownerEmail = process.env.OWNER_EMAIL;
  return !!user && user.role === 'owner' && user.panel === 'owner'
    && !!ownerEmail && typeof user.email === 'string'
    && user.email.toLowerCase() === ownerEmail.toLowerCase();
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

export function requireRoles(
  roles: readonly string[],
  tenantRepo?: TenantRepository,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!roles.includes(effectiveRole(req, tenantRepo))) {
      const error = roles.length === 1 && roles[0] === 'owner'
        ? 'Owner access required'
        : roles.includes('admin')
          ? 'Admin access required'
          : 'Insufficient permissions';
      return res.status(403).json({ error });
    }
    next();
  };
}

/** Owner or admin: configuration, keys, webhooks, knowledge, billing. */
export function adminOrOwner(tenantRepo?: TenantRepository) {
  return requireRoles(ADMIN_OR_OWNER, tenantRepo);
}

/** Workspace owner only: ownership transfer, billing cancellation. */
export function ownerOnly(tenantRepo?: TenantRepository) {
  return requireRoles(OWNER_ONLY, tenantRepo);
}

/** Owner, admin or support_agent: customer-facing write actions. */
export function staffOrAbove(tenantRepo?: TenantRepository) {
  return requireRoles(STAFF_OR_ABOVE, tenantRepo);
}
