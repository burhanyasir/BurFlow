/**
 * Agent Inbox session ownership (dash1553-dec29).
 *
 * A visitor who asks for a person flips the conversation to
 * human_takeover with NO assigned agent (AI muted, nobody replying
 * yet). Keying "You are replying" / the Yours filter / the composer
 * on sessionState alone claimed those waiting visitors as already
 * being answered and enabled a Send that always 403s (the message
 * route requires the assigned agent). Ownership is the assigned
 * agent id, not the takeover state.
 */
export interface AgentSessionOwnership {
  sessionState: string;
  assignedAgentId?: string | null;
}

/** This signed-in member is the assigned agent for the session. */
export function isSessionMine(
  session: AgentSessionOwnership,
  myId: string | null | undefined,
): boolean {
  return session.sessionState === 'human_takeover'
    && !!myId
    && session.assignedAgentId === myId;
}

/** Another member is the assigned agent; this member cannot reply. */
export function isSessionHeldByOther(
  session: AgentSessionOwnership,
  myId: string | null | undefined,
): boolean {
  return session.sessionState === 'human_takeover'
    && !!session.assignedAgentId
    && session.assignedAgentId !== myId;
}

export function agentSessionStateLabel(
  session: AgentSessionOwnership,
  myId: string | null | undefined,
): string {
  if (session.sessionState === 'closed') return 'Closed';
  if (session.sessionState === 'human_takeover') {
    if (isSessionMine(session, myId)) return 'You are replying';
    if (isSessionHeldByOther(session, myId)) return 'Teammate is replying';
    return 'Waiting for you';
  }
  return 'Agent is replying';
}

/**
 * Thread keying (dash1953, hunt-1853 H2): messages belong to exactly
 * one conversation. The pane must render only the selected visitor's
 * messages — a failed load for visitor B must never show visitor A's
 * words under B's name while takeover/composer act on B.
 */
export function messagesForConversation<T extends { conversationId: string }>(
  messages: readonly T[],
  conversationId: string | null | undefined,
): T[] {
  if (!conversationId) return [];
  return messages.filter((m) => m.conversationId === conversationId);
}
