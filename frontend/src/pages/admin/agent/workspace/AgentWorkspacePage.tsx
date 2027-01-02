import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  LayoutGrid, Users, MessageCircle, ListTodo, BarChart3, Bell, LogOut,
} from 'lucide-react';
import { useAuth } from '../../../../lib/auth-context';
import { useToast } from '../../../../components/ui/Toast';
import {
  fetchSessions, openAgentEventStream, type AgentSession,
} from '../../../../services/agent-api';
import { fetchMyLeads, patchLead, addLead } from './agent-workspace-api';
import {
  type AgentLead, type CrmStage, STAGE_LABELS, leadDisplayName, leadValueLabel,
  tasksFromLeads, dueLabel, performanceFromLeads, initials, roleLabel,
} from './agent-workspace-core';
import MyChats from './MyChats';
import { StatCard } from '../../../../components/dash/ui';

/**
 * Agent workspace at /agent (design pages 16-19): My day, My leads,
 * My chats, Tasks, My performance. Assigned-only is enforced by the
 * server for support_agent — this page never sees a teammate's lead
 * or chat, and there is no billing/settings surface here at all.
 * Owner/admin may open it too (they see the workspace list); team
 * invites/roles live in Settings -> Team, linked for them only.
 */

type Tab = 'day' | 'leads' | 'chats' | 'tasks' | 'performance';

const TABS: { id: Tab; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'day', label: 'My day', icon: LayoutGrid },
  { id: 'leads', label: 'My leads', icon: Users },
  { id: 'chats', label: 'My chats', icon: MessageCircle },
  { id: 'tasks', label: 'Follow-ups', icon: ListTodo },
  { id: 'performance', label: 'My performance', icon: BarChart3 },
];

const SUBTITLES: Record<Tab, string> = {
  day: 'Your chats, follow-ups and hottest leads for today',
  leads: 'Only leads assigned to you',
  chats: 'Only chats assigned to you',
  tasks: 'Your follow-ups',
  performance: 'This week, from your own leads',
};

