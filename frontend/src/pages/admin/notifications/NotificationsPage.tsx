import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, CheckCircle2 } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { Chip, DashButton, EmptyState, ErrorBanner, PageHead, Panel, PanelHead, Skeleton } from '../../../components/dash/ui';
import { fetchActionInbox, type ActionInbox, type ActionItem, type ActionKind } from '../../../hooks/useConversationIntelligence';
import {
  useBusinessKind, shouldShowBookingRow, shouldShowStoreRows,
  bookingRequestLabel, bookingRequestsLabel, inboxTruncatedOlderPhrase,
  type BusinessKind,
} from '../../../lib/business-kind';

/**
 * Notifications — Claude screen 10 (desktop + mobile), same Command
 * Centre format. Real data only: the same action-inbox queue the bell
 * uses (waiting chats, follow-ups, unanswered questions, plus
 * bookings/demos or orders per business kind), grouped Urgent now /
 * Today / This week / Older, most urgent first. No sample rows: an
 * empty queue says so plainly.
 *
 * Per-kind gating follows the shell bell: booking/demo items only
 * where shouldShowBookingRow allows (booking/SaaS, or unknown with
 * recorded bookings — a store never sees them, and SaaS reads
 * "Demo requests", never "Booking"); order items only where
 * shouldShowStoreRows allows (store, or unknown with recorded
 * orders — a clinic/SaaS owner never sees Orders or "Open order").
 */

type Filter = 'all' | 'chats' | 'followups' | 'knowledge' | 'bookings';

function kindLabel(itemKind: ActionKind, kind: BusinessKind): string {
  if (itemKind === 'booking') return bookingRequestLabel(kind);
  const labels: Record<Exclude<ActionKind, 'booking'>, string> = {
    handoff: 'Chat',
    followup: 'Follow-up',
    unanswered: 'Knowledge gap',
    order: 'Order',
  };
  return labels[itemKind];
}

function kindAction(itemKind: ActionKind, kind: BusinessKind): string {
  if (itemKind === 'booking') return kind === 'saas' ? 'Open demo request' : 'Open booking';
  const actions: Record<Exclude<ActionKind, 'booking'>, string> = {
    handoff: 'Take over',
    followup: 'Open lead',
    unanswered: 'Teach answer',
    order: 'Open order',
  };
  return actions[itemKind];
}

function matches(item: ActionItem, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'chats') return item.kind === 'handoff';
  if (filter === 'followups') return item.kind === 'followup';
  if (filter === 'knowledge') return item.kind === 'unanswered';
  return item.kind === 'booking' || item.kind === 'order';
}

type AgeGroup = 'urgent' | 'today' | 'week' | 'older';

function ageGroup(item: ActionItem, now: number): AgeGroup {
  const created = new Date(item.createdAt).getTime();
  const ageMs = Number.isNaN(created) ? 0 : now - created;
  if (item.priority === 'high' || ageMs < 60 * 60 * 1000) return 'urgent';
  if (ageMs < 24 * 60 * 60 * 1000) return 'today';
  // "This week" must mean this week: anything older gets its own
  // group instead of a month-old item posing as recent.
  if (ageMs < 7 * 24 * 60 * 60 * 1000) return 'week';
  return 'older';
}

