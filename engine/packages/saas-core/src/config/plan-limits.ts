import { getPlanConfig } from '../stripe';

export interface PlanLimits {
  conversations: number;
  documents: number;
  knowledgeBases: number;
  teamMembers: number;
  apiCalls: number;
  storageMb: number;
  widgets: number;
  analytics: boolean;
  customBranding: boolean;
  prioritySupport: boolean;
}

export interface WhopPlanConfig {
  id: string;
  name: string;
  limits: PlanLimits;
}

export function getPlanLimits(plan: string): PlanLimits {
  const c = getPlanConfig(plan);
  return {
    conversations: c.conversationLimit,
    documents: c.documentsLimit,
    knowledgeBases: c.knowledgeBasesLimit,
    teamMembers: c.teamMembersLimit,
    apiCalls: c.apiCallsLimit,
    storageMb: c.storageMbLimit,
    widgets: c.widgetsLimit,
    analytics: c.analytics,
    customBranding: c.customBranding,
    prioritySupport: c.prioritySupport,
  };
}

export const WHOP_PLANS: Record<string, WhopPlanConfig> = Object.fromEntries(
  ['free', 'starter', 'pro', 'advanced', 'professional', 'enterprise'].map((id) => {
    const c = getPlanConfig(id);
    return [id, { id, name: c.name, limits: getPlanLimits(id) }];
  }),
);
