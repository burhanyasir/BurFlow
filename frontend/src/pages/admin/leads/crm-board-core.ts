// Pure CRM pipeline logic for the LeadInbox board (design/crm-jan1).
// No React, no fetching: grouping, filtering and honest labels only,
// so node --test can pin the rules the board renders by.
//
// Backend CRM stages are six (new/contacted/qualified/proposal/won/
// lost); the design pipeline is five columns. Proposal-sent leads
// sit in the Qualified column and keep their own chip + stage select
// value, so no lead is relabelled — only grouped.

export type CrmStageValue = 'new' | 'contacted' | 'qualified' | 'proposal' | 'won' | 'lost';
export type PipelineColumn = 'new' | 'contacted' | 'qualified' | 'won' | 'lost';

export const PIPELINE_COLUMNS: Array<{ id: PipelineColumn; label: string }> = [
  { id: 'new', label: 'New' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'qualified', label: 'Qualified' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
];

export const CRM_STAGE_OPTIONS: Array<{ value: CrmStageValue; label: string }> = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'qualified', label: 'Qualified' },
  { value: 'proposal', label: 'Proposal sent' },
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
];

export function pipelineColumnOf(stage: string | null | undefined): PipelineColumn {
  if (stage === 'contacted' || stage === 'won' || stage === 'lost') return stage;
  if (stage === 'qualified' || stage === 'proposal') return 'qualified';
  return 'new';
}

export function stageLabel(stage: string | null | undefined): string {
  return CRM_STAGE_OPTIONS.find(o => o.value === stage)?.label || 'New';
}

/** Next forward stage for the detail panel's move button; null at the end. */
export function nextStage(stage: string | null | undefined): CrmStageValue | null {
  const order: CrmStageValue[] = ['new', 'contacted', 'qualified', 'proposal', 'won'];
  const i = order.indexOf((stage || 'new') as CrmStageValue);
  if (i < 0 || i >= order.length - 1) return null;
  return order[i + 1];
}

export interface CrmLeadLike {
  name?: string | null;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  crm?: {
    stage?: string | null;
    tags?: string[] | null;
    assignedToUserId?: string | null;
    assignedToEmail?: string | null;
    nextFollowUpAt?: string | null;
  } | null;
  scoring?: {
    value?: { amount: number; currency: string; basis: string } | null;
  } | null;
}

export type FollowUpFilter = 'any' | 'overdue' | 'today' | 'upcoming' | 'none';

export type FollowUpState = 'overdue' | 'today' | 'upcoming' | 'none' | 'closed';

export function followUpState(lead: CrmLeadLike, now: Date): FollowUpState {
  const stage = lead.crm?.stage;
  const at = lead.crm?.nextFollowUpAt;
  if (!at) return 'none';
  if (stage === 'won' || stage === 'lost') return 'closed';
  const due = new Date(at);
  if (Number.isNaN(due.getTime())) return 'none';
  if (due.getTime() < now.getTime()) return 'overdue';
  const sameDay = due.getFullYear() === now.getFullYear()
    && due.getMonth() === now.getMonth() && due.getDate() === now.getDate();
  return sameDay ? 'today' : 'upcoming';
}

export interface BoardFilters {
  search: string;
  /** '' = all, a pipeline column, or 'proposal' for proposal-sent only. */
  stage: string;
  followUp: FollowUpFilter;
}

/**
 * Client-side filters over the loaded leads. Tag / assigned / overdue
 * are applied server-side by the page (exact across the whole tenant);
 * search, stage column and the remaining follow-up views apply to the
 * loaded set, and the page says so whenever the loaded set is partial.
 */
export function filterBoardLeads<T extends CrmLeadLike>(leads: T[], filters: BoardFilters, now: Date): T[] {
  const q = filters.search.trim().toLowerCase();
  return leads.filter(lead => {
    if (filters.stage) {
      if (filters.stage === 'proposal') {
        if (lead.crm?.stage !== 'proposal') return false;
      } else if (pipelineColumnOf(lead.crm?.stage) !== filters.stage) return false;
    }
    if (filters.followUp !== 'any') {
      const state = followUpState(lead, now);
      if (filters.followUp === 'overdue' && state !== 'overdue') return false;
      if (filters.followUp === 'today' && state !== 'today') return false;
      if (filters.followUp === 'upcoming' && state !== 'upcoming') return false;
      if (filters.followUp === 'none' && state !== 'none') return false;
    }
    if (q) {
      const hay = [lead.name, lead.company, lead.email, lead.phone, ...(lead.crm?.tags || [])]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function groupByColumn<T extends CrmLeadLike>(leads: T[]): Record<PipelineColumn, T[]> {
  const groups: Record<PipelineColumn, T[]> = {
    new: [], contacted: [], qualified: [], won: [], lost: [],
  };
  for (const lead of leads) groups[pipelineColumnOf(lead.crm?.stage)].push(lead);
  return groups;
}

/**
 * Real value totals per column, per currency. Only leads with a
 * recorded revenue or team-entered expected value contribute —
 * currencies are never summed together and no value is invented
 * from a score.
 */
export function columnValueTotals<T extends CrmLeadLike>(
  leads: T[],
): Array<{ currency: string; amount: number; count: number }> {
  const byCurrency = new Map<string, { currency: string; amount: number; count: number }>();
  for (const lead of leads) {
    const value = lead.scoring?.value;
    if (!value || !Number.isFinite(value.amount)) continue;
    const row = byCurrency.get(value.currency) || { currency: value.currency, amount: 0, count: 0 };
    row.amount = Math.round((row.amount + value.amount) * 100) / 100;
    row.count += 1;
    byCurrency.set(value.currency, row);
  }
  return [...byCurrency.values()].sort((a, b) => b.amount - a.amount);
}

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency, maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

export function formatMoneyCompact(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1,
    }).format(amount);
  } catch {
    return formatMoney(amount, currency);
  }
}

/** Initials for an assignee chip, from a name or email; '' when unknown. */
export function initialsOf(nameOrEmail: string | null | undefined): string {
  if (!nameOrEmail) return '';
  const local = nameOrEmail.includes('@') ? nameOrEmail.split('@')[0] : nameOrEmail;
  const parts = local.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function leadDisplayName(lead: CrmLeadLike): string {
  return lead.name || lead.company || 'Unnamed lead';
}

/** "Today 15:00" / "Tomorrow" / "Mon 4 Jan" style follow-up label. */
export function followUpLabel(iso: string | null | undefined, now: Date): string | null {
  if (!iso) return null;
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) return null;
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(due) - startOf(now)) / 86400000);
  const time = due.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (days === 0) return `Today ${time}`;
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  if (days < 0) return `${-days} days late`;
  return due.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

export interface AssigneeOption { userId: string; name: string | null; email: string }

/** Display name for a lead's assignee, resolved via the team list.
 *  The backend only stores the email when assigning to yourself, so
 *  other assignees resolve through members; unknown ids stay honest. */
export function assigneeLabel(
  lead: CrmLeadLike,
  members: AssigneeOption[],
): string | null {
  const id = lead.crm?.assignedToUserId;
  if (!id) return null;
  const member = members.find(m => m.userId === id);
  return member?.name || member?.email || lead.crm?.assignedToEmail || 'Assigned teammate';
}
