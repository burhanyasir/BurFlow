import { Router, Request, Response } from 'express';
import {
  UserRepository, TenantRepository, comparePassword,
} from '@conversation-engine/saas-core';
import type { SqlDatabase } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject } from '../middleware/validate';
import { purgeTenantKnowledgePipeline } from '../utils/knowledge-indexing';

const logger = createLogger('saas-api:account');

/**
 * Self-serve account deletion (DELETE /api/account).
 *
 * Until now there was no way to delete an account at all: deleting a
 * workspace left the user row, refresh tokens, signup event, support
 * tickets and plan requests behind forever, contradicting the privacy
 * policy's deletion promise. This route deletes, in order:
 *   1. every workspace the user owns (full tenant cascade + knowledge
 *      pipeline purge, same as workspace deletion),
 *   2. the user-scoped and email-keyed records (see
 *      UserRepository.deleteAccount),
 *   3. the user row itself.
 * Team memberships in other people's workspaces are removed; those
 * workspaces and their data are untouched.
 *
 * Confirmation: the caller must re-enter their password, or — for
 * Google sign-in accounts that may never have set one — type their
 * account email exactly. A bare JWT is not enough for an irreversible
 * account wipe.
 */
export function createAccountRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  opts?: { knowledgeDb?: SqlDatabase | null },
): Router {
  const router = Router();

  router.delete('/', requireJsonObject, (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
      const user = userRepo.findById(req.user.sub);
      if (!user) return res.status(404).json({ error: 'Account not found' });

      const { password, confirmEmail } = (req.body || {}) as Record<string, unknown>;
      const passwordOk = typeof password === 'string' && password.length > 0
        && comparePassword(password, user.passwordHash);
      const emailOk = typeof confirmEmail === 'string'
        && confirmEmail.trim().toLowerCase() === user.email.toLowerCase();
      if (!passwordOk && !emailOk) {
        return res.status(400).json({
          error: 'Confirm deletion with your password or by typing your account email',
        });
      }

      const owned = tenantRepo.findByOwner(user.id);
      for (const tenant of owned) {
        tenantRepo.delete(tenant.id);
        purgeTenantKnowledgePipeline(opts?.knowledgeDb, tenant.id);
      }
      const deleted = userRepo.deleteAccount(user.id);
      if (!deleted) return res.status(500).json({ error: 'Failed to delete account' });

      createContextLogger(logger).info(
        { userId: user.id, workspacesDeleted: owned.length },
        'Account deleted',
      );
      res.json({ message: 'Account deleted', workspacesDeleted: owned.length });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Delete account failed');
      res.status(500).json({ error: 'Failed to delete account' });
    }
  });

  return router;
}
