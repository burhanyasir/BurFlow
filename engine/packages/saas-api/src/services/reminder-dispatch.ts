/**
 * Booking reminder dispatch + scheduler (Phase 1B batch C).
 *
 * One shared dispatch path for the staff-triggered route
 * (POST /api/leads/bookings/reminders/run) and the in-process interval
 * scheduler wired at server startup, so both obey exactly the same
 * rules:
 *
 * - Only confirmed bookings, only queued entries whose UTC due time
 *   (derived from the booking's own timezone at confirm/reschedule
 *   time) has arrived and is still inside the grace window. Entries
 *   without a timezone have no UTC due time and are never sent on a
 *   guessed zone; past-grace entries expire unsent instead of
 *   arriving late.
 * - Consent/STOP: a lead who opted out (STOP) has due reminders stood
 *   down (cancelled, never sent). A lead with no recorded booking
 *   contact consent is skipped — the entry stays queued until it
 *   expires, it is not sent on assumed consent.
 * - Email not configured: everything is skipped and left queued (so
 *   configuring email inside the grace window still sends), and the
 *   skip is logged/counted honestly. The console email provider
 *   resolves true without delivering, so it must never be the sender
 *   here — callers pass emailConfigured from isEmailConfigured().
 * - No double-send: runs are serialised in-process (scheduler tick vs
 *   manual run vs overlapping ticks), and each entry is claimed
 *   (status "sending", persisted) BEFORE the provider call, so a
 *   crash or a second run can never re-send it. A claim whose outcome
 *   was never recorded is marked failed/outcome-unknown after the
 *   claim TTL rather than resent. Every write is a field-scoped
 *   compare-and-swap merge on fresh metadata (see
 *   lead-metadata-merge), guarded on the booking/entry still being
 *   in the state dispatch acted on — so a staff cancel/confirm or
 *   reschedule landing during the send await is never overwritten
 *   by the claim/outcome write, in-process or cross-process, and a
 *   sent reminder is never re-queued by a stale copy.
 * - Honest outcomes: "sent" only when the provider accepted it. The
 *   lead scan is bounded at 50k (newest-first); past the bound the
 *   result carries truncated/scannedLeads/totalLeads and a warning is
 *   logged, so a partial scan never poses as the whole tenant.
 * - Transient failure is not terminal: a provider rejection, error or
 *   send timeout re-queues the entry (attempts/nextAttemptAt persisted
 *   on the reminder, visible in the dashboard queue) for a bounded
 *   retry inside the grace window — one Resend hiccup no longer loses
 *   the booking's reminder. Only exhausted attempts, or a retry that
 *   would land past grace/the slot, end as "failed". The re-queue is
 *   itself a guarded merge (our claim still stored, booking still
 *   confirmed, same due time), so it can never resurrect a cancelled
 *   or rescheduled booking. Each attempt carries the same provider
 *   idempotency key, so retrying after an ambiguous timeout cannot
 *   double-deliver on Resend.
 * - Every send is time-boxed (withSendTimeout): a hung provider call
 *   must not stall the serialised chain for all tenants.
 */
import type { Lead } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import type { EmailPayload } from './email';
import { withSendTimeout, EmailSendTimeoutError, tryConsumeReminderEmail } from './email';
import { dueReminders, buildReminderEmail, isOptedOut, REMINDER_GRACE_MS } from './booking-lifecycle';
import { consentOf } from './copilot-autopilot';
import { recordBackgroundJobTick } from '../utils/background-jobs';
import {
  mergeLeadMetadata, mergeReminderEntry, mergeReminderEntryAsync,
  findBookingCopy, patchBookingCopies,
  type LeadMetadataRepo, type LeadMetadataMergeAsync,
} from './lead-metadata-merge';

const logger = createLogger('saas-api:reminder-dispatch');

/** A claimed ("sending") entry with no recorded outcome after this
 *  long is treated as outcome-unknown and never resent. */
export const REMINDER_CLAIM_TTL_MS = 30 * 60 * 1000;

