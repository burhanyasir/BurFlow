import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '../../../components/ui/Badge';
import { Pagination } from '../../../components/ui/Pagination';
import { DashboardLayout } from '../../../components/dashboard';
import { DashButton, EmptyState, PageHead, Panel } from '../../../components/dash/ui';
import { fetchFollowUps, updateFollowUp, assignSessionOwner } from '../../../hooks/useConversationIntelligence';
import { personaLabel, followUpReasonLabel, statusLabel, statusVariant } from '../../../types/conversation-intelligence';
import type { FollowUpSummary } from '../../../types/conversation-intelligence';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';

type UrgencyGroup = 'overdue' | 'today' | 'upcoming' | 'nodate';

const GROUP_META: { id: UrgencyGroup; label: string; hint: string }[] = [
  { id: 'overdue', label: 'Overdue', hint: 'Due date has passed' },
  { id: 'today', label: 'Due today', hint: 'Needs attention today' },
  { id: 'upcoming', label: 'Upcoming', hint: 'Scheduled for later' },
  { id: 'nodate', label: 'No due date', hint: 'Oldest activity first' },
];

function dueAt(fu: FollowUpSummary): Date | null {
  const raw = fu.crm?.nextFollowUpAt || fu.followUp?.snoozedUntil || null;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function groupOf(fu: FollowUpSummary): UrgencyGroup {
  const due = dueAt(fu);
  if (!due) return 'nodate';
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startOfTomorrow = new Date(startOfToday);
  startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);
  if (due < startOfToday) return 'overdue';
  if (due < startOfTomorrow) return 'today';
  return 'upcoming';
}

function dueLabel(fu: FollowUpSummary): string | null {
  const due = dueAt(fu);
  if (!due) return null;
  const formatted = due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const group = groupOf(fu);
  if (group === 'overdue') return `Overdue since ${formatted}`;
  if (group === 'today') return 'Due today';
  return `Due ${formatted}`;
}

export default function FollowUpQueuePage() {
  const [followups, setFollowups] = useState<FollowUpSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pageSize = 20;
  const snoozeDays = 3;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchFollowUps(pageSize, page * pageSize);
      setFollowups(res.followups);
      setTotal(res.total);
    } catch (err: any) {
      setError(err?.message || 'Failed to load follow-ups');
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => { load(); }, [load]);

  const handleAssign = async (sessionId: string, owner: string) => {
    setActionError(null);
    try {
      await assignSessionOwner(sessionId, owner);
      load();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to assign follow-up');
    }
  };

  // Complete/snooze persist on the lead and the queue excludes them
  // (snoozed rows resurface after the snooze) — the row really leaves.
  const handleAction = async (fu: FollowUpSummary, action: 'complete' | 'snooze') => {
    if (!fu.leadId) {
      setActionError('This follow-up has no lead record to update.');
      return;
    }
    setPendingId(fu.leadId);
    setActionError(null);
    try {
      await updateFollowUp(fu.leadId, action, action === 'snooze' ? snoozeDays : undefined);
      setFollowups(prev => prev.filter(f => f.leadId !== fu.leadId));
      setTotal(prev => Math.max(0, prev - 1));
      load();
    } catch (err: any) {
      setActionError(err?.message || `Failed to ${action} follow-up`);
    } finally {
      setPendingId(null);
    }
  };

  const totalPages = Math.ceil(total / pageSize);

  const grouped = GROUP_META.map(meta => ({
    ...meta,
    items: followups
      .filter(fu => groupOf(fu) === meta.id)
      .sort((a, b) => {
        const da = dueAt(a)?.getTime();
        const db = dueAt(b)?.getTime();
        if (da != null && db != null) return da - db;
        return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
      }),
  })).filter(group => group.items.length > 0);

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <PageHead
          title="Follow-up Queue"
          sub={`${total} conversation${total === 1 ? '' : 's'} requiring follow-up, grouped by urgency.`}
        />

        {actionError && (
          <div role="alert" className="rounded-2xl border border-error-500/50 bg-error-300/20 px-4 py-3 text-sm font-medium text-error-500">
            {actionError}
          </div>
        )}

        {loading ? (
          <Panel>
            <div className="space-y-3" aria-label="Loading follow-ups">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-20 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" />
              ))}
            </div>
          </Panel>
        ) : error ? (
          <Panel>
            <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center">
              <AlertTriangle className="size-8 text-error-500" />
              <p className="text-sm text-muted-foreground">Could not load follow-ups: {error}</p>
              <DashButton variant="ghost" onClick={load}>Retry</DashButton>
            </div>
          </Panel>
        ) : followups.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="size-6" />}
            title="All caught up"
            body="No follow-ups needed right now. New follow-ups will appear here, grouped by urgency, as conversations need attention."
          />
        ) : (
          grouped.map(group => (
            <Panel key={group.id}>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold tracking-tight">{group.label}</h2>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${group.id === 'overdue' ? 'bg-error-300/25 text-error-500' : 'bg-ember-soft'}`}>
                  {group.items.length}
                </span>
                <span className="text-xs text-muted-foreground">{group.hint}</span>
              </div>
              <div className="mt-4 space-y-3">
                {group.items.map(fu => {
                  const name = fu.name || fu.company || fu.email || `${fu.sessionId.slice(0, 8)}…`;
                  const due = dueLabel(fu);
                  const pending = pendingId === fu.leadId;
                  return (
                    <div
                      key={fu.sessionId}
                      className="rounded-2xl border border-hairline bg-surface-2/60 p-4 transition hover:shadow-soft"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <Link
                            to={`/dashboard/conversations/${fu.sessionId}`}
                            className="rounded text-sm font-semibold text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                          >
                            {name}
                          </Link>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {fu.email && (fu.name || fu.company) ? `${fu.email} · ` : ''}
                            {fu.turnCount} turns · {personaLabel(fu.persona)} · {fu.owner || 'Unassigned'}
                          </p>
                          {due && (
                            <p className={`mt-1 text-xs font-semibold ${group.id === 'overdue' ? 'text-error-500' : 'text-muted-foreground'}`}>
                              {due}
                            </p>
                          )}
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            <Badge variant="warning" size="sm">{followUpReasonLabel(fu.followUpReason)}</Badge>
                            <Badge variant={statusVariant(fu.status || 'new')} size="sm">{statusLabel(fu.status || 'new')}</Badge>
                            {fu.buyingIntentDetected && (
                              <span className="text-xs font-semibold text-success-500">Buying intent</span>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
                          <label className="sr-only" htmlFor={`assign-${fu.sessionId}`}>Assign owner for {name}</label>
                          <select
                            id={`assign-${fu.sessionId}`}
                            className="min-h-11 rounded-full border border-hairline bg-surface px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                            value={fu.owner || ''}
                            onChange={e => handleAssign(fu.sessionId, e.target.value)}
                          >
                            <option value="">Assign</option>
                            <option value="me">Assign to me</option>
                          </select>
                          <DashButton disabled={pending} onClick={() => handleAction(fu, 'complete')}>
                            {pending ? 'Saving…' : 'Complete'}
                          </DashButton>
                          <DashButton variant="ghost" disabled={pending} onClick={() => handleAction(fu, 'snooze')}>
                            Snooze {snoozeDays}d
                          </DashButton>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          ))
        )}

        {totalPages > 1 && !loading && !error && (
          <Pagination currentPage={page + 1} totalPages={totalPages} onPageChange={p => setPage(p - 1)} />
        )}
      </div>
    </DashboardLayout>
  );
}
