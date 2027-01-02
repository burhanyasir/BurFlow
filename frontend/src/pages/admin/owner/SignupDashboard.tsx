import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, Panel, DashButton } from '../../../components/dash/ui';
import { BigNumber, DayBars } from '../../../components/dash/charts';
import { useToast } from '../../../components/ui/Toast';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { safeWebsiteHref, safeMailtoHref } from '../../../lib/safe-url';
import { Search, ChevronLeft, ChevronRight, RefreshCw, ExternalLink, X, AlertTriangle, Mail, Crown, CreditCard } from 'lucide-react';
import { isOwnerSessionError, clearOwnerSession } from '../../../lib/owner-session-core';

function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('owner_token');
  // Bounded one-shot reads via the shared core (lat0832): GET/HEAD
  // settle at 30s on a hung socket, mutations stay unbounded.
  return ownerFetchJson<T>(`${API_BASE}/owner${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
}


interface SignupItem {
  id: string;
  name: string;
  email: string;
  company: string;
  website: string;
  createdAt: string;
  scanned: boolean | null;
  plan?: string | null;
  emailVerified?: boolean | null;
  tenantId?: string | null;
  tenantName?: string | null;
  currentPlan?: string | null;
  subscriptionStatus?: string | null;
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
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

export default function SignupDashboard() {
  const navigate = useNavigate();
  const { addToast } = useToast();

  const [stats, setStats] = useState<SignupStats | null>(null);
  const [pageData, setPageData] = useState<SignupPage | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const data = await ownerFetch<SignupStats>('/signups/stats');
      setStats(data);
      setStatsError(null);
    } catch (err: any) {
      if (isOwnerSessionError(err)) { clearOwnerSession(); navigate('/owner'); return; }
      // Never render a failed load as zero signups.
      setStatsError(err?.message || 'Signup numbers could not be loaded');
      addToast('Signup numbers could not be loaded', 'error');
    } finally {
      setStatsLoading(false);
    }
  }, [addToast, navigate]);

  // Search fires per keystroke: only the newest request may land, or a
  // slow earlier response overwrites the current search with stale rows
  // (and a false "no match" for the term now in the box).
  const signupsRequestSeq = useRef(0);
  const loadSignups = useCallback(async () => {
    const seq = ++signupsRequestSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (search) params.set('search', search);
      const data = await ownerFetch<SignupPage>(`/signups?${params}`);
      if (seq !== signupsRequestSeq.current) return;
      setPageData(data);
      setListError(null);
    } catch (err: any) {
      if (seq !== signupsRequestSeq.current) return;
      if (isOwnerSessionError(err)) { clearOwnerSession(); navigate('/owner'); return; }
      setListError(err?.message || 'The signup list could not be loaded');
      addToast('The signup list could not be loaded', 'error');
    } finally {
      if (seq === signupsRequestSeq.current) setLoading(false);
    }
  }, [page, search, addToast, navigate]);

  useEffect(() => { loadStats(); }, [loadStats]);
  // Debounced: typing used to fire one owner scan per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => { void loadSignups(); }, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadSignups, search]);

  const handleSearchChange = (value: string) => {
    setSearch(value);
    setPage(1);
  };

  const handleRefresh = () => { loadStats(); loadSignups(); };

  const items = pageData?.items || [];
  const todayKey = new Date().toISOString().slice(0, 10);
  const isToday = (item: SignupItem) => item.createdAt?.slice(0, 10) === todayKey;
  const stageLabel = (item: SignupItem) => isToday(item) ? 'New today' : 'Signed up earlier';
  const planAtSignup = (item: SignupItem) => item.plan
    ? `${item.plan.charAt(0).toUpperCase() + item.plan.slice(1)} plan at signup`
    : null;
  // fe0653: tenant name is owner-typed and may be Arabic — isolate it
  // in a first-strong <bdi> (fe0553 pattern) so the ' · ' separators
  // and plan/status tail stay outside the RTL run.
  const currentState = (item: SignupItem) => item.tenantId
    ? <><bdi>{item.tenantName || 'Business'}</bdi>{` · ${item.currentPlan ? item.currentPlan.charAt(0).toUpperCase() + item.currentPlan.slice(1) : 'Free'} plan now${item.subscriptionStatus ? ` · ${item.subscriptionStatus.replace(/_/g, ' ')}` : ''}`}</>
    : 'Business not found (may have been deleted)';
  const manageHref = (item: SignupItem) => `/owner?search=${encodeURIComponent(item.email)}`;
  const noWebsiteOnPage = items.filter((item) => !item.website).length;
  const total = pageData?.total || 0;
  const totalPages = pageData?.totalPages || 1;
  const signupDays = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (13 - i));
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    return {
      label: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
      count: items.filter((item) => {
        const c = new Date(item.createdAt);
        return !Number.isNaN(c.getTime()) && `${c.getFullYear()}-${c.getMonth()}-${c.getDate()}` === key;
      }).length,
    };
  });

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title="New signups"
          sub="People who created a BurFlow account, newest first."
          actions={<>
            <a href="/owner" className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground"><Crown className="size-4" /> Owner panel</a>
            <a href="/dashboard/billing/manual" className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground"><CreditCard className="size-4" /> Manual billing</a>
            <DashButton variant="ghost" onClick={handleRefresh}>
              <RefreshCw className="size-4" /> Refresh
            </DashButton>
          </>}
        />

        {(statsError || listError) && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/40 bg-error-300/20 px-4 py-3">
            <AlertTriangle className="size-5 shrink-0 text-error-500" />
            <p className="min-w-0 flex-1 text-sm text-foreground">
              {statsError && <>Signup numbers could not be loaded ({statsError}). </>}
              {listError && <>The signup list could not be loaded ({listError}). </>}
              Missing numbers are shown as a dash, never as zero.
            </p>
            <DashButton variant="ghost" onClick={handleRefresh}><RefreshCw className="size-4" /> Retry</DashButton>
          </div>
        )}

        {/* Needs your attention — only when something is waiting */}
        {!statsLoading && !loading && !statsError && !listError && ((stats?.today ?? 0) > 0 || noWebsiteOnPage > 0) && (
          <section aria-labelledby="signup-attention-heading" className="rounded-3xl border border-warning-300/30 bg-warning-300/5 p-5">
            <h2 id="signup-attention-heading" className="text-[15px] font-bold tracking-tight">Needs your attention</h2>
            <ul className="mt-3 space-y-3">
              {!!stats && stats.today > 0 && (
                <li className="flex flex-wrap items-center gap-3 rounded-3xl border border-hairline bg-surface shadow-soft px-4 py-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-warning-300/20 text-base font-bold tabular-nums text-warning-300">{stats.today}</span>
                  <span className="min-w-0 flex-1 text-sm font-semibold text-foreground">{stats.today} {stats.today === 1 ? 'person' : 'people'} signed up today</span>
                  <a href="#signup-list" className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">See the list</a>
                </li>
              )}
              {noWebsiteOnPage > 0 && (
                <li className="flex flex-wrap items-center gap-3 rounded-3xl border border-hairline bg-surface shadow-soft px-4 py-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-warning-300/20 text-base font-bold tabular-nums text-warning-300">{noWebsiteOnPage}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-foreground">{noWebsiteOnPage} on this page gave no website</span>
                    <span className="block text-xs text-muted-foreground">Email them and ask for their website link.</span>
                  </span>
                  <a href="#signup-list" className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">See who they are</a>
                </li>
              )}
            </ul>
          </section>
        )}

        {/* Headline numbers — a failed load shows a dash, never zero */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
          <BigNumber label="All signups ever" value={statsLoading || statsError || !stats ? '—' : stats.total.toLocaleString()} />
          <BigNumber label="Signed up today" value={statsLoading || statsError || !stats ? '—' : stats.today.toLocaleString()} />
          <BigNumber label="Brand colour found" value={statsLoading || statsError || !stats ? '—' : stats.scannedWebsites.toLocaleString()}>
            <p className="mt-1.5 text-xs text-muted-foreground">{statsLoading || statsError || !stats ? 'Could not load — retry above.' : `${stats.conversionRate}% of signups had a brand colour found (rough guide, not sales)`}</p>
          </BigNumber>
        </div>

        {!loading && !listError && (
          <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6" aria-label="Signups per day">
            <h2 className="text-base font-bold tracking-tight">Signups per day</h2>
            <p className="mb-4 mt-0.5 text-xs text-muted-foreground">Last 14 days, from the {items.length} signups on this page{search ? ' matching your search' : ''}.</p>
            <DayBars data={signupDays.map((d) => d.count)} labels={signupDays.map((d) => d.label)} emptyText="No signups on this page in the last 14 days." />
          </section>
        )}

        {/* Signups table */}
        <Panel>
          <div id="signup-list" className="scroll-mt-24">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-bold tracking-tight">Latest signups</h2>
              <p className="mt-1 text-sm text-muted-foreground">Open their website, or email them.</p>
            </div>
            <div className="relative w-full sm:w-auto">
              <label htmlFor="signup-search" className="sr-only">Search signups by name, email, or company</label>
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                id="signup-search"
                dir="auto"
                type="search"
                value={search}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="Search by name, email, or company…"
                className="min-h-11 w-full rounded-full border border-hairline bg-surface ps-9 pe-11 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:shadow-glow sm:w-72"
              />
              {search && (
                <button type="button" aria-label="Clear signup search" onClick={() => handleSearchChange('')} className="absolute end-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground">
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
              <div className="rounded-2xl border border-dashed border-hairline p-4 text-center">
                <p className="text-sm font-medium text-foreground">{total > 0 ? 'No signups on this page.' : search ? 'No signups match your search.' : 'No signups yet.'}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{total > 0 ? `This page is past the ${total} signup${total === 1 ? '' : 's'} found — they are on earlier pages.` : search ? 'Try a different name, email or business, or clear the search.' : 'When someone creates a BurFlow account, they appear here, newest first.'}</p>
                {total > 0
                  ? <DashButton variant="ghost" className="mt-3" onClick={() => setPage(1)}>Go to the first page</DashButton>
                  : search
                  ? <DashButton variant="ghost" className="mt-3" onClick={() => handleSearchChange('')}>Clear search</DashButton>
                  : <a href="/owner" className="mt-3 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Go to owner panel</a>}
              </div>
            ) : items.map((item) => (
              <article key={item.id} className="rounded-2xl border border-hairline bg-surface-2/50 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="break-words font-semibold text-foreground"><bdi>{item.name || '—'}</bdi></h3>
                    <p className="break-all text-sm text-muted-foreground">{item.email}</p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(item.createdAt)}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${isToday(item) ? 'bg-warning-300/20 text-warning-300' : 'bg-surface text-muted-foreground'}`}>{stageLabel(item)}</span>
                  <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-medium text-muted-foreground">{item.website ? 'Website given' : 'No website given'}</span>
                  {planAtSignup(item) && <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-medium text-muted-foreground">{planAtSignup(item)}</span>}
                </div>
                {item.company && <p className="mt-2 text-sm text-foreground"><bdi>{item.company}</bdi></p>}
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  {currentState(item)}{item.emailVerified === false ? ' · email not verified yet' : item.emailVerified ? ' · email verified' : ''}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {item.website ? 'Next step: open their website to see the business, then follow up by email if needed.' : 'Next step: email them and ask for their website link so BurFlow can learn about their business.'}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {safeWebsiteHref(item.website) && (
                    <a href={safeWebsiteHref(item.website)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 break-all rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">
                      Open website <ExternalLink className="size-3.5 shrink-0" />
                    </a>
                  )}
                  <a href={safeMailtoHref(item.email)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground">
                    <Mail className="size-4" /> Email them
                  </a>
                  {item.tenantId && (
                    <a href={manageHref(item)} className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">
                      Manage business
                    </a>
                  )}
                </div>
              </article>
            ))}
          </div>

          <div className="mt-5 hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[640px] text-start text-sm" aria-label="Latest signups">
              <thead>
                <tr className="border-b border-hairline text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <th scope="col" className="pb-3 pe-4">Person</th>
                  <th scope="col" className="pb-3 pe-4">Email</th>
                  <th scope="col" className="hidden pb-3 pe-4 md:table-cell">Business / website</th>
                  <th scope="col" className="hidden pb-3 pe-4 sm:table-cell">Signed up</th>
                  <th scope="col" className="pb-3 pe-4">Where they are</th>
                  <th scope="col" className="pb-3 text-right">Next step</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i}>
                      {Array.from({ length: 6 }).map((__, j) => (
                        <td key={j} className="py-3 pe-4">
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
                      <p className="font-medium text-foreground">{total > 0 ? 'No signups on this page.' : search ? 'No signups match your search.' : 'No signups yet.'}</p>
                      <p className="mt-1 text-xs">{total > 0 ? `This page is past the ${total} signup${total === 1 ? '' : 's'} found — they are on earlier pages.` : search ? 'Try a different name, email or business, or clear the search.' : 'When someone creates a BurFlow account, they appear here, newest first.'}</p>
                      {total > 0
                        ? <span className="mt-3 block"><DashButton variant="ghost" onClick={() => setPage(1)}>Go to the first page</DashButton></span>
                        : search
                        ? <span className="mt-3 block"><DashButton variant="ghost" onClick={() => handleSearchChange('')}>Clear search</DashButton></span>
                        : <a href="/owner" className="mt-3 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Go to owner panel</a>}
                    </td>
                  </tr>
                ) : (
                  items.map((item) => (
                    <tr key={item.id} className="transition hover:bg-surface-2/40">
                      <td className="py-3 pe-4">
                        <span className="font-medium text-foreground"><bdi>{item.name || '—'}</bdi></span>
                      </td>
                      <td className="py-3 pe-4 text-muted-foreground">{item.email}</td>
                      <td className="hidden py-3 pe-4 md:table-cell">
                        <div className="flex flex-col">
                          {item.company && <span className="text-foreground"><bdi>{item.company}</bdi></span>}
                          {item.website && (safeWebsiteHref(item.website) ? (
                            <a
                              href={safeWebsiteHref(item.website)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-h-6 items-center gap-1 text-xs text-primary hover:underline"
                            >
                              {item.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                              <ExternalLink className="size-3" />
                            </a>
                          ) : (
                            <span className="break-all text-xs text-muted-foreground">{item.website}</span>
                          ))}
                          {!item.company && !item.website && <span className="text-muted-foreground">—</span>}
                        </div>
                      </td>
                      <td className="hidden py-3 pe-4 sm:table-cell">
                        <span className="text-muted-foreground">{formatRelativeTime(item.createdAt)}</span>
                      </td>
                      <td className="py-3 pe-4">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${isToday(item) ? 'bg-warning-300/20 text-warning-300' : 'bg-surface-2 text-muted-foreground'}`}>{stageLabel(item)}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">{item.website ? 'Website given' : 'No website given'}{planAtSignup(item) ? ` · ${planAtSignup(item)}` : ''}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">{currentState(item)}{item.emailVerified === false ? ' · email not verified yet' : ''}</span>
                      </td>
                      <td className="py-3 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {safeWebsiteHref(item.website) && (
                            <a
                              href={safeWebsiteHref(item.website)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-h-11 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-3 text-xs font-semibold text-primary transition hover:bg-primary/20"
                            >
                              Open website <ExternalLink className="size-3.5" />
                            </a>
                          )}
                          <a
                            href={safeMailtoHref(item.email)}
                            className="inline-flex min-h-11 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-xs font-semibold text-foreground transition hover:bg-surface-2"
                            title={item.website ? 'Email this person' : 'Email them and ask for their website link'}
                          >
                            <Mail className="size-3.5" /> {item.website ? 'Email them' : 'Email for website'}
                          </a>
                          {item.tenantId && (
                            <a
                              href={manageHref(item)}
                              className="inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-3 text-xs font-semibold text-primary transition hover:bg-primary/20"
                            >
                              Manage business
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
          </div>
        </Panel>
      </div>
    </DashboardLayout>
  );
}
