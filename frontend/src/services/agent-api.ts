import { apiClient, API_BASE } from '../lib/api-client';
import { storage } from '../lib/storage';
import { runAgentPresenceStream } from '../lib/agent-presence-core';

export type SessionState = 'ai_managed' | 'human_takeover' | 'closed';

export interface AgentSession {
  id: string;
  sessionId: string;
  visitorName?: string;
  visitorEmail?: string;
  leadScore: number | null;
  qualificationStatus: string | null;
  buyingIntent: string | null;
  sessionState: SessionState;
  assignedAgentId?: string;
  takeoverAt?: string;
  startedAt: string;
  messageCount: number;
  lastMessage?: string;
  lastActivityAt: string;
  pendingHandoff: boolean;
  needsTakeover: boolean;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  tags?: string[];
  snoozedUntil?: string;
  snoozed?: boolean;
  noteCount?: number;
}

export interface InboxTriagePatch {
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  tags?: string[];
  assignedAgentId?: string | null;
  snoozedUntil?: string | null;
}

export interface ContactProfile {
  contact: {
    leadId: string; name?: string; email?: string; phone?: string; company?: string;
    leadScore: number; qualificationStatus: string; buyingIntent: string;
    source: string; createdAt: string;
  } | null;
  conversation: {
    id: string; startedAt: string; messageCount: number; priority: string;
    tags: string[]; assignedAgentId?: string; resolvedAt?: string; resolution?: string;
  };
  history: { conversations: number; resolved: number; firstSeenAt: string };
}

export interface SessionMessage {
  id: string;
  conversationId: string;
  tenantId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  sequenceNumber: number;
  createdAt: string;
  sender?: 'agent';
}

export interface AgentThread {
  sessionId: string;
  conversationId: string;
  sessionState: SessionState;
  messages: SessionMessage[];
  total: number;
}

export interface AgentActionResponse {
  sessionId: string;
  conversationId: string;
  sessionState: SessionState;
  assignedAgentId?: string;
  takeoverAt?: string;
}

export interface AgentMessageResponse {
  id: string;
  conversationId: string;
  role: 'assistant';
  content: string;
  sequenceNumber: number;
  createdAt: string;
  sender: 'agent';
}

/**
 * Bound for the inbox's 3s poll reads (lat0232): generous for a small
 * JSON list/thread on a waking instance, finite so a hung socket
 * settles and the next tick retries instead of stacking hung GETs
 * until the connection pool starves takeover/send. Mutations below
 * deliberately carry no client timeout.
 */
export const AGENT_POLL_TIMEOUT_MS = 10_000;

/** Active sessions for the agent inbox. */
export async function fetchSessions(tenantId?: string): Promise<{ sessions: AgentSession[]; total: number }> {
  const qs = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
  return apiClient.get<{ sessions: AgentSession[]; total: number }>(`/sessions${qs}`, { timeoutMs: AGENT_POLL_TIMEOUT_MS });
}

/** Full message thread for a session. */
export async function fetchMessages(sessionConversationId: string): Promise<AgentThread> {
  return apiClient.get<AgentThread>(`/sessions/${sessionConversationId}/messages`, { timeoutMs: AGENT_POLL_TIMEOUT_MS });
}

/** Take control of a session (AI responses are suppressed while active). */
export async function initiateTakeover(sessionConversationId: string, agentId?: string): Promise<AgentActionResponse> {
  return apiClient.post<AgentActionResponse>(`/sessions/${sessionConversationId}/takeover`, agentId ? { agentId } : {});
}

/** Release control back to the AI. */
export async function releaseTakeover(sessionConversationId: string): Promise<AgentActionResponse> {
  return apiClient.post<AgentActionResponse>(`/sessions/${sessionConversationId}/release`, {});
}

/** Send a manual reply from the agent to the visitor. */
export async function sendAgentMessage(sessionConversationId: string, content: string): Promise<AgentMessageResponse> {
  return apiClient.post<AgentMessageResponse>(`/sessions/${sessionConversationId}/message`, { content });
}

/**
 * Opens the agent presence stream (SSE). While this connection is open the
 * agent's takeovers stay active; when it drops (tab closed / navigation) the
 * server automatically releases every session this agent holds and the AI
 * resumes. Transient drops reconnect inside the server's 30s grace
 * (ops0153) so a restart/proxy timeout cannot hand live conversations
 * back to the AI under an agent still sitting in the inbox. Returns an
 * AbortController to close the stream for good (unmount).
 */
export function openAgentEventStream(): AbortController {
  const controller = new AbortController();
  void runAgentPresenceStream({
    // Fresh token per attempt: a refreshed session must not leave
    // presence retrying forever with the token captured at mount.
    fetchStream: (signal) => {
      const token = storage.getToken();
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      return fetch(`${API_BASE}/sessions/events`, { headers, signal });
    },
  }, controller.signal);
  return controller;
}

/** Shared-inbox triage: priority / tags / assign / snooze. */
export async function updateInboxTriage(id: string, patch: InboxTriagePatch): Promise<unknown> {
  return apiClient.patch(`/sessions/${id}/inbox`, patch);
}

/** Internal note — stored on the conversation, never sent to the visitor. */
export async function addInternalNote(id: string, content: string): Promise<unknown> {
  return apiClient.post(`/sessions/${id}/notes`, { content });
}

/** Resolve (stamps human resolution for analytics) / reopen. */
export async function resolveSession(id: string): Promise<unknown> {
  return apiClient.post(`/sessions/${id}/resolve`, {});
}
export async function reopenSession(id: string): Promise<unknown> {
  return apiClient.post(`/sessions/${id}/reopen`, {});
}

/** CRM contact profile beside the thread. */
export async function fetchContactProfile(id: string): Promise<ContactProfile> {
  return apiClient.get<ContactProfile>(`/sessions/${id}/contact`, { timeoutMs: AGENT_POLL_TIMEOUT_MS });
}
