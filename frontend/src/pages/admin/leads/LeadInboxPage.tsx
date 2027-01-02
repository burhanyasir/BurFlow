import { useState, useEffect, useCallback, Fragment } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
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
  const [searchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get('view') === 'orders') navigate('/dashboard/requests', { replace: true });
  }, [searchParams, navigate]);
  const [viewMode, setViewMode] = useState<'action' | 'pipeline'>('action');
  const [groupShown, setGroupShown] = useState<Record<string, number>>({});
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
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
  // Bookings/demos live on /dashboard/requests now; Leads no longer loads them.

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
  // No-mess action list: actionable = email or phone. Sort overdue
  // first, then score, then most recently updated.
  const hasContact = (l: LeadSummary) => !!(l.email || l.phone);
  const isClosed = (l: LeadSummary) => ['won', 'lost'].includes(l.crm?.stage || '');
  const isReady = (l: LeadSummary) => l.crm?.stage === 'qualified' || l.crm?.stage === 'proposal'
    || l.qualificationStatus === 'sales_qualified';
  const sortAction = (rows: LeadSummary[]) => [...rows].sort((a, b) => {
    const oa = followUpState(a, now) === 'overdue' ? 0 : 1;
    const ob = followUpState(b, now) === 'overdue' ? 0 : 1;
    if (oa !== ob) return oa - ob;
    const sa = a.scoring?.decayedScore ?? a.leadScore ?? 0;
    const sb = b.scoring?.decayedScore ?? b.leadScore ?? 0;
    if (sb !== sa) return sb - sa;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
  const openLeads = visibleLeads.filter(l => !isClosed(l));
  const needsNow = sortAction(openLeads.filter(l => hasContact(l)
    && (followUpState(l, now) === 'overdue' || followUpState(l, now) === 'today')));
  const readyGroup = sortAction(openLeads.filter(l => hasContact(l) && !needsNow.includes(l) && isReady(l)));
  const contactGroup = sortAction(openLeads.filter(l => hasContact(l) && !needsNow.includes(l) && !readyGroup.includes(l)));
  const unnamed = sortAction(openLeads.filter(l => !hasContact(l) && !l.name && !l.company));
  const chattedNoContact = sortAction(openLeads.filter(l => !hasContact(l) && (l.name || l.company)));
  const closedGroup = sortAction(visibleLeads.filter(isClosed));
  const summaryCards = [
    { label: 'Ready to contact', value: readyGroup.length + needsNow.filter(isReady).length },
    { label: 'Overdue follow-ups', value: openLeads.filter(l => followUpState(l, now) === 'overdue').length },
    { label: 'With contact details', value: openLeads.filter(hasContact).length },
    { label: 'No contact details yet', value: openLeads.filter(l => !hasContact(l)).length },
  ];
  const leadRow = (lead: LeadSummary, compact = false) => {
    const mailto = lead.email ? safeMailtoHref(lead.email) : null;
    const tel = lead.phone ? safeTelHref(lead.phone) : null;
    const overdue = followUpState(lead, now) === 'overdue';
    return (
      <li key={lead.sessionId} className={compact
        ? 'flex flex-wrap items-center justify-between gap-2 border-b border-hairline py-2 last:border-0'
        : 'rounded-2xl border border-hairline bg-surface-2/60 p-4'}>
        <div className="min-w-0">
          <p className="font-semibold text-foreground">
            <bdi>{lead.name || lead.company || lead.email || lead.phone || 'Visitor'}</bdi>
            {overdue && <span className="ms-2 text-xs font-bold text-error-500">Overdue</span>}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {[plainStage(lead.funnelStage, kind), lead.crm?.stage ? stageLabel(lead.crm.stage) : null,
              `Score ${Math.round(lead.scoring?.decayedScore ?? lead.leadScore ?? 0)}`,
              lead.crm?.nextFollowUpAt ? `Follow-up ${followUpLabel(lead.crm.nextFollowUpAt, now)}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
          {!compact && (lead.email || lead.phone) && (
            <p className="mt-0.5 truncate text-xs text-muted-foreground" dir="auto">{lead.email || lead.phone}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {tel && <a href={tel} className="inline-flex min-h-11 items-center rounded-full border border-hairline px-4 text-sm font-semibold">Call</a>}
          {mailto && <a href={mailto} className="inline-flex min-h-11 items-center rounded-full border border-hairline px-4 text-sm font-semibold">Email</a>}
          <button type="button" onClick={() => setSelectedSessionId(lead.sessionId)}
            className="inline-flex min-h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">
            Open chat
          </button>
        </div>
      </li>
    );
  };
  const actionGroup = (id: string, title: string, rows: LeadSummary[], collapsed = false, compact = false) => {
    if (rows.length === 0) return null;
    const shownCount = groupShown[id] ?? 10;
    const open = collapsed ? !!openGroups[id] : true;
    return (
      <section key={id} aria-label={title} className="mt-5">
        {collapsed ? (
          <button type="button" aria-expanded={open}
            onClick={() => setOpenGroups(g => ({ ...g, [id]: !g[id] }))}
            className="flex min-h-11 w-full items-center justify-between rounded-2xl border border-hairline bg-surface-2/60 px-4 text-start text-sm font-bold">
            {title} <span aria-hidden>{open ? '−' : '+'}</span>
          </button>
        ) : (
          <h3 className="text-sm font-bold tracking-tight">{title} <span className="text-muted-foreground">({rows.length})</span></h3>
        )}
        {open && (
          <>
            <ul className={compact ? 'mt-2 px-2' : 'mt-3 space-y-3'}>
              {rows.slice(0, shownCount).map(l => leadRow(l, compact))}
            </ul>
            {rows.length > shownCount && (
              <button type="button" onClick={() => setGroupShown(g => ({ ...g, [id]: shownCount + 10 }))}
                className="mt-2 inline-flex min-h-11 items-center px-2 text-sm font-semibold text-primary hover:underline">
                Show more ({rows.length - shownCount} more)
              </button>
            )}
          </>
        )}
      </section>
    );
  };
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

        {!leadsLoading && !leadsError && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Lead summary">
            {summaryCards.map(c => (
              <div key={c.label} className="rounded-2xl border border-hairline bg-surface p-4">
                <p className="text-2xl font-bold tabular-nums">{c.value}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{c.label}</p>
              </div>
            ))}
          </div>
        )}
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-bold tracking-tight">CRM</h2>
            <div className="flex rounded-full border border-hairline p-1" role="tablist" aria-label="Lead view">
              {(['action', 'pipeline'] as const).map(m => (
                <button key={m} type="button" role="tab" aria-selected={viewMode === m}
                  onClick={() => setViewMode(m)}
                  className={`min-h-11 rounded-full px-4 text-sm font-semibold ${viewMode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
                  {m === 'action' ? 'Action list' : 'Pipeline'}
                </button>
              ))}
            </div>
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
              viewMode === 'pipeline' ? (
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
                  {unnamed.length > 0 && actionGroup('unnamed-pipe',
                    `${unnamed.length} unnamed visitors — no contact details yet`, unnamed, true, true)}
                </>
              ) : (
                <div>
                  {actionGroup('needs', 'Needs you now', needsNow)}
                  {actionGroup('ready', 'Ready to contact', readyGroup)}
                  {actionGroup('contact', 'Has contact details', contactGroup)}
                  {needsNow.length + readyGroup.length + contactGroup.length === 0 && (
                    <p className="mt-4 text-sm text-muted-foreground">
                      Nobody you can contact directly yet — visitors below have not left contact details.
                    </p>
                  )}
                  {actionGroup('chatted', `Chatted, no contact details (${chattedNoContact.length})`, chattedNoContact, true, true)}
                  {actionGroup('unnamed',
                    `${unnamed.length} unnamed visitors — no contact details yet`, unnamed, true, true)}
                  {actionGroup('closed', `Closed (${closedGroup.length})`, closedGroup, true, true)}
                </div>
              )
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

      </div>
    </DashboardLayout>
  );
}
