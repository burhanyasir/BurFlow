import type { Request, Response, NextFunction } from 'express';
import type { UserRepository } from '@conversation-engine/saas-core';

/**
 * Persistence gate for unverified accounts (pre-hijack defense).
 *
 * Signup issues a full owner session before the email is verified, so
 * an attacker who pre-registers a victim's email could plant durable
 * access/exfil vectors — API keys, team invites/members, webhooks,
 * external data-source credentials (security48) —
 * that survive the victim later claiming the account. Mounted on the
 * api-keys, webhooks, team and data-sources routers: mutating requests from an
 * account whose email is not yet verified are refused until the
 * mailbox is proven. Reads and DELETEs (revoking a key, removing a
 * member, deleting a webhook) stay allowed so an unverified owner
 * can always clean up. Core onboarding (workspace, widget, knowledge)
 * is not gated here, so a legit user whose verification mail is slow
 * is not locked out of setup — only out of minting credentials,
 * seating people, and registering exfil endpoints.
 *
 * Invitation ACCEPT is mounted on its own router before this gate
 * (and already requires a verified email in the handler), so joining
 * someone else's workspace is unaffected.
 */
export function requireVerifiedForPersistence(userRepo: UserRepository) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') return next();
    const userId = (req as any).user?.sub as string | undefined;
    if (!userId) return next(); // auth middleware upstream already 401s
    let verified = false;
    try {
      verified = Boolean(userRepo.findById(userId)?.emailVerified);
    } catch {
      verified = false; // fail closed on an unreadable account row
    }
    if (verified) return next();
    return res.status(403).json({
      error: 'Verify your email address before creating API keys, inviting team members, adding webhooks, or connecting data sources. Check your inbox for the verification link.',
      code: 'EMAIL_NOT_VERIFIED',
    });
  };
}
