import { useState, useEffect, useCallback, useRef } from 'react';
import type { SessionsResponse, SessionDetail, AnalyticsResponse, DashboardMetrics, SessionSummary, LeadSummary, FollowUpSummary, Note, TimelineEvent } from '../types/conversation-intelligence';
import { storage } from '../lib/storage';

import { API_BASE } from '../lib/api-client';
import { toCsv } from '../lib/csv';

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const token = storage.getToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${url}`, {
    headers: { ...headers, ...options?.headers as Record<string, string> | undefined },
    ...options,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API error ${res.status}: ${body}`);
  }
  return res.json();
}


/**
 * Polling with failure backoff + hidden-tab pause. Replaces fixed
 * setInterval polling that kept hammering the API every pollMs even
 * when every request was failing or the tab was in the background:
 * success waits pollMs, each consecutive failure doubles the wait
 * (capped at 60s), and a hidden tab defers until it is visible again.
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
  const [data, setData] = useState<(SessionsResponse & { sessions: SessionSummary[] }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<boolean> => {
    if (!hasDataRef.current) setLoading(true);
    setError(null);
    try {
      const res = await fetchJson<SessionsResponse>(`/admin/sessions?limit=${limit}&offset=${offset}`);
      hasDataRef.current = true;
      setData(res);
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  }, [limit, offset]);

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
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<boolean> => {
    if (!hasDataRef.current) setLoading(true);
    setError(null);
    try {
      const res = await fetchJson<AnalyticsResponse>('/admin/analytics');
      hasDataRef.current = true;
      setData(res);
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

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
): Promise<{ leads: LeadSummary[]; total: number; qualifiedTotal?: number }> {
  // Backend paginates by page/limit and ignores offset — sending offset made
  // every page repeat page 1.
  const page = Math.floor(offset / limit) + 1;
  const params = new URLSearchParams({ limit: String(limit), page: String(page) });
  if (filter.stage) params.set('stage', filter.stage);
  if (filter.overdue) params.set('overdue', 'true');
  if (filter.assignedTo) params.set('assignedTo', filter.assignedTo);
  if (filter.tag) params.set('tag', filter.tag);
  return fetchJson<{ leads: LeadSummary[]; total: number; qualifiedTotal?: number }>(`/admin/leads?${params}`);
}

export async function updateLeadCrm(
  leadId: string,
  patch: { stage?: string; tags?: string[]; assignedToUserId?: string | null; nextFollowUpAt?: string | null; activityNote?: string },
): Promise<void> {
  await fetchJson(`/leads/${encodeURIComponent(leadId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

// ─── Follow-ups ──────────────────────────────────────────
export async function fetchFollowUps(limit = 50, offset = 0): Promise<{ followups: FollowUpSummary[]; total: number }> {
  const page = Math.floor(offset / limit) + 1;
  return fetchJson<{ followups: FollowUpSummary[]; total: number }>(`/admin/followups?limit=${limit}&page=${page}`);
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
  journeysTruncated?: boolean;
  engagementFunnel?: {
    stages: {
      type: string; count: number;
      basis: 'sequential_session' | 'recorded';
      unit?: 'sessions' | 'leads' | 'leads_with_booking' | 'orders_and_recorded_sales';
      conversionFromPreviousPct: number | null;
      conversionFromFirstPct: number | null;
    }[];
    recordedTruncated: boolean;
    sequentialTruncated?: boolean;
    note: string;
  };
  /** Store order-feed aggregate; null/absent for booking/SaaS kinds. */
  orderFeed?: {
    businessKind: 'store' | 'booking' | 'saas' | 'unknown';
    orders: number;
    revenueByCurrency: { currency: string; amount: number; orders: number }[];
    truncated: boolean;
  } | null;
  comparison?: FunnelComparison;
  topPaths: { path: string; pageType: string; views: number; sessions?: number }[];
  sources?: { source: string; sessions: number; pageViews: number; sharePct: number | null }[];
  entryPages?: { path: string; pageType: string; sessions: number }[];
  exitPages?: { path: string; pageType: string; sessions: number }[];
  dwellBuckets?: { bucket: string; exits: number; sessions: number; sharePct: number | null }[];
  topJourneys?: { journey: string; sessions: number }[];
  proactive: {
    shown: number;
    clicked: number;
    dismissed: number;
    clickRatePct: number | null;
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
      const res = await fetchJson<VisitorFunnel>(`/analytics/visitor-funnel?days=${days}${compare ? '&compare=1' : ''}`);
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
export type ActionKind = 'handoff' | 'booking' | 'unanswered' | 'followup';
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
}

export async function fetchActionInbox(limit = 20): Promise<ActionInbox> {
  return fetchJson<ActionInbox>(`/admin/action-inbox?limit=${limit}`);
}
