import type { Lead } from '@conversation-engine/saas-core';

/**
 * Lead CRM-lite: a small pipeline layer over captured leads, stored in
 * lead.metadata.crm so it needs no migration and survives widget upserts
 * (upsertBySession merges metadata keys, it does not replace them).
 *
 * Shape: { stage, tags, assignedToUserId, assignedToEmail,
 *          nextFollowUpAt, lastContactedAt, activity[] }
 * Activity is append-only and capped; every CRM write records who did it.
 */

export const CRM_STAGES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'] as const;
export type CrmStage = typeof CRM_STAGES[number];

export interface CrmActivity {
  type: 'stage' | 'assigned' | 'unassigned' | 'follow_up' | 'contacted' | 'note' | 'tags';
  at: string;
  by: string | null;
  detail?: string;
}

export interface LeadCrm {
  stage: CrmStage;
  /** Team-entered expected deal value; never derived from the score. */
  expectedValue: { amount: number; currency: string } | null;
  tags: string[];
  assignedToUserId: string | null;
  assignedToEmail: string | null;
  nextFollowUpAt: string | null;
  lastContactedAt: string | null;
  activity: CrmActivity[];
}

const MAX_TAGS = 20;
const MAX_TAG_LEN = 40;
const MAX_ACTIVITY = 50;

function derivedStage(lead: Lead): CrmStage {
  if (lead.qualificationStatus === 'sales_qualified') return 'qualified';
  if (lead.qualificationStatus === 'disqualified') return 'lost';
  return 'new';
}

function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== 'string') continue;
    const tag = t.trim().toLowerCase().slice(0, MAX_TAG_LEN);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function cleanDate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Normalized CRM view of a lead; tolerates legacy/garbage metadata. */
export function crmOf(lead: Lead): LeadCrm {
  const raw: any = (lead.metadata as any)?.crm;
  const crm = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawValue = crm.expectedValue;
  const expectedValue = rawValue && typeof rawValue === 'object'
    && Number.isFinite(Number(rawValue.amount)) && Number(rawValue.amount) > 0
    && typeof rawValue.currency === 'string' && /^[A-Za-z]{3}$/.test(rawValue.currency.trim())
    ? { amount: Math.round(Number(rawValue.amount) * 100) / 100, currency: rawValue.currency.trim().toUpperCase() }
    : null;
  return {
    stage: CRM_STAGES.includes(crm.stage) ? crm.stage : derivedStage(lead),
    expectedValue,
    tags: cleanTags(crm.tags),
    assignedToUserId: typeof crm.assignedToUserId === 'string' && crm.assignedToUserId ? crm.assignedToUserId : null,
    assignedToEmail: typeof crm.assignedToEmail === 'string' && crm.assignedToEmail ? crm.assignedToEmail : null,
    nextFollowUpAt: cleanDate(crm.nextFollowUpAt),
    lastContactedAt: cleanDate(crm.lastContactedAt),
    activity: Array.isArray(crm.activity)
      ? crm.activity.filter((a: any) => a && typeof a === 'object' && typeof a.at === 'string').slice(-MAX_ACTIVITY)
      : [],
  };
}

export interface BookingCrmSeed {
  id?: string;
  kind?: string | null;
  requestedAt?: string;
}

/**
 * Seed CRM state when a booking request lands on a lead. A completed
 * request previously arrived with no stage/tags/follow-up/activity,
 * so it was invisible to the pipeline counts, overdue queue and tag
 * filters until a human edited it. Seeding is merge-only: team state
 * (assignee, expected value, a proposal-stage pipeline, a future
 * follow-up) is preserved; a won/lost/new/contacted lead reopens as
 * qualified because a fresh request is live intent again. The
 * follow-up is due at request time — the team still has to confirm
 * or decline, so it belongs in today's queue, not after the slot.
 * lastContactedAt is never faked: the visitor contacted us.
 */
