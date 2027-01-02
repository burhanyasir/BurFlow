/**
 * Agent workspace (/agent) pure helpers — design pages 16-20.
 * Everything here derives from real API rows (leads + sessions);
 * no invented numbers. Tasks are lead follow-ups (crm.nextFollowUpAt),
 * performance is counted from the agent's own leads/activity.
 */

export type CrmStage = 'new' | 'contacted' | 'qualified' | 'proposal' | 'won' | 'lost';

export interface AgentLead {
  id: string;
  name?: string;
  email?: string;
  phone?: string;
  company?: string;
  leadScore: number;
  qualificationStatus: string;
  buyingIntent: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  crm: {
    stage: CrmStage;
    tags: string[];
    assignedToUserId: string | null;
    assignedToEmail: string | null;
    nextFollowUpAt: string | null;
    lastContactedAt: string | null;
    expectedValue: { amount: number; currency: string } | null;
    activity: { type: string; at: string; by: string | null; detail?: string }[];
  };
  scoring?: {
    decayedScore?: number;
    value: { amount: number; currency: string; basis: string } | null;
  } | null;
}

export const STAGE_LABELS: Record<CrmStage, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  proposal: 'Proposal',
  won: 'Won',
  lost: 'Lost',
};

export function leadDisplayName(lead: AgentLead): string {
  return lead.name || lead.company
    || (lead.email ? lead.email.split('@')[0] : 'Unnamed lead');
}

export function leadValueLabel(lead: AgentLead): string {
  const value = lead.scoring?.value || lead.crm.expectedValue;
  if (!value) return '—';
  return `${value.currency} ${value.amount.toLocaleString()}`;
}

export interface AgentTask {
  leadId: string;
  leadName: string;
  title: string;
  dueAt: string;
  bucket: 'overdue' | 'today' | 'coming';
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Follow-up tasks from open leads with a due date, oldest first. */
export function tasksFromLeads(leads: AgentLead[], now = new Date()): AgentTask[] {
  const today = startOfDay(now);
  const tomorrow = today + 86400000;
  return leads
    .filter((l) => l.crm.nextFollowUpAt && l.crm.stage !== 'won' && l.crm.stage !== 'lost')
    .map((l) => {
      const due = new Date(l.crm.nextFollowUpAt!);
      const note = [...l.crm.activity].reverse()
        .find((a) => a.type === 'note' && a.detail
          && !a.detail.startsWith('Expected value'));
      return {
        leadId: l.id,
        leadName: leadDisplayName(l),
        title: note?.detail || `Follow up with ${leadDisplayName(l)}`,
        dueAt: l.crm.nextFollowUpAt!,
        bucket: (due.getTime() < today ? 'overdue'
          : due.getTime() < tomorrow ? 'today' : 'coming') as AgentTask['bucket'],
      };
    })
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

export function dueLabel(iso: string, now = new Date()): string {
  const due = new Date(iso);
  const days = Math.round((startOfDay(due) - startOfDay(now)) / 86400000);
  const time = due.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (days < -1) return `${-days} days late`;
  if (days === -1) return '1 day late';
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  return due.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ` ${time}`;
}

export interface AgentPerformance {
  openLeads: number;
  wonThisWeek: number;
  wonValueLabel: string;
  followUpsDoneThisWeek: number;
  /** Activity entries by this agent per day, last 7 days (oldest first). */
  activityPerDay: { label: string; count: number }[];
  recentWins: AgentLead[];
}

/**
 * Performance from the agent's own leads only. "Won this week" keys on
 * the stage activity stamp when present, else updatedAt. Follow-ups
 * done = follow_up/contacted activity recorded by this agent.
 * No reply-time metric: the API records no first-reply stamp, so the
 * page shows real counts instead of an invented average.
 */
export function performanceFromLeads(
  leads: AgentLead[],
  myEmail: string | null | undefined,
  now = new Date(),
): AgentPerformance {
  const weekAgo = now.getTime() - 7 * 86400000;
  const mine = (by: string | null) => !!myEmail && by === myEmail;
  const wonAt = (l: AgentLead): number => {
    const stamp = [...l.crm.activity].reverse()
      .find((a) => a.type === 'stage' && /won/i.test(a.detail || ''));
    return new Date(stamp?.at || l.updatedAt).getTime();
  };
  const won = leads.filter((l) => l.crm.stage === 'won');
  const wonThisWeek = won.filter((l) => wonAt(l) >= weekAgo);
  const byCurrency = new Map<string, number>();
  for (const l of wonThisWeek) {
    const v = l.scoring?.value || l.crm.expectedValue;
    if (v) byCurrency.set(v.currency, (byCurrency.get(v.currency) || 0) + v.amount);
  }
  const activityPerDay = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(startOfDay(now) - (6 - i) * 86400000);
    const next = day.getTime() + 86400000;
    const count = leads.reduce((n, l) => n + l.crm.activity.filter((a) => {
      const at = new Date(a.at).getTime();
      return mine(a.by) && at >= day.getTime() && at < next;
    }).length, 0);
    return {
      label: day.toLocaleDateString([], { weekday: 'short' }),
      count,
    };
  });
  return {
    openLeads: leads.filter((l) => l.crm.stage !== 'won' && l.crm.stage !== 'lost').length,
    wonThisWeek: wonThisWeek.length,
    wonValueLabel: byCurrency.size
      ? [...byCurrency.entries()].map(([c, a]) => `${c} ${a.toLocaleString()}`).join(' · ')
      : 'No value recorded',
    // Done = a follow-up cleared (Mark done) — scheduling one also
    // logs follow_up with the due date, which must not count.
    followUpsDoneThisWeek: leads.reduce((n, l) => n + l.crm.activity.filter((a) =>
      mine(a.by) && a.type === 'follow_up' && a.detail === '(cleared)'
      && new Date(a.at).getTime() >= weekAgo).length, 0),
    activityPerDay,
    recentWins: [...won].sort((a, b) => wonAt(b) - wonAt(a)).slice(0, 5),
  };
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2)
    .map((w) => w[0]!.toUpperCase()).join('') || '?';
}

export function roleLabel(role: string | undefined): string {
  switch (role) {
    case 'owner': return 'Owner';
    case 'admin': return 'Admin';
    case 'support_agent': return 'Sales agent';
    case 'viewer': return 'Viewer';
    default: return 'Team member';
  }
}
