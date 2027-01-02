import { Router, Request, Response } from 'express';
import {
  ConversationRepository, MessageRepository, LeadRepository, HandoffRequestRepository,
  SessionHandoffService, Lead, HandoffRequest, TeamMemberRepository, INBOX_PRIORITIES,
} from '@conversation-engine/saas-core';
import { randomUUID } from 'crypto';
import { createLogger } from '@conversation-engine/logger';
import { MESSAGE_MAX, validateUUID } from '../middleware/validate';
import { takeoverEvents, writeSseEvent, openSessionEventStream, sendEventStreamLimitExceeded } from '../services/takeover-events';
import { staffOrAbove, effectiveRole, ADMIN_OR_OWNER, isAgentScoped, agentCanAccess } from '../middleware/roles';
import { normalizeIpForRateLimit } from '../middleware/rate-limit';

const logger = createLogger('saas-api:agent-chat');

const AGENT_DISCONNECT_GRACE_MS = 30_000;

// Agent presence streams: each holds a socket + heartbeat timer.
// The visitor stream is capped (20/IP + 200/tenant) for exactly this
// reason; the agent stream had no cap, so one staff token could hold
// unbounded streams (security7). Legitimate use is one per inbox tab.
export const MAX_AGENT_EVENT_STREAMS_PER_AGENT = 10;
export const MAX_AGENT_EVENT_STREAMS_PER_TENANT = 100;
export const MAX_AGENT_EVENT_STREAMS_PER_IP = 20;
const agentStreamsByAgent = new Map<string, number>();
const agentStreamsByTenant = new Map<string, number>();
const agentStreamsByIp = new Map<string, number>();
function acquireAgentEventStream(
  agentKey: string, tenantId: string, rawIp: string,
): (() => void) | null {
  const ip = normalizeIpForRateLimit(rawIp);
  const byAgent = agentStreamsByAgent.get(agentKey) || 0;
  const byTenant = agentStreamsByTenant.get(tenantId) || 0;
  const byIp = agentStreamsByIp.get(ip) || 0;
  if (byAgent >= MAX_AGENT_EVENT_STREAMS_PER_AGENT
    || byTenant >= MAX_AGENT_EVENT_STREAMS_PER_TENANT
    || byIp >= MAX_AGENT_EVENT_STREAMS_PER_IP) return null;
  agentStreamsByAgent.set(agentKey, byAgent + 1);
  agentStreamsByTenant.set(tenantId, byTenant + 1);
  agentStreamsByIp.set(ip, byIp + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const [map, key] of [
      [agentStreamsByAgent, agentKey],
      [agentStreamsByTenant, tenantId],
      [agentStreamsByIp, ip],
    ] as Array<[Map<string, number>, string]>) {
      const next = (map.get(key) || 1) - 1;
      if (next <= 0) map.delete(key); else map.set(key, next);
    }
  };
}

/** Timers for sessions pending release after an agent disconnects.
 *  Keyed by tenant + conversation: sessionId is visitor-supplied and
 *  repeats across tenants, so a bare-sessionId key let one tenant's
 *  disconnect suppress another tenant's auto-release (session stuck
 *  in human_takeover, AI muted). */
const pendingReleaseTimers = new Map<string, {
  timer: NodeJS.Timeout; tenantId: string; agentId: string;
}>();

function pendingReleaseKey(tenantId: string, conversationId: string): string {
  return `${tenantId}\n${conversationId}`;
}

/** Schedule an auto-release; false when one is already pending for
 *  this tenant's conversation. */
export function schedulePendingRelease(opts: {
  tenantId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  delayMs: number;
  onRelease: () => void;
}): boolean {
  const key = pendingReleaseKey(opts.tenantId, opts.conversationId);
  if (pendingReleaseTimers.has(key)) return false;
  const timer = setTimeout(() => {
    pendingReleaseTimers.delete(key);
    opts.onRelease();
  }, opts.delayMs);
  if (timer.unref) timer.unref();
  pendingReleaseTimers.set(key, { timer, tenantId: opts.tenantId, agentId: opts.agentId });
  return true;
}

