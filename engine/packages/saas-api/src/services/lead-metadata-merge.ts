/**
 * Field-scoped booking merges on the lead metadata JSON blob.
 *
 * Booking state (status, reminders, visitorNotification) lives inside
 * lead.metadata, duplicated across `booking` and `bookingRequests[]`.
 * Every writer that held a stale copy across an await (demo-form
 * email outcome, staff PATCH notification, reminder claim/outcome)
 * used to write the whole blob back, silently resurrecting whatever
 * state it had read: a staff confirm reverted to `requested`, a
 * cancelled booking flipped back to `confirmed`, a sent reminder
 * re-queued for a duplicate email.
 *
 * These helpers re-read the lead at write time and merge ONLY the
 * caller's fields into the fresh copies, guarded on the booking
 * still being in the state the caller acted on. When the repository
 * supports it (the real LeadRepository does) the write is a true
 * compare-and-swap on the stored metadata text with re-read+retry,
 * so even a writer landing between our read and write cannot be
 * clobbered. Structural fakes without CAS fall back to re-read +
 * merge + write, which still fixes the stale-copy overwrite.
 */
import type { Lead } from '@conversation-engine/saas-core';

export interface LeadMetadataRepo {
  updateLead: (id: string, tenantId: string, updates: Partial<Lead>) => Lead | null;
  findById?: (id: string) => Lead | null;
  searchLeads?: (
    tenantId: string, params: Record<string, unknown>,
  ) => { leads: Lead[]; total: number };
  mergeLeadMetadata?: (
    id: string,
    tenantId: string,
    mutate: (metadata: Record<string, any>) => Record<string, any> | null,
    maxAttempts?: number,
  ) => { lead: Lead | null; applied: boolean };
}

export function findBookingCopy(metadata: any, leadId: string, bookingId: string): any | null {
  const inList = Array.isArray(metadata?.bookingRequests)
    ? metadata.bookingRequests.find((b: any) => b && (b.id || leadId) === bookingId)
    : null;
  if (inList) return inList;
  const single = metadata?.booking;
  return single && (single.id || leadId) === bookingId ? single : null;
}

/** Apply `patch` to every stored copy of one booking inside a fresh
 *  metadata object. Returns false when the booking is gone. */
export function patchBookingCopies(
  metadata: Record<string, any>, leadId: string, bookingId: string,
  patch: (booking: any) => any,
): boolean {
  let found = false;
  if (Array.isArray(metadata.bookingRequests)) {
    metadata.bookingRequests = metadata.bookingRequests.map((b: any) => {
      if (b && (b.id || leadId) === bookingId) { found = true; return patch(b); }
      return b;
    });
  }
  if (metadata.booking && (metadata.booking.id || leadId) === bookingId) {
    found = true;
    metadata.booking = patch(metadata.booking);
  }
  return found;
}

/**
 * Run one guarded metadata mutation. `mutate` receives fresh metadata
 * and returns the metadata to store, or null to abort (newer state
 * wins). With CAS support the mutation re-runs on fresh state after
 * a lost race; without it, one re-read+merge+write is performed.
 */
export function mergeLeadMetadata(
  repo: LeadMetadataRepo,
  leadId: string,
  tenantId: string,
  mutate: (metadata: Record<string, any>) => Record<string, any> | null,
): { lead: Lead | null; applied: boolean } {
  if (typeof repo.mergeLeadMetadata === 'function') {
    return repo.mergeLeadMetadata(leadId, tenantId, mutate);
  }
  const fresh = repo.findById
    ? repo.findById(leadId)
    : repo.searchLeads?.(tenantId, { page: 1, limit: 1000, maxLimit: 1000 })
      .leads.find((l) => l.id === leadId) ?? null;
  if (!fresh || fresh.tenantId !== tenantId) return { lead: null, applied: false };
  const metadata: Record<string, any> = structuredClone(fresh.metadata || {});
  const next = mutate(metadata);
  if (next === null) return { lead: fresh, applied: false };
  const lead = repo.updateLead(leadId, tenantId, { metadata: next } as Partial<Lead>);
  return { lead, applied: !!lead };
}

/**
 * Record a visitor-notification outcome on a booking WITHOUT touching
 * its status or any other field, and only while the booking is still
 * in the state the notification was sent for (`outcome.forStatus`).
 * If staff confirmed/declined/cancelled meanwhile, their decision —
 * and their own notification outcome — is the newer truth and this
 * stale outcome is dropped instead of overwriting it. When
 * `expectedDecidedAt` is given (staff PATCH), the decision must also
 * be the same one, so a re-decision cycle cannot inherit the outcome.
 */
