import { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { apiClient } from '../../../lib/api-client';
import { useAuth } from '../../../lib/auth-context';
import { canExportDashboardData } from '../../../lib/owner-powers-core';
import { downloadDashboardExport } from '../../../lib/owner-export';
import { AlertTriangle, ChevronLeft, ChevronRight, Clock, MessageSquare, Users } from 'lucide-react';

interface Conversation {
  id: string;
  tenantId: string;
  sessionId: string;
  userId?: string;
  startedAt: string;
  endedAt?: string;
  messageCount: number;
  status: 'active' | 'ended' | 'escalated';
  lastMessage?: string;
}

interface ConversationsResponse {
  conversations: Conversation[];
  total: number;
}

type FilterStatus = 'all' | 'active' | 'handoff_requested' | 'completed';

function formatRelativeTime(ts: string): string {
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function statusVariant(status: string): 'success' | 'warning' | 'error' | 'neutral' | 'info' {
  switch (status) {
    case 'active': return 'success';
    case 'handoff_requested': return 'warning';
    case 'ended': case 'completed': return 'neutral';
    case 'escalated': return 'error';
    default: return 'info';
  }
}

function statusPillClass(status: string): string {
  switch (statusVariant(status)) {
    case 'success': return 'bg-success/15 text-success-500';
    case 'warning': return 'bg-warning-300/25 text-warning-600';
    case 'error': return 'bg-error-300/25 text-error-500';
    default: return 'bg-surface-2 text-muted-foreground';
  }
}

function statusDotClass(status: string): string {
  switch (statusVariant(status)) {
    case 'success': return 'bg-success';
    case 'warning': return 'bg-warning-500';
    case 'error': return 'bg-error-500';
    default: return 'bg-surface-2';
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'active': return 'Active';
    case 'handoff_requested': return 'Waiting for you';
    case 'ended': return 'Ended';
    case 'completed': return 'Completed';
    case 'escalated': return 'Waiting for you';
    default: return status.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  }
}

function mapApiStatus(filter: FilterStatus): string | undefined {
  switch (filter) {
    case 'active': return 'active';
    case 'completed': return 'ended';
    case 'handoff_requested': return 'escalated';
    default: return undefined;
  }
}

const FILTER_BUTTONS: { key: FilterStatus; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'handoff_requested', label: 'Waiting for you' },
  { key: 'completed', label: 'Completed' },
];

export default function ConversationDashboard() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Bulk export is admin/owner-only server-side (visitor PII); the
  // button follows the same gate so staff never hit a dead 403.
  const handleExportConversations = async () => {
    setExporting(true);
    setExportError(null);
    setExportMessage(null);
    try {
      setExportMessage(await downloadDashboardExport('conversations'));
    } catch (err: any) {
      setExportError(err?.message || 'Failed to export conversations');
    } finally {
      setExporting(false);
    }
  };
  const [searchParams, setSearchParams] = useSearchParams();
  // The shell search navigates here with ?q=... — it must actually filter.
  const query = (searchParams.get('q') || '').trim();
  const [searchInput, setSearchInput] = useState(query);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const filterParam = searchParams.get('filter');
  const [activeFilter, setActiveFilter] = useState<FilterStatus>(
    filterParam === 'active' || filterParam === 'handoff_requested' || filterParam === 'completed' ? filterParam : 'all');
  const [filterChosen, setFilterChosen] = useState(!!filterParam);
  const setPage = (next: number | ((p: number) => number)) => {
    const value = typeof next === 'function' ? next(page) : next;
    const params = new URLSearchParams(searchParams);
    if (value > 1) params.set('page', String(value)); else params.delete('page');
    setSearchParams(params);
  };
  const pageSize = 20;

  const fetchConversations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const statusParam = mapApiStatus(activeFilter);
      const qs = `?page=${page}&limit=${pageSize}${statusParam ? `&status=${statusParam}` : ''}${query ? `&q=${encodeURIComponent(query)}` : ''}`;
      const data = await apiClient.get<ConversationsResponse>(`/conversations${qs}`);
      setConversations(data.conversations || []);
      setTotal(data.total || 0);
    } catch (err: any) {
      setError(err.message || 'Failed to load conversations');
    } finally {
      setLoading(false);
    }
  }, [page, activeFilter, query]);

  useEffect(() => { fetchConversations(); }, [fetchConversations]);
  useEffect(() => {
    if (!filterChosen && !loading && activeFilter === 'all'
      && conversations.some(c => c.status === 'escalated')) {
      setActiveFilter('handoff_requested');
    }
  }, [filterChosen, loading, activeFilter, conversations]);
  useEffect(() => { setSearchInput(query); setPage(1); }, [query]);

  const submitSearch = () => {
    const next = searchInput.trim();
    setSearchParams(next ? { q: next } : {});
  };
  const clearSearch = () => { setSearchInput(''); setSearchParams({}); };

  const handleFilterChange = useCallback((filter: FilterStatus) => {
    setFilterChosen(true);
    setActiveFilter(filter);
    const params = new URLSearchParams(searchParams);
    if (filter !== 'all') params.set('filter', filter); else params.delete('filter');
    params.delete('page');
    setSearchParams(params);
  }, [searchParams, setSearchParams]);
  const clearSearchAndFilters = () => { clearSearch(); handleFilterChange('all'); };

  const todayCount = conversations.filter(c => {
    const d = new Date(c.startedAt);
    const now = new Date();
    return d.toDateString() === now.toDateString();
  }).length;

  const avgMessages = conversations.length > 0
    ? Math.round(conversations.reduce((sum, c) => sum + c.messageCount, 0) / conversations.length)
    : 0;

  const handoffCount = conversations.filter(c => c.status === 'escalated').length;

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title="Live chats"
          sub="Every chat with a visitor. Chats marked “Waiting for you” need a person to reply."
          actions={canExportDashboardData(user?.role) ? (
            <DashButton variant="ghost" disabled={exporting} onClick={handleExportConversations}>
              {exporting ? 'Exporting…' : 'Export JSON'}
            </DashButton>
          ) : undefined}
        />
        {exportMessage && (
          <div role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm text-foreground">
            {exportMessage}
          </div>
        )}
        {exportError && (
          <div role="alert" className="rounded-2xl border border-error-500/50 bg-error-300/20 px-4 py-3 text-sm font-medium text-error-500">
            {exportError}
          </div>
        )}

        {!loading && !error && handoffCount > 0 && (
          <div role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm">
            <strong>{handoffCount}</strong> chat{handoffCount === 1 ? '' : 's'} waiting for you on this page — longest waiting first.
          </div>
        )}
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => { e.preventDefault(); submitSearch(); }}
          role="search"
        >
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search messages…"
            dir="auto"
            aria-label="Search conversations"
            className="min-h-11 min-w-0 flex-1 rounded-full border border-hairline bg-surface px-4 text-sm outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:ring-2 focus:ring-primary sm:max-w-sm"
          />
          <DashButton type="submit" variant="ghost">Search</DashButton>
          {query && <DashButton type="button" variant="ghost" onClick={clearSearch}>Clear “<bdi>{query}</bdi>”</DashButton>}
        </form>

        <div className="flex flex-wrap items-center gap-2">
          {FILTER_BUTTONS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={activeFilter === f.key}
              onClick={() => handleFilterChange(f.key)}
              className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                activeFilter === f.key
                  ? 'bg-primary text-primary-foreground shadow-soft'
                  : 'border border-hairline bg-surface text-muted-foreground hover:text-foreground'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {loading ? (
          <Panel>
            <h2 className="text-[15px] font-bold tracking-tight">Conversations</h2>
            <div className="mt-4 space-y-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl border border-hairline bg-surface-2/60" />
              ))}
            </div>
          </Panel>
        ) : error ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <AlertTriangle className="size-8 text-error-500" />
              <p className="text-sm text-muted-foreground">{error}</p>
              <DashButton variant="ghost" onClick={fetchConversations}>Retry</DashButton>
            </div>
          </Panel>
        ) : conversations.length === 0 ? (
          <EmptyState
            icon={<MessageSquare className="size-6" />}
            title={query ? `No conversations match “\u2068${query}\u2069”` : activeFilter !== 'all' ? 'No conversations in this view' : 'No conversations found'}
            body={query ? 'Search looks through message text. Try a shorter word or clear the search.' : activeFilter !== 'all' ? 'No chats have this status right now. Clear the filter to see every conversation.' : 'Visitor chats will appear here once chat is live on your website and someone writes in.'}
            actions={
              query && activeFilter !== 'all' ? (
                <DashButton variant="ghost" onClick={clearSearchAndFilters}>Clear search and filters</DashButton>
              ) : query ? (
                <DashButton variant="ghost" onClick={clearSearch}>Clear search</DashButton>
              ) : activeFilter !== 'all' ? (
                <DashButton variant="ghost" onClick={() => handleFilterChange('all')}>
                  Clear filters
                </DashButton>
              ) : (
                <DashButton onClick={() => navigate('/dashboard/widget')}>
                  Check website chat
                </DashButton>
              )
            }
          />
        ) : (
          <Panel>
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-bold tracking-tight">Conversations</h2>
              <span className="rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold">{total}</span>
            </div>
            <div className="mt-4 space-y-3">
              {[...conversations].sort((a, b) => (a.status === 'escalated' ? 0 : 1) - (b.status === 'escalated' ? 0 : 1) || new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime()).map((conv) => (
                <Link
                  key={conv.id}
                  to={`/dashboard/conversations/${conv.id}`}
                  aria-label={`Open conversation ${conv.sessionId.slice(0, 12)}, ${statusLabel(conv.status)}, ${conv.messageCount} messages`}
                  className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-hairline bg-surface-2/60 p-4 transition hover:-translate-y-px hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <div className="min-w-0 flex-1 basis-44">
                    <p dir="auto" className="truncate text-sm font-medium text-foreground">{conv.lastMessage || '—'}</p>
                    <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{conv.sessionId.slice(0, 12)}…</p>
                  </div>
                  <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${statusPillClass(conv.status)}`}>
                    <span className={`size-1.5 shrink-0 rounded-full ${statusDotClass(conv.status)}`} />
                    {statusLabel(conv.status)}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatRelativeTime(conv.startedAt)}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{conv.messageCount} messages</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
            {total > pageSize && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
                <p className="text-xs text-muted-foreground">
                  Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} · Page {page} of {Math.max(1, Math.ceil(total / pageSize))}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPage((p) => p - 1)}
                    disabled={page <= 1}
                    aria-label="Previous page"
                    className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-sm transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="size-4" />
                  </button>
                  <button
                    onClick={() => setPage((p) => p + 1)}
                    disabled={page * pageSize >= total}
                    aria-label="Next page"
                    className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-sm transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronRight className="size-4" />
                  </button>
                </div>
              </div>
            )}
          </Panel>
        )}
      </div>
    </DashboardLayout>
  );
}