export function cancelPendingRelease(tenantId: string, conversationId: string): void {
  const key = pendingReleaseKey(tenantId, conversationId);
  const pending = pendingReleaseTimers.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingReleaseTimers.delete(key);
}

export function cancelAllPendingReleases(tenantId: string, agentId: string): void {
  // Only this agent's pending releases in this tenant: reconnecting
  // must not cancel releases queued for sessions they do not hold,
  // nor the same agent's releases in another workspace.
  for (const [key, pending] of pendingReleaseTimers) {
    if (pending.tenantId !== tenantId || pending.agentId !== agentId) continue;
    clearTimeout(pending.timer);
    pendingReleaseTimers.delete(key);
  }
}

export const AGENT_MESSAGE_MAX = MESSAGE_MAX;

/** Lead score at or above which a session is flagged for proactive takeover. */
export const TAKEOVER_LEAD_SCORE_THRESHOLD = 60;

function requireString(value: unknown, field: string): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${field} must be a non-empty string`;
  }
  if (value.length > AGENT_MESSAGE_MAX) {
    return `${field} exceeds the ${AGENT_MESSAGE_MAX} character limit`;
  }
  return null;
}

/**
 * Live human agent takeover + messaging endpoints.
 * All routes are tenant-scoped (auth + tenantGuard) — a session from
 * another tenant resolves to 404, preventing cross-tenant interference.
 */
export function createAgentChatRoutes(
  conversationRepo: ConversationRepository,
  messageRepo: MessageRepository,
  handoff: SessionHandoffService,
  leadRepo?: LeadRepository,
  handoffReqRepo?: HandoffRequestRepository,
  teamMemberRepo?: TeamMemberRepository,
): Router {
  const router = Router();

  // GET /api/sessions — active sessions for the agent inbox
  // Inbox reads expose visitor identity/transcripts: viewers are blocked.
  router.get('/', staffOrAbove(), (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    // Shared-inbox queue filters (Crisp-style): mine / unassigned /
    // urgent / snoozed / waiting. Unknown values fall back to all —
    // a stale dashboard build must not empty the inbox.
    const filter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
    const nowMs = Date.now();
    const conversations = conversationRepo.listActiveByTenant(tenantId, 100)
      .filter((c) => !c.resolvedAt)
      // Assigned-only: a sales agent's inbox is their chats plus the
      // unassigned pickup queue — never a teammate's assigned chat.
      .filter((c) => agentCanAccess(req, c.assignedAgentId))
      .filter((c) => {
        const snoozed = !!c.snoozedUntil && Date.parse(c.snoozedUntil) > nowMs;
        switch (filter) {
          case 'mine': return c.assignedAgentId === req.user!.sub;
          case 'unassigned': return !c.assignedAgentId;
          case 'urgent': return c.priority === 'urgent' || c.priority === 'high';
          case 'snoozed': return snoozed;
          case 'waiting': return !snoozed;
          default: return true;
        }
      })
      .sort((a, b) => {
        const rank = (c: typeof a) => INBOX_PRIORITIES.indexOf(c.priority || 'normal');
        return rank(b) - rank(a)
          || Date.parse(b.lastActivityAt || b.startedAt) - Date.parse(a.lastActivityAt || a.startedAt);
      });
    const sessions = conversations.map((c) => {
      const lead: Lead | null = leadRepo?.findBySession(tenantId, c.sessionId) ?? null;
      const handoffReq: HandoffRequest | null = handoffReqRepo?.findBySession(tenantId, c.sessionId) ?? null;
      const pendingHandoff = handoffReq?.status === 'pending';
      const leadScore = lead?.leadScore ?? 0;
      // dash1553: a visitor-requested handoff flips the session to
      // human_takeover with no assigned agent (AI muted, nobody
      // replying). That visitor is waiting for a person, so the
      // waiting flag keys on "no agent assigned", not ai_managed
      // alone — otherwise the inbox "Waiting for you" filter/count
      // excluded exactly the people who asked for a human.
      const needsTakeover = c.sessionState === 'human_takeover'
        ? !c.assignedAgentId
        : c.sessionState === 'ai_managed' && (
          leadScore >= TAKEOVER_LEAD_SCORE_THRESHOLD ||
          lead?.qualificationStatus === 'sales_qualified' ||
          pendingHandoff
        );
      return {
        id: c.id,
        sessionId: c.sessionId,
        visitorName: lead?.name || undefined,
        visitorEmail: lead?.email || undefined,
        leadScore: lead?.leadScore ?? null,
        qualificationStatus: lead?.qualificationStatus ?? null,
        buyingIntent: lead?.buyingIntent ?? null,
        sessionState: c.sessionState,
        assignedAgentId: c.assignedAgentId,
        takeoverAt: c.takeoverAt,
        startedAt: c.startedAt,
        messageCount: c.messageCount,
        lastMessage: c.lastMessage,
        lastActivityAt: c.lastActivityAt || c.startedAt,
        pendingHandoff,
        needsTakeover,
        priority: c.priority || 'normal',
        tags: c.tags || [],
        snoozedUntil: c.snoozedUntil,
        snoozed: !!c.snoozedUntil && Date.parse(c.snoozedUntil) > nowMs,
        noteCount: c.notes?.length || 0,
      };
    });
    return res.json({ sessions, total: sessions.length });
  });

  // GET /api/sessions/events — agent presence stream. While the agent inbox
  // holds this connection open, the session stays in human_takeover. When the
  // agent closes the tab / navigates away, the connection drops and every
  // session that agent was holding is handed back to the AI automatically.
  router.get('/events', staffOrAbove(), (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const agentId = req.user!.sub;

    const releaseStream = acquireAgentEventStream(
      `${tenantId}\n${agentId}`, tenantId, req.ip || 'unknown');
    if (!releaseStream) {
      return sendEventStreamLimitExceeded(res, 'Too many agent event streams. Close a tab and retry.');
    }

    // If this agent reconnects within the grace period, cancel pending releases.
    cancelAllPendingReleases(tenantId, agentId);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    writeSseEvent(res, { type: 'AGENT_CONNECTED', agentId });

    const heartbeat = setInterval(() => {
      try {
        res.write(`: ping\n\n`);
      } catch {
        /* stream closed */
      }
    }, 15000);
    if (heartbeat.unref) heartbeat.unref();

    let closed = false;
    const onClose = () => {
      if (closed) return;
      closed = true;
      releaseStream();
      clearInterval(heartbeat);
      // Grace period: release each held session after AGENT_DISCONNECT_GRACE_MS
      // unless the agent reconnects in time (cancelAllPendingReleases will clear these timers).
      const heldIds = new Set<string>([
        ...takeoverEvents.getAgentSessions(agentId),
        ...conversationRepo.listTakeoversByAgent(tenantId, agentId).map((c) => c.id),
      ]);
      for (const conversationId of heldIds) {
        const conversation = conversationRepo.findById(conversationId, tenantId);
        if (!conversation || conversation.tenantId !== tenantId) continue;
        schedulePendingRelease({
          tenantId,
          sessionId: conversation.sessionId,
          conversationId: conversation.id,
          agentId,
          delayMs: AGENT_DISCONNECT_GRACE_MS,
          onRelease: () => {
            // The session may have been released/reassigned during the grace
            // period; only release a takeover this agent still holds.
            const current = conversationRepo.findById(conversation.id, tenantId);
            if (!current || current.tenantId !== tenantId
              || current.sessionState !== 'human_takeover'
              || current.assignedAgentId !== agentId) return;
            const released = handoff.releaseTakeover(tenantId, conversation.sessionId);
            if (!released) return;
            takeoverEvents.untrackAgentSession(agentId, conversationId);
            takeoverEvents.emit({
              type: 'TAKEOVER_ENDED',
              tenantId,
              sessionId: conversation.sessionId,
              conversationId: conversation.id,
              payload: { reason: 'agent_disconnected' },
            });
            logger.info({ tenantId, sessionId: conversation.sessionId, agentId }, 'Agent grace period expired — takeover released, AI resumed');
          },
        });
      }
      try {
        res.end();
      } catch {
        /* already closed */
      }
    };

    req.on('close', onClose);
    res.on('close', onClose);
  });

  // GET /api/sessions/:id/messages — latest 500 thread messages for a session
  router.get('/:id/messages', staffOrAbove(), (req: Request, res: Response) => {
    const err = validateUUID(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });

    const { id } = req.params;

    const conversation = conversationRepo.findById(id, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId
      || !agentCanAccess(req, conversation.assignedAgentId)) {
      return res.status(404).json({ error: 'Session not found' });
    }

    // dash2032: page 1 at limit 500 is the OLDEST 500 (sequence ASC),
    // so past 500 messages the agent thread view went stale and the
    // latest turns never showed. Read the latest 500, scoped to the
    // own tenant so a planted cross-tenant row never surfaces and
    // total stays the full own-tenant count (total > messages.length
    // remains the truncation signal; the inbox renders messages only).
    const { messages, total } = messageRepo.listLatestByConversation(id, 500, req.tenantId!);
    return res.json({
      sessionId: conversation.sessionId,
      conversationId: conversation.id,
      sessionState: conversation.sessionState,
      messages,
      total,
    });
  });

  // POST /api/sessions/:id/takeover — take control of a live session
  router.post('/:id/takeover', staffOrAbove(), (req: Request, res: Response) => {
    const err = validateUUID(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });

    const { id } = req.params;
    // Identity comes from the JWT only; a body-supplied agentId would let
    // one staff member impersonate (and later release/message as) another.
    const agentId = req.user!.sub;

    const conversation = conversationRepo.findById(id, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId
      || !agentCanAccess(req, conversation.assignedAgentId)) {
      return res.status(404).json({ error: 'Session not found' });
    }
    if (conversation.sessionState === 'closed') {
      return res.status(409).json({ error: 'Session is closed and can no longer be taken over' });
    }
    if (conversation.sessionState === 'human_takeover'
      && conversation.assignedAgentId
      && conversation.assignedAgentId !== agentId) {
      return res.status(409).json({ error: 'Session is already assigned to another agent' });
    }

    // A (re-)takeover supersedes any pending disconnect auto-release,
    // or the old timer would release the agent early.
    cancelPendingRelease(req.tenantId!, conversation.id);
    const updated = handoff.initiateTakeover(req.tenantId!, conversation.sessionId, agentId);
    if (!updated) {
      return res.status(409).json({ error: 'Session is not open for takeover' });
    }

    takeoverEvents.trackAgentSession(agentId, updated.id);
    takeoverEvents.emit({
      type: 'TAKEOVER_STARTED',
      tenantId: req.tenantId!,
      sessionId: conversation.sessionId,
      conversationId: updated.id,
      payload: { agentId },
    });

    const lead = leadRepo?.findBySession(req.tenantId!, conversation.sessionId) ?? null;
    // dash1832: page 1 at limit 5 is the OLDEST five (sequence ASC),
    // so past five messages summary.lastMessages handed the agent
    // the start of the thread. Read the latest five, scoped to the
    // own tenant so a planted cross-tenant row never surfaces.
    const { messages: recentMessages } = messageRepo.listLatestByConversation(updated.id, 5, req.tenantId!);

    const summary = {
      lastMessages: recentMessages.map((m) => ({
        role: m.role,
        content: m.content,
        createdAt: m.createdAt,
      })),
      customerEmail: lead?.email ?? null,
      persona: lead?.qualificationStatus ?? null,
      buyingIntent: lead?.buyingIntent ?? null,
    };

    logger.info({ tenantId: req.tenantId, sessionId: conversation.sessionId, agentId }, 'Human takeover initiated');
    return res.status(200).json({
      success: true,
      sessionId: conversation.sessionId,
      conversationId: updated.id,
      sessionState: updated.sessionState,
      assignedAgentId: updated.assignedAgentId,
      takeoverAt: updated.takeoverAt,
      summary,
    });
  });

  // POST /api/sessions/:id/release — hand control back to the AI
  router.post('/:id/release', staffOrAbove(), (req: Request, res: Response) => {
    const err = validateUUID(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });

    const { id } = req.params;

    const conversation = conversationRepo.findById(id, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId
      || !agentCanAccess(req, conversation.assignedAgentId)) {
      return res.status(404).json({ error: 'Session not found' });
    }

    // Only the agent holding the takeover, or an admin/owner, may release
    // it — another support agent cannot end a colleague's live session.
    if (conversation.sessionState === 'human_takeover'
      && conversation.assignedAgentId
      && conversation.assignedAgentId !== req.user!.sub
      && !(ADMIN_OR_OWNER as readonly string[]).includes(effectiveRole(req))) {
      return res.status(403).json({ error: 'Only the assigned agent or an admin can release this session' });
    }

    const priorAgent = conversation.assignedAgentId;
    cancelPendingRelease(req.tenantId!, conversation.id);
    const updated = handoff.releaseTakeover(req.tenantId!, conversation.sessionId);
    if (!updated) {
      return res.status(409).json({ error: 'Session is not open for release' });
    }

    if (priorAgent) takeoverEvents.untrackAgentSession(priorAgent, conversation.id);
    takeoverEvents.emit({
      type: 'TAKEOVER_ENDED',
      tenantId: req.tenantId!,
      sessionId: conversation.sessionId,
      conversationId: conversation.id,
    });

    logger.info({ tenantId: req.tenantId, sessionId: conversation.sessionId }, 'Takeover released — AI resumed');
    return res.status(200).json({
      sessionId: conversation.sessionId,
      conversationId: updated.id,
      sessionState: updated.sessionState,
      assignedAgentId: updated.assignedAgentId,
      takeoverAt: updated.takeoverAt,
    });
  });

  // POST /api/sessions/:id/message — agent sends a manual reply to the visitor
  router.post('/:id/message', staffOrAbove(), (req: Request, res: Response) => {
    const err = validateUUID(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });

    const { id } = req.params;
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as { content?: unknown };

    const contentError = requireString(body.content, 'content');
    if (contentError) {
      return res.status(400).json({ error: contentError, code: 'INVALID_CONTENT' });
    }

    const conversation = conversationRepo.findById(id, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId
      || !agentCanAccess(req, conversation.assignedAgentId)) {
      return res.status(404).json({ error: 'Session not found' });
    }
    if (conversation.sessionState === 'closed' || conversation.status === 'ended') {
      return res.status(409).json({ error: 'Session is closed and can no longer receive messages' });
    }

    const agentId = req.user!.sub;
    if (conversation.sessionState !== 'human_takeover' || conversation.assignedAgentId !== agentId) {
      return res.status(403).json({ error: 'You are not assigned to this session or it is not in human takeover' });
    }

    const message = messageRepo.create({
      conversationId: conversation.id,
      tenantId: req.tenantId!,
      role: 'assistant',
      content: body.content as string,
      sequenceNumber: conversation.messageCount + 1,
      sender: 'agent',
    });
    conversationRepo.incrementMessageCount(conversation.id, 1, req.tenantId!);

    // Reset the dead-man timer — operator is active
    handoff.onOperatorMessage(req.tenantId!, conversation.sessionId);

    takeoverEvents.emit({
      type: 'OPERATOR_MESSAGE',
      tenantId: req.tenantId!,
      sessionId: conversation.sessionId,
      conversationId: conversation.id,
      payload: {
        id: message.id,
        content: message.content,
        sequenceNumber: message.sequenceNumber,
        sender: 'agent',
        createdAt: message.createdAt,
      },
    });

    logger.info({ tenantId: req.tenantId, conversationId: conversation.id, agentId: req.user?.sub }, 'Agent message sent');
    return res.status(201).json({
      id: message.id,
      conversationId: message.conversationId,
      role: 'assistant',
      content: message.content,
      sequenceNumber: message.sequenceNumber,
      createdAt: message.createdAt,
      sender: 'agent',
    });
  });


  // ─── Shared inbox / CRM basics (Crisp-style) ─────────────────────
  // Triage, internal notes, resolve/reopen and the contact profile
  // live on the same conversation row the takeover flow uses — one
  // inbox, no second store to drift.

  function loadConversation(req: Request, res: Response) {
    const err = validateUUID(req.params.id, 'id');
    if (err) { res.status(400).json({ error: err.message, field: err.field }); return null; }
    const conversation = conversationRepo.findById(req.params.id, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId
      || !agentCanAccess(req, conversation.assignedAgentId)) {
      res.status(404).json({ error: 'Session not found' });
      return null;
    }
    return conversation;
  }

  // PATCH /api/sessions/:id/inbox — priority / tags / assign / snooze.
  router.patch('/:id/inbox', staffOrAbove(), (req: Request, res: Response) => {
    const conversation = loadConversation(req, res);
    if (!conversation) return;
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const patch: any = {};
    if (body.priority !== undefined) {
      if (typeof body.priority !== 'string' || !INBOX_PRIORITIES.includes(body.priority as any)) {
        return res.status(400).json({ error: `priority must be one of: ${INBOX_PRIORITIES.join(', ')}` });
      }
      patch.priority = body.priority;
    }
    if (body.tags !== undefined) {
      if (!Array.isArray(body.tags) || body.tags.some((t) => typeof t !== 'string')) {
        return res.status(400).json({ error: 'tags must be an array of strings' });
      }
      patch.tags = [...new Set(body.tags.map((t: string) => t.trim()).filter(Boolean))];
    }
    if (body.assignedAgentId !== undefined) {
      if (body.assignedAgentId !== null && typeof body.assignedAgentId !== 'string') {
        return res.status(400).json({ error: 'assignedAgentId must be a string or null' });
      }
      const assignee = body.assignedAgentId as string | null;
      // Agents claim chats for themselves; handing a chat to (or
      // parking it on) a teammate is an admin/owner decision.
      if (assignee && assignee !== req.user!.sub && isAgentScoped(req)) {
        return res.status(403).json({ error: 'Sales agents can only assign chats to themselves' });
      }
      if (assignee && assignee !== req.user!.sub && teamMemberRepo
        && !teamMemberRepo.findByTenantAndUser(req.tenantId!, assignee)) {
        return res.status(400).json({ error: 'assignedAgentId is not a member of this workspace' });
      }
      patch.assignedAgentId = assignee;
    }
    if (body.snoozedUntil !== undefined) {
      if (body.snoozedUntil !== null
        && (typeof body.snoozedUntil !== 'string' || !Number.isFinite(Date.parse(body.snoozedUntil)))) {
        return res.status(400).json({ error: 'snoozedUntil must be an ISO date or null' });
      }
      patch.snoozedUntil = body.snoozedUntil;
    }
    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Nothing to update: send priority, tags, assignedAgentId or snoozedUntil' });
    }
    const updated = conversationRepo.updateSessionMeta(conversation.id, patch, req.tenantId!);
    return res.json({
      conversationId: conversation.id,
      priority: updated?.priority || 'normal',
      tags: updated?.tags || [],
      assignedAgentId: updated?.assignedAgentId,
      snoozedUntil: updated?.snoozedUntil,
    });
  });

  // POST /api/sessions/:id/notes — internal note, never visitor-visible
  // (stored on the conversation, not as a message).
  router.post('/:id/notes', staffOrAbove(), (req: Request, res: Response) => {
    const conversation = loadConversation(req, res);
    if (!conversation) return;
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as { content?: unknown };
    if (typeof body.content !== 'string' || !body.content.trim()) {
      return res.status(400).json({ error: 'content must be a non-empty string' });
    }
    const note = {
      id: randomUUID(),
      authorId: req.user!.sub,
      authorName: (req.user as any)?.name || (req.user as any)?.email || 'Agent',
      content: body.content.trim().slice(0, 4000),
      createdAt: new Date().toISOString(),
    };
    const updated = conversationRepo.updateSessionMeta(
      conversation.id, { notes: [...(conversation.notes || []), note] }, req.tenantId!);
    return res.status(201).json({ note, notes: updated?.notes || [] });
  });

  router.get('/:id/notes', staffOrAbove(), (req: Request, res: Response) => {
    const conversation = loadConversation(req, res);
    if (!conversation) return;
    return res.json({ notes: conversation.notes || [] });
  });

  // POST /api/sessions/:id/resolve — stamp who closed it (human here;
  // the AI stamp is reserved for automated close paths) and end it.
  router.post('/:id/resolve', staffOrAbove(), (req: Request, res: Response) => {
    const conversation = loadConversation(req, res);
    if (!conversation) return;
    if (conversation.resolvedAt) {
      return res.json({ conversationId: conversation.id, resolvedAt: conversation.resolvedAt, resolution: conversation.resolution, alreadyResolved: true });
    }
    const now = new Date().toISOString();
    conversationRepo.updateStatus(conversation.id, 'ended', req.tenantId!);
    const updated = conversationRepo.updateSessionMeta(conversation.id, {
      resolvedAt: now, resolution: 'human', resolvedBy: req.user!.sub, snoozedUntil: null,
    }, req.tenantId!);
    const handoffReq = handoffReqRepo?.findBySession(req.tenantId!, conversation.sessionId);
    if (handoffReq && handoffReq.status === 'pending') {
      handoffReqRepo!.resolve(handoffReq.id, req.tenantId!, req.user!.sub);
    }
    takeoverEvents.untrackAgentSession(req.user!.sub, conversation.id);
    return res.json({
      conversationId: conversation.id,
      resolvedAt: updated?.resolvedAt || now,
      resolution: 'human',
      resolvedBy: req.user!.sub,
    });
  });

  // POST /api/sessions/:id/reopen — back into the waiting queue.
  router.post('/:id/reopen', staffOrAbove(), (req: Request, res: Response) => {
    const conversation = loadConversation(req, res);
    if (!conversation) return;
    conversationRepo.updateStatus(conversation.id, 'active', req.tenantId!);
    const updated = conversationRepo.updateSessionMeta(conversation.id, {
      resolvedAt: null, resolution: null, resolvedBy: null,
    }, req.tenantId!);
    return res.json({ conversationId: conversation.id, status: updated?.status || 'active', resolvedAt: null });
  });

  // GET /api/sessions/:id/contact — CRM profile beside the thread:
  // captured lead + this visitor's conversation history in-tenant.
  router.get('/:id/contact', staffOrAbove(), (req: Request, res: Response) => {
    const conversation = loadConversation(req, res);
    if (!conversation) return;
    const foundLead = leadRepo?.findBySession(req.tenantId!, conversation.sessionId) ?? null;
    const leadAssignee = (foundLead?.metadata as any)?.crm?.assignedToUserId;
    const lead = foundLead && agentCanAccess(req, typeof leadAssignee === 'string' ? leadAssignee : null)
      ? foundLead : null;
    const history = conversationRepo.listByTenant(req.tenantId!, 1, 200, undefined, conversation.sessionId, { includeLastMessage: false })
      .conversations.filter((c) => c.sessionId === conversation.sessionId);
    return res.json({
      contact: lead ? {
        leadId: lead.id, name: lead.name, email: lead.email, phone: lead.phone,
        company: lead.company, leadScore: lead.leadScore,
        qualificationStatus: lead.qualificationStatus, buyingIntent: lead.buyingIntent,
        source: lead.source, createdAt: lead.createdAt,
      } : null,
      conversation: {
        id: conversation.id, startedAt: conversation.startedAt,
        messageCount: conversation.messageCount, priority: conversation.priority || 'normal',
        tags: conversation.tags || [], assignedAgentId: conversation.assignedAgentId,
        resolvedAt: conversation.resolvedAt, resolution: conversation.resolution,
      },
      history: {
        conversations: history.length,
        resolved: history.filter((c) => c.resolvedAt).length,
        firstSeenAt: history.length
          ? history.map((c) => c.startedAt).sort()[0] : conversation.startedAt,
      },
    });
  });

  return router;
}