/** Bounded reminder retry: 3 attempts total, 15 minutes apart, and
 *  only while the retry still lands inside the grace window and
 *  before the slot itself. */
export const REMINDER_MAX_ATTEMPTS = 3;
export const REMINDER_RETRY_DELAY_MS = 15 * 60 * 1000;

export interface ReminderDispatchDeps {
  leadRepo: LeadMetadataRepo & {
    searchLeads: (tenantId: string, params: Record<string, unknown>) => { leads: Lead[]; total: number };
  };
  /** Awaited pool seam for the lead scan (sup1432): callers pass it
   *  only when the async pool is complete (asyncDb get+query twins +
   *  searchLeadsAsync). When present the 50-page scan rides the pool
   *  instead of freezing visitors on the sync bridge every 5-min
   *  tick; absent = exact sync scan. A seam error propagates — never
   *  a sync retry, never a partial scan posing as complete. */
  searchLeadsAsync?: (
    tenantId: string, params: Record<string, unknown>,
  ) => Promise<{ leads: Lead[]; total: number }>;
  /** Awaited pool seam for claim/outcome/patch CAS merges (sup1632):
   *  callers pass it only when the async pool is complete (asyncDb
   *  get+run twins + mergeLeadMetadataAsync). When present every
   *  merge rides the pool instead of the sync bridge per due entry;
   *  absent = exact sync merge. A seam error propagates — never a
   *  sync retry, and a failed claim merge means nothing is sent. */
  mergeLeadMetadataAsync?: LeadMetadataMergeAsync;
  send: (payload: EmailPayload) => Promise<boolean>;
  /** False when no real email provider is configured (console only). */
  emailConfigured: boolean | (() => boolean);
  now?: () => Date;
  /** Per-send timeout override (tests); defaults to EMAIL_SEND_TIMEOUT_MS. */
  sendTimeoutMs?: number;
  /** Tenant inbox visitor replies land in (Reply-To). Without it the
   *  reminder copy does not invite an email reply. */
  replyToForTenant?: (tenantId: string) => string | null | undefined;
  /** Tenant display name for reminder copy. */
  businessNameForTenant?: (tenantId: string) => string | null | undefined;
}

export interface ReminderDispatchResult {
  sent: number;
  failed: number;
  /** Failed this run but re-queued for a bounded retry in grace. */
  retryScheduled: number;
  expired: number;
  skippedOptOut: number;
  skippedNoConsent: number;
  skippedNoEmail: number;
  skippedEmailNotConfigured: number;
  /** Due + consented but past the reminder flood ceiling
   *  (security77); left queued inside the grace window. */
  skippedRateLimited: number;
  /** Scan coverage (hunt0653): leads actually scanned vs the tenant
   *  total. Past the 50k bound the oldest bookings are not scanned at
   *  all — truncated says so instead of the counts posing as the
   *  whole tenant (same honesty as the dashboard list surfaces). */
  scannedLeads: number;
  totalLeads: number;
  truncated: boolean;
}

const emptyResult = (): ReminderDispatchResult => ({
  sent: 0, failed: 0, retryScheduled: 0, expired: 0,
  skippedOptOut: 0, skippedNoConsent: 0, skippedNoEmail: 0,
  skippedEmailNotConfigured: 0, skippedRateLimited: 0,
  scannedLeads: 0, totalLeads: 0, truncated: false,
});

/**
 * Due-backlog snapshot for /health/detailed (ops 1632, webhook 1232 /
 * kbIndex 1432 twin). The reminder due queue lives inside lead
 * metadata — no table or index — so a health-time probe would scan
 * every tenant's leads (50k bound each) on an unauthenticated
 * endpoint. The 5-min tick already pays that scan, so a completed
 * all-tenants tick records what it found: due reminders still queued
 * for system-side reasons (email not configured, flood ceiling,
 * provider retry) plus the oldest due-since instant. No-consent /
 * opt-out / no-email are excluded: by-design terminal skips that sit
 * queued until grace expiry on every healthy tenant. A manual
 * per-tenant run never overwrites the snapshot (partial view), and a
 * tick with a failed tenant leaves the previous snapshot rather than
 * recording a partial undercount. Counts/ages only.
 */
