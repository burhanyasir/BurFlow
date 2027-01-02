import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { DashButton, EmptyState, PageHead, Panel, Chip } from '../../../components/dash/ui';
import { AlertTriangle, CalendarCheck } from 'lucide-react';
import { apiClient } from '../../../lib/api-client';
import { safeMailtoHref, safeTelHref } from '../../../lib/safe-url';
import { useBusinessKind, bookingRequestsLabel } from '../../../lib/business-kind';

type BookingStatus = 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'completed' | 'no_show';
interface BookingRequest {
  id: string; kind: string | null; status: BookingStatus;
  name: string | null; contact: string | null; email?: string | null; phone?: string | null;
  date: string | null; time: string | null; service: string | null; partySize: number | null;
  requestedAt: string; timezone?: string | null;
}

const STATUS_LABEL: Record<BookingStatus, string> = {
  requested: 'Waiting for you', confirmed: 'Confirmed', declined: 'Declined',
  cancelled: 'Cancelled', completed: 'Completed', no_show: 'No-show',
};

function contactOf(b: BookingRequest) {
  const email = b.email || (b.contact?.includes('@') ? b.contact : null);
  const phone = b.phone || (!email && b.contact ? b.contact : null);
  return { email, phone };
}

export default function RequestsPage() {
  const { kind } = useBusinessKind();
  const isStore = kind === 'store';
  const [bookings, setBookings] = useState<BookingRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [shown, setShown] = useState(20);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await apiClient.get<{ bookings: BookingRequest[]; truncated?: boolean }>('/leads/bookings');
      setBookings(res.bookings || []);
      setTruncated(res.truncated === true);
    } catch (err: any) {
      setError(err?.message || 'Failed to load requests');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (b: BookingRequest, status: BookingStatus) => {
    setBusyId(b.id); setActionError(null);
    try {
      const timezone = status === 'confirmed' ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;
      const res = await apiClient.patch<{ booking: BookingRequest }>(
        `/leads/bookings/${encodeURIComponent(b.id)}`, { status, ...(timezone ? { timezone } : {}) });
      setBookings(prev => prev.map(x => (x.id === b.id ? { ...x, ...res.booking } : x)));
    } catch (err: any) {
      setActionError(err?.message || 'That change did not save. Try again.');
    } finally { setBusyId(null); }
  };

  const waiting = bookings.filter(b => b.status === 'requested');
  const confirmed = bookings.filter(b => b.status === 'confirmed');
  const closed = bookings.filter(b => !['requested', 'confirmed'].includes(b.status));
  const title = isStore ? 'Orders' : bookingRequestsLabel(kind);

  const row = (b: BookingRequest) => {
    const { email, phone } = contactOf(b);
    const mailto = email ? safeMailtoHref(email) : null;
    const tel = phone ? safeTelHref(phone) : null;
    return (
      <li key={b.id} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-foreground"><bdi>{b.name || 'Visitor'}</bdi></p>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {[b.service, b.date, b.time, b.partySize ? `${b.partySize} people` : null].filter(Boolean).join(' · ') || 'No slot chosen yet'}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Asked {new Date(b.requestedAt).toLocaleString()}{b.timezone ? ` · ${b.timezone}` : ''}
            </p>
          </div>
          <Chip tone={b.status === 'requested' ? 'warning' : b.status === 'confirmed' ? 'success' : 'neutral'}>
            {STATUS_LABEL[b.status]}
          </Chip>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {mailto && <a className="inline-flex min-h-11 items-center rounded-full border border-hairline px-4 text-sm font-semibold" href={mailto}>Email</a>}
          {tel && <a className="inline-flex min-h-11 items-center rounded-full border border-hairline px-4 text-sm font-semibold" href={tel}>Call</a>}
          {b.status === 'requested' && (
            <>
              <DashButton size="sm" disabled={busyId === b.id} onClick={() => act(b, 'confirmed')}>
                {busyId === b.id ? 'Saving…' : 'Confirm'}
              </DashButton>
              <DashButton size="sm" variant="ghost" disabled={busyId === b.id} onClick={() => act(b, 'declined')}>Decline</DashButton>
            </>
          )}
        </div>
      </li>
    );
  };

  const section = (label: string, rows: BookingRequest[], cap: number) => rows.length > 0 && (
    <Panel>
      <h2 className="text-[15px] font-bold tracking-tight">{label} <span className="text-muted-foreground">({rows.length})</span></h2>
      <ul className="mt-3 space-y-3">{rows.slice(0, cap).map(row)}</ul>
      {rows.length > cap && (
        <button type="button" onClick={() => setShown(s => s + 20)}
          className="mt-3 inline-flex min-h-11 items-center px-2 text-sm font-semibold text-primary hover:underline">
          Show more ({rows.length - cap} more)
        </button>
      )}
    </Panel>
  );

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead title={title} sub={isStore
          ? 'Order requests from chat, and what is connected.'
          : 'Requests from your website chat — waiting ones first.'} />
        {isStore && (
          <Panel>
            <h2 className="text-[15px] font-bold tracking-tight">Store orders</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Your store checkout orders are not connected to this page yet, so no order rows are
              shown here — see them in your store. Chat order requests, if any were recorded,
              appear below. Visitor order activity, when reported, is on{' '}
              <Link className="font-semibold text-primary hover:underline" to="/dashboard/analytics">Analytics</Link>.
            </p>
          </Panel>
        )}
        {truncated && !loading && !error && (
          <div role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm">
            This list covers your newest requests only — older ones past the scan limit are not included.
          </div>
        )}
        {actionError && <div role="alert" className="rounded-2xl border border-error-500/50 bg-error-300/20 px-4 py-3 text-sm font-medium text-error-500">{actionError}</div>}
        {loading ? (
          <div className="space-y-3" aria-label="Loading requests">
            {[0, 1, 2].map(i => <div key={i} className="h-20 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" />)}
          </div>
        ) : error ? (
          <Panel>
            <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center">
              <AlertTriangle className="size-8 text-error-500" />
              <p className="text-sm text-muted-foreground">Could not load requests: {error}</p>
              <DashButton variant="ghost" onClick={load}>Retry</DashButton>
            </div>
          </Panel>
        ) : bookings.length === 0 ? (
          <Panel>
            <EmptyState icon={<CalendarCheck className="size-6" />}
              title={isStore ? 'No chat order requests yet' : 'No requests yet'}
              body={isStore
                ? 'When a visitor asks to order in chat, the request will appear here for your team.'
                : 'When a visitor asks for a demo or booking in chat, it will appear here for your team to confirm.'} />
          </Panel>
        ) : (
          <>
            {section('Waiting for you', waiting, shown)}
            {waiting.length === 0 && (
              <Panel><p className="text-sm text-muted-foreground">Nothing waiting — every request has been answered.</p></Panel>
            )}
            {section('Confirmed', confirmed, shown)}
            {closed.length > 0 && (
              <Panel>
                <button type="button" aria-expanded={closedOpen} onClick={() => setClosedOpen(v => !v)}
                  className="flex min-h-11 w-full items-center justify-between text-start text-[15px] font-bold tracking-tight">
                  Closed ({closed.length}) <span aria-hidden>{closedOpen ? '−' : '+'}</span>
                </button>
                {closedOpen && <ul className="mt-3 space-y-3">{closed.slice(0, shown).map(row)}</ul>}
              </Panel>
            )}
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
