import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Ban, Building2, CheckCircle, ChevronDown, Download, Eye,
  Flag, Gauge, LayoutGrid, ListChecks, Loader2, Megaphone, Power,
  RefreshCcw, RefreshCw, Search, ShieldAlert, Table2, Trash2, X,
} from 'lucide-react';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { ownerTenantsQuery } from '../../../lib/owner-powers-core';

/**
 * Admin Command Centre (owner A+B): every business owner in a
 * Table (Command Centre) or big-card Grid (Owners Grid) — same
 * data, same per-tenant powers. Nulls render as '—' / 'record
 * nahi', never invented numbers. No customer/owner emails are
 * shown in the table, grid, snapshot drawer or audit viewer.
 */

function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('owner_token');
  return ownerFetchJson<T>(`${API_BASE}/owner${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
}

export interface CommandTenant {
  id: string;
  name: string;
  slug?: string;
  plan?: string;
  subscriptionStatus?: string;
  currentPeriodEnd?: string | null;
  trialEnd?: string | null;
  conversationsCount?: number | null;
  leadsCount?: number | null;
  leads?: number | null;
  documentsCount?: number | null;
  chunksCount?: number | null;
  failedDocuments?: number | null;
  knowledgeBasesCount?: number | null;
  usageThisMonth?: number | null;
  usageLimit?: number | null;
  chatLimit?: number | null;
  chatsThisMonth?: number | null;
  createdAt?: string;
  // Fields the owner power-admin slice adds to the list payload.
  widgetPaused?: boolean | null;
  killSwitchOn?: boolean | null;
  chatLimitOverride?: number | null;
  knowledgeQuality?: { avgScore: number; turnCount: number; knowledgeGapTurns: number; days: number } | number | string | null;
  knowledgeScore?: number | string | null;
  conflictsCount?: number | null;
  knowledgeConflicts?: number | null;
  conflicts?: number | unknown[] | null;
  boughtCount?: number | null;
  ordersCount?: number | null;
  purchasesCount?: number | null;
  bought?: number | null;
  health?: string | null;
  healthStatus?: string | null;
  healthScore?: number | null;
}

const PLAN_OPTIONS = [
  { id: 'free', label: 'Free' },
  { id: 'starter', label: 'Starter' },
  { id: 'pro', label: 'Pro' },
  { id: 'advanced', label: 'Advanced' },
];
const STATUS_OPTIONS = [
  { id: 'active', label: 'Active' },
  { id: 'trialing', label: 'On trial' },
  { id: 'past_due', label: 'Payment overdue' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'expired', label: 'Ended' },
  { id: 'paused', label: 'Paused' },
];

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const fmt = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString());
function humanise(value: string | null | undefined): string {
  if (!value) return '—';
  const words = String(value).replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '—';
}
const planLabel = (plan?: string | null) =>
  PLAN_OPTIONS.find((p) => p.id === plan)?.label || humanise(plan);
const statusLabel = (status?: string | null) =>
  STATUS_OPTIONS.find((s) => s.id === status)?.label || humanise(status);

interface RowView {
  tenant: CommandTenant;
  usage: number | null;
  limit: number | null;
  pct: number | null;
  knowledge: string;
  knowledgeSub: string | null;
  conflicts: number | null;
  leads: number | null;
  bought: number | null;
  health: string;
  healthTone: 'good' | 'watch' | 'bad' | 'unknown';
  killOn: boolean | null;
}

function rowView(t: CommandTenant): RowView {
  const usage = num(t.usageThisMonth) ?? num(t.chatsThisMonth);
  const limit = num(t.usageLimit) ?? num(t.chatLimit);
  const pct = usage !== null && limit !== null && limit > 0
    ? Math.round((usage / limit) * 100) : null;

  const quality = t.knowledgeQuality ?? t.knowledgeScore ?? null;
  let knowledge = '—';
  let knowledgeSub: string | null = null;
  if (quality && typeof quality === 'object') {
    // Server shape: { avgScore 0-100, turnCount, knowledgeGapTurns, days }
    knowledge = `${Math.round(quality.avgScore)}/100`;
    knowledgeSub = `quality · ${quality.turnCount.toLocaleString()} turns · ${quality.knowledgeGapTurns.toLocaleString()} gaps (${quality.days}d)`;
  } else if (typeof quality === 'number' && Number.isFinite(quality)) {
    knowledge = `${Math.round(quality <= 1 ? quality * 100 : quality)}%`;
    knowledgeSub = 'knowledge quality';
  } else if (typeof quality === 'string' && quality.trim()) {
    knowledge = humanise(quality);
    knowledgeSub = 'knowledge quality';
  } else if (num(t.documentsCount) !== null) {
    knowledge = `${fmt(num(t.documentsCount))} files`;
    const failed = num(t.failedDocuments);
    knowledgeSub = failed ? `${failed.toLocaleString()} failed` : 'quality record nahi';
  } else {
    knowledgeSub = 'record nahi';
  }

  const conflicts = num(t.conflictsCount) ?? num(t.knowledgeConflicts)
    ?? (Array.isArray(t.conflicts) ? t.conflicts.length : num(t.conflicts));
  const bought = num(t.boughtCount) ?? num(t.ordersCount)
    ?? num(t.purchasesCount) ?? num(t.bought);
  const killOn = typeof t.widgetPaused === 'boolean' ? t.widgetPaused
    : typeof t.killSwitchOn === 'boolean' ? t.killSwitchOn : null;

  // Health: the server's own field when present; otherwise a plain
  // label derived only from measured fields (status, failed files,
  // usage, information added) — never an invented score.
  let health: string;
  let healthTone: RowView['healthTone'];
  const serverHealth = t.healthStatus ?? t.health ?? null;
  if (serverHealth) {
    // Server values: ok | paused (kill switch) | past_due |
    // failed_documents | knowledge_conflicts.
    const known: Record<string, [string, RowView['healthTone']]> = {
      ok: ['Healthy', 'good'],
      paused: ['Kill switch on', 'bad'],
      past_due: ['Payment overdue', 'bad'],
      failed_documents: ['Failed files', 'watch'],
      knowledge_conflicts: ['Knowledge conflicts', 'watch'],
    };
    const mapped = known[serverHealth];
    health = mapped ? mapped[0] : humanise(serverHealth);
    healthTone = mapped ? mapped[1]
      : /good|healthy|ok|active/i.test(serverHealth) ? 'good'
      : /risk|bad|critical|down|overdue/i.test(serverHealth) ? 'bad' : 'watch';
  } else if (killOn) {
    health = 'Kill switch on'; healthTone = 'bad';
  } else if (['past_due', 'cancelled', 'expired'].includes(t.subscriptionStatus || '')) {
    health = statusLabel(t.subscriptionStatus); healthTone = 'bad';
  } else if ((num(t.failedDocuments) ?? 0) > 0) {
    health = 'Failed files'; healthTone = 'watch';
  } else if (pct !== null && pct >= 90) {
    health = 'Near chat limit'; healthTone = 'watch';
  } else if (num(t.documentsCount) === 0 && num(t.knowledgeBasesCount) === 0) {
    health = 'No information yet'; healthTone = 'watch';
  } else if (t.subscriptionStatus) {
    health = 'Healthy'; healthTone = 'good';
  } else {
    health = '—'; healthTone = 'unknown';
  }

  return {
    tenant: t, usage, limit, pct, knowledge, knowledgeSub, conflicts,
    leads: num(t.leadsCount) ?? num(t.leads), bought, health, healthTone, killOn,
  };
}

const healthClasses: Record<RowView['healthTone'], string> = {
  good: 'bg-success/20 text-success border-success/30',
  watch: 'bg-primary/15 text-primary border-primary/30',
  bad: 'bg-error-300/20 text-error-300 border-error-300/30',
  unknown: 'bg-surface-2 text-muted-foreground border-hairline',
};

interface ConfirmState {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}

interface GlobalFlag { key: string; value: string | boolean | number; readOnly: boolean }
interface FlagOverride { tenantId: string; flagKey: string; enabled: boolean; updatedAt: string | null }
interface AnnouncementItem { id: string; title: string; body: string; audience: string; createdAt: string | null }
interface AuditItem { id: string; event: string; resource: string | null; tenantName: string | null; createdAt: string | null }

const SENSITIVE_KEY = /email|phone|password|token|secret|api_?key|authorization/i;
const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Flatten a read-only snapshot for display, dropping anything that
 *  looks like contact data or a credential. */
function snapshotRows(data: unknown, prefix = '', depth = 0, out: [string, string][] = []): [string, string][] {
  if (out.length >= 80 || data === null || data === undefined) return out;
  if (typeof data !== 'object') {
    const value = String(data);
    if (!EMAIL_LIKE.test(value)) out.push([prefix || 'Value', value]);
    return out;
  }
  if (Array.isArray(data)) {
    out.push([prefix || 'Records', `${data.length.toLocaleString()} record(s)`]);
    if (depth < 2) data.slice(0, 5).forEach((item, i) => snapshotRows(item, `${prefix} ${i + 1}`.trim(), depth + 1, out));
    return out;
  }
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key) || out.length >= 80) continue;
    const label = prefix ? `${prefix} · ${humanise(key)}` : humanise(key);
    if (value === null || value === undefined) out.push([label, '—']);
    else if (typeof value === 'object') {
      if (depth < 2) snapshotRows(value, label, depth + 1, out);
      else out.push([label, Array.isArray(value) ? `${value.length} record(s)` : 'record hai']);
    } else {
      const text = String(value);
      if (!EMAIL_LIKE.test(text)) out.push([label, text]);
    }
  }
  return out;
}

export default function AdminCommandCentre({ notify, initialTenants, onChanged, section = 'all' }: {
  /** Owner page split: businesses+powers / announcement+flags / audit. */
  section?: 'all' | 'tenants' | 'flags' | 'announcements' | 'audit';
  notify: (msg: string, kind: 'success' | 'error') => void;
  /** Parent's unfiltered newest-100 list, so first paint needs no
   *  duplicate fetch. Null when that load failed. */
  initialTenants?: { tenants: CommandTenant[]; total: number | null } | null;
  /** Let the parent panel refresh its own numbers after a power action. */
  onChanged?: () => void;
}) {
  const [view, setView] = useState<'table' | 'grid'>(() =>
    localStorage.getItem('owner_cc_view') === 'grid' ? 'grid' : 'table');
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sort, setSort] = useState<'usage-desc' | 'usage-asc' | 'name-asc' | 'name-desc' | 'newest'>('usage-desc');
  const [rows, setRows] = useState<CommandTenant[]>(() => initialTenants?.tenants ?? []);
  const [total, setTotal] = useState<number | null>(() => initialTenants?.total ?? null);
  const [loading, setLoading] = useState(!initialTenants);
  const [loadError, setLoadError] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [quotaInput, setQuotaInput] = useState<Record<string, string>>({});
  const [overridePlan, setOverridePlan] = useState<Record<string, string>>({});
  const [overrideExpiry, setOverrideExpiry] = useState<Record<string, string>>({});
  const [rescanNote, setRescanNote] = useState<Record<string, string>>({});
  const [snapshot, setSnapshot] = useState<{ name: string; data: unknown } | null>(null);
  const [exporting, setExporting] = useState(false);

  const [announceTarget, setAnnounceTarget] = useState('all');
  const [announceTitle, setAnnounceTitle] = useState('');
  const [announceMessage, setAnnounceMessage] = useState('');
  const [announcements, setAnnouncements] = useState<AnnouncementItem[] | null>(null);
  const [announcementError, setAnnouncementError] = useState(false);
  const [globalFlags, setGlobalFlags] = useState<GlobalFlag[] | null>(null);
  const [flagOverrides, setFlagOverrides] = useState<FlagOverride[]>([]);
  const [flagsNote, setFlagsNote] = useState<string | null>(null);
  const [flagsError, setFlagsError] = useState(false);
  const [flagTenant, setFlagTenant] = useState('');
  const [flagKeyInput, setFlagKeyInput] = useState('');
  const [audit, setAudit] = useState<AuditItem[] | null>(null);
  const [auditError, setAuditError] = useState(false);

  const seqRef = useRef(0);
  const seededRef = useRef(Boolean(initialTenants));

  const setBusyKey = (key: string, on: boolean) =>
    setBusy((prev) => ({ ...prev, [key]: on }));

  const loadTenants = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    const [listRes, usageRes] = await Promise.allSettled([
      ownerFetch<{ tenants: CommandTenant[]; total: number }>(
        ownerTenantsQuery({ search: search.trim(), plan: planFilter, status: statusFilter }),
      ),
      ownerFetch<{ items: { tenantId: string; chatsThisMonth?: number; chatLimit?: number }[] }>('/usage?limit=100'),
    ]);
    if (seq !== seqRef.current) return;
    if (listRes.status === 'fulfilled') {
      let tenants = listRes.value.tenants || [];
      if (usageRes.status === 'fulfilled') {
        const byId = new Map((usageRes.value.items || []).map((u) => [u.tenantId, u]));
        tenants = tenants.map((t) => {
          const u = byId.get(t.id);
          if (!u) return t;
          return {
            ...t,
            usageThisMonth: t.usageThisMonth ?? u.chatsThisMonth ?? null,
            usageLimit: t.usageLimit ?? u.chatLimit ?? null,
          };
        });
      }
      setRows(tenants);
      setTotal(typeof listRes.value.total === 'number' ? listRes.value.total : null);
      setLoadError(false);
    } else {
      // A failed load is never "no businesses".
      setLoadError(true);
    }
    setLoading(false);
  }, [search, planFilter, statusFilter]);

  const loadGlobals = useCallback(async () => {
    const [annRes, flagRes, auditRes] = await Promise.allSettled([
      ownerFetch<any>('/announcement'),
      ownerFetch<any>('/feature-flags'),
      ownerFetch<any>('/audit-log?limit=50'),
    ]);
    if (annRes.status === 'fulfilled') {
      const raw = annRes.value?.announcements ?? [];
      setAnnouncements(Array.isArray(raw) ? raw.map((a: any) => ({
        id: String(a.id ?? ''),
        title: String(a.title ?? ''),
        body: String(a.body ?? a.message ?? ''),
        audience: String(a.audience ?? 'all'),
        createdAt: a.createdAt ?? null,
      })) : []);
      setAnnouncementError(false);
    } else setAnnouncementError(true);

    if (flagRes.status === 'fulfilled') {
      // Backend contract: global env flags are read-only state;
      // only per-tenant overrides can be set from here.
      const globals = flagRes.value?.globalFlags ?? [];
      setGlobalFlags(Array.isArray(globals) ? globals.map((f: any) => ({
        key: String(f.key ?? ''),
        value: f.value,
        readOnly: f.readOnly !== false,
      })).filter((f: GlobalFlag) => f.key) : []);
      const overrides = flagRes.value?.tenantOverrides ?? [];
      setFlagOverrides(Array.isArray(overrides) ? overrides.map((o: any) => ({
        tenantId: String(o.tenantId ?? ''),
        flagKey: String(o.flagKey ?? ''),
        enabled: Boolean(o.enabled),
        updatedAt: o.updatedAt ?? null,
      })) : []);
      setFlagsNote(typeof flagRes.value?.note === 'string' ? flagRes.value.note : null);
      setFlagsError(false);
    } else setFlagsError(true);

    if (auditRes.status === 'fulfilled') {
      const raw = auditRes.value?.items ?? auditRes.value?.entries
        ?? auditRes.value?.logs ?? auditRes.value?.auditLog ?? auditRes.value;
      const items: AuditItem[] = Array.isArray(raw)
        ? raw.map((a: any, i: number) => ({
            id: String(a.id ?? i),
            event: humanise(a.event ?? a.action ?? a.type ?? 'Event'),
            resource: a.resource ? humanise(String(a.resource)) : null,
            tenantName: a.tenantName ?? a.tenant_name ?? null,
            createdAt: a.createdAt ?? a.created_at ?? null,
          }))
        : [];
      setAudit(items);
      setAuditError(false);
    } else setAuditError(true);
  }, []);

  useEffect(() => { void loadGlobals(); }, [loadGlobals]);

  useEffect(() => {
    // Seeded with the parent's identical unfiltered list — skip the
    // duplicate mount fetch, fetch on the first filter/search.
    if (seededRef.current && !search.trim() && !planFilter && !statusFilter) {
      seededRef.current = false;
      return;
    }
    seededRef.current = false;
    const timer = setTimeout(() => { void loadTenants(); }, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [search, planFilter, statusFilter, loadTenants]);

  useEffect(() => {
    if (!snapshot && !confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setSnapshot(null); setConfirm(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snapshot, confirm]);

  const sorted = useMemo(() => {
    const views = rows.map(rowView);
    const byName = (a: RowView, b: RowView) =>
      a.tenant.name.localeCompare(b.tenant.name, undefined, { sensitivity: 'base' });
    switch (sort) {
      case 'name-asc': return views.sort(byName);
      case 'name-desc': return views.sort((a, b) => byName(b, a));
      case 'usage-asc':
        return views.sort((a, b) => (a.pct ?? Number.POSITIVE_INFINITY) - (b.pct ?? Number.POSITIVE_INFINITY));
      case 'newest':
        return views.sort((a, b) =>
          Date.parse(b.tenant.createdAt || '') - Date.parse(a.tenant.createdAt || ''));
      default:
        return views.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
    }
  }, [rows, sort]);

  const switchView = (next: 'table' | 'grid') => {
    setView(next);
    localStorage.setItem('owner_cc_view', next);
  };

  const refreshAll = () => { void loadTenants(); void loadGlobals(); };

  /** Shared mutation runner: busy state, honest toast, list refresh. */
  const run = async (
    key: string,
    action: () => Promise<unknown>,
    successMsg: string,
    opts?: { reload?: boolean; onError?: (err: any) => string | null },
  ) => {
    setBusyKey(key, true);
    try {
      await action();
      notify(successMsg, 'success');
      if (opts?.reload !== false) { void loadTenants(); onChanged?.(); }
      return true;
    } catch (err: any) {
      const custom = opts?.onError?.(err);
      notify(custom || err?.message || 'Action failed — nothing was changed', 'error');
      return false;
    } finally {
      setBusyKey(key, false);
    }
  };

  const toggleKillSwitch = (rv: RowView) => {
    const t = rv.tenant;
    const turningOn = rv.killOn !== true;
    const doIt = () => void run(
      `kill-${t.id}`,
      async () => {
        await ownerFetch(`/tenants/${t.id}/kill-switch`, {
          method: 'POST',
          body: JSON.stringify({ on: turningOn, confirm: true }),
        });
        setRows((prev) => prev.map((r) => (r.id === t.id ? { ...r, widgetPaused: turningOn } : r)));
      },
      turningOn
        ? `Kill switch ON for ${t.name} — its agent is stopped`
        : `Kill switch OFF for ${t.name} — its agent can answer again`,
    );
    if (turningOn) {
      setConfirm({
        title: `Stop ${t.name}'s agent?`,
        body: 'Kill switch on karne se is business ka agent visitors ko jawab dena band kar dega, jab tak aap ise off nahi karte. Data delete nahi hoga.',
        confirmLabel: 'Kill switch ON karo',
        danger: true,
        onConfirm: doIt,
      });
    } else doIt();
  };

  const impersonate = async (rv: RowView) => {
    const t = rv.tenant;
    setBusyKey(`imp-${t.id}`, true);
    try {
      const data = await ownerFetch<any>(`/tenants/${t.id}/impersonate`, { method: 'POST', body: '{}' });
      setSnapshot({ name: t.name, data: data?.snapshot ?? data });
      notify(`Read-only snapshot loaded for ${t.name} — no session was created`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Snapshot could not be loaded', 'error');
    } finally {
      setBusyKey(`imp-${t.id}`, false);
    }
  };

  const rescan = (rv: RowView) => {
    const t = rv.tenant;
    setRescanNote((prev) => ({ ...prev, [t.id]: '' }));
    void run(
      `rescan-${t.id}`,
      () => ownerFetch(`/tenants/${t.id}/rescan`, { method: 'POST', body: '{}' }),
      `Rescan started for ${t.name}`,
      {
        onError: (err) => {
          if (err?.status === 501) {
            setRescanNote((prev) => ({
              ...prev,
              [t.id]: 'Rescan abhi available nahi hai (server ne 501 diya) — kuch rescan nahi hua.',
            }));
            return 'Rescan is not available yet (501) — nothing was rescanned';
          }
          if (err?.status === 422) {
            setRescanNote((prev) => ({
              ...prev,
              [t.id]: 'Is business ki website ka koi scan record nahi hai, is liye rescan shuru nahi ho saka. Pehla scan inke apne dashboard se hoga.',
            }));
            return 'No website scan on record for this business — rescan not started';
          }
          return null;
        },
      },
    );
  };

  const applyQuota = (rv: RowView) => {
    const t = rv.tenant;
    const raw = (quotaInput[t.id] ?? '').trim();
    const chatLimit = Number(raw);
    if (!raw || !Number.isInteger(chatLimit) || chatLimit < 0 || chatLimit > 1000000) {
      notify('Chat limit ke liye 0 se 1,000,000 ke darmiyan poora number likhen', 'error');
      return;
    }
    void run(
      `quota-${t.id}`,
      () => ownerFetch(`/tenants/${t.id}/quota-override`, {
        method: 'POST', body: JSON.stringify({ chatLimit }),
      }),
      `${t.name} ki chat limit ${chatLimit.toLocaleString()} set ho gayi`,
    );
  };

  const applyPlanOverride = (rv: RowView) => {
    const t = rv.tenant;
    const plan = overridePlan[t.id] || t.plan || 'advanced';
    const expiry = overrideExpiry[t.id];
    if (!expiry) { notify('Pehle woh date chunen jab tak override chale', 'error'); return; }
    const expiresAt = new Date(`${expiry}T23:59:59`);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      notify('Override expiry future ki date honi chahiye', 'error');
      return;
    }
    setConfirm({
      title: `${t.name} ko ${planLabel(plan)} plan dein?`,
      body: `Limits foran badal jayengi aur ye override ${expiry} tak chale ga.`,
      confirmLabel: 'Plan override lagao',
      onConfirm: () => void run(
        `override-${t.id}`,
        () => ownerFetch(`/tenants/${t.id}/plan-override`, {
          method: 'POST',
          body: JSON.stringify({ plan, expiresAt: expiresAt.toISOString() }),
        }),
        `${planLabel(plan)} override applied for ${t.name} until ${expiry}`,
      ),
    });
  };

  const cancelTenant = (rv: RowView) => {
    const t = rv.tenant;
    setConfirm({
      title: `${t.name} ki subscription cancel karen?`,
      body: 'Business ka paid plan band ho jayega. Data delete nahi hoga aur baad mein reactivate kiya ja sakta hai.',
      confirmLabel: 'Subscription cancel karo',
      danger: true,
      onConfirm: () => void run(
        `cancel-${t.id}`,
        () => ownerFetch(`/tenants/${t.id}/cancel`, { method: 'POST' }),
        `${t.name} ki subscription cancel ho gayi`,
      ),
    });
  };

  const deleteTenant = (rv: RowView) => {
    const t = rv.tenant;
    setConfirm({
      title: `${t.name} ko hamesha ke liye delete karen?`,
      body: 'Ye business, iski knowledge, leads aur chats sab delete ho jayenge. Ye wapas nahi aayega.',
      confirmLabel: 'Hamesha ke liye delete karo',
      danger: true,
      onConfirm: () => void run(
        `delete-${t.id}`,
        () => ownerFetch(`/tenants/${t.id}`, { method: 'DELETE' }),
        `${t.name} delete ho gaya`,
      ),
    });
  };

  const sendAnnouncement = () => {
    const title = announceTitle.trim();
    const message = announceMessage.trim();
    if (title.length < 2 || title.length > 200) {
      notify('Announcement ka title likhen (2–200 characters)', 'error');
      return;
    }
    if (message.length < 2 || message.length > 5000) {
      notify('Announcement ka message likhen (2–5000 characters)', 'error');
      return;
    }
    const audience = announceTarget; // 'all' or a tenant id
    const targetName = audience === 'all'
      ? 'sab businesses'
      : rows.find((r) => r.id === audience)?.name || 'selected business';
    const doIt = () => void run(
      'announcement',
      async () => {
        await ownerFetch('/announcement', {
          method: 'POST',
          body: JSON.stringify({ title, body: message, audience }),
        });
        setAnnounceMessage('');
        setAnnounceTitle('');
        void loadGlobals();
      },
      `Announcement bhej diya gaya — ${targetName}`,
      { reload: false },
    );
    if (audience === 'all') {
      setConfirm({
        title: 'Sab businesses ko announcement bhejen?',
        body: `"${title}" — ye har business owner ko dikhe ga.`,
        confirmLabel: 'Sab ko bhejo',
        onConfirm: doIt,
      });
    } else doIt();
  };

  /** Per-tenant flag override; enabled=null removes the override.
   *  Global env flags are read-only on the backend by design. */
  const setFlagOverride = (tenantId: string, flagKey: string, enabled: boolean | null) => {
    const tenantName = rows.find((r) => r.id === tenantId)?.name || 'business';
    void run(
      `flag-${tenantId}-${flagKey}`,
      async () => {
        await ownerFetch('/feature-flags', {
          method: 'POST',
          body: JSON.stringify({ tenantId, flagKey, enabled }),
        });
        void loadGlobals();
      },
      enabled === null
        ? `${flagKey} override ${tenantName} se hata diya gaya`
        : `${flagKey} ${tenantName} ke liye ${enabled ? 'ON' : 'OFF'} set ho gaya`,
      { reload: false },
    );
  };

  const submitFlagOverride = (enabled: boolean) => {
    const flagKey = flagKeyInput.trim();
    if (!flagTenant) { notify('Pehle business chunen jis ke liye flag set karna hai', 'error'); return; }
    if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(flagKey)) {
      notify('Flag key likhen — sirf letters, numbers, _ . - (max 64)', 'error');
      return;
    }
    setFlagOverride(flagTenant, flagKey, enabled);
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const token = localStorage.getItem('owner_token');
      const res = await fetch(`${API_BASE}/owner/tenants/export.csv`, {
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || body?.message || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1]
        || `burflow-businesses-${new Date().toISOString().slice(0, 10)}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify('Businesses ki CSV download ho gayi', 'success');
    } catch (err: any) {
      notify(err?.message || 'CSV export nahi ho saka', 'error');
    } finally {
      setExporting(false);
    }
  };

  const usageBar = (rv: RowView) => (
    <div className="min-w-28">
      <p className="text-sm tabular-nums">
        {fmt(rv.usage)} <span className="text-muted-foreground">/ {fmt(rv.limit)} chats</span>
        {rv.pct !== null && <span className="text-muted-foreground"> · {rv.pct}%</span>}
      </p>
      {rv.pct !== null ? (
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2" role="img"
          aria-label={`${rv.pct}% of chat quota used`}>
          <div className={`h-full rounded-full ${rv.pct >= 100 ? 'bg-error-300' : 'bg-primary'}`}
            style={{ width: `${Math.min(rv.pct, 100)}%` }} />
        </div>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">quota record nahi</p>
      )}
    </div>
  );

  const badges = (rv: RowView) => (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary">
        {planLabel(rv.tenant.plan)}
      </span>
      <span className="rounded-full border border-hairline bg-surface-2 px-2.5 py-1 text-xs font-semibold text-muted-foreground">
        {statusLabel(rv.tenant.subscriptionStatus)}
      </span>
      {rv.killOn && (
        <span className="inline-flex items-center gap-1 rounded-full border border-error-300/30 bg-error-300/15 px-2.5 py-1 text-xs font-bold text-error-300">
          <Power className="size-3" /> Kill switch ON
        </span>
      )}
    </span>
  );

  const actionBtn = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold transition hover:border-primary/40 hover:text-primary disabled:opacity-50';
  const primaryBtn = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground transition disabled:opacity-50';
  const inputCls = 'min-h-11 rounded-full border border-hairline bg-surface px-4 text-sm';

  /** Per-tenant powers — shared by the table's expanded row and the grid card. */
  const renderPowers = (rv: RowView) => {
    const t = rv.tenant;
    const isBusy = (action: string) => Boolean(busy[`${action}-${t.id}`]);
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={isBusy('kill')} onClick={() => toggleKillSwitch(rv)}
            aria-pressed={rv.killOn === true}
            className={rv.killOn
              ? 'inline-flex min-h-11 items-center gap-2 rounded-full bg-error-300 px-4 text-sm font-bold text-white disabled:opacity-50'
              : 'inline-flex min-h-11 items-center gap-2 rounded-full border border-error-300/40 bg-error-300/10 px-4 text-sm font-semibold text-error-300 disabled:opacity-50'}>
            {isBusy('kill') ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />}
            {rv.killOn ? 'Kill switch OFF karo' : 'Kill switch ON karo'}
            {rv.killOn === null && <span className="text-xs font-normal opacity-80">(state record nahi)</span>}
          </button>
          <button type="button" disabled={isBusy('imp')} onClick={() => void impersonate(rv)} className={actionBtn}>
            {isBusy('imp') ? <Loader2 className="size-4 animate-spin" /> : <Eye className="size-4" />}
            Read-only snapshot dekho
          </button>
          <button type="button" disabled={isBusy('rescan')} onClick={() => rescan(rv)} className={actionBtn}>
            {isBusy('rescan') ? <Loader2 className="size-4 animate-spin" /> : <RefreshCcw className="size-4" />}
            Website rescan karo
          </button>
          <button type="button" className={actionBtn}
            onClick={() => {
              setAnnounceTarget(t.id);
              document.getElementById('owner-announcement')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}>
            <Megaphone className="size-4" /> Is business ko announcement
          </button>
        </div>
        {rescanNote[t.id] && (
          <p role="alert" className="flex items-start gap-2 rounded-2xl border border-error-300/30 bg-error-300/10 px-4 py-3 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-error-300" /> {rescanNote[t.id]}
          </p>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-2xl bg-surface p-4">
            <label htmlFor={`quota-${t.id}`} className="flex items-center gap-2 text-sm font-bold">
              <Gauge className="size-4 text-primary" /> Chat quota override
            </label>
            <p className="mt-1 text-xs text-muted-foreground">
              Abhi: {fmt(rv.usage)} / {fmt(rv.limit)} chats is month.
              {num(t.chatLimitOverride) !== null
                ? ` Override laga hua hai (${fmt(num(t.chatLimitOverride))}).`
                : ' Plan wali limit chal rahi hai, override nahi laga.'}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <input id={`quota-${t.id}`} type="number" min={0} max={1000000} inputMode="numeric"
                value={quotaInput[t.id] ?? ''}
                onChange={(e) => setQuotaInput((p) => ({ ...p, [t.id]: e.target.value }))}
                placeholder="Nayi chat limit, maslan 5000"
                className={`${inputCls} w-full min-w-44 flex-1`} />
              <button type="button" disabled={isBusy('quota')} onClick={() => applyQuota(rv)} className={primaryBtn}>
                {isBusy('quota') ? 'Lag raha hai…' : 'Quota lagao'}
              </button>
              {num(t.chatLimitOverride) !== null && (
                <button type="button" disabled={isBusy('quota')} className={actionBtn}
                  onClick={() => void run(
                    `quota-${t.id}`,
                    () => ownerFetch(`/tenants/${t.id}/quota-override`, {
                      method: 'POST', body: JSON.stringify({ chatLimit: null }),
                    }),
                    `${t.name} ka quota override hata diya gaya — plan wali limit wapas`,
                  )}>
                  Override hatao
                </button>
              )}
            </div>
          </div>
          <div className="rounded-2xl bg-surface p-4">
            <p className="text-sm font-bold">Plan override</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Abhi {planLabel(t.plan)} plan · {statusLabel(t.subscriptionStatus)}.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <select aria-label={`Override plan for ${t.name}`}
                value={overridePlan[t.id] || t.plan || 'advanced'}
                onChange={(e) => setOverridePlan((p) => ({ ...p, [t.id]: e.target.value }))}
                className={inputCls}>
                {PLAN_OPTIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <input type="date" aria-label={`Override expiry for ${t.name}`}
                value={overrideExpiry[t.id] ?? ''}
                onChange={(e) => setOverrideExpiry((p) => ({ ...p, [t.id]: e.target.value }))}
                className={inputCls} />
              <button type="button" disabled={isBusy('override')} onClick={() => applyPlanOverride(rv)} className={primaryBtn}>
                {isBusy('override') ? 'Lag raha hai…' : 'Override lagao'}
              </button>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-hairline pt-4">
          <button type="button" disabled={isBusy('cancel')} onClick={() => cancelTenant(rv)}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-error-300/40 px-4 text-sm font-semibold text-error-300 disabled:opacity-50">
            <Ban className="size-4" /> Subscription cancel karo
          </button>
          <button type="button" disabled={isBusy('delete')} onClick={() => deleteTenant(rv)}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-error-300/40 px-4 text-sm font-semibold text-error-300 disabled:opacity-50">
            <Trash2 className="size-4" /> Business delete karo
          </button>
        </div>
      </div>
    );
  };

  const emptyState = loading ? (
    <div className="space-y-3" aria-label="Loading businesses">
      {[0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-2xl bg-surface-2" />)}
    </div>
  ) : loadError ? (
    <p role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-error-300/30 bg-error-300/10 px-4 py-3 text-sm">
      <AlertTriangle className="size-5 shrink-0 text-error-300" />
      <span className="min-w-0 flex-1">Business list load nahi ho saki — ye khaali list nahi hai, loading ka masla hai.</span>
      <button type="button" onClick={() => void loadTenants()} className={actionBtn}>Retry</button>
    </p>
  ) : sorted.length === 0 ? (
    <p className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-sm text-muted-foreground">
      {search || planFilter || statusFilter
        ? 'Is search/filter se koi business nahi mila — filter badal kar dekhen.'
        : 'Abhi koi business signup nahi hua.'}
    </p>
  ) : null;

  const audienceName = (audience: string) => audience === 'all'
    ? 'sab businesses'
    : rows.find((r) => r.id === audience)?.name || 'ek business';

  return (
    <section aria-label="Admin command centre" className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-[15px] font-bold tracking-tight">
            <ShieldAlert className="size-5 text-primary" /> {section === 'flags' ? 'Feature Flags' : section === 'announcements' ? 'Announcements' : section === 'audit' ? 'Audit Log' : section === 'tenants' ? 'Businesses' : 'Admin Command Centre'}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Har business owner ek jagah — usage, knowledge, leads, bought, health aur saari powers.
            {total !== null && ` ${sorted.length.toLocaleString()} of ${total.toLocaleString()} businesses dikh rahe hain.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={exporting} onClick={() => void exportCsv()} className={actionBtn}>
            {exporting ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
            CSV export
          </button>
          <button type="button" onClick={refreshAll} className={actionBtn}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {(section === 'all' || section === 'tenants') && (<>
      {/* A+B view toggle */}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <div role="group" aria-label="View" className="flex rounded-full border border-hairline bg-surface-2 p-1">
          <button type="button" aria-pressed={view === 'table'} onClick={() => switchView('table')}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold transition ${view === 'table' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
            <Table2 className="size-4" /> Table
          </button>
          <button type="button" aria-pressed={view === 'grid'} onClick={() => switchView('grid')}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold transition ${view === 'grid' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
            <LayoutGrid className="size-4" /> Grid
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          {view === 'table' ? 'Command Centre — saari rows ek nazar mein.' : 'Owners Grid — baray cards, mobile par asaan.'}
        </p>
      </div>

      {/* Search + filters + sort */}
      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="relative block sm:col-span-2 lg:col-span-1">
          <Search className="pointer-events-none absolute start-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <span className="sr-only">Search businesses</span>
          <input type="search" dir="auto" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Business name ya ID search karen…"
            className="min-h-11 w-full rounded-full border border-hairline bg-surface py-2 ps-11 pe-4 text-sm" />
        </label>
        <select aria-label="Filter by plan" value={planFilter} onChange={(e) => setPlanFilter(e.target.value)} className={inputCls}>
          <option value="">Sab plans</option>
          {PLAN_OPTIONS.map((p) => <option key={p.id} value={p.id}>{p.label} plan</option>)}
        </select>
        <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={inputCls}>
          <option value="">Sab status</option>
          {STATUS_OPTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <select aria-label="Sort businesses" value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)} className={inputCls}>
          <option value="usage-desc">Sort: usage zyada pehle</option>
          <option value="usage-asc">Sort: usage kam pehle</option>
          <option value="name-asc">Sort: naam A–Z</option>
          <option value="name-desc">Sort: naam Z–A</option>
          <option value="newest">Sort: naye pehle</option>
        </select>
      </div>
      {total !== null && total > rows.length && !loadError && (
        <p className="mt-2 text-xs text-muted-foreground">
          {rows.length.toLocaleString()} businesses load hue hain, kul {total.toLocaleString()} hain — baqi ke liye search ya filter istemal karen (search sab businesses mein hoti hai).
        </p>
      )}

      <div className="mt-5">
        {emptyState ?? (view === 'table' ? (
          <div className="overflow-x-auto rounded-2xl border border-hairline">
            <table className="w-full min-w-[1020px] border-collapse text-start text-sm">
              <thead>
                <tr className="border-b border-hairline bg-surface-2 text-xs uppercase tracking-wide text-muted-foreground">
                  <th scope="col" className="px-4 py-3 font-bold">Business</th>
                  <th scope="col" className="px-4 py-3 font-bold">Plan · Status</th>
                  <th scope="col" className="px-4 py-3 font-bold">Usage / quota</th>
                  <th scope="col" className="px-4 py-3 font-bold">Knowledge</th>
                  <th scope="col" className="px-4 py-3 font-bold">Conflicts</th>
                  <th scope="col" className="px-4 py-3 font-bold">Leads</th>
                  <th scope="col" className="px-4 py-3 font-bold">Bought</th>
                  <th scope="col" className="px-4 py-3 font-bold">Health</th>
                  <th scope="col" className="px-4 py-3 font-bold">Powers</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((rv) => {
                  const t = rv.tenant;
                  const expanded = expandedId === t.id;
                  return [
                    <tr key={t.id} className="border-b border-hairline align-middle last:border-0">
                      <td className="px-4 py-3">
                        <p className="font-semibold"><bdi>{t.name}</bdi></p>
                        <p className="text-xs text-muted-foreground">{t.slug || t.id}</p>
                      </td>
                      <td className="px-4 py-3">{badges(rv)}</td>
                      <td className="px-4 py-3">{usageBar(rv)}</td>
                      <td className="px-4 py-3">
                        <p className="font-semibold tabular-nums">{rv.knowledge}</p>
                        {rv.knowledgeSub && <p className="text-xs text-muted-foreground">{rv.knowledgeSub}</p>}
                      </td>
                      <td className="px-4 py-3 tabular-nums" title={rv.conflicts === null ? 'record nahi' : undefined}>{fmt(rv.conflicts)}</td>
                      <td className="px-4 py-3 tabular-nums" title={rv.leads === null ? 'record nahi' : undefined}>{fmt(rv.leads)}</td>
                      <td className="px-4 py-3 tabular-nums" title={rv.bought === null ? 'record nahi' : undefined}>{fmt(rv.bought)}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded-full border px-2.5 py-1 text-xs font-bold ${healthClasses[rv.healthTone]}`}>{rv.health}</span>
                      </td>
                      <td className="px-4 py-3">
                        <button type="button" aria-expanded={expanded}
                          onClick={() => setExpandedId(expanded ? null : t.id)}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">
                          Powers
                          <ChevronDown className={`size-4 transition ${expanded ? 'rotate-180' : ''}`} />
                        </button>
                      </td>
                    </tr>,
                    expanded && (
                      <tr key={`${t.id}-powers`} className="border-b border-hairline bg-surface-2/60 last:border-0">
                        <td colSpan={9} className="px-4 py-4">{renderPowers(rv)}</td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {sorted.map((rv) => {
              const t = rv.tenant;
              const expanded = expandedId === t.id;
              const stat = (label: string, value: string) => (
                <div className="rounded-2xl bg-surface-2 p-3">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="mt-0.5 font-display text-lg font-bold tabular-nums">{value}</p>
                </div>
              );
              return (
                <article key={t.id} className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft">
                  <div className="flex items-start gap-3">
                    <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary">
                      <Building2 className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-display text-base font-bold"><bdi>{t.name}</bdi></h3>
                      <p className="truncate text-xs text-muted-foreground">{t.slug || t.id}</p>
                    </div>
                    <span className={`shrink-0 rounded-full border px-2.5 py-1 text-xs font-bold ${healthClasses[rv.healthTone]}`}>{rv.health}</span>
                  </div>
                  <div className="mt-3">{badges(rv)}</div>
                  <div className="mt-4">{usageBar(rv)}</div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {stat('Knowledge', rv.knowledge === '—' ? 'record nahi' : rv.knowledge)}
                    {stat('Conflicts', rv.conflicts === null ? 'record nahi' : fmt(rv.conflicts))}
                    {stat('Leads', rv.leads === null ? 'record nahi' : fmt(rv.leads))}
                    {stat('Bought', rv.bought === null ? 'record nahi' : fmt(rv.bought))}
                  </div>
                  {rv.knowledgeSub && <p className="mt-2 text-xs text-muted-foreground">Knowledge: {rv.knowledgeSub}</p>}
                  <button type="button" aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : t.id)}
                    className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">
                    Powers
                    <ChevronDown className={`size-4 transition ${expanded ? 'rotate-180' : ''}`} />
                  </button>
                  {expanded && <div className="mt-4 border-t border-hairline pt-4">{renderPowers(rv)}</div>}
                </article>
              );
            })}
          </div>
        ))}
      </div>

      </>)}
      {/* Announcement composer — Claude admin screen 07, its own page */}
      {(section === 'all' || section === 'announcements') && (<div id="owner-announcement" className="mt-8 scroll-mt-24 rounded-2xl bg-surface-2 p-4 sm:p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold">
          <Megaphone className="size-4 text-primary" /> Announcement
        </h3>
        {announcementError ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Maujooda announcements load nahi ho sake — iska matlab ye nahi ke koi announcement nahi hai.{' '}
            <button type="button" onClick={() => void loadGlobals()} className="font-semibold text-primary hover:underline">Retry</button>
          </p>
        ) : announcements === null ? (
          <div className="mt-3 h-14 animate-pulse rounded-2xl bg-surface" aria-label="Loading announcements" />
        ) : announcements.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Abhi koi announcement record nahi hai.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {announcements.slice(0, 3).map((a) => (
              <li key={a.id} className="rounded-2xl bg-surface px-4 py-3 text-sm">
                <p className="font-semibold" dir="auto">{a.title}</p>
                <p className="mt-0.5" dir="auto">{a.body}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {audienceName(a.audience)} ke liye
                  {a.createdAt ? ` · ${new Date(a.createdAt).toLocaleString()}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <select aria-label="Announcement kis ko jaye" value={announceTarget}
            onChange={(e) => setAnnounceTarget(e.target.value)} className={inputCls}>
            <option value="all">Sab businesses ko</option>
            {rows.map((t) => <option key={t.id} value={t.id} dir="auto">Sirf {t.name} ko</option>)}
          </select>
          <input value={announceTitle} onChange={(e) => setAnnounceTitle(e.target.value)}
            placeholder="Title (lazmi hai)" dir="auto" maxLength={200} className={inputCls} />
        </div>
        <textarea value={announceMessage} onChange={(e) => setAnnounceMessage(e.target.value)}
          placeholder="Announcement ka message likhen…" dir="auto" rows={3}
          className="mt-2 w-full rounded-3xl border border-hairline bg-surface shadow-soft px-4 py-3 text-sm" />
        <button type="button" disabled={Boolean(busy.announcement)} onClick={sendAnnouncement}
          className={`${primaryBtn} mt-3`}>
          {busy.announcement ? <Loader2 className="size-4 animate-spin" /> : <Megaphone className="size-4" />}
          {busy.announcement ? 'Bhej raha hai…' : 'Announcement bhejo'}
        </button>
      </div>)}
      <div className={`mt-4 grid gap-4 ${section === 'all' ? 'lg:grid-cols-2' : ''}`}>
        {/* Feature flags */}
        {(section === 'all' || section === 'flags') && (<div className="rounded-2xl bg-surface-2 p-4 sm:p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <Flag className="size-4 text-primary" /> Feature flags
          </h3>
          {flagsError ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Feature flags load nahi ho sake — ye khaali list nahi hai.{' '}
              <button type="button" onClick={() => void loadGlobals()} className="font-semibold text-primary hover:underline">Retry</button>
            </p>
          ) : globalFlags === null ? (
            <div className="mt-3 h-16 animate-pulse rounded-2xl bg-surface" aria-label="Loading feature flags" />
          ) : (
            <>
              <p className="mt-2 text-xs text-muted-foreground">
                Global flags server env se chalte hain — yahan sirf dikhte hain, yahan se badle nahi ja sakte.
                Kisi ek business ke liye override lagaya ja sakta hai; feature use tabhi manega jab uska code override parhta ho.
              </p>
              {globalFlags.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">Server par koi global flag record nahi hai.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {globalFlags.map((flag) => (
                    <li key={flag.key} className="flex min-h-11 items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-2 text-sm">
                      <span className="min-w-0 break-all font-mono text-xs font-semibold">{flag.key}</span>
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${flag.value === true ? 'bg-primary/15 text-primary' : 'bg-surface-2 text-muted-foreground'}`}>
                        {typeof flag.value === 'boolean' ? (flag.value ? 'ON' : 'OFF') : String(flag.value)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 border-t border-hairline pt-4">
                <p className="text-sm font-bold">Ek business ke liye override</p>
                <div className="mt-3 grid gap-2">
                  <select aria-label="Flag override ke liye business" value={flagTenant}
                    onChange={(e) => setFlagTenant(e.target.value)} className={inputCls}>
                    <option value="">Business chunen…</option>
                    {rows.map((t) => <option key={t.id} value={t.id} dir="auto">{t.name}</option>)}
                  </select>
                  <input value={flagKeyInput} onChange={(e) => setFlagKeyInput(e.target.value)}
                    placeholder="Flag key, maslan BURFLOW_KNOWLEDGE_QUALITY"
                    list="owner-cc-flag-keys" className={`${inputCls} font-mono text-xs`} />
                  <datalist id="owner-cc-flag-keys">
                    {globalFlags.map((f) => <option key={f.key} value={f.key} />)}
                  </datalist>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={primaryBtn} onClick={() => submitFlagOverride(true)}>
                      Override ON karo
                    </button>
                    <button type="button" className={actionBtn} onClick={() => submitFlagOverride(false)}>
                      Override OFF karo
                    </button>
                  </div>
                </div>
                {flagOverrides.length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">Abhi kisi business par flag override record nahi hai.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {flagOverrides.map((o) => (
                      <li key={`${o.tenantId}-${o.flagKey}`} className="rounded-2xl bg-surface px-4 py-3 text-sm">
                        <p className="font-semibold"><bdi>{rows.find((r) => r.id === o.tenantId)?.name || o.tenantId}</bdi></p>
                        <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
                          {o.flagKey} · {o.enabled ? 'ON' : 'OFF'}
                          {o.updatedAt ? ` · ${new Date(o.updatedAt).toLocaleString()}` : ''}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button type="button" className={actionBtn}
                            disabled={Boolean(busy[`flag-${o.tenantId}-${o.flagKey}`])}
                            onClick={() => setFlagOverride(o.tenantId, o.flagKey, !o.enabled)}>
                            {o.enabled ? 'OFF karo' : 'ON karo'}
                          </button>
                          <button type="button" className={actionBtn}
                            disabled={Boolean(busy[`flag-${o.tenantId}-${o.flagKey}`])}
                            onClick={() => setFlagOverride(o.tenantId, o.flagKey, null)}>
                            Override hatao
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {flagsNote && <p className="mt-3 text-xs text-muted-foreground">{flagsNote}</p>}
              </div>
            </>
          )}
        </div>)}

        {/* Audit log */}
        {(section === 'all' || section === 'audit') && (<div className="rounded-2xl bg-surface-2 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="flex items-center gap-2 text-sm font-bold">
              <ListChecks className="size-4 text-primary" /> Audit log
            </h3>
            <button type="button" onClick={() => void loadGlobals()}
              className="inline-flex min-h-11 items-center gap-2 rounded-full border border-hairline bg-surface px-3 text-xs font-semibold">
              <RefreshCw className="size-3.5" /> Refresh
            </button>
          </div>
          {auditError ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Audit log load nahi ho saka — iska matlab ye nahi ke koi action record nahi hai.{' '}
              <button type="button" onClick={() => void loadGlobals()} className="font-semibold text-primary hover:underline">Retry</button>
            </p>
          ) : audit === null ? (
            <div className="mt-3 h-16 animate-pulse rounded-2xl bg-surface" aria-label="Loading audit log" />
          ) : audit.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Abhi koi audit record nahi hai.</p>
          ) : (
            <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto pe-1">
              {audit.map((item) => (
                <li key={item.id} className="flex min-h-11 items-center justify-between gap-3 rounded-xl bg-surface px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">
                    {item.event}
                    {item.resource && <span className="text-muted-foreground"> · {item.resource}</span>}
                    {item.tenantName && <> · <bdi>{item.tenantName}</bdi></>}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {item.createdAt ? new Date(item.createdAt).toLocaleString() : '—'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>)}
      </div>

      {/* Confirm dialog (destructive actions) */}
      {confirm && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="presentation"
          onClick={() => setConfirm(null)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="owner-cc-confirm-title"
            className="w-full max-w-md rounded-3xl border border-hairline bg-surface p-6 shadow-lift"
            onClick={(e) => e.stopPropagation()}>
            <h3 id="owner-cc-confirm-title" className="flex items-center gap-2 font-display text-base font-bold">
              <AlertTriangle className={`size-5 ${confirm.danger ? 'text-error-300' : 'text-primary'}`} />
              {confirm.title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{confirm.body}</p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" autoFocus
                onClick={() => { const fn = confirm.onConfirm; setConfirm(null); fn(); }}
                className={confirm.danger
                  ? 'inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-error-300 px-4 text-sm font-bold text-white'
                  : `${primaryBtn} flex-1`}>
                {confirm.confirmLabel}
              </button>
              <button type="button" onClick={() => setConfirm(null)} className={`${actionBtn} flex-1`}>
                Nahi, rehne do
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Impersonate read-only snapshot drawer */}
      {snapshot && (
        <div className="fixed inset-0 z-50 bg-black/50" role="presentation" onClick={() => setSnapshot(null)}>
          <aside role="dialog" aria-modal="true" aria-label={`Read-only snapshot of ${snapshot.name}`}
            className="absolute end-0 top-0 flex h-full w-full max-w-lg flex-col border-l border-hairline bg-surface shadow-lift"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 border-b border-hairline p-5">
              <div className="min-w-0">
                <p className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary">
                  <Eye className="size-3.5" /> READ-ONLY snapshot
                </p>
                <h3 className="mt-2 truncate font-display text-lg font-bold"><bdi>{snapshot.name}</bdi></h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Sirf dekhne ke liye hai — koi session ya login token nahi bana, kuch change nahi ho sakta.
                </p>
              </div>
              <button type="button" autoFocus onClick={() => setSnapshot(null)} aria-label="Snapshot band karen"
                className="grid size-11 shrink-0 place-items-center rounded-full border border-hairline">
                <X className="size-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              {snapshotRows(snapshot.data).length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CheckCircle className="size-4 text-primary" />
                  Server ne snapshot bheja lekin usmein dikhane layak record nahi tha.
                </p>
              ) : (
                <dl className="space-y-2">
                  {snapshotRows(snapshot.data).map(([label, value], i) => (
                    <div key={`${label}-${i}`} className="flex items-start justify-between gap-4 rounded-2xl bg-surface-2 px-4 py-3">
                      <dt className="min-w-0 text-sm text-muted-foreground">{label}</dt>
                      <dd dir="auto" className="min-w-0 break-words text-right text-sm font-semibold">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