interface ReminderBacklogAccumulator {
  dueCount: number;
  oldestDueAtMs: number | null;
}
let backlogSnapshot: (ReminderBacklogAccumulator & { recordedAtMs: number }) | null = null;

/** Snapshot older than the bookingReminders stale window (30m) is
 *  unavailable (-1/null), never frozen counts posing as current —
 *  the wedged/dead scheduler itself is named by staleJobs. */
export const REMINDER_BACKLOG_SNAPSHOT_MAX_AGE_MS = 30 * 60 * 1000;

export function bookingReminderBacklog(
  nowMs: number = Date.now(),
): { dueCount: number; oldestDueAtMs: number | null } {
  if (!backlogSnapshot
    || nowMs - backlogSnapshot.recordedAtMs > REMINDER_BACKLOG_SNAPSHOT_MAX_AGE_MS) {
    return { dueCount: -1, oldestDueAtMs: null };
  }
  return { dueCount: backlogSnapshot.dueCount, oldestDueAtMs: backlogSnapshot.oldestDueAtMs };
}

/** Test seam: back to the pre-first-tick unavailable snapshot. */
export function resetBookingReminderBacklog(): void {
  backlogSnapshot = null;
}

function noteBacklog(
  acc: ReminderBacklogAccumulator | undefined, reminder: any,
): void {
  if (!acc) return;
  acc.dueCount += 1;
  const dueMs = new Date(reminder.dueAtUtc).getTime();
  if (!Number.isNaN(dueMs)
    && (acc.oldestDueAtMs === null || dueMs < acc.oldestDueAtMs)) {
    acc.oldestDueAtMs = dueMs;
  }
}

/** Every lead for a tenant, paged. A single page-1/limit-1000 read
 *  silently hid bookings (and their reminders) once a tenant passed
 *  1000 leads — newest-first ordering meant the oldest confirmed
 *  bookings were exactly the ones dropped. Capped at 50 pages. */
export function scanLeadsForReminders(
  leadRepo: ReminderDispatchDeps['leadRepo'], tenantId: string,
): { leads: Lead[]; total: number; truncated: boolean } {
  const all: Lead[] = [];
  let total = 0;
  for (let page = 1; page <= 50; page++) {
    const result = leadRepo.searchLeads(tenantId, { page, limit: 1000, maxLimit: 1000 });
    total = result.total;
    all.push(...result.leads);
    if (!result.leads.length || all.length >= total) break;
  }
  return { leads: all, total, truncated: total > all.length };
}

export function searchAllLeads(
  leadRepo: ReminderDispatchDeps['leadRepo'], tenantId: string,
): Lead[] {
  return scanLeadsForReminders(leadRepo, tenantId).leads;
}

/** Async-pool mirror of `scanLeadsForReminders` (sup1432): identical
 *  page size, 50-page cap, break condition and truncated flag, but
 *  each page rides the caller's awaited search seam. A page error
 *  propagates — never a partial scan posing as complete. */
export async function scanLeadsForRemindersAsync(
  searchLeadsAsync: NonNullable<ReminderDispatchDeps['searchLeadsAsync']>,
  tenantId: string,
): Promise<{ leads: Lead[]; total: number; truncated: boolean }> {
  const all: Lead[] = [];
  let total = 0;
  for (let page = 1; page <= 50; page++) {
    const result = await searchLeadsAsync(tenantId, { page, limit: 1000, maxLimit: 1000 });
    total = result.total;
    all.push(...result.leads);
    if (!result.leads.length || all.length >= total) break;
  }
  return { leads: all, total, truncated: total > all.length };
}

