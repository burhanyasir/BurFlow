import { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { DashboardLayout } from '../../../components/dashboard';
import { DashButton, EmptyState } from '../../../components/dash/ui';
import { Badge } from '../../../components/ui/Badge';
import { Avatar } from '../../../components/ui/Avatar';
import { Skeleton } from '../../../components/ui/Skeleton';
import { useToast } from '../../../components/ui/Toast';
import { useAuth } from '../../../lib/auth-context';
import { isSessionMine, isSessionHeldByOther, agentSessionStateLabel, messagesForConversation } from '../../../lib/agent-inbox-core';
import { SingleFlight } from '../../../lib/poll-guard-core';
import { Inbox, MessageSquare } from 'lucide-react';
import {
  fetchSessions, fetchMessages, initiateTakeover, releaseTakeover, sendAgentMessage, openAgentEventStream,
  updateInboxTriage, addInternalNote, resolveSession, fetchContactProfile,
  type AgentSession, type SessionMessage, type ContactProfile,
} from '../../../services/agent-api';

const POLL_INTERVAL_MS = 3000;
const LEAD_SCORE_HIGH = 60;

type FilterTab = 'all' | 'needs' | 'active' | 'unassigned' | 'urgent';

const FILTERS: { id: FilterTab; label: string; short: string }[] = [
  { id: 'all', label: 'All chats', short: 'All' },
  { id: 'needs', label: 'Waiting for you', short: 'Waiting' },
  { id: 'active', label: 'You are replying', short: 'Yours' },
  { id: 'unassigned', label: 'Unassigned', short: 'Open' },
  { id: 'urgent', label: 'High priority', short: 'Urgent' },
];

function relativeTime(iso: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function displayName(session: AgentSession): string {
  return session.visitorName || (session.visitorEmail ? session.visitorEmail.split('@')[0] : 'Anonymous visitor');
}

export default function AgentInboxPage() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { tenant, user } = useAuth();
  const myId = user?.id;

  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Thread + its error are keyed by conversationId (dash1953): the
  // pane renders only the selected visitor's messages, so a failed
  // load can never show the previous visitor's words under the new
  // visitor's name, and a failed first load is an error, not empty.
  const [thread, setThread] = useState<{ conversationId: string; messages: SessionMessage[] } | null>(null);
  const [threadError, setThreadError] = useState<{ conversationId: string; message: string } | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [loading, setLoading] = useState(true);
  const [threadLoading, setThreadLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [contact, setContact] = useState<{ conversationId: string; profile: ContactProfile } | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  // Poll pile-up guard (lat0232): ticks join the in-flight attempt
  // instead of stacking hung GETs; threadLatestRef makes the latest
  // requested thread load win over a slow earlier one.
  const pollGuardRef = useRef(new SingleFlight());
  const threadLatestRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);

  // Resolve tenant context: owner JWTs have no tenantId in the JWT payload,
  // so we use the auth context (which stores it from login/refreshUser).
  const [tenantId, setTenantId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('tenantId');
  });

  // Sync tenant from auth context (for non-owner users whose JWT carries tenantId)
  useEffect(() => {
    if (tenantId || !tenant?.id) return;
    setTenantId(tenant.id);
  }, [tenant, tenantId]);

  // Fallback for owner users: fetch from owner API
  useEffect(() => {
    if (tenantId) return;
    const ownerToken = localStorage.getItem('owner_token');
    if (ownerToken) {
      ownerFetchJson<{ tenants?: { id: string }[] }>(`${API_BASE}/owner/tenants`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
        .then((data) => {
          if (data.tenants?.length) setTenantId(data.tenants[0].id);
        })
        .catch(() => {});
    }
  }, [tenantId]);

  const refreshSessions = useCallback(() => pollGuardRef.current.run('sessions', async () => {
    try {
      const res = await fetchSessions(tenantId || undefined);
      setSessions(res.sessions);
      setPollError(null);
    } catch (err: any) {
      setPollError(err.message || 'Failed to load chats');
    } finally {
      setLoading(false);
    }
  }), [tenantId]);

  const refreshThread = useCallback((conversationId: string) => {
    threadLatestRef.current = conversationId;
    return pollGuardRef.current.run(`thread:${conversationId}`, async () => {
      try {
        const loaded = await fetchMessages(conversationId);
        // A newer selection was requested meanwhile: its load owns
        // the pane, this slow response must not overwrite it.
        if (threadLatestRef.current === conversationId) {
          setThread({ conversationId, messages: loaded.messages });
          setThreadError(prev => (prev?.conversationId === conversationId ? null : prev));
        }
      } catch (err: any) {
        // Keep any already-loaded thread for THIS visitor visible
        // beside the error; never fall back to another visitor's.
        if (threadLatestRef.current === conversationId) {
          setThreadError({ conversationId, message: err?.message || 'This chat could not be loaded.' });
        }
      }
    });
  }, []);

  // Short-poll every 3 seconds: session list + active thread. Ticks
  // join any in-flight attempt (single-flight above) and a hidden
  // tab does not fetch at all — the presence stream, not the poll,
  // is what keeps takeovers alive.
  useEffect(() => {
    refreshSessions();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshSessions();
      if (selectedId) refreshThread(selectedId);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [refreshSessions, refreshThread, selectedId]);

  // Presence stream: while this page is open the agent's takeovers stay
  // active. When the tab closes or the user navigates away, the connection
  // drops and the server hands every held session back to the AI.
  useEffect(() => {
    const controller = openAgentEventStream();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread]);

  const selectSession = async (session: AgentSession) => {
    // New visitor: drop the previous thread, its error and any draft
    // written for them before the header switches (dash1953).
    if (session.id !== selectedId) {
      setThread(null);
      setThreadError(null);
      setDraft('');
    }
    setSelectedId(session.id);
    selectedIdRef.current = session.id;
    setNoteDraft('');
    setContact(null);
    fetchContactProfile(session.id)
      .then(profile => setContact(prev => (prev && prev.conversationId !== session.id && selectedIdRef.current !== session.id ? prev : { conversationId: session.id, profile })))
      .catch(() => {});
    setThreadLoading(true);
    try {
      await refreshThread(session.id);
    } finally {
      // A slow earlier selection must not clear the newer one's spinner.
      if (threadLatestRef.current === session.id) setThreadLoading(false);
    }
  };

  const handleTakeover = async () => {
    if (!selectedId) return;
    const session = sessions.find(s => s.id === selectedId);
    if (!session || session.sessionState === 'closed') return;
    setBusy(true);
    try {
      await initiateTakeover(selectedId);
      addToast('You are replying now — automatic answers are paused', 'success');
      await refreshSessions();
      await refreshThread(selectedId);
    } catch (err: any) {
      addToast(err.message || 'Could not start replying', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRelease = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await releaseTakeover(selectedId);
      addToast('Handed back — your agent is replying again', 'info');
      await refreshSessions();
      await refreshThread(selectedId);
    } catch (err: any) {
      addToast(err.message || 'Could not hand back', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSend = async () => {
    const content = draft.trim();
    if (!selectedId || !content || sending) return;
    setSending(true);
    try {
      const sent = await sendAgentMessage(selectedId, content);
      setThread(prev => (prev?.conversationId === selectedId
        ? { conversationId: selectedId, messages: [...prev.messages, {
            id: sent.id,
            conversationId: sent.conversationId,
            tenantId: '',
            role: sent.role,
            content: sent.content,
            sequenceNumber: sent.sequenceNumber,
            createdAt: sent.createdAt,
            sender: 'agent' as const,
          }] }
        : prev));
      setDraft('');
      refreshSessions();
    } catch (err: any) {
      addToast(err.message || 'Message failed to send', 'error');
    } finally {
      setSending(false);
    }
  };

  const triage = async (patch: Parameters<typeof updateInboxTriage>[1], done: string) => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await updateInboxTriage(selectedId, patch);
      addToast(done, 'success');
      await refreshSessions();
    } catch (err: any) {
      addToast(err.message || 'Could not update this chat', 'error');
    } finally { setBusy(false); }
  };

  const handleResolve = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await resolveSession(selectedId);
      addToast('Chat resolved', 'success');
      setSelectedId(null); setThread(null);
      await refreshSessions();
    } catch (err: any) {
      addToast(err.message || 'Could not resolve this chat', 'error');
    } finally { setBusy(false); }
  };

  const handleNote = async () => {
    const content = noteDraft.trim();
    if (!selectedId || !content) return;
    setBusy(true);
    try {
      await addInternalNote(selectedId, content);
      setNoteDraft('');
      addToast('Internal note saved — the visitor cannot see it', 'success');
      await refreshSessions();
    } catch (err: any) {
      addToast(err.message || 'Could not save the note', 'error');
    } finally { setBusy(false); }
  };

  const selected = sessions.find(s => s.id === selectedId) || null;
  const visibleMessages = messagesForConversation(thread?.messages ?? [], selectedId);
  const threadLoadedForSelected = thread?.conversationId === selectedId;
  const visibleThreadError = threadError?.conversationId === selectedId ? threadError : null;

  const visibleSessions = sessions.filter(s => {
    if (filter === 'needs') return s.needsTakeover && !s.snoozed;
    if (filter === 'active') return isSessionMine(s, myId);
    if (filter === 'unassigned') return !s.assignedAgentId && !s.snoozed;
    if (filter === 'urgent') return s.priority === 'urgent' || s.priority === 'high';
    return true;
  });

  const needsCount = sessions.filter(s => s.needsTakeover).length;
  const activeCount = sessions.filter(s => isSessionMine(s, myId)).length;

  // dash1553: human_takeover with no assigned agent is a visitor
  // waiting for a person, not this member replying — only the
  // assigned agent can send (the message route 403s otherwise),
  // so composer/hand-back key on assignment, not the state.
  const isTakenOver = selected ? isSessionMine(selected, myId) : false;
  const heldByOther = selected ? isSessionHeldByOther(selected, myId) : false;
  const inputDisabled = !selected || selected.sessionState === 'closed';

  return (
    <DashboardLayout className="p-0">
      <div className="flex h-[calc(100dvh-4rem)] min-h-[480px] flex-col overflow-hidden rounded-3xl border border-hairline bg-surface shadow-soft sm:rounded-3xl">
        {pollError && (
          <p role="alert" className="border-b border-error-300/40 bg-error-300/20 px-4 py-2.5 text-xs font-medium text-error-500">
            Live refresh failed: {pollError}
          </p>
        )}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* ─── Session list ─────────────────────────────────────── */}
        <aside className={`${selected ? 'hidden md:flex' : 'flex'} w-full shrink-0 border-r border-hairline bg-surface flex-col min-w-0 flex-1 md:w-80 md:flex-none`}>
          <div className="p-4 border-b border-hairline">
            <h1 className="text-lg font-bold text-foreground">Chats needing you</h1>
            <p className="text-xs text-muted-foreground mt-0.5">Live chats · updates every few seconds</p>
            <div className="mt-3 flex gap-1 rounded-full bg-surface-2/70 p-1" role="group" aria-label="Filter chats">
              {FILTERS.map(f => {
                const count = f.id === 'all' ? sessions.length : f.id === 'needs' ? needsCount
                  : f.id === 'active' ? activeCount
                  : f.id === 'unassigned' ? sessions.filter(s => !s.assignedAgentId && !s.snoozed).length
                  : sessions.filter(s => s.priority === 'urgent' || s.priority === 'high').length;
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={active}
                    aria-label={`${f.label}, ${count}`}
                    onClick={() => setFilter(f.id)}
                    className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      active
                        ? 'bg-primary text-primary-foreground shadow-soft'
                        : 'text-muted-foreground hover:bg-surface hover:text-foreground'
                    }`}
                  >
                    {f.short}
                    <span className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${active ? 'bg-primary-foreground/20' : 'bg-ember-soft text-foreground'}`}>{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="space-y-3 p-4">
                {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} variant="card" />)}
              </div>
            ) : visibleSessions.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  icon={<Inbox className="size-6" />}
                  title={filter === 'all' ? 'No chats yet' : 'No chats match this filter'}
                  body={filter === 'all' ? 'Visitor chats will appear here as soon as someone writes in. You can also browse past chats.' : 'Try another filter, or check back shortly.'}
                  actions={filter === 'all' ? (
                    <DashButton onClick={() => navigate('/dashboard/conversations')}>View all conversations</DashButton>
                  ) : undefined}
                />
              </div>
            ) : (
              <ul className="divide-y divide-hairline">
                {visibleSessions.map(session => (
                  <li key={session.id}>
                    <button
                      type="button"
                      onClick={() => selectSession(session)}
                      aria-current={selectedId === session.id || undefined}
                      className={`min-h-11 w-full px-4 py-3 text-start transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                        selectedId === session.id ? 'bg-ember-soft' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground truncate">
                          <bdi>{displayName(session)}</bdi>
                        </span>
                        <span className="text-[10px] text-muted-foreground shrink-0">{relativeTime(session.lastActivityAt)}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground font-mono truncate">
                        {session.visitorEmail || session.sessionId.slice(0, 8) + '…'}
                      </div>
                      <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                        <Badge variant={isSessionMine(session, myId) ? 'danger' : session.needsTakeover ? 'warning' : 'neutral'} size="sm">
                          {agentSessionStateLabel(session, myId)}
                        </Badge>
                        {session.pendingHandoff ? (
                          <Badge variant="warning" size="sm">Waiting for you</Badge>
                        ) : session.qualificationStatus === 'sales_qualified' ? (
                          <Badge variant="primary" size="sm">Ready to contact</Badge>
                        ) : session.leadScore != null ? (
                          <Badge variant={session.leadScore >= LEAD_SCORE_HIGH ? 'success' : 'neutral'} size="sm">
                            Interest {session.leadScore}
                          </Badge>
                        ) : null}
                        {(session.priority === 'urgent' || session.priority === 'high') && (
                          <Badge variant="danger" size="sm">{session.priority === 'urgent' ? 'Urgent' : 'High'}</Badge>
                        )}
                        {session.snoozed && <Badge variant="neutral" size="sm">Snoozed</Badge>}
                        {(session.tags || []).slice(0, 2).map(tag => (
                          <Badge key={tag} variant="neutral" size="sm">{tag}</Badge>
                        ))}
                      </div>
                      {session.lastMessage && (
                        <p dir="auto" className="mt-1.5 text-xs text-muted-foreground truncate">{session.lastMessage}</p>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* ─── Chat area ────────────────────────────────────────── */}
        <section className={`${selected ? 'flex' : 'hidden md:flex'} flex-1 flex-col min-w-0 bg-surface`}>
          {!selected ? (
            <div className="flex flex-1 items-center justify-center p-4">
              <EmptyState
                icon={<MessageSquare className="size-6" />}
                title="Pick a chat"
                body="Choose a chat from the list to read it and reply yourself if needed."
              />
            </div>
          ) : (
            <>
              {/* Header */}
              <div className="px-4 py-4 border-b border-hairline bg-surface flex flex-wrap items-center justify-between gap-3 sm:px-5">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    onClick={() => { setSelectedId(null); setThread(null); setThreadError(null); setDraft(''); }}
                    className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-hairline bg-surface px-3 text-xs font-semibold text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary md:hidden"
                    aria-label="Back to chat list"
                  >
                    ← Chats
                  </button>
                  <Avatar name={displayName(selected)} size="md" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-foreground truncate"><bdi>{displayName(selected)}</bdi></h2>
                      <Badge variant={isTakenOver ? 'danger' : 'neutral'} size="sm" dot>
                        {agentSessionStateLabel(selected, myId)}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {selected.visitorEmail || 'No email shared yet'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap sm:justify-end">
                  {selected.leadScore != null && (
                    <Badge variant={selected.leadScore >= LEAD_SCORE_HIGH ? 'success' : 'neutral'} size="sm">
                      Interest {selected.leadScore}/100
                    </Badge>
                  )}
                  {isTakenOver ? (
                    <DashButton variant="ghost" disabled={busy} onClick={handleRelease}>{busy ? 'Handing back…' : 'Hand back to agent'}</DashButton>
                  ) : (
                    <DashButton disabled={busy || heldByOther || selected.sessionState === 'closed'} onClick={handleTakeover}>
                      {busy ? 'Starting…' : 'Reply yourself'}
                    </DashButton>
                  )}
                </div>
              </div>

              {/* Shared-inbox triage + CRM contact strip */}
              <div className="border-b border-hairline bg-surface-2/40 px-4 py-2.5 sm:px-5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="font-semibold text-muted-foreground" htmlFor="inbox-priority">Priority</label>
                  <select
                    id="inbox-priority"
                    className="min-h-11 rounded-lg border border-hairline bg-surface px-2 text-xs font-semibold text-foreground"
                    value={selected.priority || 'normal'}
                    disabled={busy}
                    onChange={e => triage({ priority: e.target.value as any }, 'Priority updated')}
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                  {selected.assignedAgentId === myId ? (
                    <DashButton variant="ghost" disabled={busy} onClick={() => triage({ assignedAgentId: null }, 'Unassigned')}>Unassign me</DashButton>
                  ) : (
                    <DashButton variant="ghost" disabled={busy || !myId} onClick={() => triage({ assignedAgentId: myId || null }, 'Assigned to you')}>Assign to me</DashButton>
                  )}
                  {selected.snoozed ? (
                    <DashButton variant="ghost" disabled={busy} onClick={() => triage({ snoozedUntil: null }, 'Chat is back in the queue')}>Wake now</DashButton>
                  ) : (
                    <DashButton variant="ghost" disabled={busy} onClick={() => triage({ snoozedUntil: new Date(Date.now() + 3600_000).toISOString() }, 'Snoozed for 1 hour')}>Snooze 1h</DashButton>
                  )}
                  <DashButton variant="ghost" disabled={busy} onClick={handleResolve}>Resolve chat</DashButton>
                  {contact?.conversationId === selected.id && contact.profile.contact && (
                    <span className="text-muted-foreground">
                      {contact.profile.contact.company ? `${contact.profile.contact.company} · ` : ''}
                      {contact.profile.history.conversations} chat{contact.profile.history.conversations === 1 ? '' : 's'}
                      {contact.profile.history.resolved ? ` · ${contact.profile.history.resolved} resolved` : ''}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex gap-2">
                  <label htmlFor="inbox-note" className="sr-only">Internal note</label>
                  <input
                    id="inbox-note"
                    dir="auto"
                    className="min-h-11 min-w-0 flex-1 rounded-lg border border-hairline bg-surface px-3 text-xs text-foreground placeholder:text-muted-foreground/60"
                    placeholder="Internal note (visitor cannot see this)…"
                    value={noteDraft}
                    onChange={e => setNoteDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handleNote(); }}
                  />
                  <DashButton variant="ghost" disabled={busy || !noteDraft.trim()} onClick={handleNote}>Add note</DashButton>
                </div>
              </div>

              {/* Thread */}
              <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 sm:px-5">
                {visibleThreadError && (
                  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-error-300/40 bg-error-300/20 px-4 py-3 text-xs font-medium text-error-500">
                    <span>This chat could not be loaded: {visibleThreadError.message}</span>
                    <DashButton variant="ghost" onClick={() => selectedId && refreshThread(selectedId)}>Retry</DashButton>
                  </div>
                )}
                {threadLoading && !threadLoadedForSelected ? (
                  <div className="space-y-3">
                    {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} variant="card" />)}
                  </div>
                ) : threadLoadedForSelected && visibleMessages.length === 0 ? (
                  <EmptyState icon={<MessageSquare className="size-6" />} title="No messages yet" body="No messages in this chat yet." />
                ) : (
                  visibleMessages.map(m => {
                    const isAgent = m.sender === 'agent';
                    const isUser = m.role === 'user';
                    return (
                      <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[88%] sm:max-w-[75%] px-4 py-2.5 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words ${
                            isUser
                              ? 'bg-primary text-primary-foreground rounded-br-md'
                              : isAgent
                                ? 'bg-ember-soft text-foreground rounded-bl-md border border-hairline'
                                : 'bg-surface border border-hairline text-foreground rounded-bl-md'
                          }`}
                        >
                          <div className={`text-[10px] font-semibold uppercase tracking-wide mb-1 ${isUser ? 'text-primary-foreground/70' : isAgent ? 'text-primary' : 'text-muted-foreground'}`}>
                            {isUser ? 'Visitor' : isAgent ? 'Agent' : 'Assistant'}
                          </div>
                          <div dir="auto" className="whitespace-pre-wrap break-words">{m.content}</div>
                          <div className={`mt-1 text-right text-[10px] tabular-nums ${isUser ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>
                            <time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={threadEndRef} />
              </div>

              {/* Composer */}
              <div className="px-4 py-3 border-t border-hairline bg-surface sm:px-5">
                {!isTakenOver && selected.sessionState !== 'closed' && (
                  <p id="agent-reply-hint" className="text-[11px] text-muted-foreground mb-2">
                    {heldByOther ? 'A teammate is replying to this visitor.' : 'Choose “Reply yourself” above to answer the visitor directly.'}
                  </p>
                )}
                <label htmlFor="agent-reply" className="sr-only">Reply to visitor</label>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <textarea
                    id="agent-reply"
                    dir="auto"
                    aria-describedby={!isTakenOver && selected.sessionState !== 'closed' ? 'agent-reply-hint' : undefined}
                    className="min-w-0 flex-1 resize-none rounded-full border border-hairline bg-surface px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
                    rows={2}
                    placeholder={isTakenOver ? 'Type your reply…' : 'Reply yourself to answer…'}
                    value={draft}
                    disabled={inputDisabled}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        if (isTakenOver) handleSend();
                      }
                    }}
                  />
                  <DashButton
                    disabled={sending || inputDisabled || !isTakenOver || !draft.trim()}
                    onClick={handleSend}
                  >
                    {sending ? 'Sending…' : 'Send message'}
                  </DashButton>
                </div>
              </div>
            </>
          )}
        </section>
        </div>
      </div>
    </DashboardLayout>
  );
}
