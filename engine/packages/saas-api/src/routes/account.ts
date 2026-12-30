import { Router, Request, Response } from 'express';
import {
  UserRepository, TenantRepository, ApiKeyRepository,
} from '@conversation-engine/saas-core';
import type { SqlDatabase } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject } from '../middleware/validate';
import { purgeTenantKnowledgePipeline } from '../utils/knowledge-indexing';
import { clearTenantDeletionCaches } from '../utils/tenant-deletion-caches';
import { verifyDestructiveConfirmation, DESTRUCTIVE_CONFIRMATION_ERROR } from '../utils/reauth';
import { invalidateWidgetAuthCache } from '../middleware/auth';
import { invalidateTenantCache } from '../middleware/tenant';
import { reauthRateLimit } from '../middleware/rate-limit';
import { revokeTenantKeysInPipeline } from '../services/pipeline-key-sync';
import { collectTenantDeletionIds } from '../utils/tenant-deletion';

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
 * Confirmation: accounts with a usable password must re-enter it;
 * only accounts provably without a password (sentinel hash — Google
 * sign-in accounts that never set one) may confirm by typing their
 * account email. The email is inside the JWT payload, so accepting it
 * for password accounts made re-authentication worthless against a
 * stolen token. See utils/reauth.
 */
export function createAccountRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  opts?: { knowledgeDb?: SqlDatabase | null; apiKeyRepo?: ApiKeyRepository },
): Router {
  const router = Router();

  router.delete('/', requireJsonObject, reauthRateLimit, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
      const user = userRepo.findById(req.user.sub);
      if (!user) return res.status(404).json({ error: 'Account not found' });

      if (!(await verifyDestructiveConfirmation(user, req.body))) {
        return res.status(400).json({ error: DESTRUCTIVE_CONFIRMATION_ERROR });
      }

      const owned = tenantRepo.findByOwner(user.id);
      // security143/144: agency children cascade-delete with their
      // parent, so capture every descendant's live keys before ANY
      // delete (a parent processed first would destroy the child's
      // key prefixes), then purge each descendant after deletion.
      const deletionIds = collectTenantDeletionIds(tenantRepo, owned.map((t) => t.id));
      const liveKeysByTenant = new Map(deletionIds.map((id) => [
        id, opts?.apiKeyRepo ? opts.apiKeyRepo.findByTenant(id) : [],
      ]));
      for (const tenant of owned) {
        tenantRepo.delete(tenant.id);
      }
      for (const id of deletionIds) {
        await revokeTenantKeysInPipeline(id, liveKeysByTenant.get(id) || []);
        invalidateWidgetAuthCache(id);
        invalidateTenantCache(id);
        clearTenantDeletionCaches(id); // security97
        purgeTenantKnowledgePipeline(opts?.knowledgeDb, id);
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
