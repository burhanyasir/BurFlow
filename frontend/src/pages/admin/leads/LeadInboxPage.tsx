import { useState, useEffect, useCallback, Fragment } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge } from '../../../components/ui/Badge';
import { DashboardLayout } from '../../../components/dashboard';
import { LeadDetailPanel, MobilePipeline, PipelineBoard, type LeadPatch, type TeamMemberOption } from './crm-board';
import { assigneeLabel, filterBoardLeads, followUpLabel, followUpState, formatMoney, groupByColumn, stageLabel, type FollowUpFilter } from './crm-board-core';
import { DashButton, EmptyState, PageHead, Panel } from '../../../components/dash/ui';
import { AlertTriangle, CalendarClock, Users } from 'lucide-react';
import { fetchLeads, updateLeadCrm } from '../../../hooks/useConversationIntelligence';
import { statusVariant, qualificationVariant } from '../../../types/conversation-intelligence';
import type { LeadSummary } from '../../../types/conversation-intelligence';
import { apiClient, fetchWithAuth } from '../../../lib/api-client';
import { safeMailtoHref, safeTelHref } from '../../../lib/safe-url';
import { useAuth } from '../../../lib/auth-context';
import { canExportDashboardData, calendarResultMessage, leadScoreReasonsView } from '../../../lib/owner-powers-core';
import { downloadDashboardExport } from '../../../lib/owner-export';
import { useBusinessKind, shouldShowBookingRow, customersLabel, readyToActLabel, bookingRequestsLabel, intentLabel, shouldShowPartyColumn, customerStageShortLabel, recordedDealNoun, recordDealActionLabel, type BusinessKind } from '../../../lib/business-kind';
import {
  canReschedule, bookingActionsFor, validateReschedule, reschedulePayload,
  rescheduleOutcomeMessage, todayLocalIso,
  type VisitorNotificationOutcome,
} from './booking-reschedule';

type BookingStatus = 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'completed' | 'no_show';

interface BookingRequest {
  id: string;
  leadId?: string;
  kind: string | null;
  status: BookingStatus;
  name: string | null;
  contact: string | null;
  email?: string | null;
  phone?: string | null;
  date: string | null;
  time: string | null;
  service: string | null;
  partySize: number | null;
  qualification?: Record<string, string | number> | null;
  requestedAt: string;
  decidedAt?: string | null;
  timezone?: string | null;
  reminders?: BookingReminder[];
  visitorNotification?: VisitorNotificationOutcome | null;
}

interface BookingReminder {
  id: string;
  bookingId: string;
  offsetMinutes: number;
  dueLocal: string;
  dueAtUtc: string | null;
  timezone: string | null;
  channel: string;
  status: 'queued' | 'awaiting_timezone' | 'cancelled' | 'sending' | 'sent' | 'failed' | 'expired';
  delivery: 'not_sent' | 'sent' | 'failed';
}

