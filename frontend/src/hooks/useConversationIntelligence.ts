import { useState, useEffect, useCallback, useRef } from 'react';
import type { SessionsResponse, SessionDetail, AnalyticsResponse, DashboardMetrics, SessionSummary, LeadSummary, FollowUpSummary, Note, TimelineEvent } from '../types/conversation-intelligence';
import { storage } from '../lib/storage';

import { API_BASE } from '../lib/api-client';
import { SingleFlight, oneShotReadTimeoutMs, withTimeout } from '../lib/poll-guard-core';
import { toCsv } from '../lib/csv';

/**
 * Bound for dashboard poll reads (lat0353). Generous for a cold-wake
 * backend and heavier reads (200 sessions, analytics), but finite:
 * useBackoffPolling only schedules its next tick after load() settles,
 * so one hung socket with no bound killed bell/analytics polling for
 * the whole session and failure backoff never engaged.
 */
export const DASHBOARD_POLL_TIMEOUT_MS = 30_000;

async function fetchJson<T>(url: string, options?: RequestInit & { timeoutMs?: number | null }): Promise<T> {
  const { timeoutMs, signal: outerSignal, ...init } = options ?? {};
  const run = async (signal?: AbortSignal): Promise<T> => {
    const token = storage.getToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`${API_BASE}${url}`, {
      headers: { ...headers, ...init.headers as Record<string, string> | undefined },
      ...init,
      signal,
    });
    if (!res.ok) {
      // fe1432: raw error body (unbounded) must not reach the UI;
      // drain it so the connection can close cleanly, status only.
      await res.text().catch(() => '');
      throw new Error(`API error ${res.status}`);
    }
    // fe1553: an ok-status non-JSON body (proxy HTML) rejects
    // res.json() with a SyntaxError whose message embeds a raw-body
    // snippet, and the hooks display err.message — generic frame
    // only. A mid-body abort still propagates as AbortError.
    return res.json().catch((err: any) => {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      throw new Error(`API error ${res.status}`);
    });
  };
  // Bound (headers + body) via the shared one-shot decision
  // (lat1353): poll reads keep their explicit timeoutMs, one-shot
  // GET reads (session detail, dashboard, notes/tags/timeline,
  // leads, follow-ups, visitor funnel) now bound at the same 30s
  // ladder instead of hanging on their loading state forever, a
  // caller signal keeps its own ladder, timeoutMs:null opts out,
  // and mutations stay unbounded — aborting the client does not
  // cancel the server and a retry could double-apply them
  // (lat0232 rule). Bound expiry rejects as REQUEST_TIMEOUT into
  // the hooks' existing error states.
  const boundMs = timeoutMs !== undefined && timeoutMs !== null && timeoutMs > 0
    ? timeoutMs
    : oneShotReadTimeoutMs(init.method, !!outerSignal, timeoutMs);
  if (boundMs === null) return run(outerSignal ?? undefined);
  return withTimeout(boundMs, outerSignal ?? undefined, (signal) => run(signal));
}


/**
 * Polling with failure backoff + hidden-tab pause. Replaces fixed
 * setInterval polling that kept hammering the API every pollMs even
 * when every request was failing or the tab was in the background:
 * success waits pollMs, each consecutive failure doubles the wait
 * (capped at 60s), and a hidden tab defers until it is visible again.
 * The next tick is only scheduled after load() settles, so loaders
 * must be time-bounded (DASHBOARD_POLL_TIMEOUT_MS) — an unbounded
 * hung load would stop polling for the whole session (lat0353).
 */
export function useBackoffPolling(load: () => Promise<boolean>, pollMs?: number) {
  useEffect(() => {
    if (!pollMs || pollMs <= 0) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    const schedule = (delay: number) => {
      if (cancelled) return;
      timer = setTimeout(tick, delay);
    };
    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule(pollMs);
        return;
      }
      const ok = await load().catch(() => false);
      if (cancelled) return;
      failures = ok ? 0 : failures + 1;
      schedule(ok ? pollMs : Math.min(60_000, pollMs * 2 ** failures));
    };
    schedule(pollMs);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [load, pollMs]);
}