function bookingCopies(lead: Lead): any[] {
  const metadata: any = lead.metadata || {};
  if (Array.isArray(metadata.bookingRequests) && metadata.bookingRequests.length) {
    return metadata.bookingRequests;
  }
  return metadata.booking ? [metadata.booking] : [];
}

interface EntryPatch {
  bookingId: string;
  reminderId: string;
  fields: Record<string, any>;
  /** Guard against the FRESH entry/booking at write time. */
  guard: (entry: any, booking: any) => boolean;
  /** Counted only when the patch actually lands. */
  onApplied?: () => void;
}

/**
 * Apply queued entry patches in ONE compare-and-swap merge on fresh
 * metadata. Each patch touches only its own reminder entry and only
 * while its guard still holds, so a concurrent staff decision or
 * reschedule (which rebuilds entries under the same ids) is never
 * overwritten by dispatch's stale copies.
 */
/** Claim/outcome entry merge: pool seam when wired, exact sync
 *  merge otherwise (sup1632). Seam errors propagate. */
function mergeEntry(
  deps: ReminderDispatchDeps, leadId: string, tenantId: string,
  bookingId: string, reminderId: string,
  patch: (entry: any, booking: any, metadata: Record<string, any>) => Record<string, any> | null,
): Promise<{ lead: Lead | null; applied: boolean }> {
  return deps.mergeLeadMetadataAsync
    ? mergeReminderEntryAsync(
      deps.mergeLeadMetadataAsync, leadId, tenantId, bookingId, reminderId, patch)
    : Promise.resolve(mergeReminderEntry(
      deps.leadRepo, leadId, tenantId, bookingId, reminderId, patch));
}

async function applyEntryPatches(
  deps: ReminderDispatchDeps, lead: Lead, tenantId: string, patches: EntryPatch[],
): Promise<void> {
  if (!patches.length) return;
  const applied: EntryPatch[] = [];
  const mutate = (metadata: Record<string, any>) => {
    applied.length = 0;
    for (const patch of patches) {
      const booking = findBookingCopy(metadata, lead.id, patch.bookingId);
      const entry = booking && Array.isArray(booking.reminders)
        ? booking.reminders.find((r: any) => r && r.id === patch.reminderId)
        : null;
      if (!booking || !entry || !patch.guard(entry, booking)) continue;
      patchBookingCopies(metadata, lead.id, patch.bookingId, (b) => ({
        ...b,
        reminders: (Array.isArray(b.reminders) ? b.reminders : []).map((r: any) =>
          r && r.id === patch.reminderId ? { ...r, ...patch.fields } : r),
      }));
      applied.push(patch);
    }
    return applied.length ? metadata : null;
  };
  if (deps.mergeLeadMetadataAsync) {
    await deps.mergeLeadMetadataAsync(lead.id, tenantId, mutate);
  } else {
    mergeLeadMetadata(deps.leadRepo, lead.id, tenantId, mutate);
  }
  for (const patch of applied) patch.onApplied?.();
}

// Serialise every dispatch run in this process: a scheduler tick, a
// manual staff run and an overlapping tick must never interleave
// claim/send on the same entries.
let runChain: Promise<unknown> = Promise.resolve();
function serialised<T>(fn: () => Promise<T>): Promise<T> {
  const run = runChain.then(fn, fn);
  runChain = run.then(() => undefined, () => undefined);
  return run;
}