export function seedBookingCrm(
  priorMetadata: Record<string, unknown> | null | undefined,
  booking: BookingCrmSeed,
  now = new Date(),
): LeadCrm {
  const prev = crmOf({ metadata: priorMetadata || {}, qualificationStatus: 'unqualified' } as Lead);
  const at = booking.requestedAt && !Number.isNaN(new Date(booking.requestedAt).getTime())
    ? new Date(booking.requestedAt).toISOString()
    : now.toISOString();
  const kind = typeof booking.kind === 'string' && booking.kind ? booking.kind : 'booking';
  const tags = cleanTags([...prev.tags, 'booking', `booking-${kind}`]);
  const detail = `Booking request${booking.id ? ` ${booking.id}` : ''} received (${kind}) — awaiting team confirmation`;
  const activity = prev.activity.some((a) => a.detail === detail)
    ? prev.activity
    : [...prev.activity, { type: 'note' as const, at, by: null, detail }].slice(-MAX_ACTIVITY);
  return {
    ...prev,
    stage: prev.stage === 'proposal' || prev.stage === 'qualified' ? prev.stage : 'qualified',
    tags,
    nextFollowUpAt: prev.nextFollowUpAt && prev.nextFollowUpAt > at ? prev.nextFollowUpAt : at,
    activity,
  };
}

export interface CrmPatch {
  stage?: CrmStage;
  tags?: string[];
  assignedToUserId?: string | null;
  assignedToEmail?: string | null;
  nextFollowUpAt?: string | null;
  lastContactedAt?: string | null;
  activityNote?: string;
  expectedValue?: { amount: number; currency: string } | null;
}

/** Validate a CRM patch from a request body. Returns errors, never throws. */
export function validateCrmPatch(body: Record<string, any>): { patch: CrmPatch; errors: string[] } {
  const patch: CrmPatch = {};
  const errors: string[] = [];
  if (body.stage !== undefined) {
    if (CRM_STAGES.includes(body.stage)) patch.stage = body.stage;
    else errors.push(`stage must be one of: ${CRM_STAGES.join(', ')}`);
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.some((t: any) => typeof t !== 'string' || t.trim().length > MAX_TAG_LEN)) {
      errors.push(`tags must be an array of strings (max ${MAX_TAG_LEN} chars each)`);
    } else if (body.tags.length > MAX_TAGS) {
      errors.push(`tags must contain at most ${MAX_TAGS} entries`);
    } else {
      patch.tags = cleanTags(body.tags);
    }
  }
  if (body.assignedToUserId !== undefined) {
    if (body.assignedToUserId === null || body.assignedToUserId === '') patch.assignedToUserId = null;
    else if (typeof body.assignedToUserId === 'string' && body.assignedToUserId.length <= 128) patch.assignedToUserId = body.assignedToUserId;
    else errors.push('assignedToUserId must be a string or null');
  }
  for (const field of ['nextFollowUpAt', 'lastContactedAt'] as const) {
    if (body[field] !== undefined) {
      if (body[field] === null || body[field] === '') patch[field] = null;
      else {
        const iso = cleanDate(body[field]);
        // Reject absurd dates instead of silently storing them.
        if (!iso || Math.abs(new Date(iso).getTime() - Date.now()) > 5 * 365 * 86400000) {
          errors.push(`${field} must be a valid ISO date within 5 years, or null`);
        } else patch[field] = iso;
      }
    }
  }
  if (body.expectedValue !== undefined) {
    if (body.expectedValue === null) patch.expectedValue = null;
    else if (body.expectedValue && typeof body.expectedValue === 'object'
      && typeof body.expectedValue.amount === 'number'
      && Number.isFinite(body.expectedValue.amount)
      && body.expectedValue.amount > 0 && body.expectedValue.amount <= 1_000_000_000
      && typeof body.expectedValue.currency === 'string'
      && /^[A-Za-z]{3}$/.test(body.expectedValue.currency.trim())) {
      patch.expectedValue = {
        amount: Math.round(body.expectedValue.amount * 100) / 100,
        currency: body.expectedValue.currency.trim().toUpperCase(),
      };
    } else errors.push('expectedValue must be { amount > 0, currency: 3-letter code } or null');
  }
  if (body.activityNote !== undefined) {
    if (typeof body.activityNote === 'string' && body.activityNote.trim() && body.activityNote.length <= 2000) {
      patch.activityNote = body.activityNote.trim();
    } else errors.push('activityNote must be a non-empty string (max 2000 chars)');
  }
  return { patch, errors };
}