export default function AgentWorkspacePage() {
  const { user, tenant, logout } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') as Tab | null;
  const tab: Tab = TABS.some((t) => t.id === tabParam) ? tabParam! : 'day';
  const setTab = (t: Tab) => setParams(t === 'day' ? {} : { tab: t });

  const isAgent = user?.role === 'support_agent';
  const isAdmin = user?.role === 'owner' || user?.role === 'admin';

  const [leads, setLeads] = useState<AgentLead[]>([]);
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const refreshLeads = useCallback(async () => {
    try {
      setLeads(await fetchMyLeads(isAgent));
      setLeadsError(null);
    } catch (err: any) {
      setLeadsError(err?.message || 'Your leads could not be loaded.');
    } finally {
      setLeadsLoading(false);
    }
  }, [isAgent]);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await fetchSessions(tenant?.id);
      setSessions(res.sessions);
      setSessionsError(null);
    } catch (err: any) {
      setSessionsError(err?.message || 'Chats could not be loaded.');
    }
  }, [tenant?.id]);

  useEffect(() => { refreshLeads(); }, [refreshLeads]);

  useEffect(() => {
    refreshSessions();
    const t = setInterval(() => {
      if (document.visibilityState !== 'hidden') refreshSessions();
    }, 10000);
    return () => clearInterval(t);
  }, [refreshSessions]);

  // Presence: while the workspace is open, takeovers stay held; on
  // close the server hands held chats back to the AI.
  useEffect(() => {
    const controller = openAgentEventStream();
    return () => controller.abort();
  }, []);

  const needsCount = sessions.filter((s) => s.needsTakeover || s.pendingHandoff).length;
  const tasks = useMemo(() => tasksFromLeads(leads), [leads]);
  const dueToday = tasks.filter((t) => t.bucket !== 'coming').length;

  const applyLead = (updated: AgentLead) =>
    setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));

  const patch = async (id: string, body: Parameters<typeof patchLead>[1], done: string) => {
    try {
      applyLead(await patchLead(id, body));
      addToast(done, 'success');
    } catch (err: any) {
      addToast(err?.message || 'Could not update this lead', 'error');
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--dash-cream)] lg:flex-row">
      {/* Sidebar (design: deep green, agent identity at the foot) */}
      <aside className="flex shrink-0 flex-col bg-[var(--dash-sidebar)] text-white lg:min-h-dvh lg:w-60">
        <div className="flex items-center justify-between px-5 pt-5 lg:block">
          <p className="text-xl font-extrabold tracking-tight">BurFlow</p>
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ember-soft text-xs font-bold text-primary lg:hidden">
            {initials(user?.name || '?')}
          </span>
        </div>
        <nav
          className="mt-4 flex gap-1 overflow-x-auto px-3 pb-3 lg:mt-8 lg:flex-col lg:overflow-visible lg:px-3"
          aria-label="Agent workspace"
        >
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id || undefined}
              onClick={() => setTab(id)}
              className={`flex min-h-11 shrink-0 items-center gap-2.5 rounded-xl px-3.5 text-sm font-semibold ${
                tab === id ? 'bg-surface text-primary' : 'text-white/90 hover:bg-surface/10'
              }`}
            >
              <Icon className="size-4.5 shrink-0" aria-hidden />
              {label}
              {id === 'chats' && needsCount > 0 && (
                <span className="ms-auto rounded-full bg-[var(--dash-lime)] px-2 py-0.5 text-[11px] font-bold text-[var(--dash-banner)]">
                  {needsCount}
                </span>
              )}
              {id === 'tasks' && dueToday > 0 && (
                <span className="ms-auto rounded-full bg-[var(--dash-lime)] px-2 py-0.5 text-[11px] font-bold text-[var(--dash-banner)]">
                  {dueToday}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className="mt-auto hidden px-5 pb-6 lg:block">
          {isAdmin && (
            <Link
              to="/dashboard/team"
              className="mb-4 flex min-h-11 items-center rounded-xl border border-white/40 px-3.5 text-sm font-semibold text-white hover:bg-surface/10"
            >
              Team &amp; invites
            </Link>
          )}
          <p className="text-sm font-bold"><bdi>{user?.name || 'Agent'}</bdi></p>
          <p className="text-xs text-white/75">
            {roleLabel(user?.role)}{tenant?.name ? ` · ${tenant.name}` : ''}
          </p>
          <button
            type="button"
            onClick={() => { logout(); navigate('/login'); }}
            className="mt-3 flex min-h-11 items-center gap-2 text-sm font-semibold text-white/90 hover:text-white"
          >
            <LogOut className="size-4" aria-hidden /> Sign out
          </button>
        </div>
      </aside>

      <main className="dash-main min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl text-foreground">
              {TABS.find((t) => t.id === tab)?.label}
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {isAgent ? SUBTITLES[tab] : `${SUBTITLES[tab]} · workspace view`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label={needsCount ? `${needsCount} chats need you` : 'No chats need you'}
              onClick={() => setTab('chats')}
              className="relative flex h-11 w-11 items-center justify-center rounded-xl bg-surface text-foreground shadow-soft"
            >
              <Bell className="size-5" aria-hidden />
              {needsCount > 0 && (
                <span className="absolute end-2 top-2 h-2 w-2 rounded-full bg-destructive" />
              )}
            </button>
            <span className="hidden h-11 w-11 items-center justify-center rounded-full bg-ember-soft text-sm font-bold text-primary lg:flex">
              {initials(user?.name || '?')}
            </span>
          </div>
        </header>

        {(leadsError || sessionsError) && (
          <p role="alert" className="mt-4 rounded-2xl bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive">
            {leadsError || sessionsError}{' '}
            <button type="button" className="font-bold underline"
              onClick={() => { refreshLeads(); refreshSessions(); }}>
              Retry
            </button>
          </p>
        )}

        <div className="mt-5">
          {tab === 'day' && (
            <MyDay
              leads={leads} sessions={sessions} tasks={tasks}
              loading={leadsLoading} myEmail={user?.email}
              goChats={() => setTab('chats')} goTasks={() => setTab('tasks')}
              goLeads={() => setTab('leads')}
            />
          )}
          {tab === 'leads' && (
            <MyLeads
              leads={leads} loading={leadsLoading} isAgent={isAgent}
              onPatch={patch}
              onAdded={(lead) => setLeads((prev) => [lead, ...prev])}
            />
          )}
          {tab === 'chats' && (
            <MyChats
              sessions={sessions} myId={user?.id}
              refreshSessions={refreshSessions}
              onOpenLead={() => setTab('leads')}
            />
          )}
          {tab === 'tasks' && (
            <Tasks
              leads={leads} tasks={tasks}
              onPatch={patch}
            />
          )}
          {tab === 'performance' && (
            <Performance leads={leads} myEmail={user?.email} needsCount={needsCount} />
          )}
        </div>

        <footer className="mt-8 flex items-center justify-between text-xs text-muted-foreground lg:hidden">
          <span><bdi>{user?.name}</bdi> · {roleLabel(user?.role)}</span>
          <button
            type="button"
            onClick={() => { logout(); navigate('/login'); }}
            className="min-h-11 font-semibold text-primary"
          >
            Sign out
          </button>
        </footer>
      </main>
    </div>
  );
}

function MyDay({ leads, sessions, tasks, loading, myEmail, goChats, goTasks, goLeads }: {
  leads: AgentLead[];
  sessions: AgentSession[];
  tasks: ReturnType<typeof tasksFromLeads>;
  loading: boolean;
  myEmail?: string;
  goChats: () => void; goTasks: () => void; goLeads: () => void;
}) {
  const perf = performanceFromLeads(leads, myEmail);
  const needs = sessions.filter((s) => s.needsTakeover || s.pendingHandoff);
  const todayTasks = tasks.filter((t) => t.bucket !== 'coming');
  const hot = [...leads]
    .filter((l) => l.crm.stage !== 'won' && l.crm.stage !== 'lost')
    .sort((a, b) => b.leadScore - a.leadScore)
    .slice(0, 5);
  const nextChat = needs[0];
  const nextTask = todayTasks[0];
  const nextLead = hot[0];
  return (
    <div className="space-y-4">
      <section aria-label="Next best action" className="rounded-3xl bg-[var(--dash-banner)] p-5 text-white shadow-soft sm:p-6">
        <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[var(--dash-lime)]">Next best action</p>
        {nextChat ? (
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <div className="min-w-0 flex-1 basis-64">
              <h2 className="text-xl font-bold tracking-tight">Reply to <bdi>{nextChat.visitorName || nextChat.visitorEmail || 'a waiting visitor'}</bdi></h2>
              <p dir="auto" className="mt-1 truncate text-sm text-white/80">{nextChat.lastMessage || 'This chat is waiting for a person.'}</p>
            </div>
            <button type="button" onClick={goChats} className="min-h-11 rounded-full bg-[var(--dash-lime)] px-5 text-sm font-bold text-[var(--dash-banner)]">Open chats</button>
          </div>
        ) : nextTask ? (
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <div className="min-w-0 flex-1 basis-64">
              <h2 className="text-xl font-bold tracking-tight">{nextTask.title}</h2>
              <p className="mt-1 text-sm text-white/80">{dueLabel(nextTask.dueAt)} · {todayTasks.length} follow-up{todayTasks.length === 1 ? '' : 's'} due</p>
            </div>
            <button type="button" onClick={goTasks} className="min-h-11 rounded-full bg-[var(--dash-lime)] px-5 text-sm font-bold text-[var(--dash-banner)]">Open follow-ups</button>
          </div>
        ) : nextLead ? (
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <div className="min-w-0 flex-1 basis-64">
              <h2 className="text-xl font-bold tracking-tight">Work <bdi>{leadDisplayName(nextLead)}</bdi> next</h2>
              <p className="mt-1 text-sm text-white/80">AI score {nextLead.scoring?.decayedScore ?? nextLead.leadScore} · {leadValueLabel(nextLead)} · {STAGE_LABELS[nextLead.crm.stage]}</p>
            </div>
            <button type="button" onClick={goLeads} className="min-h-11 rounded-full bg-[var(--dash-lime)] px-5 text-sm font-bold text-[var(--dash-banner)]">Open my leads</button>
          </div>
        ) : (
          <div className="mt-2">
            <h2 className="text-xl font-bold tracking-tight">{loading ? 'Loading your day…' : 'All clear'}</h2>
            <p className="mt-1 text-sm text-white/80">{loading ? 'Your assigned chats, follow-ups and leads are loading.' : 'No waiting chats, due follow-ups or assigned leads right now.'}</p>
          </div>
        )}
      </section>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="Chats need you" value={String(needs.length)} hint="waiting for a person" />
        <StatCard label="Follow-ups due" value={String(todayTasks.length)} hint="overdue + today" />
        <StatCard label="My open leads" value={String(perf.openLeads)} hint="in your pipeline" />
        <StatCard label="Won this week" value={String(perf.wonThisWeek)} hint={perf.wonValueLabel} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="Chats needing you">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-foreground">Chats needing you</h2>
            <button type="button" onClick={goChats} className="min-h-11 text-sm font-semibold text-primary">Open chats</button>
          </div>
          {needs.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">Nobody is waiting. The AI agent has the rest.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {needs.slice(0, 5).map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={goChats} className="min-h-11 w-full rounded-xl bg-warning/10 px-3 py-2.5 text-start text-sm">
                  <span className="font-semibold text-foreground">
                    <bdi>{s.visitorName || s.visitorEmail || 'Anonymous visitor'}</bdi>
                  </span>
                  <span dir="auto" className="block truncate text-muted-foreground">{s.lastMessage || ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="Today's follow-ups">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-foreground">Follow-ups</h2>
            <button type="button" onClick={goTasks} className="min-h-11 text-sm font-semibold text-primary">All follow-ups</button>
          </div>
          {todayTasks.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">Nothing due today. Nice.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {todayTasks.slice(0, 5).map((t) => (
                <li key={t.leadId}>
                  <button type="button" onClick={goTasks} className="min-h-11 w-full rounded-xl bg-surface-2 px-3 py-2.5 text-start text-sm">
                  <span className="font-semibold text-foreground">{t.title}</span>
                  <span className={`block text-xs ${t.bucket === 'overdue' ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>
                    {dueLabel(t.dueAt)}
                  </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="Hottest leads">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-foreground">Hottest leads</h2>
            <button type="button" onClick={goLeads} className="min-h-11 text-sm font-semibold text-primary">My leads</button>
          </div>
          {loading ? (
            <p className="mt-2 text-sm text-muted-foreground">Loading your leads…</p>
          ) : hot.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">No leads assigned to you yet. When the owner assigns one, it lands here.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {hot.map((l) => (
                <li key={l.id}>
                  <button type="button" onClick={goLeads} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2.5 text-start text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-foreground"><bdi>{leadDisplayName(l)}</bdi></span>
                    <span className="block text-xs text-muted-foreground">{STAGE_LABELS[l.crm.stage]}</span>
                  </span>
                  <span className="rounded-full bg-ember-soft px-2.5 py-1 text-xs font-bold text-primary">
                    AI {l.scoring?.decayedScore ?? l.leadScore}
                  </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function MyLeads({ leads, loading, isAgent, onPatch, onAdded }: {
  leads: AgentLead[];
  loading: boolean;
  isAgent: boolean;
  onPatch: (id: string, body: Parameters<typeof patchLead>[1], done: string) => Promise<void>;
  onAdded: (lead: AgentLead) => void;
}) {
  const { addToast } = useToast();
  const [search, setSearch] = useState('');
  const [stage, setStage] = useState<'all' | CrmStage>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '' });
  const [adding, setAdding] = useState(false);

  const visible = leads.filter((l) => {
    if (stage !== 'all' && l.crm.stage !== stage) return false;
    if (search && !`${leadDisplayName(l)} ${l.email || ''} ${l.company || ''} ${l.crm.tags.join(' ')}`
      .toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const submitAdd = async () => {
    if (!form.name.trim() || adding) return;
    setAdding(true);
    try {
      const lead = await addLead({
        name: form.name.trim(),
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
      });
      onAdded(lead);
      setForm({ name: '', email: '', phone: '' });
      setShowAdd(false);
      addToast(isAgent ? 'Lead added and assigned to you' : 'Lead added', 'success');
    } catch (err: any) {
      addToast(err?.message || 'Could not add this lead', 'error');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="agent-lead-search">Search my leads</label>
        <input
          id="agent-lead-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search my leads"
          className="min-h-11 w-full max-w-xs rounded-full border border-hairline bg-surface px-4 text-sm outline-none focus:border-primary"
        />
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by stage">
          {(['all', 'new', 'contacted', 'qualified', 'won'] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={stage === s}
              onClick={() => setStage(s)}
              className={`min-h-11 rounded-full px-4 text-sm font-semibold ${
                stage === s
                  ? 'bg-[var(--dash-sidebar)] text-white'
                  : 'border border-primary bg-surface text-primary hover:bg-ember-soft'
              }`}
            >
              {s === 'all' ? 'All' : STAGE_LABELS[s]}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="ms-auto min-h-11 rounded-xl bg-[var(--dash-sidebar)] px-5 text-sm font-semibold text-white"
        >
          Add lead
        </button>
      </div>

      {showAdd && (
        <form
          className="mt-4 grid gap-3 rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:grid-cols-4"
          onSubmit={(e) => { e.preventDefault(); submitAdd(); }}
        >
          <label className="text-sm font-medium text-foreground">
            Name
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="mt-1 min-h-11 w-full rounded-xl border border-hairline px-3 text-sm outline-none focus:border-primary" />
          </label>
          <label className="text-sm font-medium text-foreground">
            Email
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="mt-1 min-h-11 w-full rounded-xl border border-hairline px-3 text-sm outline-none focus:border-primary" />
          </label>
          <label className="text-sm font-medium text-foreground">
            Phone
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="mt-1 min-h-11 w-full rounded-xl border border-hairline px-3 text-sm outline-none focus:border-primary" />
          </label>
          <div className="flex items-end">
            <button type="submit" disabled={adding || !form.name.trim()}
              className="min-h-11 w-full rounded-xl bg-[var(--dash-sidebar)] px-5 text-sm font-semibold text-white disabled:opacity-50">
              {adding ? 'Adding…' : 'Save lead'}
            </button>
          </div>
        </form>
      )}

      <section className="mt-4 rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="My leads">
        <h2 className="font-bold text-foreground">{visible.length} lead{visible.length === 1 ? '' : 's'}</h2>
        {loading ? (
          <p className="mt-3 text-sm text-muted-foreground">Loading your leads…</p>
        ) : visible.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {leads.length === 0
              ? 'No leads assigned to you yet. Add one above, or ask the workspace owner to assign leads to you.'
              : 'No leads match this filter.'}
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-start text-sm">
              <thead>
                <tr className="border-b border-hairline text-xs uppercase tracking-wide text-muted-foreground">
                  <th scope="col" className="py-2 pe-3 font-medium">Name</th>
                  <th scope="col" className="py-2 pe-3 font-medium">Stage</th>
                  <th scope="col" className="hidden py-2 pe-3 font-medium sm:table-cell">Tag</th>
                  <th scope="col" className="py-2 pe-3 font-medium">AI score</th>
                  <th scope="col" className="py-2 pe-3 font-medium">Value</th>
                  <th scope="col" className="py-2 font-medium">Next step</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((l) => (
                  <tr key={l.id} className="border-b border-hairline last:border-0">
                    <td className="py-3 pe-3">
                      <span className="block font-semibold text-foreground"><bdi>{leadDisplayName(l)}</bdi></span>
                      <span className="block text-xs text-muted-foreground">{l.email || l.phone || ''}</span>
                    </td>
                    <td className="py-3 pe-3">
                      <label className="sr-only" htmlFor={`stage-${l.id}`}>Stage for {leadDisplayName(l)}</label>
                      <select
                        id={`stage-${l.id}`}
                        value={l.crm.stage}
                        onChange={(e) => onPatch(l.id, { stage: e.target.value as CrmStage }, 'Stage updated')}
                        className="min-h-11 rounded-lg border border-hairline bg-surface px-2 text-sm font-medium text-foreground"
                      >
                        {(Object.keys(STAGE_LABELS) as CrmStage[]).map((s) => (
                          <option key={s} value={s}>{STAGE_LABELS[s]}</option>
                        ))}
                      </select>
                    </td>
                    <td className="hidden py-3 pe-3 sm:table-cell">
                      {l.crm.tags[0] ? (
                        <span className="rounded-full bg-ember-soft px-2.5 py-1 text-xs font-semibold capitalize text-primary">
                          {l.crm.tags[0]}
                        </span>
                      ) : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="py-3 pe-3 font-medium text-foreground">{l.scoring?.decayedScore ?? l.leadScore}</td>
                    <td className="py-3 pe-3 font-medium text-foreground">{leadValueLabel(l)}</td>
                    <td className="py-3">
                      {l.crm.nextFollowUpAt ? (
                        <span className={new Date(l.crm.nextFollowUpAt) < new Date()
                          ? 'font-semibold text-destructive' : 'text-foreground'}>
                          Follow up {dueLabel(l.crm.nextFollowUpAt).toLowerCase()}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onPatch(l.id, {
                            nextFollowUpAt: new Date(Date.now() + 86400000).toISOString(),
                            activityNote: `Follow up with ${leadDisplayName(l)}`,
                          }, 'Follow-up set for tomorrow')}
                          className="min-h-11 text-sm font-semibold text-primary underline"
                        >
                          Set follow-up
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Tasks({ leads, tasks, onPatch }: {
  leads: AgentLead[];
  tasks: ReturnType<typeof tasksFromLeads>;
  onPatch: (id: string, body: Parameters<typeof patchLead>[1], done: string) => Promise<void>;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const [leadId, setLeadId] = useState('');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const openLeads = leads.filter((l) => l.crm.stage !== 'won' && l.crm.stage !== 'lost');

  const columns: { id: 'overdue' | 'today' | 'coming'; label: string }[] = [
    { id: 'overdue', label: 'Overdue' },
    { id: 'today', label: 'Today' },
    { id: 'coming', label: 'Coming up' },
  ];

  const submitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leadId || !title.trim() || !due) return;
    await onPatch(leadId, {
      nextFollowUpAt: new Date(due).toISOString(),
      activityNote: title.trim(),
    }, 'Follow-up added');
    setTitle(''); setDue(''); setShowAdd(false);
  };

  return (
    <div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="min-h-11 rounded-xl bg-[var(--dash-sidebar)] px-5 text-sm font-semibold text-white"
        >
          Add follow-up
        </button>
      </div>
      {showAdd && leadId && leads.find((l) => l.id === leadId)?.crm.nextFollowUpAt && (
        <p role="alert" className="mt-4 rounded-2xl border border-warning-500/40 bg-warning-300/15 px-4 py-3 text-sm">
          This lead already has a follow-up set — saving will replace it. Each lead keeps one follow-up at a time.
        </p>
      )}
      {showAdd && (
        <form onSubmit={submitAdd} className="mt-4 grid gap-3 rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:grid-cols-4">
          <label className="text-sm font-medium text-foreground">
            Lead
            <select required value={leadId} onChange={(e) => setLeadId(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm">
              <option value="">Choose a lead</option>
              {openLeads.map((l) => (
                <option key={l.id} value={l.id}>{leadDisplayName(l)}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium text-foreground">
            Follow-up
            <input required value={title} onChange={(e) => setTitle(e.target.value)}
              placeholder="Send the quote"
              className="mt-1 min-h-11 w-full rounded-xl border border-hairline px-3 text-sm outline-none focus:border-primary" />
          </label>
          <label className="text-sm font-medium text-foreground">
            Due
            <input required type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-xl border border-hairline px-3 text-sm outline-none focus:border-primary" />
          </label>
          <div className="flex items-end">
            <button type="submit" className="min-h-11 w-full rounded-xl bg-[var(--dash-sidebar)] px-5 text-sm font-semibold text-white">
              Save follow-up
            </button>
          </div>
        </form>
      )}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {columns.map((col) => {
          const items = tasks.filter((t) => t.bucket === col.id);
          return (
            <section key={col.id} className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label={`${col.label} follow-ups`}>
              <h2 className="font-bold text-foreground">{col.label}</h2>
              {items.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">Nothing here.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {items.map((t) => (
                    <li key={t.leadId} className="rounded-xl border border-hairline p-3">
                      <p className="text-sm font-semibold text-foreground">{t.title}</p>
                      <p className={`mt-0.5 text-xs ${col.id === 'overdue' ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>
                        {dueLabel(t.dueAt)} · <bdi>{t.leadName}</bdi>
                      </p>
                      <button
                        type="button"
                        onClick={() => onPatch(t.leadId, {
                          nextFollowUpAt: null,
                          lastContactedAt: new Date().toISOString(),
                        }, 'Marked done')}
                        className="mt-3 min-h-11 w-full rounded-xl border border-primary text-sm font-semibold text-primary hover:bg-ember-soft"
                      >
                        Mark done
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Performance({ leads, myEmail, needsCount }: {
  leads: AgentLead[];
  myEmail?: string;
  needsCount: number;
}) {
  const perf = performanceFromLeads(leads, myEmail);
  const max = Math.max(1, ...perf.activityPerDay.map((d) => d.count));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <StatCard label="Won" value={String(perf.wonThisWeek)} hint={`this week · ${perf.wonValueLabel}`} />
        <StatCard label="Follow-ups done" value={String(perf.followUpsDoneThisWeek)} hint="this week" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="My activity per day">
          <h2 className="font-bold text-foreground">My activity per day</h2>
          <p className="text-xs text-muted-foreground">Stage moves, follow-ups and notes on your leads</p>
          <div className="mt-5 flex h-44 items-end gap-2" role="img"
            aria-label={perf.activityPerDay.map((d) => `${d.label} ${d.count}`).join(', ')}>
            {perf.activityPerDay.map((d, i) => (
              <div key={`${d.label}-${i}`} className="flex flex-1 flex-col items-center gap-1.5">
                <span className="text-xs font-semibold text-muted-foreground">{d.count}</span>
                <div
                  className={`w-full rounded-t-lg ${i === 6 ? 'bg-[var(--dash-sidebar)]' : 'bg-primary/35'}`}
                  style={{ height: `${Math.max(4, (d.count / max) * 120)}px` }}
                />
                <span className="text-xs text-muted-foreground">{d.label}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="My recent wins">
          <h2 className="font-bold text-foreground">My recent wins</h2>
          {perf.recentWins.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              No wins yet. Move a lead to Won in My leads and it will show here.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[320px] text-start text-sm" aria-label="My recent wins">
                <thead>
                  <tr className="border-b border-hairline text-xs uppercase tracking-wide text-muted-foreground">
                    <th scope="col" className="py-2 pe-4 font-medium">Lead</th>
                    <th scope="col" className="py-2 text-end font-medium">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {perf.recentWins.map((l) => (
                    <tr key={l.id} className="border-b border-hairline last:border-0">
                      <td className="py-2.5 pe-4 font-medium text-foreground"><bdi>{leadDisplayName(l)}</bdi></td>
                      <td className="py-2.5 text-end font-medium text-foreground">{leadValueLabel(l)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
