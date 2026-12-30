import { Router, Request, Response } from 'express';
import {
  ConversationRepository, LeadRepository, TeamMemberRepository, INBOX_PRIORITIES,
} from '@conversation-engine/saas-core';
import { staffOrAbove, adminOrOwner } from '../middleware/roles';
import { requireJsonObject, validateUUID } from '../middleware/validate';
import {
  InboxWorkflowStore, sanitizeActions, sanitizeConditions, workflowMatches,
} from '../services/inbox-workflows';

/**
 * Inbox workflow rules (Intercom-style automation) over the shared
 * inbox. Staff read/apply, admin-or-owner create/edit/delete.
 * Applying a rule only triages (priority/tags/assign/snooze) — it
 * never messages the visitor and never resolves, so resolution
 * analytics keep meaning "a human or the AI actually closed it".
 */
export function createInboxWorkflowRoutes(deps: {
  db: any;
  conversationRepo: ConversationRepository;
  leadRepo?: LeadRepository;
  teamMemberRepo?: TeamMemberRepository;
}): Router {
  const router = Router();
  const store = new InboxWorkflowStore(deps.db);

  router.get('/', staffOrAbove(), (req: Request, res: Response) => {
    res.json({ rules: store.list(req.tenantId!) });
  });

  router.post('/', adminOrOwner(), requireJsonObject, (req: Request, res: Response) => {
    const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    if (!name) return res.status(400).json({ error: 'name must be a non-empty string' });
    const conditions = sanitizeConditions(req.body.conditions);
    const actions = sanitizeActions(req.body.actions);
    if (Object.keys(conditions).length === 0) {
      return res.status(400).json({ error: 'At least one condition is required' });
    }
    if (Object.keys(actions).length === 0) {
      return res.status(400).json({ error: 'At least one action is required' });
    }
    const rule = store.create(req.tenantId!, name, conditions, actions);
    return res.status(201).json({ rule });
  });

  router.patch('/:id', adminOrOwner(), requireJsonObject, (req: Request, res: Response) => {
    const err = validateUUID(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    const patch: any = {};
    if (req.body.name !== undefined) {
      const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
      if (!name) return res.status(400).json({ error: 'name must be a non-empty string' });
      patch.name = name;
    }
    if (req.body.enabled !== undefined) {
      if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' });
      patch.enabled = req.body.enabled;
    }
    if (req.body.conditions !== undefined) patch.conditions = sanitizeConditions(req.body.conditions);
    if (req.body.actions !== undefined) patch.actions = sanitizeActions(req.body.actions);
    const rule = store.update(req.tenantId!, req.params.id, patch);
    if (!rule) return res.status(404).json({ error: 'Workflow rule not found' });
    return res.json({ rule });
  });

  router.delete('/:id', adminOrOwner(), (req: Request, res: Response) => {
    const err = validateUUID(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    if (!store.delete(req.tenantId!, req.params.id)) {
      return res.status(404).json({ error: 'Workflow rule not found' });
    }
    return res.status(204).send();
  });

  // Evaluate every enabled rule over the open inbox once. Idempotent:
  // re-applying sets the same priority/tags/assignee again; snooze is
  // only extended forward from now, never shortened.
  router.post('/apply', staffOrAbove(), (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const rules = store.list(tenantId).filter((r) => r.enabled);
    const open = deps.conversationRepo.listActiveByTenant(tenantId, 200);
    const now = Date.now();
    let matched = 0;
    const touched = new Set<string>();
    for (const conversation of open) {
      if (conversation.resolvedAt) continue;
      const lead = deps.leadRepo?.findBySession(tenantId, conversation.sessionId) ?? null;
      // Keyword conditions read the visitor's words, not the
      // assistant's last reply (listActive's lastMessage is either).
      const lastVisitor = deps.db.prepare(
        `SELECT content FROM messages
         WHERE conversation_id = ? AND tenant_id = ? AND role = 'user'
         ORDER BY sequence_number DESC LIMIT 1`,
      ).get(conversation.id, tenantId) as any;
      for (const rule of rules) {
        const candidate = {
          id: conversation.id,
          priority: conversation.priority,
          assignedAgentId: conversation.assignedAgentId,
          tags: conversation.tags,
          lastMessage: lastVisitor?.content || conversation.lastMessage,
          leadScore: lead?.leadScore ?? null,
          lastActivityAt: conversation.lastActivityAt,
          startedAt: conversation.startedAt,
          snoozedUntil: conversation.snoozedUntil,
        };
        if (!workflowMatches(rule.conditions, candidate, now)) continue;
        matched += 1;
        const patch: any = {};
        const a = rule.actions;
        if (a.setPriority && INBOX_PRIORITIES.includes(a.setPriority as any)) patch.priority = a.setPriority;
        if (a.addTags?.length) {
          patch.tags = [...new Set([...(conversation.tags || []), ...a.addTags])];
        }
        if (a.assignTo && !conversation.assignedAgentId) {
          // Assign only to a real teammate (or the caller); a stale
          // rule naming a departed user must not orphan the chat.
          const isMember = a.assignTo === req.user!.sub
            || !!deps.teamMemberRepo?.findByTenantAndUser(tenantId, a.assignTo);
          if (isMember) patch.assignedAgentId = a.assignTo;
        }
        if (a.snoozeMinutes) {
          const until = new Date(now + a.snoozeMinutes * 60000).toISOString();
          if (!conversation.snoozedUntil || conversation.snoozedUntil < until) {
            patch.snoozedUntil = until;
          }
        }
        if (Object.keys(patch).length > 0) {
          const updated = deps.conversationRepo.updateSessionMeta(conversation.id, patch, tenantId);
          if (updated) {
            touched.add(conversation.id);
            // Later rules see this rule's triage, not the stale row.
            Object.assign(conversation, {
              priority: updated.priority, tags: updated.tags,
              assignedAgentId: updated.assignedAgentId, snoozedUntil: updated.snoozedUntil,
            });
          }
        }
      }
    }
    return res.json({ rules: rules.length, scanned: open.length, matched, updated: touched.size });
  });

  return router;
}
