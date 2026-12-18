import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, Panel, StatCard, DashButton } from '../../../components/dash/ui';
import { useAuth } from '../../../lib/auth-context';
import { useToast } from '../../../components/ui/Toast';
import { API_BASE } from '../../../lib/api-client';
import { Users, Calendar, Globe, TrendingUp, Search, ChevronLeft, ChevronRight, RefreshCw, ExternalLink, X, AlertTriangle } from 'lucide-react';

function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('owner_token');
  return fetch(`${API_BASE}/owner${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers },
  }).then(async (res) => {
    if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error || `Failed (${res.status})`); }
    return res.json();
  });
}

const NAV_ITEMS = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Analytics', href: '/dashboard/analytics' },
  { label: 'Knowledge', href: '/dashboard/knowledge' },
  { label: 'Widget', href: '/dashboard/widget' },
  { label: 'Billing', href: '/dashboard/billing' },
  { label: 'Owner', href: '/owner' },
];

interface SignupItem {
  id: string;
  name: string;
  email: string;
  company: string;
  website: string;
  createdAt: string;
  scanned: boolean | null;
}

interface SignupStats {
  total: number;
  today: number;
  scannedWebsites: number;
  conversionRate: number;
}

interface SignupPage {
  items: SignupItem[];
  total: number;
  page: number;
  totalPages: number;
}

function formatRelativeTime(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min${minutes > 1 ? 's' : ''} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

export default function SignupDashboard() {
  const navigate = useNavigate();
  const { user, tenant, logout } = useAuth();
  const { addToast } = useToast();
  const workspaceName = tenant?.name || 'Owner Panel';

  const [stats, setStats] = useState<SignupStats | null>(null);
  const [pageData, setPageData] = useState<SignupPage | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const data = await ownerFetch<SignupStats>('/signups/stats');
      setStats(data);
      setStatsError(null);
    } catch (err: any) {
      // Never render a failed load as zero signups.
      setStatsError(err?.message || 'Failed to load signup stats');
      addToast('Failed to load signup stats', 'error');
    } finally {
      setStatsLoading(false);
    }
  }, [addToast]);

  const loadSignups = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (search) params.set('search', search);
      const data = await ownerFetch<SignupPage>(`/signups?${params}`);
      setPageData(data);
      setListError(null);
    } catch (err: any) {
      setListError(err?.message || 'Failed to load signups');
      addToast('Failed to load signups', 'error');
    } finally {
      setLoading(false);
    }
  }, [page, search, addToast]);

  useEffect(() => { loadStats(); }, [loadStats]);
  useEffect(() => { loadSignups(); }, [loadSignups]);

  const handleSearchChange = (value: string) => {
    setSearch(value);
    setPage(1);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {}, 300);
  };

  const handleRefresh = () => { loadStats(); loadSignups(); };


  const items = pageData?.items || [];
  const total = pageData?.total || 0;
  const totalPages = pageData?.totalPages || 1;

  return (
    <DashboardLayout
      sidebarItems={NAV_ITEMS}
      onNavigate={(item) => item.href && navigate(item.href)}
      workspaceName={workspaceName}
      userName={user?.name}
      userEmail={user?.email}
      onLogout={logout}
      onSettings={() => navigate('/dashboard/settings')}
    >
      <div className="space-y-6">
        <PageHead
          title="Signup Dashboard"
          sub="Monitor new owner registrations, website scan status, and conversion metrics."
          actions={
            <DashButton variant="ghost" onClick={handleRefresh}>
              <RefreshCw className="size-4" /> Refresh
            </DashButton>
          }
        />

        {(statsError || listError) && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/40 bg-error-300/20 px-4 py-3">
            <AlertTriangle className="size-5 shrink-0 text-error-500" />
            <p className="min-w-0 flex-1 text-sm text-foreground">
              {statsError && <>Signup stats could not be loaded ({statsError}). </>}
              {listError && <>The signup list could not be loaded ({listError}). </>}
              Figures below are not shown as zero.
            </p>
            <DashButton variant="ghost" onClick={handleRefresh}><RefreshCw className="size-4" /> Retry</DashButton>
          </div>
        )}

        {/* Metric cards */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <StatCard
            icon={<Users className="size-4" />}
            label="Total Registrations"
            value={statsLoading || statsError || !stats ? '—' : String(stats.total)}
            hint="All-time signups"
          />
          <StatCard
            icon={<Calendar className="size-4" />}
            label="Today's Signups"
            value={statsLoading || statsError || !stats ? '—' : String(stats.today)}
            hint="Registered today"
          />
          <StatCard
            icon={<Globe className="size-4" />}
            label="Widget colour detected"
            value={statsLoading || statsError || !stats ? '—' : String(stats.scannedWebsites)}
            hint="Workspaces with a detected brand colour"
          />
          <StatCard
            icon={<TrendingUp className="size-4" />}
            label="Colour-detected ratio"
            value={statsLoading || statsError || !stats ? '—' : `${stats.conversionRate}%`}
            hint="Detected-colour workspaces vs signups"
          />
        </div>

        {/* Signups table */}
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold tracking-tight">Recent Signups</h2>
            <div className="relative w-full sm:w-auto">
              <label htmlFor="signup-search" className="sr-only">Search signups by name, email, or company</label>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                id="signup-search"
                type="search"
                value={search}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="Search by name, email, or company…"
                className="min-h-11 w-full rounded-full border border-hairline bg-surface pl-9 pr-11 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:shadow-glow sm:w-72"
              />
              {search && (
                <button type="button" aria-label="Clear signup search" onClick={() => handleSearchChange('')} className="absolute right-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground">
                  <X className="size-4" />
                </button>
              )}
            </div>
          </div>

          {/* Mobile: stacked cards instead of a squeezed table */}
          <div className="mt-5 space-y-3 sm:hidden">
            {loading ? (
              Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-24 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" />)
            ) : listError && items.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-hairline p-4 text-center">
                <p className="text-sm text-muted-foreground">Signups could not be loaded.</p>
                <DashButton variant="ghost" className="mt-3" onClick={loadSignups}><RefreshCw className="size-4" /> Retry</DashButton>
              </div>
            ) : items.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-hairline p-4 text-center text-sm text-muted-foreground">No signups found{search ? ' matching your search.' : '.'}</p>
            ) : items.map((item) => (
              <article key={item.id} className="rounded-2xl border border-hairline bg-surface-2/50 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="break-words font-semibold text-foreground">{item.name || '—'}</h3>
                    <p className="break-all text-sm text-muted-foreground">{item.email}</p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(item.createdAt)}</span>
                </div>
                {item.company && <p className="mt-2 text-sm text-foreground">{item.company}</p>}
                <p className="mt-1 text-xs text-muted-foreground">{item.website ? 'Website given' : 'No website'}</p>
                {item.website && (
                  <a href={item.website} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center gap-1 break-all text-sm font-medium text-primary hover:underline">
                    {item.website.replace(/^https?:\/\//, '').replace(/\/$/, '')} <ExternalLink className="size-3.5 shrink-0" />
                  </a>
                )}
              </article>
            ))}
          </div>

          <div className="mt-5 hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[640px] text-left text-sm" aria-label="Recent signups">
              <thead>
                <tr className="border-b border-hairline text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <th scope="col" className="pb-3 pr-4">Name</th>
                  <th scope="col" className="pb-3 pr-4">Email</th>
                  <th scope="col" className="hidden pb-3 pr-4 md:table-cell">Company / Website</th>
                  <th scope="col" className="hidden pb-3 pr-4 sm:table-cell">Signed Up</th>
                  <th scope="col" className="pb-3 pr-4">Status</th>
                  <th scope="col" className="pb-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i}>
                      {Array.from({ length: 6 }).map((__, j) => (
                        <td key={j} className="py-3 pr-4">
                          <div className="h-4 animate-pulse rounded bg-surface-2/60" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : listError && items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                      <p>Signups could not be loaded — this is an error, not an empty list.</p>
                      <DashButton variant="ghost" className="mt-3" onClick={loadSignups}><RefreshCw className="size-4" /> Retry</DashButton>
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                      No signups found{search ? ' matching your search.' : '.'}
                      {search && <span className="mt-3 block"><DashButton variant="ghost" onClick={() => handleSearchChange('')}>Clear search</DashButton></span>}
                    </td>
                  </tr>
                ) : (
                  items.map((item) => (
                    <tr key={item.id} className="transition hover:bg-surface-2/40">
                      <td className="py-3 pr-4">
                        <span className="font-medium text-foreground">{item.name || '—'}</span>
                      </td>
                      <td className="py-3 pr-4 text-muted-foreground">{item.email}</td>
                      <td className="hidden py-3 pr-4 md:table-cell">
                        <div className="flex flex-col">
                          {item.company && <span className="text-foreground">{item.company}</span>}
                          {item.website && (
                            <a
                              href={item.website}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                            >
                              {item.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                              <ExternalLink className="size-3" />
                            </a>
                          )}
                          {!item.company && !item.website && <span className="text-muted-foreground">—</span>}
                        </div>
                      </td>
                      <td className="hidden py-3 pr-4 sm:table-cell">
                        <span className="text-muted-foreground">{formatRelativeTime(item.createdAt)}</span>
                      </td>
                      <td className="py-3 pr-4">
                        <span className="text-xs text-muted-foreground">{item.website ? 'Website given' : 'No website'}</span>
                      </td>
                      <td className="py-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {item.website && (
                            <a
                              href={item.website}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground"
                              title="View Website"
                              aria-label="View website"
                            >
                              <ExternalLink className="size-3.5" />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="mt-5 flex items-center justify-between border-t border-hairline pt-4">
              <p className="text-xs text-muted-foreground">
                {total === 0 ? '0 results' : `${(page - 1) * 20 + 1}–${Math.min(page * 20, total)} of ${total}`}
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground disabled:opacity-40"
                  aria-label="Previous page"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <span className="text-xs tabular-nums text-muted-foreground">
                  Page {page} of {totalPages}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground disabled:opacity-40"
                  aria-label="Next page"
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </DashboardLayout>
  );
}