async function dispatchForTenant(
  deps: ReminderDispatchDeps,
  tenantId: string,
  backlog?: ReminderBacklogAccumulator,
): Promise<ReminderDispatchResult> {
  const result = emptyResult();
  const now = deps.now ? deps.now() : new Date();
  const emailConfigured = typeof deps.emailConfigured === 'function'
    ? deps.emailConfigured() : deps.emailConfigured;
  const scan = deps.searchLeadsAsync
    ? await scanLeadsForRemindersAsync(deps.searchLeadsAsync, tenantId)
    : scanLeadsForReminders(deps.leadRepo, tenantId);
  const leads = scan.leads;
  result.scannedLeads = leads.length;
  result.totalLeads = scan.total;
  result.truncated = scan.truncated;
  if (scan.truncated) {
    createContextLogger(logger).warn(
      { tenantId, scannedLeads: leads.length, totalLeads: scan.total },
      'Booking reminder scan truncated at the 50k bound — oldest bookings were not scanned and their due reminders were not sent');
  }

  for (const lead of leads) {
    const copies = bookingCopies(lead);
    if (!copies.length) continue;
    const consent = isOptedOut(lead.metadata) ? 'opted_out' : consentOf(lead);
    const patches: EntryPatch[] = [];

    for (const booking of copies) {
      if (!booking || !Array.isArray(booking.reminders)) continue;
      const bookingId = booking.id || lead.id;

      // Stand down / expire entries that must not be sent (any status
      // of booking: a cancelled booking's queue is cancelled too).
      for (const r of booking.reminders) {
        if (!r) continue;
        if (r.status === 'sending' && r.claimedAt
          && now.getTime() - new Date(r.claimedAt).getTime() > REMINDER_CLAIM_TTL_MS) {
          // Claimed but outcome never recorded (crash mid-send). The
          // email may or may not have gone out; never resend it.
          const claimedAt = r.claimedAt;
          patches.push({
            bookingId, reminderId: r.id,
            fields: { status: 'failed', delivery: 'failed', skipReason: 'send_outcome_unknown' },
            guard: (entry) => entry.status === 'sending' && entry.claimedAt === claimedAt,
            onApplied: () => { result.failed += 1; },
          });
          r.status = 'failed';
        } else if (r.status === 'queued' && r.dueAtUtc
          && (now.getTime() - new Date(r.dueAtUtc).getTime() > REMINDER_GRACE_MS
            // Slot already started/passed: expire, never remind late.
            || (typeof r.offsetMinutes === 'number'
              && new Date(r.dueAtUtc).getTime() + r.offsetMinutes * 60_000 <= now.getTime()
              && new Date(r.dueAtUtc).getTime() <= now.getTime()))) {
          const dueAtUtc = r.dueAtUtc;
          patches.push({
            bookingId, reminderId: r.id,
            fields: { status: 'expired' },
            guard: (entry) => entry.status === 'queued' && entry.dueAtUtc === dueAtUtc,
            onApplied: () => { result.expired += 1; },
          });
          r.status = 'expired';
        }
      }

      const due = dueReminders(
        { ...booking, email: booking.email || lead.email || null }, now);
      for (const reminder of due) {
        if (consent === 'opted_out') {
          const dueAtUtc = reminder.dueAtUtc;
          patches.push({
            bookingId, reminderId: reminder.id,
            fields: { status: 'cancelled', delivery: 'not_sent', skipReason: 'opted_out' },
            guard: (entry) => entry.status === 'queued' && entry.dueAtUtc === dueAtUtc,
            onApplied: () => { result.skippedOptOut += 1; },
          });
          reminder.status = 'cancelled';
          continue;
        }
        if (consent !== 'granted') {
          // No recorded booking contact consent: do not send on an
          // assumption. Left queued; it expires after the grace window.
          result.skippedNoConsent += 1;
          continue;
        }
        const payload = buildReminderEmail(
          { ...booking, email: booking.email || lead.email || null },
          deps.businessNameForTenant?.(tenantId),
          { replyTo: deps.replyToForTenant?.(tenantId) });
        if (!payload) {
          // Phone-only visitor: no email reminder exists to send.
          const dueAtUtc = reminder.dueAtUtc;
          patches.push({
            bookingId, reminderId: reminder.id,
            fields: { status: 'cancelled', delivery: 'not_sent', skipReason: 'no_email' },
            guard: (entry) => entry.status === 'queued' && entry.dueAtUtc === dueAtUtc,
            onApplied: () => { result.skippedNoEmail += 1; },
          });
          reminder.status = 'cancelled';
          continue;
        }
        if (!emailConfigured) {
          // Left queued on purpose: configuring email inside the
          // grace window still sends it. Never claim a console
          // "send" as delivered.
          result.skippedEmailNotConfigured += 1;
          noteBacklog(backlog, reminder);
          continue;
        }
        // Flood ceiling (security77): slot-churn re-queues a due
        // reminder on every reschedule, and many confirmed bookings
        // can name one victim inbox. Claim per-recipient + global
        // slots only now that a real send is about to happen
        // (opt-out/no-consent/no-email/not-configured above consumed
        // nothing); past the ceiling the entry stays queued so the
        // grace window can still send it once the window slides.
        if (!tryConsumeReminderEmail(payload.to, now.getTime())) {
          result.skippedRateLimited += 1;
          noteBacklog(backlog, reminder);
          continue;
        }
        // Claim before sending, persisted, so no other run (or a
        // restart) can send this entry again. The claim is a guarded
        // merge on fresh state: if staff cancelled/rescheduled (or
        // the visitor opted out) after our read, the guard fails and
        // nothing is sent — the newer state stands.
        const claimedAt = now.toISOString();
        const dueAtUtc = reminder.dueAtUtc;
        let claimedAttempts = 0;
        const claim = await mergeEntry(
          deps, lead.id, tenantId, bookingId, reminder.id,
          (entry, freshBooking, metadata) => {
            if (freshBooking.status !== 'confirmed'
              || entry.status !== 'queued'
              || entry.dueAtUtc !== dueAtUtc
              || isOptedOut(metadata)) return null;
            // Attempt count from the FRESH entry, persisted with the
            // claim, so a crash mid-send still counts as an attempt.
            claimedAttempts = (typeof entry.attempts === 'number' ? entry.attempts : 0) + 1;
            return {
              status: 'sending', claimedAt,
              attempts: claimedAttempts, nextAttemptAt: undefined,
            };
          });
        if (!claim.applied) {
          createContextLogger(logger).info(
            { tenantId, leadId: lead.id, bookingId, reminderId: reminder.id },
            'Reminder claim skipped — booking changed since dispatch read it');
          continue;
        }
        reminder.status = 'sending';
        reminder.claimedAt = claimedAt;
        reminder.attempts = claimedAttempts;
        let ok = false;
        let failure: string | null = null;
        try {
          ok = await withSendTimeout(() => deps.send({
            ...payload,
            // Same key on every retry of this reminder instance;
            // dueAtUtc distinguishes a rescheduled reminder (same
            // booking+offset id, new due time) from a retry.
            idempotencyKey: `reminder:${reminder.id || `${booking.id}:${reminder.offsetMinutes}`}:${reminder.dueAtUtc}`,
          }), deps.sendTimeoutMs);
          if (!ok) failure = 'provider_rejected';
        } catch (err) {
          ok = false;
          failure = err instanceof EmailSendTimeoutError ? 'send_timeout' : 'send_error';
        }
        const outcomeAt = deps.now ? deps.now() : new Date();
        const dueMs = new Date(reminder.dueAtUtc).getTime();
        const nextAttemptMs = outcomeAt.getTime() + REMINDER_RETRY_DELAY_MS;
        const slotMs = typeof reminder.offsetMinutes === 'number'
          ? dueMs + reminder.offsetMinutes * 60_000 : null;
        const retryInWindow = !ok
          && claimedAttempts < REMINDER_MAX_ATTEMPTS
          && !Number.isNaN(dueMs)
          && nextAttemptMs - dueMs <= REMINDER_GRACE_MS
          && (slotMs === null || nextAttemptMs < slotMs);
        const nextAttemptAt = new Date(nextAttemptMs).toISOString();
        // Record the outcome as an entry-scoped merge guarded on OUR
        // claim still being the stored one. A cancel/reschedule
        // during the send await rebuilt the entries (same ids, no
        // claimedAt): their state is preserved and this outcome does
        // not resurrect the booking or re-queue anything.
        const outcome = await mergeEntry(
          deps, lead.id, tenantId, bookingId, reminder.id,
          (entry, freshBooking) => {
            if (entry.status !== 'sending' || entry.claimedAt !== claimedAt) return null;
            if (ok) {
              return {
                status: 'sent', delivery: 'sent',
                sentAt: outcomeAt.toISOString(),
                lastAttemptAt: outcomeAt.toISOString(),
                claimedAt: undefined, lastError: undefined, nextAttemptAt: undefined,
              };
            }
            if (retryInWindow) {
              // Re-queue only onto the same confirmed booking/entry we
              // claimed; a cancel/reschedule during the send wins and
              // this entry is left to the outcome-unknown path rather
              // than resurrecting a queue on newer state.
              if (freshBooking.status !== 'confirmed' || entry.dueAtUtc !== dueAtUtc) return null;
              return {
                status: 'queued', delivery: 'not_sent',
                lastAttemptAt: outcomeAt.toISOString(),
                lastError: failure, nextAttemptAt,
                claimedAt: undefined,
              };
            }
            return {
              status: 'failed', delivery: 'failed',
              lastAttemptAt: outcomeAt.toISOString(),
              lastError: failure,
              claimedAt: undefined, nextAttemptAt: undefined,
            };
          });
        if (!outcome.applied) {
          createContextLogger(logger).warn(
            { tenantId, leadId: lead.id, bookingId, reminderId: reminder.id, sent: ok },
            'Reminder outcome not recorded — booking changed during send; newer state preserved');
        }
        // Counted by provider outcome even if the outcome merge was
        // superseded by newer state (the email did/did not go out).
        if (ok) {
          result.sent += 1;
        } else if (retryInWindow) {
          result.retryScheduled += 1;
          // Still queued for the retry (only when the re-queue landed;
          // a superseded outcome leaves newer state, not our backlog).
          if (outcome.applied) noteBacklog(backlog, reminder);
          if (outcome.applied) {
            createContextLogger(logger).warn(
              { tenantId, leadId: lead.id, reminderId: reminder.id,
                attempts: claimedAttempts, lastError: failure, nextAttemptAt },
              'Booking reminder send failed; retry scheduled inside grace window');
          }
        } else {
          result.failed += 1;
          createContextLogger(logger).error(
            { tenantId, leadId: lead.id, reminderId: reminder.id,
              attempts: claimedAttempts, lastError: failure },
            'Booking reminder delivery failed terminally (attempts exhausted or retry outside grace/slot)');
        }
        reminder.status = ok ? 'sent' : retryInWindow ? 'queued' : 'failed';
      }
    }
    await applyEntryPatches(deps, lead, tenantId, patches);
  }

  if (result.skippedEmailNotConfigured > 0) {
    createContextLogger(logger).warn(
      { tenantId, skipped: result.skippedEmailNotConfigured },
      'Booking reminders due but email is not configured — skipped, left queued');
  }
  return result;
}