export default function NotificationsPage() {
  const navigate = useNavigate();
  const { kind } = useBusinessKind();
  const [inbox, setInbox] = useState<ActionInbox | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');

  const load = useCallback(async () => {
    setError(false);
    try {
      setInbox(await fetchActionInbox(50));
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Same recorded-data rule as the shell bell (shouldShowBookingRow /
  // shouldShowStoreRows): known kinds gate hard, unknown surfaces
  // only the signal that was actually recorded.
  const bookingVisible = shouldShowBookingRow(kind, inbox?.counts.booking ?? 0);
  const orderVisible = shouldShowStoreRows(kind, inbox?.counts.order ?? 0);

  const visibleItems = useMemo(() => {
    if (!inbox) return [];
    return inbox.items.filter((item) =>
      (bookingVisible || item.kind !== 'booking')
      && (orderVisible || item.kind !== 'order'));
  }, [inbox, bookingVisible, orderVisible]);

  const items = useMemo(
    () => visibleItems.filter((item) => matches(item, filter)),
    [visibleItems, filter],
  );

  const now = Date.now();
  const groups: { id: AgeGroup; title: string; items: ActionItem[] }[] = [
    { id: 'urgent', title: 'Urgent now', items: items.filter((i) => ageGroup(i, now) === 'urgent') },
    { id: 'today', title: 'Today', items: items.filter((i) => ageGroup(i, now) === 'today') },
    { id: 'week', title: 'This week', items: items.filter((i) => ageGroup(i, now) === 'week') },
    { id: 'older', title: 'Older', items: items.filter((i) => ageGroup(i, now) === 'older') },
  ];

  const bookingsFilterLabel = bookingVisible && orderVisible
    ? 'Bookings & orders'
    : bookingVisible
      ? bookingRequestsLabel(kind)
      : 'Orders';
  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'chats', label: 'Chats' },
    { id: 'followups', label: 'Follow-ups' },
    { id: 'knowledge', label: 'Knowledge gaps' },
    ...(bookingVisible || orderVisible
      ? [{ id: 'bookings' as Filter, label: bookingsFilterLabel }]
      : []),
  ];
  const activeFilterLabel = filters.find((f) => f.id === filter)?.label;

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title="Notifications"
          sub={inbox
            ? `${visibleItems.length} need${visibleItems.length === 1 ? 's' : ''} your attention, most urgent first.`
            : 'Everything waiting for you, most urgent first.'}
          stats={inbox ? [
            { value: String(inbox.counts.handoff), label: 'chats waiting' },
            { value: String(inbox.counts.followup), label: 'follow-ups' },
            { value: String(inbox.counts.unanswered), label: 'knowledge gaps' },
            ...(bookingVisible
              ? [{ value: String(inbox.counts.booking ?? 0), label: bookingRequestsLabel(kind).toLowerCase() }]
              : []),
            ...(orderVisible
              ? [{ value: String(inbox.counts.order ?? 0), label: 'orders' }]
              : []),
          ] : undefined}
          actions={<DashButton variant="ghost" onClick={() => void load()}>Refresh</DashButton>}
        />

        <div className="flex flex-wrap gap-2" role="group" aria-label="Notification filters">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`min-h-11 rounded-full border px-4 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${filter === f.id ? 'border-transparent bg-primary text-primary-foreground' : 'border-hairline bg-surface text-foreground hover:border-foreground/25'}`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {error && !inbox ? (
          <ErrorBanner message="Notifications could not load." onRetry={() => void load()} />
        ) : !inbox ? (
          <div className="grid gap-4 lg:grid-cols-3" aria-busy="true">
            <Skeleton className="h-64" /><Skeleton className="h-64" /><Skeleton className="h-64" />
          </div>
        ) : items.length === 0 && filter !== 'all' && visibleItems.length > 0 ? (
          // A filter with nothing in it is not "all caught up" while
          // other items still wait under All.
          <EmptyState
            icon={<CheckCircle2 className="size-6" />}
            title={activeFilterLabel ? `Nothing under ${activeFilterLabel}` : 'Nothing in this filter'}
            body={`${visibleItems.length} item${visibleItems.length === 1 ? ' is' : 's are'} still waiting under All.`}
            actions={<DashButton onClick={() => setFilter('all')}>Show all</DashButton>}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="size-6" />}
            title="All caught up"
            body="No chats are waiting, no follow-ups are due and your agent has no unanswered questions right now."
            actions={<DashButton onClick={() => navigate('/dashboard')}>Back to Command centre</DashButton>}
          />
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-2 xl:grid-cols-4">
            {groups.map((group) => (
              <Panel key={group.id} padding="sm">
                <PanelHead title={group.title} sub={`${group.items.length} item${group.items.length === 1 ? '' : 's'}`} />
                {group.items.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">Nothing here.</p>
                ) : (
                  <ul className="space-y-3">
                    {group.items.map((item) => (
                      <li key={item.id} className="rounded-2xl border border-hairline p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <p className="min-w-0 font-semibold leading-snug">{item.title}</p>
                          <Chip tone={item.priority === 'high' ? 'warning' : 'success'}>{kindLabel(item.kind, kind)}</Chip>
                        </div>
                        {item.detail ? <p className="mt-1 text-sm text-muted-foreground">{item.detail}</p> : null}
                        <DashButton
                          variant={group.id === 'urgent' ? 'primary' : 'secondary'}
                          className="mt-3 w-full"
                          onClick={() => navigate(item.href)}
                        >
                          {kindAction(item.kind, kind)}
                        </DashButton>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            ))}
          </div>
        )}

        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <BellRing className="size-3.5" aria-hidden="true" />
          This is the same live queue as the bell at the top — acting on an item clears it in both places.
          {inbox?.truncated
            ? ` Counts cover your newest leads, so ${inboxTruncatedOlderPhrase(kind, bookingVisible)} past the scan limit may not be included — totals are a floor, not exact.`
            : ''}
        </p>
      </div>
    </DashboardLayout>
  );
}