// ─── Session List ────────────────────────────────────────
export function useSessions(limit = 50, offset = 0, pollMs?: number) {
  const hasDataRef = useRef(false);
  const guardRef = useRef(new SingleFlight());
  const [data, setData] = useState<(SessionsResponse & { sessions: SessionSummary[] }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Single-flight: initial load, poll tick and manual reload join one
  // bounded attempt instead of racing (slow first answer overwriting
  // a fresher poll result, lat0353).
  const load = useCallback((): Promise<boolean> => guardRef.current.run('load', async (): Promise<boolean> => {
    if (!hasDataRef.current) setLoading(true);
    setError(null);
    try {
      const res = await fetchJson<SessionsResponse>(`/admin/sessions?limit=${limit}&offset=${offset}`, { timeoutMs: DASHBOARD_POLL_TIMEOUT_MS });
      hasDataRef.current = true;
      setData(res);
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  }), [limit, offset]);

  useEffect(() => { load(); }, [load]);
  useBackoffPolling(load, pollMs);

  return { data, loading, error, reload: load };
}

// ─── Session Detail ──────────────────────────────────────
export function useSessionDetail(sessionId: string | null) {
  const [data, setData] = useState<(SessionDetail & { notes?: Note[]; timeline?: TimelineEvent[] }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchJson<SessionDetail>(`/admin/sessions/${sessionId}`);
      setData(res);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => { load(); }, [load]);

  return { data, loading, error, reload: load };
}

// ─── Analytics ───────────────────────────────────────────
export function useAnalytics(pollMs?: number) {
  const hasDataRef = useRef(false);
  const guardRef = useRef(new SingleFlight());
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((): Promise<boolean> => guardRef.current.run('load', async (): Promise<boolean> => {
    if (!hasDataRef.current) setLoading(true);
    setError(null);
    try {
      const res = await fetchJson<AnalyticsResponse>('/admin/analytics', { timeoutMs: DASHBOARD_POLL_TIMEOUT_MS });
      hasDataRef.current = true;
      setData(res);
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  }), []);

  useEffect(() => { load(); }, [load]);
  useBackoffPolling(load, pollMs);

  return { data, loading, error, reload: load };
}

// ─── Dashboard ───────────────────────────────────────────
export function useDashboard() {
  const [data, setData] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sessionsRes, analyticsRes] = await Promise.all([
        fetchJson<SessionsResponse>('/admin/sessions?limit=200&offset=0'),
        fetchJson<AnalyticsResponse>('/admin/analytics'),
      ]);

      const withIntel = sessionsRes.sessions.filter(s => s.hasIntel);
      const personaCounts: Record<string, number> = {};
      const stageCounts: Record<string, number> = {};
      for (const s of withIntel) {
        personaCounts[s.persona] = (personaCounts[s.persona] || 0) + 1;
        stageCounts[s.funnelStage] = (stageCounts[s.funnelStage] || 0) + 1;
      }

      const topPersona = Object.entries(personaCounts).sort((a, b) => b[1] - a[1])[0];
      const topStage = Object.entries(stageCounts).sort((a, b) => b[1] - a[1])[0];

      const activeSessionCount = sessionsRes.sessions.filter(s => s.stateMachine !== 'expired').length;

      setData({
        totalSessions: sessionsRes.total,
        activeSessions: activeSessionCount,
        avgTurns: analyticsRes.avgTurns,
        avgBuyingIntentRate: analyticsRes.avgBuyingIntentRate,
        qualificationCompletionRate: analyticsRes.qualificationCompletionRate,
        topPersona: topPersona?.[0] ?? 'N/A',
        topPersonaPercent: topPersona ? Math.round((topPersona[1] / withIntel.length) * 100) : 0,
        topFunnelStage: topStage?.[0] ?? 'N/A',
        topFunnelStagePercent: topStage ? Math.round((topStage[1] / withIntel.length) * 100) : 0,
        recentSessions: sessionsRes.sessions.slice(0, 5),
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  return { data, loading, error, reload: load };
}

// ─── Operational Actions ─────────────────────────────────

export async function updateSessionStatus(sessionId: string, status: string): Promise<void> {
  await fetchJson(`/admin/sessions/${sessionId}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  });
}

export async function assignSessionOwner(sessionId: string, owner: string): Promise<void> {
  await fetchJson(`/admin/sessions/${sessionId}/owner`, {
    method: 'PUT',
    body: JSON.stringify({ ownerId: owner || null }),
  });
}

export async function toggleSessionFlag(sessionId: string, flagged: boolean): Promise<void> {
  await fetchJson(`/admin/sessions/${sessionId}/flag`, {
    method: 'PUT',
    body: JSON.stringify({ flagged }),
  });
}

export async function toggleSessionArchive(sessionId: string, archived: boolean): Promise<void> {
  await fetchJson(`/admin/sessions/${sessionId}/archive`, {
    method: 'PUT',
    body: JSON.stringify({ archived }),
  });
}

export async function createSessionNote(sessionId: string, author: string, message: string): Promise<Note> {
  return fetchJson<Note>(`/admin/sessions/${sessionId}/notes`, {
    method: 'POST',
    body: JSON.stringify({ content: message }),
  });
}

export async function getSessionNotes(sessionId: string): Promise<Note[]> {
  return fetchJson<Note[]>(`/admin/sessions/${sessionId}/notes`);
}

export async function updateSessionTags(sessionId: string, tags: string[]): Promise<{ tags: string[] }> {
  return fetchJson<{ tags: string[] }>(`/admin/sessions/${sessionId}/tags`, {
    method: 'PUT',
    body: JSON.stringify({ tags }),
  });
}

export async function getSessionTags(sessionId: string): Promise<{ tags: string[] }> {
  return fetchJson<{ tags: string[] }>(`/admin/sessions/${sessionId}/tags`);
}

export async function getSessionTimeline(sessionId: string): Promise<TimelineEvent[]> {
  return fetchJson<TimelineEvent[]>(`/admin/sessions/${sessionId}/timeline`);
}

// ─── Leads ───────────────────────────────────────────────
export async function fetchLeads(
  limit = 50,
  offset = 0,
  filter: { stage?: string; overdue?: boolean; assignedTo?: string; tag?: string } = {},
): Promise<{ leads: LeadSummary[]; total: number; qualifiedTotal?: number; truncated?: boolean; scannedLeads?: number; totalLeads?: number }> {
  // Backend paginates by page/limit and ignores offset — sending offset made
  // every page repeat page 1.
  const page = Math.floor(offset / limit) + 1;
  const params = new URLSearchParams({ limit: String(limit), page: String(page) });
  if (filter.stage) params.set('stage', filter.stage);
  if (filter.overdue) params.set('overdue', 'true');
  if (filter.assignedTo) params.set('assignedTo', filter.assignedTo);
  if (filter.tag) params.set('tag', filter.tag);
  return fetchJson<{ leads: LeadSummary[]; total: number; qualifiedTotal?: number; truncated?: boolean; scannedLeads?: number; totalLeads?: number }>(`/admin/leads?${params}`);
}

export async function updateLeadCrm(
  leadId: string,
  patch: { stage?: string; tags?: string[]; assignedToUserId?: string | null; nextFollowUpAt?: string | null; activityNote?: string; revenue?: { amount: number; currency: string }; expectedValue?: { amount: number; currency: string } },
): Promise<void> {
  await fetchJson(`/leads/${encodeURIComponent(leadId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

// ─── Follow-ups ──────────────────────────────────────────
export async function fetchFollowUps(limit = 50, offset = 0): Promise<{ followups: FollowUpSummary[]; total: number; scanned?: number; truncated?: boolean }> {
  const page = Math.floor(offset / limit) + 1;
  return fetchJson<{ followups: FollowUpSummary[]; total: number; scanned?: number; truncated?: boolean }>(`/admin/followups?limit=${limit}&page=${page}`);
}

export async function updateFollowUp(leadId: string, action: 'complete' | 'snooze' | 'reopen', snoozeDays?: number): Promise<void> {
  await fetchJson(`/admin/followups/${leadId}`, {
    method: 'PATCH',
    body: JSON.stringify(snoozeDays === undefined ? { action } : { action, snoozeDays }),
  });
}

// ─── Export ──────────────────────────────────────────────
export function exportSessionsJson(sessions: SessionSummary[]): void {
  // Session id is a bearer credential (security31): the dashboard
  // keeps it as its join key, the downloaded file must not carry it.
  const rows = sessions.map(({ sessionId: _sessionId, ...rest }) => rest);
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
  downloadBlob(blob, 'conversations.json');
}

export function exportSessionsCsv(sessions: SessionSummary[]): void {
  // No Session ID column: bearer credential, file leaves the building.
  const headers = ['Created', 'Updated', 'State', 'Turns', 'Persona', 'Funnel Stage', 'Buying Intent', 'Status', 'Owner', 'Tags'];
  const rows = sessions.map(s => [
    s.createdAt,
    s.updatedAt,
    s.stateMachine,
    s.turnCount,
    s.persona,
    s.funnelStage,
    s.buyingIntentDetected ? 'Yes' : 'No',
    s.status || '',
    s.owner || '',
    (s.tags || []).join('; '),
  ]);
  // Shared escaping: owner/tags/persona are visitor/member-influenced
  // and must not execute as spreadsheet formulas on open.
  const csv = toCsv(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv' });
  downloadBlob(blob, 'conversations.csv');
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Visitor behavior funnel (aggregate only) ────────────────
export interface VisitorFunnelStage {
  type: string;
  events: number;
  sessions: number;
  conversionFromPageViewPct: number | null;
  basis?: 'any_session';
}
export interface SequentialFunnelStage {
  type: string;
  sessions: number;
  conversionFromPreviousPct: number | null;
  conversionFromFirstPct: number | null;
}
export interface FunnelComparison {
  days: number;
  current: { totalSessions: number; stages: { type: string; events: number; sessions: number }[] };
  previous: { totalSessions: number; stages: { type: string; events: number; sessions: number }[] };
  stageDeltas: { type: string; sessionsDelta: number; sessionsDeltaPct: number | null }[];
  totalSessionsDelta: number;
  totalSessionsDeltaPct: number | null;
}
export interface VisitorFunnel {
  days: number;
  totalSessions?: number;
  dailySessions?: { date: string; sessions: number; pageViews: number }[];
  stages: VisitorFunnelStage[];
  sequentialFunnel?: SequentialFunnelStage[];
  sequentialTruncated?: boolean;
  /** Bounded sequential-scan coverage (hunt0953); absent on old payloads. */
  sequentialScannedEvents?: number;
  sequentialTotalEvents?: number;
  journeysTruncated?: boolean;
  /** Bounded journey-scan coverage (hunt0953); absent on old payloads. */
  journeysScannedEvents?: number;
  journeysTotalEvents?: number;
  engagementFunnel?: {
    stages: {
      type: string; count: number;
      basis: 'sequential_session' | 'recorded';
      unit?: 'sessions' | 'leads' | 'leads_with_booking' | 'orders_and_recorded_sales';
      conversionFromPreviousPct: number | null;
      conversionFromFirstPct: number | null;
    }[];
    recordedTruncated: boolean;
    recordedScannedLeads?: number;
    recordedTotalLeads?: number;
    sequentialTruncated?: boolean;
    sequentialScannedEvents?: number;
    sequentialTotalEvents?: number;
    note: string;
  };
  /** Store order-feed aggregate; null/absent for booking/SaaS kinds. */
  orderFeed?: {
    businessKind: 'store' | 'booking' | 'saas' | 'unknown';
    orders: number;
    /** Bought orders linked to an anonymous visitor session (dashqa-dec30). */
    linkedOrders?: number;
    linkedSessions?: number;
    revenueByCurrency: { currency: string; amount: number; orders: number }[];
    truncated: boolean;
    /** Bounded order-scan coverage (sup0832); absent on old payloads. */
    scannedEvents?: number;
    totalEvents?: number;
    preWindowScannedEvents?: number;
    preWindowTotalEvents?: number;
  } | null;
  comparison?: FunnelComparison;
  topPaths: { path: string; pageType: string; views: number; sessions?: number }[];
  /** Bounded most-viewed-pages aggregate coverage (sup1032); absent on old payloads. */
  topPathsTruncated?: boolean;
  topPathsScannedGroups?: number;
  topPathsTotalGroups?: number;
  sources?: { source: string; sessions: number; pageViews: number; sharePct: number | null }[];
  /** Bounded visitor-source aggregate coverage (sup0832-dash); absent on old payloads. */
  sourcesTruncated?: boolean;
  sourcesScannedGroups?: number;
  sourcesTotalGroups?: number;
  /** Distinct page/journey totals before the presentation cuts
   *  (dash0953); absent on old payloads. */
  topPathsTotal?: number;
  entryPages?: { path: string; pageType: string; sessions: number }[];
  entryPagesTotal?: number;
  exitPages?: { path: string; pageType: string; sessions: number }[];
  exitPagesTotal?: number;
  dwellBuckets?: { bucket: string; exits: number; sessions: number; sharePct: number | null }[];
  topJourneys?: { journey: string; sessions: number }[];
  topJourneysTotal?: number;
  proactive: {
    shown: number;
    clicked: number;
    dismissed: number;
    clickRatePct: number | null;
    /** Null when dismissed exceed shown in-window (dash1953); absent on old payloads. */
    dismissRatePct?: number | null;
    /** Distinct visitors behind the prompt events (dash2053); absent on old payloads. */
    shownSessions?: number;
    clickedSessions?: number;
    dismissedSessions?: number;
    clickVisitorRatePct?: number | null;
    dismissVisitorRatePct?: number | null;
    variants?: {
      variant: 'a' | 'b' | 'unassigned';
      shown: number;
      clicked: number;
      dismissed: number;
      clickRatePct: number | null;
      dismissRatePct: number | null;
    }[];
    leadingVariant?: 'a' | 'b' | null;
    minShownForLeader?: number;
  };
  privacyNote: string;
}

// In-flight dedupe (dash0153): Home mounts this hook twice for the
// same window (DashboardPage's empty-state gate + the
// VisitorInsights panel) and Results does the same, so every
// dashboard load fired two identical heavy visitor-funnel queries
// that competed on a cold/slow backend — the panel sat on its
// loading skeleton while both crawled. Concurrent identical reads
// now join one attempt (same SingleFlight class as
// useSessions/useAnalytics, but shared across hook instances).
// Settled results are never cached: a later mount/reload refetches.
const visitorFunnelFlight = new SingleFlight();

export function useVisitorFunnel(days = 30, compare = false, enabled = true) {
  const [data, setData] = useState<VisitorFunnel | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    // Disabled (viewer role, staff-gated endpoint): never fetch, so
    // no permanent 403 error state blocks the page's empty states.
    if (!enabled) { setLoading(false); setError(null); return; }
    setLoading(true);
    setError(null);
    try {
      // Owner's timezone so "Visitors each day" buckets by local
      // calendar day, not UTC (dash2153).
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const res = await visitorFunnelFlight.run(
        `visitor-funnel:${days}:${compare ? 1 : 0}:${tz || ''}`,
        () => fetchJson<VisitorFunnel>(`/analytics/visitor-funnel?days=${days}${compare ? '&compare=1' : ''}${tz ? `&tz=${encodeURIComponent(tz)}` : ''}`),
      );
      setData(res);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [days, compare, enabled]);

  useEffect(() => { load(); }, [load]);
  return { data, loading, error, reload: load };
}

// ─── Unified Action Inbox (dashboard bell) ───────────────────
export type ActionKind = 'handoff' | 'booking' | 'unanswered' | 'followup' | 'order';
export interface ActionItem {
  id: string;
  kind: ActionKind;
  priority: 'high' | 'normal';
  title: string;
  detail: string;
  href: string;
  createdAt: string;
}
export interface ActionInbox {
  total: number;
  counts: Record<ActionKind, number>;
  items: ActionItem[];
  generatedAt: string;
  /** True when booking/followup counts cover only the newest leads
   *  the server scanned — capped numbers must never pose as exact
   *  (hunt0553). Handoff/unanswered counts stay exact. */
  truncated?: boolean;
}

export async function fetchActionInbox(limit = 20): Promise<ActionInbox> {
  return fetchJson<ActionInbox>(`/admin/action-inbox?limit=${limit}`, { timeoutMs: DASHBOARD_POLL_TIMEOUT_MS });
}