/** Dispatch due reminders for one tenant (staff route + scheduler). */
export function runReminderDispatchForTenant(
  deps: ReminderDispatchDeps,
  tenantId: string,
): Promise<ReminderDispatchResult> {
  return serialised(() => dispatchForTenant(deps, tenantId));
}

/** Dispatch due reminders for every tenant; one tenant failing never
 *  blocks the rest. Tenant enumeration rides the async pool when the
 *  caller wires listTenantIdsAsync (latency-1653: the 5-min tick's
 *  inline sync SELECT froze visitors on the bridge before any
 *  per-tenant work); absent seam = exact sync enumeration. A seam
 *  error propagates to the scheduler tick catch — never a sync retry. */
export async function runReminderDispatchAllTenants(
  deps: ReminderDispatchDeps & {
    listTenantIds: () => string[];
    listTenantIdsAsync?: () => Promise<string[]>;
  },
): Promise<ReminderDispatchResult> {
  const total = emptyResult();
  const backlog: ReminderBacklogAccumulator = { dueCount: 0, oldestDueAtMs: null };
  let complete = true;
  const tenantIds = deps.listTenantIdsAsync
    ? await deps.listTenantIdsAsync()
    : deps.listTenantIds();
  for (const tenantId of tenantIds) {
    try {
      const r = await serialised(() => dispatchForTenant(deps, tenantId, backlog));
      for (const key of Object.keys(total) as Array<keyof ReminderDispatchResult>) {
        if (key === 'truncated') total.truncated = total.truncated || r.truncated;
        else total[key] += r[key];
      }
    } catch (err) {
      complete = false;
      createContextLogger(logger).error({ err, tenantId }, 'Reminder dispatch tick failed for tenant');
    }
  }
  // Health backlog snapshot (ops 1632): only a complete tick records
  // — a partial undercount would hide exactly the backlog it exists
  // to expose; the previous snapshot ages into unavailable instead.
  if (complete) {
    backlogSnapshot = {
      ...backlog,
      recordedAtMs: (deps.now ? deps.now() : new Date()).getTime(),
    };
  }
  return total;
}

