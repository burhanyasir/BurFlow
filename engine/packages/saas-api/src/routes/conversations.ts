import { Router, Request, Response } from 'express';
import { ConversationRepository, MessageRepository } from '@conversation-engine/saas-core';
import { validateUUID, validationError, parsePagination } from '../middleware/validate';
import { adminOrOwner, staffOrAbove, isAgentScoped, agentCanAccess } from '../middleware/roles';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { stripSessionIds } from '../utils/strip-session-ids';
import { claimBulkExport } from '../services/export-budget';

const logger = createLogger('saas-api:conversations');

function findConversation(conversationRepo: ConversationRepository, tenantId: string, idOrSession: string) {
  const uuidErr = validateUUID(idOrSession, 'id');
  if (!uuidErr) {
    const conv = conversationRepo.findById(idOrSession, tenantId);
    if (conv && conv.tenantId === tenantId) return conv;
  }
  return conversationRepo.findBySession(tenantId, idOrSession);
}

export function createConversationRoutes(conversationRepo: ConversationRepository, messageRepo: MessageRepository): Router {
  const router = Router();

  // Conversation list/messages are visitor PII: staff and above.
  router.get('/', staffOrAbove(), (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
    const { page, limit } = parsePagination(req.query, { page: 1, limit: 20, maxLimit: 200 });
    const status = req.query.status as string | undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : undefined;
    const validStatuses = ['active', 'ended', 'escalated'];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
    }
    if (isAgentScoped(req)) {
      // Assigned-only: an agent's conversation history is their chats
      // plus the unassigned queue. Filter before paginating over a
      // bounded newest-500 scan so total never counts a teammate's
      // chats (and their existence never leaks through pagination).
      const scan = conversationRepo.listByTenant(req.user.tenantId, 1, 500, status, q || undefined);
      const mine = scan.conversations.filter((c) => agentCanAccess(req, c.assignedAgentId));
      return res.json({
        conversations: mine.slice((page - 1) * limit, page * limit),
        total: mine.length,
        page,
        limit,
      });
    }
    const result = conversationRepo.listByTenant(req.user.tenantId, page, limit, status, q || undefined);
    res.json(result);
  });

  // Export conversations with their messages (the privacy policy
  // promises owners can export conversations; only leads had an
  // export). Admin/owner only — this is bulk visitor PII. Bounded
  // with honest truncation headers, like the leads export.
  router.get('/export', adminOrOwner(), (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      // Bulk export budget (security80), shared with the other
      // bulk-download routes; claimed before the N+1 message scan.
      if (!claimBulkExport(req, res)) return;
      const EXPORT_CAP = 1000;
      const MESSAGES_PER_CONVERSATION = 500;
      const { conversations, total } = conversationRepo.listByTenant(
        req.user.tenantId, 1, EXPORT_CAP,
      );
      // dash0453: the per-conversation message cap is a second,
      // independent cut — page 1 is the OLDEST 500 messages, so a
      // longer chat silently lost its newest messages while the
      // conversation-level headers still claimed a complete file.
      // Name it in the headers and in each record, so the file
      // stays honest after it leaves the dashboard.
      let messagesTruncatedConversations = 0;
      const exported = conversations.map((conversation) => {
        // security95: tenant-scoped export transcript.
        const { messages, total: messagesTotal } = messageRepo.listByConversation(
          conversation.id, 1, MESSAGES_PER_CONVERSATION, req.user!.tenantId,
        );
        const messagesTruncated = messagesTotal > messages.length;
        if (messagesTruncated) messagesTruncatedConversations += 1;
        return { ...conversation, messages, messagesTotal, messagesTruncated };
      });
      res.setHeader('X-Export-Total', String(total));
      res.setHeader('X-Export-Returned', String(exported.length));
      res.setHeader('X-Export-Truncated', total > exported.length ? 'true' : 'false');
      res.setHeader('X-Export-Messages-Truncated', String(messagesTruncatedConversations));
      res.setHeader('X-Export-Messages-Per-Conversation-Limit', String(MESSAGES_PER_CONVERSATION));
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="conversations-export.json"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Bulk visitor PII file: private/no-store like the booking .ics
      // export. Session ids are bearer credentials (security31) and
      // stay out of the file; conversation id remains for correlation.
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(JSON.stringify(stripSessionIds(exported), null, 2));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Export conversations failed');
      res.status(500).json({ error: 'Failed to export conversations' });
    }
  });

  // Delete one conversation (visitor erasure): messages, handoff
  // requests and unanswered questions derived from it go too.
  router.delete('/:id', adminOrOwner(), (req: Request, res: Response) => {
    try {
      if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const conversation = findConversation(conversationRepo, req.user.tenantId, req.params.id);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
      const deleted = conversationRepo.delete(conversation.id, req.user.tenantId);
      if (!deleted) return res.status(404).json({ error: 'Conversation not found' });
      res.status(204).send();
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Delete conversation failed');
      res.status(500).json({ error: 'Failed to delete conversation' });
    }
  });

  router.get('/:id', staffOrAbove(), (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);

    const conversation = findConversation(conversationRepo, req.user.tenantId, req.params.id);
    if (!conversation || !agentCanAccess(req, conversation.assignedAgentId)) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    res.json({ conversation });
  });

  router.get('/:id/messages', staffOrAbove(), (req: Request, res: Response) => {
    if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });

    const idErr = validateUUID(req.params.id, 'id');
    if (idErr) return validationError(res, [idErr]);

    const conversation = findConversation(conversationRepo, req.user.tenantId, req.params.id);
    if (!conversation || !agentCanAccess(req, conversation.assignedAgentId)) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    const { page, limit } = parsePagination(req.query, { page: 1, limit: 50, maxLimit: 200 });
    // security95: tenant-scoped transcript + total.
    const result = messageRepo.listByConversation(conversation.id, page, limit, req.user!.tenantId);
    res.json(result);
  });

  return router;
}