function plainWords(value?: string | null): string {
  if (!value) return 'Not known';
  const words = value.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function plainStatus(status: string): string {
  const map: Record<string, string> = {
    new: 'New', working: 'In progress', qualified: 'Ready to contact',
    won: 'Won', lost: 'Lost', archived: 'Archived',
  };
  return map[status] || plainWords(status);
}
function plainQualification(value?: string | null): string {
  const map: Record<string, string> = {
    sales_qualified: 'Ready to contact', marketing_qualified: 'Interested',
    unqualified: 'Not ready yet', disqualified: 'Not a fit',
  };
  return (value && map[value]) || 'Not ready yet';
}
function plainStage(stage: string | null | undefined, kind: BusinessKind): string {
  const map: Record<string, string> = {
    greeting: 'Just started', discovery: 'Asking questions', interest: 'Interested',
    evaluation: 'Comparing options', objection: 'Has concerns',
    purchase_intent: readyToActLabel(kind), customer: customerStageShortLabel(kind), support: 'Needs help',
  };
  return (stage && map[stage]) || plainWords(stage);
}
function formatQualification(qualification: Record<string, string | number>): string {
  return Object.entries(qualification)
    .filter(([k, v]) => v && !(k === 'notes' && v === 'skipped'))
    .map(([k, v]) => `${plainWords(k)}: ${v}`)
    .join(' · ');
}
function plainReminderStatus(status: string): string {
  const map: Record<string, string> = {
    queued: 'scheduled', awaiting_timezone: 'waiting for timezone',
    cancelled: 'cancelled', sending: 'sending', sent: 'sent',
    failed: 'failed', expired: 'expired',
  };
  return map[status] || plainWords(status).toLowerCase();
}

const BOOKING_BADGE: Record<BookingStatus, { label: string; variant: 'info' | 'success' | 'error' }> = {
  requested: { label: 'Requested — not confirmed', variant: 'info' },
  confirmed: { label: 'Confirmed', variant: 'success' },
  declined: { label: 'Declined', variant: 'error' },
  cancelled: { label: 'Cancelled', variant: 'error' },
  completed: { label: 'Completed', variant: 'success' },
  no_show: { label: 'No-show', variant: 'error' },
};

function ContactLinks({ booking }: { booking: BookingRequest }) {
  const email = booking.email || (booking.contact?.includes('@') ? booking.contact : null);
  const phone = booking.phone || (!email && booking.contact ? booking.contact : null);
  if (!email && !phone) return <div className="text-xs text-muted-foreground">No contact</div>;
  return (
    <div className="text-xs">
      {email && <a href={safeMailtoHref(email)} className="block break-all rounded py-0.5 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{email}</a>}
      {phone && <a href={safeTelHref(phone)} className="block rounded py-0.5 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{phone}</a>}
    </div>
  );
}

const BOOKING_ACTION_LABEL: Record<BookingStatus, string> = {
  requested: 'Reopen', confirmed: 'Confirm', declined: 'Decline',
  cancelled: 'Cancel booking', completed: 'Mark completed', no_show: 'Mark no-show',
};

function BookingActions({ booking, busy, rescheduleOpen, onStatus, onToggleReschedule, onDownloadIcs }: {
  booking: BookingRequest;
  busy: boolean;
  rescheduleOpen: boolean;
  onStatus: (booking: BookingRequest, status: BookingStatus) => void;
  onToggleReschedule: () => void;
  onDownloadIcs: () => void;
}) {
  // Only transitions the backend accepts (bookingActionsFor mirrors
  // ALLOWED): terminal bookings get no dead buttons, and confirmed
  // bookings can be closed out (completed / no-show / cancelled).
  const actions = bookingActionsFor(booking.status);
  return (
    <div className="mt-3 flex flex-wrap gap-2 md:mt-0 md:justify-end">
      {actions.map((action) => (
        <DashButton
          key={action}
          variant={action === 'confirmed' || action === 'completed' ? undefined : 'ghost'}
          className={action === 'declined' || action === 'cancelled' || action === 'no_show' ? 'text-error-500' : undefined}
          disabled={busy}
          onClick={() => onStatus(booking, action)}
        >
          {busy ? 'Saving…' : BOOKING_ACTION_LABEL[action]}
        </DashButton>
      ))}
      {canReschedule(booking) && (
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground transition hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
          disabled={busy}
          aria-expanded={rescheduleOpen}
          onClick={onToggleReschedule}
        >
          Reschedule
        </button>
      )}
      {booking.date && booking.time && booking.status !== 'completed' && booking.status !== 'no_show' && (
        <DashButton variant="ghost" disabled={busy} onClick={onDownloadIcs}>Calendar file</DashButton>
      )}
    </div>
  );
}
function RescheduleForm({ booking, busy, date, time, error, onDate, onTime, onSave, onCancel }: {
  booking: BookingRequest;
  busy: boolean;
  date: string;
  time: string;
  error: string | null;
  onDate: (value: string) => void;
  onTime: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const fieldClass = 'mt-1 block min-h-11 rounded-full border border-hairline bg-surface px-4 py-2 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-primary sm:text-sm';
  return (
    <div className="mt-3 rounded-3xl border border-hairline bg-surface shadow-soft p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-medium text-foreground/80">
          New date
          <input
            type="date"
            aria-label="New booking date"
            min={todayLocalIso()}
            className={fieldClass}
            value={date}
            onChange={e => onDate(e.target.value)}
          />
        </label>
        <label className="text-xs font-medium text-foreground/80">
          New time{booking.timezone ? ` (${booking.timezone})` : ''}
          <input
            type="time"
            aria-label="New booking time"
            className={fieldClass}
            value={time}
            onChange={e => onTime(e.target.value)}
          />
        </label>
        <DashButton disabled={busy} onClick={onSave}>{busy ? 'Saving…' : 'Save new time'}</DashButton>
        <DashButton variant="ghost" disabled={busy} onClick={onCancel}>Cancel</DashButton>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Currently {booking.date || 'no date'}{booking.time ? ` at ${booking.time}` : ''}{booking.timezone ? ` (${booking.timezone})` : ''}.
        Saving keeps its current status and emails the visitor the new time if they have an email on file.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-error-500">{error}</p>
      )}
    </div>
  );
}

/** All score reasons (dash1653): the first three are always
 *  qualification/intent/contact, so a 3-row cut hid booking,
 *  revenue, stage, overdue and decay signals entirely. */
function ScoreReasons({ reasons, className }: { reasons?: string[] | null; className: string }) {
  const rows = leadScoreReasonsView(reasons);
  if (rows.length === 0) return null;
  return (
    <p className={className}>{rows.map((reason, i) => (
      <span key={i}>{i > 0 ? ' · ' : ''}<bdi>{reason}</bdi></span>
    ))}</p>
  );
}

export default function LeadInboxPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { kind } = useBusinessKind();
  const isStore = kind === 'store';
  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [bookings, setBookings] = useState<BookingRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [qualifiedTotal, setQualifiedTotal] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  // Bookings and leads load independently: one failing or still loading
  // must not blank, block or masquerade as "empty" for the other.
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [bookingsLoading, setBookingsLoading] = useState(true);
  const [bookingsError, setBookingsError] = useState<string | null>(null);
  // Past the server's bounded lead scan the oldest booking requests
  // are absent — say so instead of posing as the whole queue.
  const [bookingsTruncated, setBookingsTruncated] = useState(false);
  // CRM-filtered list past the server's bounded scan: the header
  // total covers the newest leads only (hunt0553).
  const [leadsTruncated, setLeadsTruncated] = useState(false);
  const [bookingActionId, setBookingActionId] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  // CRM board filters (design/crm-jan1). Tag / assigned / overdue are
  // server-side (exact across the tenant); search / stage column /
  // today-upcoming-none follow-up views filter the loaded leads and
  // the page says so whenever the loaded set is partial.
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [assignedFilter, setAssignedFilter] = useState('');
  const [followUpFilter, setFollowUpFilter] = useState<FollowUpFilter>('any');
  const [seenTags, setSeenTags] = useState<string[]>([]);
  const [members, setMembers] = useState<TeamMemberOption[]>([]);
  const [membersError, setMembersError] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [contactsExpanded, setContactsExpanded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reminders, setReminders] = useState<BookingReminder[]>([]);
  // Reminder queue past the bounded lead scan: the count covers the
  // newest leads only, older reminders are absent (sup0632).
  const [remindersTruncated, setRemindersTruncated] = useState(false);
  const [reminderNote, setReminderNote] = useState<string | null>(null);
  const [remindersError, setRemindersError] = useState(false);
  const [revenueLeadId, setRevenueLeadId] = useState('');
  const [revenueAmount, setRevenueAmount] = useState('');
  const [revenueCurrency, setRevenueCurrency] = useState('USD');
  const [revenueSaving, setRevenueSaving] = useState(false);
  const [revenueMessage, setRevenueMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bookingMessage, setBookingMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [rescheduleId, setRescheduleId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  // Board page size: the admin leads route caps limit at 200. Older
  // leads stay reachable through "Load more" (appended pages), and
  // tag/assigned/overdue filters scan the whole tenant server-side.
  const pageSize = 200;
  // Recorded requests are real work: an unknown-kind owner (onboarding
  // skipped / "Other") with bookings must be able to confirm/decline
  // them; a store never sees the panel. A failed load for unknown kind
  // also surfaces, so bookings are never silently hidden behind it.
  const bookingVisible = shouldShowBookingRow(kind, bookings.length)
    || (kind === 'unknown' && bookingsError !== null);

  const overdueServer = followUpFilter === 'overdue';
  const serverFilter = useCallback(() => ({
    tag: tagFilter || undefined,
    assignedTo: assignedFilter || undefined,
    overdue: overdueServer,
  }), [tagFilter, assignedFilter, overdueServer]);

  const rememberTags = useCallback((rows: LeadSummary[]) => {
    setSeenTags(prev => {
      const next = new Set(prev);
      for (const lead of rows) for (const tag of lead.crm?.tags || []) next.add(tag);
      return [...next].sort();
    });
  }, []);

  const loadLeads = useCallback(async () => {
    setLeadsLoading(true);
    setLeadsError(null);
    try {
      const res = await fetchLeads(pageSize, 0, serverFilter());
      setLeads(res.leads);
      setPage(0);
      setTotal(res.total);
      setQualifiedTotal(typeof res.qualifiedTotal === 'number' ? res.qualifiedTotal : null);
      setLeadsTruncated(res.truncated === true);
      rememberTags(res.leads);
    } catch (err: any) {
      setLeadsError(err?.message || 'Failed to load leads');
    } finally {
      setLeadsLoading(false);
    }
  }, [pageSize, serverFilter, rememberTags]);

  const loadMoreLeads = useCallback(async () => {
    setLoadingMore(true);
    setActionError(null);
    try {
      const nextPage = page + 1;
      const res = await fetchLeads(pageSize, nextPage * pageSize, serverFilter());
      setLeads(prev => {
        const seen = new Set(prev.map(l => l.sessionId));
        return [...prev, ...res.leads.filter(l => !seen.has(l.sessionId))];
      });
      setPage(nextPage);
      setTotal(res.total);
      setLeadsTruncated(res.truncated === true);
      rememberTags(res.leads);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to load more leads');
    } finally {
      setLoadingMore(false);
    }
  }, [page, pageSize, serverFilter, rememberTags]);

  // Team list for assignee names/initials and the assign select. A
  // failure only narrows assignment to me/unassigned — the board
  // itself still loads.
  useEffect(() => {
    let cancelled = false;
    apiClient.get<Array<{ userId?: string; id?: string; name?: string | null; email: string; role: string }> | { members: Array<{ userId?: string; id?: string; name?: string | null; email: string; role: string }> }>('/team/members')
      .then(res => {
        if (cancelled) return;
        const rows = Array.isArray(res) ? res : res.members || [];
        setMembers(rows
          .map(m => ({ userId: m.userId || m.id || '', name: m.name || null, email: m.email, role: m.role }))
          .filter(m => m.userId));
        setMembersError(false);
      })
      .catch(() => { if (!cancelled) setMembersError(true); });
    return () => { cancelled = true; };
  }, []);

  const loadBookings = useCallback(async () => {
    setBookingsLoading(true);
    setBookingsError(null);
    try {
      const res = await apiClient.get<{ bookings: BookingRequest[]; truncated?: boolean }>('/leads/bookings');
      setBookings(res.bookings || []);
      setBookingsTruncated(res.truncated === true);
      try {
        const queue = await apiClient.get<{ reminders: BookingReminder[]; deliveryNote: string; truncated?: boolean }>('/leads/bookings/reminders');
        setReminders(queue.reminders || []);
        setRemindersTruncated(queue.truncated === true);
        setReminderNote(queue.deliveryNote || null);
        setRemindersError(false);
      } catch {
        // Fasttrack: a failed reminders load read exactly like "no
        // reminders scheduled" and a stale note outlived the list.
        setReminders([]); setRemindersTruncated(false);
        setReminderNote(null); setRemindersError(true);
      }
    } catch (err: any) {
      setBookingsError(err?.message || 'Failed to load booking requests');
    } finally {
      setBookingsLoading(false);
    }
  }, []);

  useEffect(() => { loadLeads(); }, [loadLeads]);
  useEffect(() => { loadBookings(); }, [loadBookings]);

  const handleStage = async (leadId: string | undefined, stage: string) => {
    if (!leadId) return;
    setActionError(null);
    try {
      await updateLeadCrm(leadId, { stage });
      loadLeads();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update lead stage');
    }
  };

  // Detail-panel writes (stage/tags/assign/follow-up/note) go through
  // the same PATCH /leads/:id CRM fields; reload so the board, table
  // and open panel all show the saved state, never an optimistic guess.
  const handleLeadPatch = async (lead: LeadSummary, patch: LeadPatch) => {
    if (!lead.leadId) return;
    setActionError(null);
    try {
      await updateLeadCrm(lead.leadId, patch);
      // Reload every loaded page so a lead opened from Load-more
      // stays on the board (and its panel stays open) after saving.
      const rows: LeadSummary[] = [];
      for (let p = 0; p <= page; p++) {
        const res = await fetchLeads(pageSize, p * pageSize, serverFilter());
        rows.push(...res.leads);
        if (p === 0) {
          setTotal(res.total);
          setLeadsTruncated(res.truncated === true);
        }
      }
      setLeads(rows);
      rememberTags(rows);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update lead');
      throw err;
    }
  };

  const handleBookingStatus = async (booking: BookingRequest, status: BookingStatus) => {
    setBookingActionId(booking.id);
    setActionError(null);
    try {
      const timezone = status === 'confirmed'
        ? Intl.DateTimeFormat().resolvedOptions().timeZone
        : undefined;
      const res = await apiClient.patch<{ booking: BookingRequest }>(
        `/leads/bookings/${encodeURIComponent(booking.id)}`, { status, ...(timezone ? { timezone } : {}) });
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, ...res.booking } : b)));
      loadBookings();
    } catch (err: any) {
      setActionError(err?.message || `Failed to ${status === 'confirmed' ? 'confirm' : 'decline'} booking request`);
    } finally {
      setBookingActionId(null);
    }
  };


  const openReschedule = (booking: BookingRequest) => {
    setRescheduleId(booking.id);
    setRescheduleDate(booking.date || todayLocalIso());
    setRescheduleTime(booking.time || '');
    setRescheduleError(null);
    setBookingMessage(null);
  };

  const handleReschedule = async (booking: BookingRequest) => {
    const invalid = validateReschedule(booking, rescheduleDate, rescheduleTime, todayLocalIso(), new Date().toTimeString().slice(0, 5));
    if (invalid) { setRescheduleError(invalid); return; }
    setBookingActionId(booking.id);
    setRescheduleError(null);
    setActionError(null);
    try {
      const res = await apiClient.patch<{ booking: BookingRequest }>(
        `/leads/bookings/${encodeURIComponent(booking.id)}`,
        reschedulePayload(booking, rescheduleDate, rescheduleTime));
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, ...res.booking } : b)));
      setBookingMessage(rescheduleOutcomeMessage(
        res.booking, rescheduleDate, rescheduleTime, res.booking.visitorNotification));
      setRescheduleId(null);
      loadBookings();
    } catch (err: any) {
      // Keep the form open with the typed slot so staff can fix/retry;
      // the booking itself was not changed by a failed save.
      setRescheduleError(err?.message || 'Failed to reschedule — the booking was not changed. Try again.');
    } finally {
      setBookingActionId(null);
    }
  };

  const downloadIcs = async (path: string, filename: string) => {
    setActionError(null);
    setBookingMessage(null);
    try {
      // fetchWithAuth so the route's X-Scan-Truncated /
      // X-Calendar-Skipped headers reach the owner: a capped bulk
      // file or one leaving out dateless bookings must not pose as
      // complete (sup0632).
      // Bulk calendar file: opt out of the one-shot read bound
      // (lat0653) — a capped 50k-lead scan legitimately runs long.
      const res = await fetchWithAuth(`/api${path}`, undefined, { timeoutMs: null });
      const text = await res.text();
      if (!res.ok) {
        // fe1432: only the JSON error field (intended copy) may
        // surface; a raw non-JSON body stays out of the banner.
        let message = '';
        try { message = JSON.parse(text)?.error || ''; } catch { /* raw body withheld */ }
        throw new Error(message || `Request failed (${res.status})`);
      }
      const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.click();
      URL.revokeObjectURL(url);
      setBookingMessage(calendarResultMessage(kind === 'saas' ? 'demos' : 'bookings', {
        truncated: res.headers.get('x-scan-truncated'),
        skipped: res.headers.get('x-calendar-skipped'),
      }));
    } catch (err: any) {
      setActionError(err?.message || 'Failed to download calendar file');
    }
  };

  const handleRecordRevenue = async () => {
    const amount = Number(revenueAmount);
    if (!revenueLeadId) { setRevenueMessage('Pick a lead first.'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { setRevenueMessage('Enter an amount greater than 0.'); return; }
    if (!/^[A-Za-z]{3}$/.test(revenueCurrency.trim())) { setRevenueMessage('Currency must be a 3-letter code, e.g. USD.'); return; }
    setRevenueSaving(true); setRevenueMessage(null);
    try {
      await apiClient.patch(`/leads/${encodeURIComponent(revenueLeadId)}`, {
        revenue: { amount, currency: revenueCurrency.trim().toUpperCase() },
      });
      setRevenueMessage(`Recorded. It now counts under Results as a recorded ${recordedDealNoun(kind, 1)}.`);
      setRevenueAmount('');
    } catch (err: any) {
      setRevenueMessage(err?.message || 'Failed to record revenue');
    } finally { setRevenueSaving(false); }
  };

  const handleSetExpectedValue = async () => {
    const amount = Number(revenueAmount);
    if (!revenueLeadId) { setRevenueMessage('Pick a lead first.'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { setRevenueMessage('Enter an amount greater than 0.'); return; }
    if (!/^[A-Za-z]{3}$/.test(revenueCurrency.trim())) { setRevenueMessage('Currency must be a 3-letter code, e.g. USD.'); return; }
    setRevenueSaving(true); setRevenueMessage(null);
    try {
      await apiClient.patch(`/leads/${encodeURIComponent(revenueLeadId)}`, {
        expectedValue: { amount, currency: revenueCurrency.trim().toUpperCase() },
      });
      setRevenueMessage('Expected value saved. It shows as a team estimate, never as recorded revenue.');
      setRevenueAmount('');
      loadLeads();
    } catch (err: any) {
      setRevenueMessage(err?.message || 'Failed to save expected value');
    } finally { setRevenueSaving(false); }
  };

  // Bulk export is admin/owner-only server-side (visitor PII); the
  // button follows the same gate so staff never hit a dead 403.
  const handleExportLeads = async () => {
    setExporting(true);
    setActionError(null);
    try {
      setBookingMessage(await downloadDashboardExport('leads'));
    } catch (err: any) {
      setActionError(err?.message || 'Failed to export leads');
    } finally {
      setExporting(false);
    }
  };

  // A filter that matches nothing is not "no leads yet": the owner may
  // have plenty of leads outside this stage/overdue view.
  const leadsFiltered = stageFilter !== '' || overdueOnly;
  const boardFiltered = leadsFiltered || search.trim() !== '' || tagFilter !== ''
    || assignedFilter !== '' || followUpFilter !== 'any';
  const now = new Date();
  const visibleLeads = filterBoardLeads(leads, {
    search, stage: stageFilter, followUp: followUpFilter,
  }, now);
  const pipelineGroups = groupByColumn(visibleLeads);
  const selectedLead = selectedSessionId
    ? leads.find(l => l.sessionId === selectedSessionId) || null
    : null;
  const contactsShown = contactsExpanded ? visibleLeads : visibleLeads.slice(0, 50);
  const clearBoardFilters = () => {
    setSearch(''); setStageFilter(''); setTagFilter(''); setAssignedFilter('');
    setFollowUpFilter('any'); setOverdueOnly(false);
  };

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title={customersLabel(kind, bookingVisible)}
          sub={`${total} ${isStore ? `customer${total === 1 ? '' : 's'}` : `lead${total === 1 ? '' : 's'}`} across 5 stages${qualifiedTotal !== null ? ` · ${qualifiedTotal} ready to contact` : ''}${bookingVisible ? ` — ${bookingRequestsLabel(kind).toLowerCase()} and follow-ups in one place.` : ''}`}
          actions={(
            <span className="flex flex-wrap items-center gap-2">
              {/* No staff create-contact endpoint exists yet (POST /leads
                  is the public capture route) — honest disabled state
                  instead of a button that invents a contact. The reason
                  is visible text, not a title tooltip: a disabled button
                  cannot take focus and touch never shows title. */}
              <span className="flex flex-col items-start gap-1">
                <DashButton
                  disabled
                  title="Adding contacts manually is not connected yet — contacts appear here when someone leaves their details in chat."
                >
                  Add contact
                </DashButton>
                <span className="max-w-64 text-xs text-white/70">
                  Adding contacts manually is not connected yet — contacts appear here when someone leaves their details in chat.
                </span>
              </span>
              {canExportDashboardData(user?.role) && (
                <DashButton variant="ghost" disabled={exporting} onClick={handleExportLeads}>
                  {exporting ? 'Exporting…' : 'Export CSV'}
                </DashButton>
              )}
            </span>
          )}
        />


        {leadsTruncated && !leadsLoading && !leadsError && (
          <div role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm text-foreground">
            This filtered list covers your newest leads only — older matches past the scan limit are not included, so the count above is not the full total.
          </div>
        )}
        {actionError && (
          <div role="alert" className="rounded-2xl border border-error-500/50 bg-error-300/20 px-4 py-3 text-sm font-medium text-error-500">
            {actionError}
          </div>
        )}
        {bookingMessage && (
          <div role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm text-foreground">
            {bookingMessage}
          </div>
        )}

        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-bold tracking-tight">CRM</h2>
            <span className="text-xs tabular-nums text-muted-foreground">
              {visibleLeads.length} shown{boardFiltered ? ' with these filters' : ''}
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="min-w-52 flex-1">
              <span className="sr-only">Search name, email or tag</span>
              <input
                type="search"
                placeholder="Search name, email or tag"
                className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Stage
              <select
                aria-label="Stage filter"
                className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                value={stageFilter}
                onChange={e => setStageFilter(e.target.value)}
              >
                <option value="">Stage: all</option>
                <option value="new">New</option>
                <option value="contacted">Contacted</option>
                <option value="qualified">Qualified</option>
                <option value="proposal">Proposal sent</option>
                <option value="won">Won</option>
                <option value="lost">Lost</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Tag
              <select
                aria-label="Tag filter"
                className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                value={tagFilter}
                onChange={e => setTagFilter(e.target.value)}
              >
                <option value="">Tag: all</option>
                {seenTags.map(tag => (
                  <option key={tag} value={tag} dir="auto">{tag}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Assigned to
              <select
                aria-label="Assigned to filter"
                className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                value={assignedFilter}
                onChange={e => setAssignedFilter(e.target.value)}
              >
                <option value="">Assigned to: anyone</option>
                <option value="me">Assigned to me</option>
                <option value="unassigned">Unassigned</option>
                {members.map(m => (
                  <option key={m.userId} value={m.userId} dir="auto">{m.name || m.email}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Follow-up
              <select
                aria-label="Follow-up filter"
                className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                value={followUpFilter}
                onChange={e => {
                  const value = e.target.value as FollowUpFilter;
                  setFollowUpFilter(value);
                  setOverdueOnly(value === 'overdue');
                }}
              >
                <option value="any">Follow-up: any</option>
                <option value="overdue">Overdue follow-ups only</option>
                <option value="today">Due today</option>
                <option value="upcoming">Upcoming</option>
                <option value="none">No follow-up set</option>
              </select>
            </label>
            {boardFiltered && (
              <DashButton variant="ghost" size="sm" onClick={clearBoardFilters}>Clear filters</DashButton>
            )}
          </div>

          {total > leads.length && !leadsLoading && !leadsError && (
            <p role="status" className="mt-3 rounded-2xl border border-hairline bg-ember-soft px-3 py-2 text-xs text-foreground">
              Showing the newest {leads.length} of {total} {isStore ? 'customers' : 'leads'}.
              Search, stage and due-today/upcoming filters apply to these;
              tag, assigned and overdue filters search everyone. Use Load more below to bring in older {isStore ? 'customers' : 'leads'}.
            </p>
          )}

          <div className="mt-4">
            {leadsLoading ? (
              <div className="space-y-3" aria-label="Loading leads">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-16 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" />
                ))}
              </div>
            ) : leadsError ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center">
                <AlertTriangle className="size-8 text-error-500" />
                <p className="text-sm text-muted-foreground">Could not load leads: {leadsError}</p>
                <DashButton variant="ghost" onClick={loadLeads}>Retry</DashButton>
              </div>
            ) : visibleLeads.length === 0 ? (
              <EmptyState
                icon={<Users className="size-6" />}
                title={boardFiltered
                  ? `No ${isStore ? 'customers' : 'leads'} match these filters`
                  : isStore ? 'No customers yet' : 'No leads yet'}
                body={boardFiltered
                  ? 'Nobody matches this search, stage, tag, assignment or follow-up view right now. Clear the filters to see everyone who has left their details.'
                  : 'People who share their details in chat will appear here, with how interested they seem and when to follow up. If you expected someone, check chat is live on your website.'}
                actions={boardFiltered ? (
                  <>
                    <DashButton onClick={clearBoardFilters}>
                      Clear filters
                    </DashButton>
                    <DashButton variant="ghost" onClick={() => navigate('/dashboard/widget')}>Check website chat</DashButton>
                  </>
                ) : (
                  <>
                    <DashButton onClick={() => navigate('/dashboard/widget')}>Check website chat</DashButton>
                    <DashButton variant="ghost" onClick={() => navigate('/dashboard/onboarding')}>Continue setup</DashButton>
                  </>
                )}
              />
            ) : (
              <>
                <PipelineBoard
                  groups={pipelineGroups}
                  members={members}
                  now={now}
                  peopleLabel={isStore ? 'customers' : 'leads'}
                  onOpen={lead => setSelectedSessionId(lead.sessionId)}
                />
                <MobilePipeline
                  groups={pipelineGroups}
                  members={members}
                  now={now}
                  peopleLabel={isStore ? 'customers' : 'leads'}
                  stage={stageFilter}
                  onStage={setStageFilter}
                  onOpen={lead => setSelectedSessionId(lead.sessionId)}
                />

                <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold tracking-tight">Contacts</h3>
                  {visibleLeads.length > 50 && (
                    <button
                      type="button"
                      onClick={() => setContactsExpanded(v => !v)}
                      className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      {contactsExpanded ? 'Show fewer' : `View all ${visibleLeads.length}`}
                    </button>
                  )}
                </div>

                {/* Mobile contact cards */}
                <div className="mt-3 space-y-3 md:hidden">
                  {contactsShown.map(lead => (
                    <div key={lead.sessionId} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <Link
                            to={`/dashboard/conversations/${lead.sessionId}`}
                            className="rounded text-sm font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            <bdi>{lead.name || lead.company || 'Unnamed lead'}</bdi>
                          </Link>
                          <p className="font-mono text-xs text-muted-foreground">{lead.turnCount} messages</p>
                        </div>
                        <Badge variant={statusVariant(lead.status || 'new')} size="sm">{plainStatus(lead.status || 'new')}</Badge>
                      </div>
                      <div className="mt-2 text-xs">
                        {lead.email ? (
                          <a href={safeMailtoHref(lead.email)} className="block break-all rounded py-0.5 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{lead.email}</a>
                        ) : (
                          <span className="block text-muted-foreground">No email</span>
                        )}
                        {lead.phone ? (
                          <a href={safeTelHref(lead.phone)} className="block rounded py-0.5 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{lead.phone}</a>
                        ) : (
                          <span className="block text-muted-foreground">No phone</span>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        <Badge variant="info" size="sm">{plainWords(lead.persona)}</Badge>
                        <Badge variant={qualificationVariant(lead.qualificationStatus)} size="sm">{plainQualification(lead.qualificationStatus)}</Badge>
                        {lead.buyingIntentDetected && <span className="text-xs font-semibold text-success-500">{intentLabel(kind)}</span>}
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <dt className="font-medium text-muted-foreground">Stage</dt>
                          <dd className="mt-0.5 text-foreground">{stageLabel(lead.crm?.stage)} · {plainStage(lead.funnelStage, kind)}</dd>
                        </div>
                        <div>
                          <dt className="font-medium text-muted-foreground">Interest / value</dt>
                          <dd className="mt-0.5 text-foreground">
                            AI {lead.scoring ? lead.scoring.decayedScore : lead.leadScore}
                            {lead.scoring?.value ? ` · ${formatMoney(lead.scoring.value.amount, lead.scoring.value.currency)} ${lead.scoring.value.basis === 'recorded_revenue' ? 'recorded' : 'expected'}` : ' · No value recorded'}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-medium text-muted-foreground">Assigned to</dt>
                          <dd className="mt-0.5 break-all text-foreground">{assigneeLabel(lead, members) || lead.owner || 'Unassigned'}</dd>
                        </div>
                        <div>
                          <dt className="font-medium text-muted-foreground">Follow-up</dt>
                          <dd className={`mt-0.5 ${followUpState(lead, now) === 'overdue' ? 'font-semibold text-error-500' : 'text-foreground'}`}>
                            {followUpLabel(lead.crm?.nextFollowUpAt, now) || 'None'}
                          </dd>
                        </div>
                      </dl>
                      <ScoreReasons reasons={lead.scoring?.reasons} className="mt-2 text-xs text-muted-foreground" />
                      <div className="mt-3 flex gap-2">
                        <label className="sr-only" htmlFor={`stage-mobile-${lead.sessionId}`}>Stage for {lead.name || lead.company || 'lead'}</label>
                        <select
                          id={`stage-mobile-${lead.sessionId}`}
                          className="min-h-11 flex-1 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                          value={lead.crm?.stage || 'new'}
                          onChange={e => handleStage(lead.leadId, e.target.value)}
                        >
                          <option value="new">New</option>
                          <option value="contacted">Contacted</option>
                          <option value="qualified">Qualified</option>
                          <option value="proposal">Proposal sent</option>
                          <option value="won">Won</option>
                          <option value="lost">Lost</option>
                        </select>
                        <DashButton variant="ghost" onClick={() => setSelectedSessionId(lead.sessionId)}>Details</DashButton>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-3 hidden overflow-x-auto md:block">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-hairline">
                        <th className="text-start py-2 font-medium text-muted-foreground">Name</th>
                        <th className="text-start py-2 font-medium text-muted-foreground">Email</th>
                        <th className="text-start py-2 font-medium text-muted-foreground">Stage</th>
                        <th className="text-start py-2 font-medium text-muted-foreground">Tag</th>
                        <th className="text-start py-2 font-medium text-muted-foreground">Follow-up</th>
                        <th className="text-start py-2 font-medium text-muted-foreground">Owner</th>
                        <th className="text-start py-2 font-medium text-muted-foreground">Interest / value</th>
                        <th className="text-right py-2 font-medium text-muted-foreground">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {contactsShown.map(lead => (
                        <tr
                          key={lead.sessionId}
                          className="cursor-pointer border-b border-hairline hover:bg-surface-2/60"
                          onClick={() => setSelectedSessionId(lead.sessionId)}
                        >
                          <td className="py-3 text-foreground">
                            <Link
                              to={`/dashboard/conversations/${lead.sessionId}`}
                              onClick={e => e.stopPropagation()}
                              className="rounded font-medium hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              <bdi>{lead.name || lead.company || 'Unnamed lead'}</bdi>
                            </Link>
                            <div className="text-xs text-muted-foreground">
                              {plainWords(lead.persona)} · {plainStage(lead.funnelStage, kind)} · {lead.turnCount} messages
                              {lead.buyingIntentDetected ? ` · ${intentLabel(kind)}` : ''}
                            </div>
                            <ScoreReasons reasons={lead.scoring?.reasons} className="max-w-[240px] text-xs text-muted-foreground" />
                          </td>
                          <td className="py-3 text-foreground/80">
                            {lead.email ? (
                              <a href={safeMailtoHref(lead.email)} className="block break-all hover:underline" onClick={e => e.stopPropagation()}>{lead.email}</a>
                            ) : (
                              <span className="block text-muted-foreground">No email</span>
                            )}
                            {lead.phone ? (
                              <a href={safeTelHref(lead.phone)} className="flex min-h-6 items-center text-xs text-muted-foreground hover:underline" onClick={e => e.stopPropagation()}>{lead.phone}</a>
                            ) : (
                              <span className="block text-xs text-muted-foreground">No phone</span>
                            )}
                          </td>
                          <td className="py-3">
                            <Badge variant={statusVariant(lead.status || 'new')} size="sm">{stageLabel(lead.crm?.stage)}</Badge>
                            <div className="mt-1">
                              <Badge variant={qualificationVariant(lead.qualificationStatus)} size="sm">{plainQualification(lead.qualificationStatus)}</Badge>
                            </div>
                          </td>
                          <td className="py-3 text-foreground/80">
                            {lead.crm?.tags?.length ? lead.crm.tags.map((tag, i) => (
                              <span key={i} className="mb-1 me-1 inline-flex rounded-full bg-ember-soft px-2 py-0.5 text-[11px] font-semibold text-foreground/80">
                                <bdi>{tag}</bdi>
                              </span>
                            )) : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className={`py-3 ${followUpState(lead, now) === 'overdue' ? 'font-semibold text-error-500' : 'text-foreground/80'}`}>
                            {followUpLabel(lead.crm?.nextFollowUpAt, now) || 'None'}
                          </td>
                          <td className="py-3 text-foreground/80">
                            {assigneeLabel(lead, members) || lead.owner || 'Unassigned'}
                          </td>
                          <td
                            className="py-3 text-foreground/80"
                            title={lead.scoring ? lead.scoring.reasons.map((reason) => `\u2068${reason}\u2069`).join(' · ') : undefined}
                          >
                            <div className="font-medium">
                              AI {lead.scoring ? lead.scoring.decayedScore : lead.leadScore}
                              {lead.scoring && lead.scoring.decayedScore !== lead.scoring.score
                                ? <span className="text-xs text-muted-foreground"> (was {lead.scoring.score}, quiet for {lead.scoring.daysSinceActivity} days)</span>
                                : null}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {lead.scoring?.value
                                ? `${formatMoney(lead.scoring.value.amount, lead.scoring.value.currency)} ${lead.scoring.value.basis === 'recorded_revenue' ? 'recorded' : 'expected'}`
                                : 'No value recorded'}
                            </div>
                          </td>
                          <td className="py-3 text-right">
                            <div className="flex justify-end gap-1" onClick={e => e.stopPropagation()}>
                              <select
                                aria-label={`Stage for \u2068${lead.name || lead.company || 'lead'}\u2069`}
                                className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                                value={lead.crm?.stage || 'new'}
                                onChange={e => handleStage(lead.leadId, e.target.value)}
                              >
                                <option value="new">New</option>
                                <option value="contacted">Contacted</option>
                                <option value="qualified">Qualified</option>
                                <option value="proposal">Proposal sent</option>
                                <option value="won">Won</option>
                                <option value="lost">Lost</option>
                              </select>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!contactsExpanded && visibleLeads.length > 50 && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Showing 50 of {visibleLeads.length} contacts — View all above for the rest.
                  </p>
                )}
              </>
            )}

            {leads.length < total && !leadsLoading && !leadsError && (
              <div className="mt-4 flex justify-center">
                <DashButton variant="ghost" disabled={loadingMore} onClick={loadMoreLeads}>
                  {loadingMore ? 'Loading…' : `Load more (${leads.length} of ${total} loaded)`}
                </DashButton>
              </div>
            )}
          </div>
        </Panel>

        {selectedLead && (
          <LeadDetailPanel
            lead={selectedLead}
            members={members}
            membersError={membersError}
            now={now}
            onClose={() => setSelectedSessionId(null)}
            onPatch={handleLeadPatch}
          />
        )}

        {bookingVisible && (
        <Panel>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-bold tracking-tight">{bookingRequestsLabel(kind)}</h2>
              <DashButton
                variant="ghost"
                onClick={() => downloadIcs('/leads/bookings/calendar.ics?status=confirmed', 'burflow-bookings.ics')}
              >
                Download confirmed {kind === 'saas' ? 'demos' : 'bookings'} (calendar file)
              </DashButton>
            </div>
            <div className="mt-3">
            <p className="text-sm text-muted-foreground mb-3">
              Requests from your website chat. Each one still needs your team to confirm with the visitor — nothing here is confirmed automatically.
              Confirming uses your browser timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone}) for the calendar file and reminders — check it matches the visitor's.
            </p>
            {bookingsTruncated && (
              <div role="status" className="mb-3 rounded-2xl border border-hairline bg-ember-soft px-3 py-2 text-xs text-foreground">
                Showing requests from your most recent leads only — older requests past the scan limit are not included in this list.
              </div>
            )}
            {remindersError && (
              <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-hairline bg-ember-soft px-3 py-2 text-xs text-foreground">
                <span>Reminders could not be loaded — this does not mean none are scheduled.</span>
                <DashButton variant="ghost" size="sm" onClick={loadBookings}>Retry</DashButton>
              </div>
            )}
            {(reminders.length > 0 || remindersTruncated) && (
              <div className="mb-3 rounded-2xl border border-hairline bg-surface-2/60 px-3 py-2 text-xs text-foreground/80">
                <span className="font-medium text-foreground">Reminders ({remindersTruncated ? `at least ${reminders.length}` : reminders.length}):</span>{' '}
                {reminders.slice(0, 4).map(r => `${r.offsetMinutes >= 60 ? `${r.offsetMinutes / 60} hours` : `${r.offsetMinutes} minutes`} before, due ${r.dueAtUtc ? new Date(r.dueAtUtc).toLocaleString() : `${r.dueLocal.replace('T', ' ')} (no timezone)`} by ${plainWords(r.channel).toLowerCase()} — ${plainReminderStatus(r.status)}`).join(' \u00b7 ')}
                {reminders.length > 4 ? ` \u00b7 +${reminders.length - 4} more` : ''}
                {remindersTruncated && (
                  <span className="block mt-1">This reminder list covers your newest leads only — older reminders past the scan limit are not included.</span>
                )}
                {reminderNote && <span className="block mt-1">{reminderNote}</span>}
              </div>
            )}
            {bookingsLoading ? (
              <div className="space-y-3" aria-label={`Loading ${bookingRequestsLabel(kind).toLowerCase()}`}>
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-16 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" />
                ))}
              </div>
            ) : bookingsError ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-8 text-center">
                <AlertTriangle className="size-8 text-error-500" />
                <p className="text-sm text-muted-foreground">Could not load {bookingRequestsLabel(kind).toLowerCase()}: {bookingsError}</p>
                <DashButton variant="ghost" onClick={loadBookings}>Retry</DashButton>
              </div>
            ) : bookings.length === 0 ? (
              <EmptyState
                icon={<CalendarClock className="size-6" />}
                title={`No ${bookingRequestsLabel(kind).toLowerCase()} yet`}
                body={kind === 'saas'
                  ? 'Demo requests from your website chat will appear here for your team to confirm.'
                  : kind === 'booking'
                    ? 'Booking requests from your website chat will appear here for your team to confirm.'
                    : 'Requests from your website chat will appear here for your team to confirm.'}
                actions={<DashButton onClick={() => navigate('/dashboard/widget')}>Check website chat</DashButton>}
              />
            ) : (
              <>
              {/* Mobile booking cards */}
              <div className="space-y-3 md:hidden">
                {bookings.map(booking => {
                  const badge = BOOKING_BADGE[booking.status] || BOOKING_BADGE.requested;
                  const busy = bookingActionId === booking.id;
                  return (
                    <div key={booking.id} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold capitalize text-foreground">{plainWords(booking.kind || 'Booking')} — {booking.name || '—'}</p>
                          <ContactLinks booking={booking} />
                        </div>
                        <Badge variant={badge.variant} size="sm">{badge.label}</Badge>
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <dt className="font-medium text-muted-foreground">Preferred</dt>
                          <dd className="mt-0.5 text-foreground">{booking.date || '—'}{booking.time ? ` at ${booking.time}` : ''}</dd>
                        </div>
                        <div>
                          <dt className="font-medium text-muted-foreground">Service</dt>
                          <dd className="mt-0.5 text-foreground">{booking.service || '—'}{booking.partySize ? ` · Party of ${booking.partySize}` : ''}</dd>
                        </div>
                      </dl>
                      {booking.qualification && Object.entries(booking.qualification).filter(([k, v]) => v && !(k === 'notes' && v === 'skipped')).length > 0 && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {formatQualification(booking.qualification)}
                        </p>
                      )}
                      <BookingActions
                        booking={booking}
                        busy={busy}
                        rescheduleOpen={rescheduleId === booking.id}
                        onStatus={handleBookingStatus}
                        onToggleReschedule={() => (rescheduleId === booking.id ? setRescheduleId(null) : openReschedule(booking))}
                        onDownloadIcs={() => downloadIcs(`/leads/bookings/${encodeURIComponent(booking.id)}/calendar.ics`, `burflow-booking-${booking.id}.ics`)}
                      />
                      {rescheduleId === booking.id && canReschedule(booking) && (
                        <RescheduleForm
                          booking={booking}
                          busy={busy}
                          date={rescheduleDate}
                          time={rescheduleTime}
                          error={rescheduleError}
                          onDate={setRescheduleDate}
                          onTime={setRescheduleTime}
                          onSave={() => handleReschedule(booking)}
                          onCancel={() => setRescheduleId(null)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-hairline">
                      <th className="text-start py-2 font-medium text-muted-foreground">Request</th>
                      <th className="text-start py-2 font-medium text-muted-foreground">Visitor</th>
                      <th className="text-start py-2 font-medium text-muted-foreground">Preferred</th>
                      <th className="text-start py-2 font-medium text-muted-foreground">Service</th>
                      {shouldShowPartyColumn(bookings) && <th className="text-start py-2 font-medium text-muted-foreground">Party</th>}
                      <th className="text-start py-2 font-medium text-muted-foreground">Status</th>
                      <th className="text-right py-2 font-medium text-muted-foreground">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map(booking => {
                      const badge = BOOKING_BADGE[booking.status] || BOOKING_BADGE.requested;
                      const busy = bookingActionId === booking.id;
                      return (
                        <Fragment key={booking.id}>
                        <tr className="border-b border-hairline">
                          <td className="py-3 text-foreground">{plainWords(booking.kind || 'Booking')}</td>
                          <td className="py-3 text-foreground/80">
                            <div className="font-medium">{booking.name || '—'}</div>
                            <ContactLinks booking={booking} />
                          </td>
                          <td className="py-3 text-foreground/80">{booking.date || '—'}{booking.time ? ` at ${booking.time}` : ''}</td>
                          <td className="py-3 text-foreground/80">
                            <div>{booking.service || '—'}</div>
                            {booking.qualification && Object.entries(booking.qualification).filter(([k, v]) => v && !(k === 'notes' && v === 'skipped')).length > 0 && (
                              <div className="text-xs text-muted-foreground">
                                {formatQualification(booking.qualification)}
                              </div>
                            )}
                          </td>
                          {shouldShowPartyColumn(bookings) && <td className="py-3 text-foreground/80">{booking.partySize ? `Party of ${booking.partySize}` : '—'}</td>}
                          <td className="py-3"><Badge variant={badge.variant} size="sm">{badge.label}</Badge></td>
                          <td className="py-3">
                            <BookingActions
                              booking={booking}
                              busy={busy}
                              rescheduleOpen={rescheduleId === booking.id}
                              onStatus={handleBookingStatus}
                              onToggleReschedule={() => (rescheduleId === booking.id ? setRescheduleId(null) : openReschedule(booking))}
                              onDownloadIcs={() => downloadIcs(`/leads/bookings/${encodeURIComponent(booking.id)}/calendar.ics`, `burflow-booking-${booking.id}.ics`)}
                            />
                          </td>
                        </tr>
                        {rescheduleId === booking.id && canReschedule(booking) && (
                          <tr className="border-b border-hairline">
                            <td colSpan={shouldShowPartyColumn(bookings) ? 7 : 6} className="px-3 py-3">
                              <RescheduleForm
                                booking={booking}
                                busy={busy}
                                date={rescheduleDate}
                                time={rescheduleTime}
                                error={rescheduleError}
                                onDate={setRescheduleDate}
                                onTime={setRescheduleTime}
                                onSave={() => handleReschedule(booking)}
                                onCancel={() => setRescheduleId(null)}
                              />
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </div>
              </>
            )}
            </div>
        </Panel>
        )}

        <Panel>
          <h2 className="text-[15px] font-bold tracking-tight">{recordDealActionLabel(kind)}</h2>
          <div className="mt-3">
            <p className="text-sm text-muted-foreground mb-3">
              When a lead turns into a {recordedDealNoun(kind, 1)}, record the value here. Only recorded values count under Results. You can also set an expected value for open leads — it is labelled as an estimate and never counts as a {recordedDealNoun(kind, 1)}.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-foreground/80">
                Lead
                <select
                  className="mt-1 block min-h-11 min-w-52 rounded-full border border-hairline bg-surface px-4 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  value={revenueLeadId}
                  onChange={e => setRevenueLeadId(e.target.value)}
                >
                  <option value="">Select a lead\u2026</option>
                  {leads.filter(l => l.leadId).map(l => (
                    <option key={l.leadId} value={l.leadId} dir="auto">{l.name || l.email || l.sessionId.slice(0, 8)}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-foreground/80">
                Amount
                <input
                  className="mt-1 block min-h-11 w-32 rounded-full border border-hairline bg-surface px-4 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  inputMode="decimal" placeholder="2500" value={revenueAmount}
                  onChange={e => setRevenueAmount(e.target.value)}
                />
              </label>
              <label className="text-xs text-foreground/80">
                Currency
                <input
                  className="mt-1 block min-h-11 w-20 rounded-full border border-hairline bg-surface px-4 text-sm uppercase text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  maxLength={3} value={revenueCurrency}
                  onChange={e => setRevenueCurrency(e.target.value)}
                />
              </label>
              <DashButton disabled={revenueSaving} onClick={handleRecordRevenue}>
                {revenueSaving ? 'Saving\u2026' : 'Record revenue'}
              </DashButton>
              <DashButton variant="ghost" disabled={revenueSaving} onClick={handleSetExpectedValue}>
                Set expected value
              </DashButton>
            </div>
            {leads.length > 0 && leads.every(l => !l.leadId) && (
              <p className="mt-2 text-xs text-muted-foreground">No leads on this page can be selected yet.</p>
            )}
            {revenueMessage && <p className="mt-2 text-xs text-foreground/80" role="status">{revenueMessage}</p>}
          </div>
        </Panel>

      </div>
    </DashboardLayout>
  );
}