/**
 * Interval scheduler wired at server startup. Ticks every 5 minutes
 * (reminders are due 24h/1h before a slot, grace is 2h, so 5 minutes
 * is plenty) plus one tick shortly after boot so a restart does not
 * strand due reminders until the first interval. Disable with
 * REMINDER_SCHEDULER=off.
 */
export function startReminderScheduler(
  deps: ReminderDispatchDeps & {
    listTenantIds: () => string[];
    listTenantIdsAsync?: () => Promise<string[]>;
  },
  intervalMs = 5 * 60 * 1000,
): NodeJS.Timeout | null {
  if ((process.env.REMINDER_SCHEDULER || '').trim().toLowerCase() === 'off') {
    logger.info('Reminder scheduler disabled via REMINDER_SCHEDULER=off');
    return null;
  }
  // Ops 0753 tick coalescing: this was the only background loop
  // with no overlap guard (autopilot/webhook/scan all skip), and
  // its tick is the heaviest (every tenant, up to 50k leads each,
  // sequential sends). A tick slower than the interval enqueued
  // another full all-tenants dispatch onto the serialised chain
  // every interval — stale ticks queued unboundedly, then ran
  // back-to-back redundant full scans, delaying the manual staff
  // run behind them and hammering the DB while already behind.
  // Skip instead: the in-flight tick already covers every due
  // entry, and the next interval after it settles re-scans fresh.
  let ticking = false;
  const tick = async () => {
    if (ticking) return; // skipped tick records no heartbeat (below)
    ticking = true;
    try {
      const r = await runReminderDispatchAllTenants(deps);
      if (r.sent || r.failed || r.retryScheduled || r.expired || r.skippedOptOut
        || r.skippedNoConsent || r.skippedNoEmail || r.skippedEmailNotConfigured
        || r.skippedRateLimited || r.truncated) {
        logger.info({ ...r }, 'Reminder dispatch tick');
      }
      // Tick heartbeat (ops 0632, narrowed ops 1253): successful
      // completion only — a skipped overlap (ops 0753) records
      // nothing, and neither does a tick that failed outright
      // (tenant enumeration throwing before any tenant was scanned).
      // Recording in `finally` refreshed lastTickAt every interval
      // while every reminder expired unsent, so staleJobs never
      // named bookingReminders and health read healthy behind a
      // dead loop; the backlog snapshot already only records on a
      // complete tick (ops 1632) for the same reason.
      recordBackgroundJobTick('bookingReminders');
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Reminder scheduler tick failed');
    } finally {
      ticking = false;
    }
  };
  // Seed heartbeat (ops 0632): a first tick that wedges must still age
  // into stale instead of reading never-ticked forever.
  recordBackgroundJobTick('bookingReminders');
  const boot = setTimeout(() => { void tick(); }, 30_000);
  if (boot.unref) boot.unref();
  const timer = setInterval(() => { void tick(); }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}
