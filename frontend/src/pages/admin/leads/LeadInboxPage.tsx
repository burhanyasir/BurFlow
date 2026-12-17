import { useState, useEffect, useCallback, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { Pagination } from '../../../components/ui/Pagination';
import { AppLayout } from '../../../layouts/AppLayout';
import { fetchLeads, updateLeadCrm } from '../../../hooks/useConversationIntelligence';
import { personaLabel, funnelLabel, statusLabel, statusVariant, qualificationLabel, qualificationVariant } from '../../../types/conversation-intelligence';
import type { SidebarItem } from '../../../layouts/Sidebar';
import type { LeadSummary } from '../../../types/conversation-intelligence';
import { apiClient } from '../../../lib/api-client';
import {
  canReschedule, validateReschedule, reschedulePayload,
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
  if (!email && !phone) return <div className="text-xs text-[var(--color-neutral-500)]">No contact</div>;
  return (
    <div className="text-xs">
      {email && <a href={`mailto:${email}`} className="block text-[var(--color-accent-600)] hover:underline">{email}</a>}
      {phone && <a href={`tel:${phone.replace(/[^+\d]/g, '')}`} className="block text-[var(--color-accent-600)] hover:underline">{phone}</a>}
    </div>
  );
}

const NAV_ITEMS: SidebarItem[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Leads', href: '/dashboard/leads', active: true },
  { label: 'Follow-ups', href: '/dashboard/followups' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Analytics', href: '/dashboard/analytics' },
  { label: 'Knowledge', href: '/dashboard/knowledge' },
  { label: 'Onboarding', href: '/dashboard/onboarding' },
];

export default function LeadInboxPage() {
  const navigate = useNavigate();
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
  const [bookingActionId, setBookingActionId] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [reminders, setReminders] = useState<BookingReminder[]>([]);
  const [reminderNote, setReminderNote] = useState<string | null>(null);
  const [revenueLeadId, setRevenueLeadId] = useState('');
  const [revenueAmount, setRevenueAmount] = useState('');
  const [revenueCurrency, setRevenueCurrency] = useState('USD');
  const [revenueSaving, setRevenueSaving] = useState(false);
  const [revenueMessage, setRevenueMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bookingMessage, setBookingMessage] = useState<string | null>(null);
  const [rescheduleId, setRescheduleId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const pageSize = 20;

  const loadLeads = useCallback(async () => {
    setLeadsLoading(true);
    setLeadsError(null);
    try {
      const res = await fetchLeads(pageSize, page * pageSize, { stage: stageFilter || undefined, overdue: overdueOnly });
      setLeads(res.leads);
      setTotal(res.total);
      setQualifiedTotal(typeof res.qualifiedTotal === 'number' ? res.qualifiedTotal : null);
    } catch (err: any) {
      setLeadsError(err?.message || 'Failed to load leads');
    } finally {
      setLeadsLoading(false);
    }
  }, [page, stageFilter, overdueOnly]);

  const loadBookings = useCallback(async () => {
    setBookingsLoading(true);
    setBookingsError(null);
    try {
      const res = await apiClient.get<{ bookings: BookingRequest[] }>('/leads/bookings');
      setBookings(res.bookings || []);
      try {
        const queue = await apiClient.get<{ reminders: BookingReminder[]; deliveryNote: string }>('/leads/bookings/reminders');
        setReminders(queue.reminders || []);
        setReminderNote(queue.deliveryNote || null);
      } catch { setReminders([]); }
    } catch (err: any) {
      setBookingsError(err?.message || 'Failed to load booking requests');
    } finally {
      setBookingsLoading(false);
    }
  }, []);

  useEffect(() => { loadLeads(); }, [loadLeads]);
  useEffect(() => { loadBookings(); }, [loadBookings]);

  const handleNavigate = (item: SidebarItem) => {
    if (item.href) navigate(item.href);
  };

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
    try {
      const text = await apiClient.getText(path);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.click();
      URL.revokeObjectURL(url);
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
      setRevenueMessage('Recorded. It now counts in Analytics \u2192 ROI centre as assisted revenue.');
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

  const totalPages = Math.ceil(total / pageSize);

  return (
    <AppLayout sidebarItems={NAV_ITEMS} onNavigate={handleNavigate} workspaceName="Conversation Engine">
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-bold text-[var(--color-neutral-900)]">Lead Inbox</h1>
          <p className="text-sm text-[var(--color-neutral-500)] mt-1">{total} leads{qualifiedTotal !== null ? ` · ${qualifiedTotal} qualified` : ''}</p>
        </div>


        {actionError && (
          <div role="alert" className="rounded-lg border border-[var(--color-error-500)] px-4 py-3 text-sm text-[var(--color-error-500)]">
            {actionError}
          </div>
        )}
        {bookingMessage && (
          <div role="status" className="rounded-lg border border-[var(--color-neutral-200)] px-4 py-3 text-sm text-[var(--color-neutral-700)]">
            {bookingMessage}
          </div>
        )}

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Booking requests</CardTitle>
              <button
                className="text-xs font-medium text-[var(--color-accent-600)] hover:underline"
                onClick={() => downloadIcs('/leads/bookings/calendar.ics?status=confirmed', 'burflow-bookings.ics')}
              >
                Download confirmed bookings (.ics)
              </button>
            </div>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-[var(--color-neutral-500)] mb-3">
              Requests from the website widget. Each one still needs your team to confirm with the visitor — nothing here is auto-confirmed.
              Confirming uses your browser timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone}) for the calendar file and reminder queue — check it matches the visitor's.
            </p>
            {reminders.length > 0 && (
              <div className="mb-3 rounded-lg border border-[var(--color-neutral-200)] px-3 py-2 text-xs text-[var(--color-neutral-600)]">
                <span className="font-medium text-[var(--color-neutral-800)]">Reminder queue ({reminders.length}):</span>{' '}
                {reminders.slice(0, 4).map(r => `${r.offsetMinutes >= 60 ? `${r.offsetMinutes / 60}h` : `${r.offsetMinutes}m`} before, due ${r.dueAtUtc ? new Date(r.dueAtUtc).toLocaleString() : `${r.dueLocal.replace('T', ' ')} (no timezone)`} via ${r.channel} — ${r.status}`).join(' \u00b7 ')}
                {reminders.length > 4 ? ` \u00b7 +${reminders.length - 4} more` : ''}
                {reminderNote && <span className="block mt-1">{reminderNote}</span>}
              </div>
            )}
            {bookingsLoading ? (
              <div className="space-y-3" aria-label="Loading booking requests">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-12 bg-[var(--color-neutral-50)] animate-pulse rounded-lg" />
                ))}
              </div>
            ) : bookingsError ? (
              <div role="alert" className="py-4 text-center">
                <p className="text-sm text-[var(--color-error-500)]">Could not load booking requests: {bookingsError}</p>
                <button className="mt-2 text-sm text-[var(--color-accent-600)] hover:underline" onClick={loadBookings}>Retry</button>
              </div>
            ) : bookings.length === 0 ? (
              <p className="text-sm text-[var(--color-neutral-500)] py-4 text-center">No booking requests yet. Demo, appointment, table, viewing and counselling requests will appear here.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-neutral-200)]">
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Request</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Visitor</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Preferred</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Service</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Party</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Status</th>
                      <th className="text-right py-2 font-medium text-[var(--color-neutral-500)]">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map(booking => {
                      const badge = BOOKING_BADGE[booking.status] || BOOKING_BADGE.requested;
                      const busy = bookingActionId === booking.id;
                      return (
                        <Fragment key={booking.id}>
                        <tr className="border-b border-[var(--color-neutral-100)]">
                          <td className="py-3 capitalize text-[var(--color-neutral-800)]">{booking.kind || 'Booking'}</td>
                          <td className="py-3 text-[var(--color-neutral-700)]">
                            <div className="font-medium">{booking.name || '—'}</div>
                            <ContactLinks booking={booking} />
                          </td>
                          <td className="py-3 text-[var(--color-neutral-700)]">{booking.date || '—'}{booking.time ? ` at ${booking.time}` : ''}</td>
                          <td className="py-3 text-[var(--color-neutral-700)]">
                            <div>{booking.service || '—'}</div>
                            {booking.qualification && Object.entries(booking.qualification).filter(([k, v]) => v && !(k === 'notes' && v === 'skipped')).length > 0 && (
                              <div className="text-xs text-[var(--color-neutral-500)]">
                                {Object.entries(booking.qualification).filter(([k, v]) => v && !(k === 'notes' && v === 'skipped')).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                              </div>
                            )}
                          </td>
                          <td className="py-3 text-[var(--color-neutral-700)]">{booking.partySize ? `Party of ${booking.partySize}` : '—'}</td>
                          <td className="py-3"><Badge variant={badge.variant} size="sm">{badge.label}</Badge></td>
                          <td className="py-3 text-right">
                            <div className="flex gap-2 justify-end">
                              {booking.status !== 'confirmed' && (
                                <button
                                  className="text-xs font-medium text-[var(--color-success-500)] hover:underline disabled:opacity-50"
                                  disabled={busy}
                                  onClick={() => handleBookingStatus(booking, 'confirmed')}
                                >
                                  {busy ? 'Saving…' : 'Confirm'}
                                </button>
                              )}
                              {booking.status !== 'declined' && (
                                <button
                                  className="text-xs font-medium text-[var(--color-error-500)] hover:underline disabled:opacity-50"
                                  disabled={busy}
                                  onClick={() => handleBookingStatus(booking, 'declined')}
                                >
                                  {busy ? 'Saving…' : 'Decline'}
                                </button>
                              )}
                              {canReschedule(booking) && (
                                <button
                                  className="text-xs font-medium text-[var(--color-accent-600)] hover:underline disabled:opacity-50"
                                  disabled={busy}
                                  aria-expanded={rescheduleId === booking.id}
                                  onClick={() => (rescheduleId === booking.id ? setRescheduleId(null) : openReschedule(booking))}
                                >
                                  Reschedule
                                </button>
                              )}
                              {booking.date && booking.time && (
                                <button
                                  className="text-xs text-[var(--color-accent-600)] hover:underline disabled:opacity-50"
                                  disabled={busy}
                                  onClick={() => downloadIcs(`/leads/bookings/${encodeURIComponent(booking.id)}/calendar.ics`, `burflow-booking-${booking.id}.ics`)}
                                >
                                  .ics
                                </button>
                              )}
                              {booking.status !== 'requested' && (
                                <button
                                  className="text-xs text-[var(--color-neutral-500)] hover:underline disabled:opacity-50"
                                  disabled={busy}
                                  onClick={() => handleBookingStatus(booking, 'requested')}
                                >
                                  Reopen
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {rescheduleId === booking.id && canReschedule(booking) && (
                          <tr className="border-b border-[var(--color-neutral-100)] bg-[var(--color-neutral-50)]">
                            <td colSpan={7} className="px-3 py-3">
                              <div className="flex flex-wrap items-end gap-3">
                                <label className="text-xs text-[var(--color-neutral-600)]">
                                  New date
                                  <input
                                    type="date"
                                    aria-label="New booking date"
                                    min={todayLocalIso()}
                                    className="mt-1 block min-h-11 rounded-md border border-[var(--color-neutral-300)] bg-white px-2 py-2 text-base sm:text-sm"
                                    value={rescheduleDate}
                                    onChange={e => setRescheduleDate(e.target.value)}
                                  />
                                </label>
                                <label className="text-xs text-[var(--color-neutral-600)]">
                                  New time{booking.timezone ? ` (${booking.timezone})` : ''}
                                  <input
                                    type="time"
                                    aria-label="New booking time"
                                    className="mt-1 block min-h-11 rounded-md border border-[var(--color-neutral-300)] bg-white px-2 py-2 text-base sm:text-sm"
                                    value={rescheduleTime}
                                    onChange={e => setRescheduleTime(e.target.value)}
                                  />
                                </label>
                                <button
                                  className="min-h-11 rounded-md bg-[var(--color-accent-600)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                                  disabled={busy}
                                  onClick={() => handleReschedule(booking)}
                                >
                                  {busy ? 'Saving\u2026' : 'Save new time'}
                                </button>
                                <button
                                  className="min-h-11 rounded-md border border-[var(--color-neutral-300)] px-4 py-2 text-sm font-medium disabled:opacity-50"
                                  disabled={busy}
                                  onClick={() => setRescheduleId(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                              <p className="mt-2 text-xs text-[var(--color-neutral-500)]">
                                Currently {booking.date || 'no date'}{booking.time ? ` at ${booking.time}` : ''}{booking.timezone ? ` (${booking.timezone})` : ''}.
                                Saving keeps the booking {booking.status} and emails the visitor the new time if they have an email on file.
                              </p>
                              {rescheduleError && (
                                <p role="alert" className="mt-2 text-sm text-[var(--color-error-500)]">{rescheduleError}</p>
                              )}
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Record assisted revenue</CardTitle></CardHeader>
          <CardContent>
            <p className="text-sm text-[var(--color-neutral-500)] mb-3">
              When a lead turns into a sale, record the value here. Only recorded values count in the ROI centre. You can also set a team expected value for open leads — it is labelled as an estimate and never counts as revenue.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-[var(--color-neutral-600)]">
                Lead
                <select
                  className="mt-1 block min-w-52 rounded-md border border-[var(--color-neutral-200)] px-2 py-1.5 text-sm"
                  value={revenueLeadId}
                  onChange={e => setRevenueLeadId(e.target.value)}
                >
                  <option value="">Select a lead\u2026</option>
                  {leads.filter(l => l.leadId).map(l => (
                    <option key={l.leadId} value={l.leadId}>{l.name || l.email || l.sessionId.slice(0, 8)}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-[var(--color-neutral-600)]">
                Amount
                <input
                  className="mt-1 block w-32 rounded-md border border-[var(--color-neutral-200)] px-2 py-1.5 text-sm"
                  inputMode="decimal" placeholder="2500" value={revenueAmount}
                  onChange={e => setRevenueAmount(e.target.value)}
                />
              </label>
              <label className="text-xs text-[var(--color-neutral-600)]">
                Currency
                <input
                  className="mt-1 block w-20 rounded-md border border-[var(--color-neutral-200)] px-2 py-1.5 text-sm uppercase"
                  maxLength={3} value={revenueCurrency}
                  onChange={e => setRevenueCurrency(e.target.value)}
                />
              </label>
              <button
                className="rounded-md bg-[var(--color-accent-600)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                disabled={revenueSaving}
                onClick={handleRecordRevenue}
              >
                {revenueSaving ? 'Saving\u2026' : 'Record revenue'}
              </button>
              <button
                className="rounded-md border border-[var(--color-neutral-300)] px-3 py-1.5 text-sm font-medium disabled:opacity-50"
                disabled={revenueSaving}
                onClick={handleSetExpectedValue}
              >
                Set expected value
              </button>
            </div>
            {leads.length > 0 && leads.every(l => !l.leadId) && (
              <p className="mt-2 text-xs text-[var(--color-neutral-500)]">No lead records with an ID on this page yet.</p>
            )}
            {revenueMessage && <p className="mt-2 text-xs text-[var(--color-neutral-600)]" role="status">{revenueMessage}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Leads</CardTitle></CardHeader>
          <div className="flex flex-wrap items-center gap-3 px-6 pb-2">
            <label className="text-sm text-[var(--color-neutral-500)]">
              Pipeline stage{' '}
              <select
                className="text-sm border border-[var(--color-neutral-200)] rounded px-2 py-1"
                value={stageFilter}
                onChange={e => { setStageFilter(e.target.value); setPage(0); }}
              >
                <option value="">All stages</option>
                <option value="new">New</option>
                <option value="contacted">Contacted</option>
                <option value="qualified">Qualified</option>
                <option value="proposal">Proposal</option>
                <option value="won">Won</option>
                <option value="lost">Lost</option>
              </select>
            </label>
            <label className="text-sm text-[var(--color-neutral-500)] flex items-center gap-2">
              <input
                type="checkbox"
                checked={overdueOnly}
                onChange={e => { setOverdueOnly(e.target.checked); setPage(0); }}
              />
              Overdue follow-ups only
            </label>
          </div>
          <CardContent>
            {leadsLoading ? (
              <div className="space-y-3" aria-label="Loading leads">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-16 bg-[var(--color-neutral-50)] animate-pulse rounded-lg" />
                ))}
              </div>
            ) : leadsError ? (
              <div role="alert" className="py-8 text-center">
                <p className="text-sm text-[var(--color-error-500)]">Could not load leads: {leadsError}</p>
                <button className="mt-2 text-sm text-[var(--color-accent-600)] hover:underline" onClick={loadLeads}>Retry</button>
              </div>
            ) : leads.length === 0 ? (
              <p className="text-sm text-[var(--color-neutral-500)] py-8 text-center">No leads yet. Captured leads will appear here.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-neutral-200)]">
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Lead</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Contact</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Persona</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Stage</th>
                      <th className="text-center py-2 font-medium text-[var(--color-neutral-500)]">Intent</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Score / Value</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Assignee / Follow-up</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Status</th>
                      <th className="text-right py-2 font-medium text-[var(--color-neutral-500)]">Turns</th>
                      <th className="text-right py-2 font-medium text-[var(--color-neutral-500)]">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leads.map(lead => (
                      <tr key={lead.sessionId} className="border-b border-[var(--color-neutral-100)] hover:bg-[var(--color-neutral-50)] cursor-pointer" onClick={() => navigate(`/dashboard/conversations/${lead.sessionId}`)}>
                        <td className="py-3 text-[var(--color-neutral-800)]">
                          <div className="font-medium">{lead.name || lead.company || '—'}</div>
                          <div className="font-mono text-xs text-[var(--color-neutral-400)]">{lead.sessionId.slice(0, 8)}…</div>
                        </td>
                        <td className="py-3 text-[var(--color-neutral-700)]">
                          {lead.email ? (
                            <a href={`mailto:${lead.email}`} className="block hover:underline" onClick={e => e.stopPropagation()}>{lead.email}</a>
                          ) : (
                            <span className="block text-[var(--color-neutral-400)]">No email</span>
                          )}
                          {lead.phone ? (
                            <a href={`tel:${lead.phone}`} className="block text-xs text-[var(--color-neutral-500)] hover:underline" onClick={e => e.stopPropagation()}>{lead.phone}</a>
                          ) : (
                            <span className="block text-xs text-[var(--color-neutral-400)]">No phone</span>
                          )}
                        </td>
                        <td className="py-3"><Badge variant="info" size="sm">{personaLabel(lead.persona)}</Badge></td>
                        <td className="py-3 text-[var(--color-neutral-700)]">{funnelLabel(lead.funnelStage)}</td>
                        <td className="py-3 text-center">
                          {lead.buyingIntentDetected ? (
                            <Badge variant="success" size="sm">Yes</Badge>
                          ) : (
                            <span className="text-[var(--color-neutral-400)]">—</span>
                          )}
                        </td>
                        <td className="py-3 text-[var(--color-neutral-700)]"
                          title={lead.scoring ? lead.scoring.reasons.join(' · ') : undefined}>
                          <div className="font-medium">
                            {lead.scoring ? lead.scoring.decayedScore : lead.leadScore}
                            {lead.scoring && lead.scoring.decayedScore !== lead.scoring.score
                              ? <span className="text-xs text-[var(--color-neutral-400)]"> (was {lead.scoring.score}, {lead.scoring.daysSinceActivity}d inactive)</span>
                              : null}
                          </div>
                          <div className="text-xs text-[var(--color-neutral-500)]">
                            {lead.scoring?.value
                              ? `${lead.scoring.value.currency} ${lead.scoring.value.amount} ${lead.scoring.value.basis === 'recorded_revenue' ? 'recorded' : 'expected'}`
                              : 'No value recorded'}
                          </div>
                          {lead.scoring?.reasons?.length ? (
                            <div className="text-xs text-[var(--color-neutral-400)] max-w-[220px]">
                              {lead.scoring.reasons.slice(0, 3).join(' · ')}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 text-[var(--color-neutral-700)]">
                          <div>{lead.crm?.assignedToEmail || lead.owner || 'Unassigned'}</div>
                          {lead.crm?.nextFollowUpAt && (
                            <div className={`text-xs ${new Date(lead.crm.nextFollowUpAt) < new Date() ? 'text-[var(--color-error-500)]' : 'text-[var(--color-neutral-500)]'}`}>
                              Follow up {new Date(lead.crm.nextFollowUpAt).toLocaleDateString()}
                            </div>
                          )}
                          {lead.crm?.tags?.length ? (
                            <div className="text-xs text-[var(--color-neutral-500)]">{lead.crm.tags.join(', ')}</div>
                          ) : null}
                        </td>
                        <td className="py-3">
                          <Badge variant={statusVariant(lead.status || 'new')} size="sm">{statusLabel(lead.status || 'new')}</Badge>
                          <div className="mt-1">
                            <Badge variant={qualificationVariant(lead.qualificationStatus)} size="sm">{qualificationLabel(lead.qualificationStatus)}</Badge>
                          </div>
                        </td>
                        <td className="py-3 text-right text-[var(--color-neutral-500)]">{lead.turnCount}</td>
                        <td className="py-3 text-right">
                          <div className="flex gap-1 justify-end" onClick={e => e.stopPropagation()}>
                            <select
                              aria-label="Pipeline stage"
                              className="text-xs border border-[var(--color-neutral-200)] rounded px-1 py-0.5"
                              value={lead.crm?.stage || 'new'}
                              onChange={e => handleStage(lead.leadId, e.target.value)}
                            >
                              <option value="new">New</option>
                              <option value="contacted">Contacted</option>
                              <option value="qualified">Qualified</option>
                              <option value="proposal">Proposal</option>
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
            )}

            {totalPages > 1 && (
              <div className="mt-4">
                <Pagination currentPage={page + 1} totalPages={totalPages} onPageChange={p => setPage(p - 1)} />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
