import { apiClient } from '../../../../lib/api-client';
import type { AgentLead, CrmStage } from './agent-workspace-core';

/**
 * Agent workspace lead API. The server enforces assigned-only for
 * support_agent (teammate leads are 404/absent); the assignedTo=me
 * filter keeps "My leads" exact for owner/admin viewing /agent too
 * when they ask for their own list.
 */
export async function fetchMyLeads(assignedOnly: boolean): Promise<AgentLead[]> {
  const qs = assignedOnly ? '?assignedTo=me&limit=100' : '?limit=100';
  const res = await apiClient.get<{ leads: AgentLead[] }>(`/leads${qs}`);
  return res.leads || [];
}

export interface LeadPatch {
  stage?: CrmStage;
  tags?: string[];
  nextFollowUpAt?: string | null;
  lastContactedAt?: string | null;
  activityNote?: string;
  assignedToUserId?: string | null;
}

export async function patchLead(id: string, patch: LeadPatch): Promise<AgentLead> {
  const res = await apiClient.patch<{ lead: AgentLead }>(`/leads/${id}`, patch);
  return res.lead;
}

/** Add lead — server auto-assigns it to the creating agent. */
export async function addLead(input: {
  name: string; email?: string; phone?: string;
}): Promise<AgentLead> {
  const res = await apiClient.post<{ lead: AgentLead }>('/leads/webhook', input);
  return res.lead;
}

export interface ClosedChat {
  id: string;
  startedAt: string;
  messageCount: number;
  assignedAgentId?: string;
  resolvedAt?: string;
  lastMessage?: string;
}

export async function fetchClosedChats(): Promise<ClosedChat[]> {
  const res = await apiClient.get<{ conversations: ClosedChat[] }>(
    '/conversations?status=ended&limit=50',
  );
  return res.conversations || [];
}

export async function fetchClosedChatMessages(id: string) {
  return apiClient.get<{
    messages: { id: string; role: string; content: string; createdAt: string; sender?: string }[];
  }>(`/conversations/${id}/messages?limit=200`);
}