export function recordVisitorNotification(
  repo: LeadMetadataRepo,
  leadId: string,
  tenantId: string,
  bookingId: string,
  outcome: { forStatus: string },
  expectedDecidedAt?: string | null,
): { lead: Lead | null; applied: boolean } {
  return mergeLeadMetadata(
    repo, leadId, tenantId,
    visitorNotificationMutate(leadId, bookingId, outcome, expectedDecidedAt));
}

/** Async-pool twin of `recordVisitorNotification` (hunt0253): identical
 *  mutate/guards, driven by the awaited CAS seam. */
export function recordVisitorNotificationAsync(
  mergeAsync: LeadMetadataMergeAsync,
  leadId: string,
  tenantId: string,
  bookingId: string,
  outcome: { forStatus: string },
  expectedDecidedAt?: string | null,
): Promise<{ lead: Lead | null; applied: boolean }> {
  return mergeAsync(
    leadId, tenantId,
    visitorNotificationMutate(leadId, bookingId, outcome, expectedDecidedAt));
}

/** Shared visitor-notification mutate builder so the sync/async merges
 *  cannot drift. */
function visitorNotificationMutate(
  leadId: string,
  bookingId: string,
  outcome: { forStatus: string },
  expectedDecidedAt?: string | null,
): (metadata: Record<string, any>) => Record<string, any> | null {
  return (metadata) => {
    const booking = findBookingCopy(metadata, leadId, bookingId);
    if (!booking) return null;
    if (booking.status !== outcome.forStatus) return null;
    if (expectedDecidedAt !== undefined
      && (booking.decidedAt || null) !== (expectedDecidedAt || null)) return null;
    patchBookingCopies(metadata, leadId, bookingId, (b) => ({
      ...b, visitorNotification: outcome,
    }));
    return metadata;
  };
}

/**
 * Merge fields into ONE reminder entry of ONE booking, guarded on
 * the entry (and optionally the booking) still being in an expected
 * state. Never touches booking status or sibling entries, so a
 * concurrent cancel/confirm survives and a sent reminder cannot be
 * re-queued by a stale writer. `patch` returning null aborts.
 */
export function mergeReminderEntry(
  repo: LeadMetadataRepo,
  leadId: string,
  tenantId: string,
  bookingId: string,
  reminderId: string,
  patch: (reminder: any, booking: any, metadata: Record<string, any>) => Record<string, any> | null,
): { lead: Lead | null; applied: boolean } {
  return mergeLeadMetadata(
    repo, leadId, tenantId, reminderEntryMutate(leadId, bookingId, reminderId, patch));
}

/** Async-pool twin of `mergeReminderEntry` (sup1632): identical
 *  mutate/guards, driven by the awaited CAS seam. */
export function mergeReminderEntryAsync(
  mergeAsync: LeadMetadataMergeAsync,
  leadId: string,
  tenantId: string,
  bookingId: string,
  reminderId: string,
  patch: (reminder: any, booking: any, metadata: Record<string, any>) => Record<string, any> | null,
): Promise<{ lead: Lead | null; applied: boolean }> {
  return mergeAsync(
    leadId, tenantId, reminderEntryMutate(leadId, bookingId, reminderId, patch));
}

/** Awaited CAS merge seam (sup1632): same mutate contract as the
 *  sync merge, driven by the async pool in prod. */
export type LeadMetadataMergeAsync = (
  leadId: string,
  tenantId: string,
  mutate: (metadata: Record<string, any>) => Record<string, any> | null,
) => Promise<{ lead: Lead | null; applied: boolean }>;

/** Shared reminder-entry mutate builder so the sync/async merges
 *  cannot drift. */
function reminderEntryMutate(
  leadId: string,
  bookingId: string,
  reminderId: string,
  patch: (reminder: any, booking: any, metadata: Record<string, any>) => Record<string, any> | null,
): (metadata: Record<string, any>) => Record<string, any> | null {
  return (metadata) => {
    const booking = findBookingCopy(metadata, leadId, bookingId);
    if (!booking || !Array.isArray(booking.reminders)) return null;
    const entry = booking.reminders.find((r: any) => r && r.id === reminderId);
    if (!entry) return null;
    const fields = patch(entry, booking, metadata);
    if (fields === null) return null;
    patchBookingCopies(metadata, leadId, bookingId, (b) => ({
      ...b,
      reminders: (Array.isArray(b.reminders) ? b.reminders : []).map((r: any) => {
        if (!r || r.id !== reminderId) return r;
        const next = { ...r, ...fields };
        // A field explicitly set to undefined is removed (e.g.
        // claimedAt once the outcome is recorded).
        for (const key of Object.keys(fields)) {
          if (fields[key] === undefined) delete next[key];
        }
        return next;
      }),
    }));
    return metadata;
  };
}