export function hasCrmPatch(body: Record<string, any>): boolean {
  return ['stage', 'tags', 'assignedToUserId', 'nextFollowUpAt', 'lastContactedAt', 'activityNote', 'expectedValue']
    .some(k => body[k] !== undefined);
}

/** Apply a validated patch, returning new metadata (other keys preserved). */
export function applyCrmPatch(lead: Lead, patch: CrmPatch, actor: string | null): Record<string, unknown> {
  const prev = crmOf(lead);
  const now = new Date().toISOString();
  const activity = [...prev.activity];
  const log = (type: CrmActivity['type'], detail?: string) =>
    activity.push({ type, at: now, by: actor, ...(detail ? { detail } : {}) });

  const next: LeadCrm = { ...prev, activity };
  if (patch.stage !== undefined && patch.stage !== prev.stage) {
    next.stage = patch.stage;
    log('stage', `${prev.stage} -> ${patch.stage}`);
    if (patch.stage === 'contacted' && !next.lastContactedAt) next.lastContactedAt = now;
  }
  if (patch.tags !== undefined) {
    next.tags = patch.tags;
    log('tags', patch.tags.join(', ') || '(cleared)');
  }
  if (patch.assignedToUserId !== undefined) {
    next.assignedToUserId = patch.assignedToUserId;
    next.assignedToEmail = patch.assignedToUserId ? (patch.assignedToEmail ?? null) : null;
    log(patch.assignedToUserId ? 'assigned' : 'unassigned', patch.assignedToEmail || patch.assignedToUserId || undefined);
  }
  if (patch.nextFollowUpAt !== undefined) {
    next.nextFollowUpAt = patch.nextFollowUpAt;
    log('follow_up', patch.nextFollowUpAt || '(cleared)');
  }
  if (patch.lastContactedAt !== undefined) {
    next.lastContactedAt = patch.lastContactedAt;
    if (patch.lastContactedAt) log('contacted');
  }
  if (patch.expectedValue !== undefined) {
    next.expectedValue = patch.expectedValue;
    log('note', patch.expectedValue
      ? `Expected value set: ${patch.expectedValue.currency} ${patch.expectedValue.amount}`
      : 'Expected value cleared');
  }
  if (patch.activityNote) log('note', patch.activityNote);
  next.activity = activity.slice(-MAX_ACTIVITY);
  return { ...((lead.metadata as Record<string, unknown>) || {}), crm: next };
}

export interface CrmFilter {
  stage?: string;
  tag?: string;
  assignedTo?: string; // user id | 'me' | 'unassigned'
  overdue?: boolean;
  dueBefore?: string;
}

export function matchesCrmFilter(lead: Lead, filter: CrmFilter, currentUserId?: string): boolean {
  const crm = crmOf(lead);
  if (filter.stage && crm.stage !== filter.stage) return false;
  if (filter.tag && !crm.tags.includes(filter.tag.trim().toLowerCase())) return false;
  if (filter.assignedTo === 'unassigned' && crm.assignedToUserId) return false;
  if (filter.assignedTo === 'me' && crm.assignedToUserId !== currentUserId) return false;
  if (filter.assignedTo && filter.assignedTo !== 'me' && filter.assignedTo !== 'unassigned'
    && crm.assignedToUserId !== filter.assignedTo) return false;
  const open = crm.stage !== 'won' && crm.stage !== 'lost';
  if (filter.overdue && !(open && crm.nextFollowUpAt && crm.nextFollowUpAt < new Date().toISOString())) return false;
  if (filter.dueBefore && !(crm.nextFollowUpAt && crm.nextFollowUpAt <= filter.dueBefore)) return false;
  return true;
}

export function hasCrmFilter(filter: CrmFilter): boolean {
  return !!(filter.stage || filter.tag || filter.assignedTo || filter.overdue || filter.dueBefore);
}

