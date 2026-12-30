import { randomUUID } from 'crypto';

/**
 * Intercom-style inbox workflows: tenant-scoped condition -> action
 * rules evaluated over open conversations. Generic across business
 * types — conditions read only shared-inbox signals (keyword in the
 * latest visitor message, lead score, assignment, priority, wait
 * time), actions only triage (priority/tags/assign/snooze). A rule
 * never sends a visitor message and never resolves a chat: closing
 * stays a human/AI stamp so resolution analytics stay honest.
 */
export interface WorkflowConditions {
  keyword?: string;
  minLeadScore?: number;
  unassignedOnly?: boolean;
  priority?: string;
  waitingMinutesAtLeast?: number;
}

export interface WorkflowActions {
  setPriority?: string;
  addTags?: string[];
  assignTo?: string;
  snoozeMinutes?: number;
}

export interface InboxWorkflowRule {
  id: string;
  tenantId: string;
  name: string;
  enabled: boolean;
  conditions: WorkflowConditions;
  actions: WorkflowActions;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowCandidate {
  id: string;
  priority?: string;
  assignedAgentId?: string;
  tags?: string[];
  lastMessage?: string;
  leadScore?: number | null;
  lastActivityAt?: string;
  startedAt: string;
  snoozedUntil?: string;
}

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

export function sanitizeConditions(raw: unknown): WorkflowConditions {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: WorkflowConditions = {};
  if (typeof c.keyword === 'string' && c.keyword.trim()) out.keyword = c.keyword.trim().slice(0, 80);
  if (typeof c.minLeadScore === 'number' && Number.isFinite(c.minLeadScore)) {
    out.minLeadScore = Math.max(0, Math.min(100, Math.round(c.minLeadScore)));
  }
  if (c.unassignedOnly === true) out.unassignedOnly = true;
  if (typeof c.priority === 'string' && PRIORITIES.includes(c.priority)) out.priority = c.priority;
  if (typeof c.waitingMinutesAtLeast === 'number' && Number.isFinite(c.waitingMinutesAtLeast)) {
    out.waitingMinutesAtLeast = Math.max(0, Math.min(10080, Math.round(c.waitingMinutesAtLeast)));
  }
  return out;
}

export function sanitizeActions(raw: unknown): WorkflowActions {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: WorkflowActions = {};
  if (typeof a.setPriority === 'string' && PRIORITIES.includes(a.setPriority)) out.setPriority = a.setPriority;
  if (Array.isArray(a.addTags)) {
    const tags = a.addTags.filter((t): t is string => typeof t === 'string' && !!t.trim())
      .map((t) => t.trim().slice(0, 50)).slice(0, 10);
    if (tags.length) out.addTags = [...new Set(tags)];
  }
  if (typeof a.assignTo === 'string' && a.assignTo.trim()) out.assignTo = a.assignTo.trim().slice(0, 128);
  if (typeof a.snoozeMinutes === 'number' && Number.isFinite(a.snoozeMinutes) && a.snoozeMinutes > 0) {
    out.snoozeMinutes = Math.max(1, Math.min(10080, Math.round(a.snoozeMinutes)));
  }
  return out;
}

/** Pure matcher: every stated condition must hold. Empty conditions
 *  match nothing — a rule the owner left blank must not sweep the
 *  whole inbox. */
export function workflowMatches(
  conditions: WorkflowConditions,
  candidate: WorkflowCandidate,
  nowMs: number = Date.now(),
): boolean {
  const keys = Object.keys(conditions);
  if (keys.length === 0) return false;
  if (conditions.keyword) {
    const hay = (candidate.lastMessage || '').toLowerCase();
    if (!hay.includes(conditions.keyword.toLowerCase())) return false;
  }
  if (conditions.minLeadScore !== undefined
    && (candidate.leadScore ?? 0) < conditions.minLeadScore) return false;
  if (conditions.unassignedOnly && candidate.assignedAgentId) return false;
  if (conditions.priority && (candidate.priority || 'normal') !== conditions.priority) return false;
  if (conditions.waitingMinutesAtLeast !== undefined) {
    const since = Date.parse(candidate.lastActivityAt || candidate.startedAt);
    if (!Number.isFinite(since) || (nowMs - since) / 60000 < conditions.waitingMinutesAtLeast) return false;
  }
  return true;
}

function mapRow(row: any): InboxWorkflowRule {
  const parse = (v: unknown) => {
    try { return typeof v === 'string' ? JSON.parse(v) : (v || {}); } catch { return {}; }
  };
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    enabled: row.enabled === true || row.enabled === 1 || row.enabled === '1',
    conditions: sanitizeConditions(parse(row.conditions)),
    actions: sanitizeActions(parse(row.actions)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class InboxWorkflowStore {
  constructor(private db: any) {}

  list(tenantId: string): InboxWorkflowRule[] {
    const rows = this.db.prepare(
      'SELECT * FROM inbox_workflow_rules WHERE tenant_id = ? ORDER BY created_at ASC',
    ).all(tenantId) as any[];
    return rows.map(mapRow);
  }

  create(tenantId: string, name: string, conditions: WorkflowConditions, actions: WorkflowActions): InboxWorkflowRule {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO inbox_workflow_rules (id, tenant_id, name, enabled, conditions, actions, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, tenantId, name, this.db.dialect === 'postgres' ? true : 1,
      JSON.stringify(conditions), JSON.stringify(actions), now, now);
    return this.findById(tenantId, id)!;
  }

  findById(tenantId: string, id: string): InboxWorkflowRule | null {
    const row = this.db.prepare(
      'SELECT * FROM inbox_workflow_rules WHERE id = ? AND tenant_id = ?',
    ).get(id, tenantId) as any;
    return row ? mapRow(row) : null;
  }

  update(tenantId: string, id: string, patch: {
    name?: string; enabled?: boolean;
    conditions?: WorkflowConditions; actions?: WorkflowActions;
  }): InboxWorkflowRule | null {
    const current = this.findById(tenantId, id);
    if (!current) return null;
    const next = {
      name: patch.name ?? current.name,
      enabled: patch.enabled ?? current.enabled,
      conditions: patch.conditions ?? current.conditions,
      actions: patch.actions ?? current.actions,
    };
    this.db.prepare(
      `UPDATE inbox_workflow_rules SET name = ?, enabled = ?, conditions = ?, actions = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
    ).run(next.name, this.db.dialect === 'postgres' ? next.enabled : (next.enabled ? 1 : 0),
      JSON.stringify(next.conditions), JSON.stringify(next.actions),
      new Date().toISOString(), id, tenantId);
    return this.findById(tenantId, id);
  }

  delete(tenantId: string, id: string): boolean {
    const result = this.db.prepare(
      'DELETE FROM inbox_workflow_rules WHERE id = ? AND tenant_id = ?',
    ).run(id, tenantId);
    return result.changes > 0;
  }
}
