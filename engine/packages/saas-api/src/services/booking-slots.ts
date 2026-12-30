/**
 * In-chat booking slot inventory (fast-track 2026-12-30, vs SiteGPT
 * link-out booking): the visitor never leaves the chat and never
 * picks a slot the business cannot honour. Pure functions over the
 * booking requests already stored on tenant leads
 * (metadata.bookingRequests) — no new table, no external calendar.
 * A Calendly/Google adapter can later replace `existing` as the slot
 * source behind the same shapes (see integrations-stubs.ts).
 *
 * Honesty rules: a slot is only offered when capacity remains;
 * commerce kinds have no slots at all (stores take orders, the
 * blocked-booking reply already covers that); requested+confirmed
 * both hold capacity so two visitors cannot both be promised the
 * last chair/table while the owner has yet to confirm.
 */
import type { BookingDraft, BookingKind } from './booking';

export interface SlotPolicy {
  /** Minutes one booking occupies. */
  durationMinutes: number;
  /** Parallel bookings the business can honour at one time. */
  capacity: number;
  /** First offered start, 24h HH:MM local wall-clock. */
  dayStart: string;
  /** Last offered start (inclusive), 24h HH:MM. */
  dayEnd: string;
  /** Grid step between offered starts, minutes. */
  stepMinutes: number;
}

/** Per-vertical defaults; owner config overrides land on top later. */
export const SLOT_POLICIES: Record<BookingKind, SlotPolicy> = {
  // Dentist/clinic: one chair, half-hour appointments.
  appointment: { durationMinutes: 30, capacity: 1, dayStart: '09:00', dayEnd: '17:30', stepMinutes: 30 },
  // Consultant/SaaS demo: one host, 45-minute sessions on the hour.
  demo: { durationMinutes: 45, capacity: 1, dayStart: '09:00', dayEnd: '17:00', stepMinutes: 60 },
  counselling: { durationMinutes: 45, capacity: 1, dayStart: '09:00', dayEnd: '17:00', stepMinutes: 60 },
  viewing: { durationMinutes: 45, capacity: 1, dayStart: '09:00', dayEnd: '18:00', stepMinutes: 60 },
  // Restaurant: several tables, 90-minute sittings. Party size is
  // captured on the draft; table-size matching is owner config, so
  // capacity here is tables, not seats.
  table: { durationMinutes: 90, capacity: 6, dayStart: '11:00', dayEnd: '21:30', stepMinutes: 30 },
};

export interface SlotRequest {
  kind?: string;
  date?: string;
  time?: string;
  status?: string;
  id?: string;
}

const HOLDING_STATUSES = new Set(['requested', 'confirmed']);

function toMinutes(hhmm?: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return mins >= 0 && mins < 24 * 60 ? mins : null;
}

function toHHMM(mins: number): string {
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

/** Bookings of the same kind/date overlapping [start, start+duration). */
export function slotLoad(
  existing: SlotRequest[],
  kind: BookingKind,
  date: string,
  time: string,
  policy: SlotPolicy = SLOT_POLICIES[kind],
  excludeId?: string,
): number {
  const start = toMinutes(time);
  if (start === null) return 0;
  const end = start + policy.durationMinutes;
  return existing.filter((r) => {
    if (!r || r.kind !== kind || r.date !== date) return false;
    if (!HOLDING_STATUSES.has(r.status || '')) return false;
    if (excludeId && r.id === excludeId) return false;
    const rStart = toMinutes(r.time);
    if (rStart === null) return false;
    return rStart < end && start < rStart + policy.durationMinutes;
  }).length;
}

export interface SlotVerdict {
  available: boolean;
  /** Nearest same-day starts with capacity left, earliest first. */
  alternatives: string[];
}

/**
 * Is the visitor's chosen slot honourable, and if not, what real
 * alternatives can the agent offer in the same reply (chips)?
 * Off-grid times (visitor typed 10:15) are honoured when capacity
 * allows — the grid only shapes offered alternatives.
 */
export function checkSlot(
  existing: SlotRequest[],
  draft: Pick<BookingDraft, 'kind' | 'date' | 'time' | 'id'>,
  policyOverride?: Partial<SlotPolicy>,
): SlotVerdict {
  if (!draft.kind || !draft.date || !draft.time) return { available: true, alternatives: [] };
  const policy = { ...SLOT_POLICIES[draft.kind], ...policyOverride };
  const load = slotLoad(existing, draft.kind, draft.date, draft.time, policy, draft.id);
  if (load < policy.capacity) return { available: true, alternatives: [] };
  return { available: false, alternatives: daySlots(existing, draft.kind, draft.date, policy, draft.id).slice(0, 3) };
}

/** Every grid start on `date` that still has capacity. */
export function daySlots(
  existing: SlotRequest[],
  kind: BookingKind,
  date: string,
  policy: SlotPolicy = SLOT_POLICIES[kind],
  excludeId?: string,
): string[] {
  const first = toMinutes(policy.dayStart);
  const last = toMinutes(policy.dayEnd);
  if (first === null || last === null) return [];
  const out: string[] = [];
  for (let t = first; t <= last; t += policy.stepMinutes) {
    const time = toHHMM(t);
    if (slotLoad(existing, kind, date, time, policy, excludeId) < policy.capacity) out.push(time);
  }
  return out;
}

/** Collect holding requests from tenant leads' metadata. */
export function requestsFromLeads(leads: Array<{ metadata?: unknown }>): SlotRequest[] {
  const out: SlotRequest[] = [];
  for (const lead of leads || []) {
    const reqs = (lead?.metadata as any)?.bookingRequests;
    if (Array.isArray(reqs)) out.push(...reqs);
  }
  return out;
}