/**
 * Every lead a CRM-filtered list must consider, paged. CRM fields live
 * in metadata, so the filter runs after the scan — reading only page 1
 * (newest 1000) silently dropped every older matching lead from both
 * the filtered list and its total once a tenant passed 1000 leads
 * (dash0153; same class searchAllLeads fixed for bookings). Base
 * filters (status/search/score/dates) ride along on every page.
 * Capped at 50 pages, like searchAllLeads.
 */
export function scanAllLeadsPaged(
  leadRepo: {
    searchLeads: (
      tenantId: string,
      params: Record<string, unknown>,
    ) => { leads: Lead[]; total: number };
  },
  tenantId: string,
  baseFilters: Record<string, unknown> = {},
): { leads: Lead[]; total: number; truncated: boolean } {
  const all: Lead[] = [];
  let total = 0;
  for (let page = 1; page <= 50; page++) {
    const result = leadRepo.searchLeads(tenantId, {
      ...baseFilters, page, limit: 1000, maxLimit: 1000,
    });
    total = result.total;
    all.push(...result.leads);
    if (!result.leads.length || all.length >= total) break;
  }
  // Past the 50-page bound the scan is partial — say so, never let a
  // capped scan pose as the whole tenant (sup0232).
  return { leads: all, total, truncated: total > all.length };
}

/**
 * Async-pool mirror of `scanAllLeadsPaged` (hunt1153): identical
 * page size, 50-page cap, break condition and truncated flag, but
 * each page rides the caller's awaited search seam instead of the
 * sync bridge. The CRM-filtered list, pipeline, bookings and
 * revenue scans in routes/leads.ts paged up to 50k rows sync even
 * though prod wires asyncDb (lat1032 residual). A page error
 * propagates — never a partial scan posing as complete.
 */
export async function scanAllLeadsPagedAsync(
  searchLeads: (
    tenantId: string,
    params: Record<string, unknown>,
  ) => Promise<{ leads: Lead[]; total: number }>,
  tenantId: string,
  baseFilters: Record<string, unknown> = {},
): Promise<{ leads: Lead[]; total: number; truncated: boolean }> {
  const all: Lead[] = [];
  let total = 0;
  for (let page = 1; page <= 50; page++) {
    const result = await searchLeads(tenantId, {
      ...baseFilters, page, limit: 1000, maxLimit: 1000,
    });
    total = result.total;
    all.push(...result.leads);
    if (!result.leads.length || all.length >= total) break;
  }
  return { leads: all, total, truncated: total > all.length };
}

export function scanLeadsForCrmFilter(
  leadRepo: {
    searchLeads: (
      tenantId: string,
      params: Record<string, unknown>,
    ) => { leads: Lead[]; total: number };
  },
  tenantId: string,
  baseFilters: Record<string, unknown> = {},
): { leads: Lead[]; total: number; truncated: boolean } {
  // Return the whole scan, not just the rows (hunt0553): discarding
  // `truncated` let CRM-filtered lists pose their capped total as
  // exact past the 50k bound.
  return scanAllLeadsPaged(leadRepo, tenantId, baseFilters);
}

export function parseCrmFilter(query: Record<string, any>): { filter: CrmFilter; error?: string } {
  const filter: CrmFilter = {};
  if (typeof query.stage === 'string' && query.stage) {
    if (!CRM_STAGES.includes(query.stage as CrmStage)) {
      return { filter, error: `stage must be one of: ${CRM_STAGES.join(', ')}` };
    }
    filter.stage = query.stage;
  }
  if (typeof query.tag === 'string' && query.tag) filter.tag = query.tag.slice(0, MAX_TAG_LEN);
  if (typeof query.assignedTo === 'string' && query.assignedTo) filter.assignedTo = query.assignedTo.slice(0, 128);
  if (query.overdue === 'true' || query.overdue === '1') filter.overdue = true;
  if (typeof query.dueBefore === 'string' && query.dueBefore) {
    const iso = cleanDate(query.dueBefore);
    if (!iso) return { filter, error: 'dueBefore must be a valid ISO date' };
    filter.dueBefore = iso;
  }
  return { filter };
}
