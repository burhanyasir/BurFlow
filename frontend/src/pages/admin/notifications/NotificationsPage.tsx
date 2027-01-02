import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, CheckCircle2 } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { Chip, DashButton, EmptyState, ErrorBanner, PageHead, Panel, PanelHead, Skeleton } from '../../../components/dash/ui';
import { fetchActionInbox, type ActionInbox, type ActionItem, type ActionKind } from '../../../hooks/useConversationIntelligence';
import { useBusinessKind } from '../../../lib/business-kind';

/**
 * Notifications — Claude screen 10 (desktop + mobile), same Command
 * Centre format. Real data only: the same action-inbox queue the bell
 * uses (waiting chats, follow-ups, unanswered questions, bookings and
 * orders), grouped Urgent now / Today / This week, most urgent first.
 * No sample rows: an empty queue says so plainly.
 */

type Filter = 'all' | 'chats' | 'followups' | 'knowledge' | 'bookings';

const KIND_LABEL: Record<ActionKind, string> = {
  handoff: 'Chat',
  followup: 'Follow-up',
  unanswered: 'Knowledge gap',
  booking: 'Booking',
  order: 'Order',
};

const KIND_ACTION: Record<ActionKind, string> = {
  handoff: 'Take over',
  followup: 'Open lead',
  unanswered: 'Teach answer',
  booking: 'Open booking',
  order: 'Open order',
};

function matches(item: ActionItem, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'chats') return item.kind === 'handoff';
  if (filter === 'followups') return item.kind === 'followup';
  if (filter === 'knowledge') return item.kind === 'unanswered';
  return item.kind === 'booking' || item.kind === 'order';
}

function ageGroup(item: ActionItem, now: number): 'urgent' | 'today' | 'week' {
  const created = new Date(item.createdAt).getTime();
  const ageMs = Number.isNaN(created) ? 0 : now - created;
  if (item.priority === 'high' || ageMs < 60 * 60 * 1000) return 'urgent';
  if (ageMs < 24 * 60 * 60 * 1000) return 'today';
  return 'week';
}

export default function NotificationsPage() {
  const navigate = useNavigate();
  const { kind } = useBusinessKind();
  const bookingVisible = kind === 'booking' || kind === 'saas';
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

  const items = useMemo(() => {
    if (!inbox) return [];
    return inbox.items
      .filter((item) => bookingVisible || item.kind !== 'booking')
      .filter((item) => matches(item, filter));
  }, [inbox, filter, bookingVisible]);

  const now = Date.now();
  const groups: { id: 'urgent' | 'today' | 'week'; title: string; items: ActionItem[] }[] = [
    { id: 'urgent', title: 'Urgent now', items: items.filter((i) => ageGroup(i, now) === 'urgent') },
    { id: 'today', title: 'Today', items: items.filter((i) => ageGroup(i, now) === 'today') },
    { id: 'week', title: 'This week', items: items.filter((i) => ageGroup(i, now) === 'week') },
  ];

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'chats', label: 'Chats' },
    { id: 'followups', label: 'Follow-ups' },
    { id: 'knowledge', label: 'Knowledge gaps' },
    ...(bookingVisible ? [{ id: 'bookings' as Filter, label: 'Bookings & orders' }] : [{ id: 'bookings' as Filter, label: 'Orders' }]),
  ];

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title="Notifications"
          sub={inbox
            ? `${items.length} need${items.length === 1 ? 's' : ''} your attention, most urgent first.`
            : 'Everything waiting for you, most urgent first.'}
          stats={inbox ? [
            { value: String(inbox.counts.handoff), label: 'chats waiting' },
            { value: String(inbox.counts.followup), label: 'follow-ups' },
            { value: String(inbox.counts.unanswered), label: 'knowledge gaps' },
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
        ) : items.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="size-6" />}
            title="All caught up"
            body="No chats are waiting, no follow-ups are due and your agent has no unanswered questions right now."
            actions={<DashButton onClick={() => navigate('/dashboard')}>Back to Command centre</DashButton>}
          />
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-3">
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
                          <Chip tone={item.priority === 'high' ? 'warning' : 'success'}>{KIND_LABEL[item.kind]}</Chip>
                        </div>
                        {item.detail ? <p className="mt-1 text-sm text-muted-foreground">{item.detail}</p> : null}
                        <DashButton
                          variant={group.id === 'urgent' ? 'primary' : 'secondary'}
                          className="mt-3 w-full"
                          onClick={() => navigate(item.href)}
                        >
                          {KIND_ACTION[item.kind]}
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
          {inbox?.truncated ? ' Follow-up and booking counts cover your newest leads, so totals are a floor, not exact.' : ''}
        </p>
      </div>
    </DashboardLayout>
  );
}
