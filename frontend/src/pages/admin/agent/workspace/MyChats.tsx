import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../../../../components/ui/Toast';
import {
  fetchMessages, initiateTakeover, releaseTakeover, sendAgentMessage,
  fetchContactProfile, resolveSession,
  type AgentSession, type SessionMessage, type ContactProfile,
} from '../../../../services/agent-api';
import { fetchClosedChats, fetchClosedChatMessages, type ClosedChat } from './agent-workspace-api';
import { initials } from './agent-workspace-core';
import { ErrorBanner, Skeleton } from '../../../../components/dash/ui';

type ChatFilter = 'all' | 'needs' | 'ai' | 'closed';

const FILTERS: { id: ChatFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'needs', label: 'Needs you' },
  { id: 'ai', label: 'AI' },
  { id: 'closed', label: 'Closed' },
];

function displayName(s: AgentSession): string {
  return s.visitorName || (s.visitorEmail ? s.visitorEmail.split('@')[0] : 'Anonymous visitor');
}

function stateChip(s: AgentSession, myId?: string): { label: string; cls: string } {
  if (s.assignedAgentId && s.assignedAgentId === myId) {
    return { label: 'You are replying', cls: 'bg-ember-soft text-primary' };
  }
  if (s.needsTakeover || s.pendingHandoff) {
    return { label: 'Needs you', cls: 'bg-warning/10 text-warning' };
  }
  return { label: 'AI replying', cls: 'bg-ember-soft text-primary' };
}

export default function MyChats({
  sessions, myId, refreshSessions, onOpenLead,
}: {
  sessions: AgentSession[];
  myId?: string;
  refreshSessions: () => void;
  onOpenLead: () => void;
}) {
  const { addToast } = useToast();
  const [filter, setFilter] = useState<ChatFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thread, setThread] = useState<{ id: string; messages: SessionMessage[] } | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [contact, setContact] = useState<{ id: string; profile: ContactProfile } | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<ClosedChat[]>([]);
  const [closedLoading, setClosedLoading] = useState(false);
  const [closedError, setClosedError] = useState<string | null>(null);
  const [closedThread, setClosedThread] = useState<{ id: string; messages: SessionMessage[] } | null>(null);
  const [closedThreadError, setClosedThreadError] = useState<string | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<string | null>(null);

  const visible = sessions.filter((s) => {
    if (filter === 'needs' && !(s.needsTakeover || s.pendingHandoff)) return false;
    if (filter === 'ai' && s.sessionState !== 'ai_managed') return false;
    if (search && !`${displayName(s)} ${s.visitorEmail || ''} ${s.lastMessage || ''}`
      .toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const loadThread = useCallback(async (id: string) => {
    // Only the first load (no messages on screen yet) shows the
    // skeleton; the 5s poll refreshes silently behind the thread.
    setThreadLoading((prev) => prev || selectedRef.current === id);
    try {
      const loaded = await fetchMessages(id);
      if (selectedRef.current === id) {
        setThread({ id, messages: loaded.messages });
        setThreadError(null);
      }
    } catch (err: any) {
      if (selectedRef.current === id) {
        setThreadError(err?.message || 'This chat could not be loaded.');
      }
    } finally {
      if (selectedRef.current === id) setThreadLoading(false);
    }
  }, []);

  const loadClosed = useCallback(async () => {
    setClosedLoading(true);
    setClosedError(null);
    try {
      setClosed(await fetchClosedChats());
    } catch (err: any) {
      // An error is not an empty list — say so, with a retry.
      setClosedError(err?.message || 'Closed chats could not be loaded.');
    } finally {
      setClosedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (filter !== 'closed') return;
    void loadClosed();
  }, [filter, loadClosed]);

  useEffect(() => {
    if (!selectedId || filter === 'closed') return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'hidden') loadThread(selectedId);
    }, 5000);
    return () => clearInterval(t);
  }, [selectedId, filter, loadThread]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread, closedThread]);

  const select = (s: AgentSession) => {
    setSelectedId(s.id);
    selectedRef.current = s.id;
    setThread(null);
    setThreadError(null);
    setDraft('');
    setContact(null);
    loadThread(s.id);
    fetchContactProfile(s.id)
      .then((profile) => {
        if (selectedRef.current === s.id) setContact({ id: s.id, profile });
      })
      .catch(() => {});
  };

  const selectClosed = async (c: ClosedChat) => {
    setSelectedId(c.id);
    selectedRef.current = c.id;
    setClosedThread(null);
    setClosedThreadError(null);
    setThreadLoading(true);
    try {
      const res = await fetchClosedChatMessages(c.id);
      if (selectedRef.current === c.id) {
        setClosedThread({ id: c.id, messages: res.messages as SessionMessage[] });
      }
    } catch (err: any) {
      if (selectedRef.current === c.id) {
        setClosedThreadError(err?.message || 'This closed chat could not be loaded.');
      }
    } finally {
      if (selectedRef.current === c.id) setThreadLoading(false);
    }
  };

  const selected = sessions.find((s) => s.id === selectedId) || null;
  const mine = !!selected && selected.assignedAgentId === myId
    && selected.sessionState === 'human_takeover';

  const act = async (fn: () => Promise<unknown>, done: string) => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await fn();
      addToast(done, 'success');
      refreshSessions();
      loadThread(selectedId);
    } catch (err: any) {
      addToast(err?.message || 'Something went wrong', 'error');
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const content = draft.trim();
    if (!selectedId || !content || busy) return;
    setBusy(true);
    try {
      const sent = await sendAgentMessage(selectedId, content);
      setThread((prev) => (prev?.id === selectedId
        ? { id: selectedId, messages: [...prev.messages, { ...sent, tenantId: '' }] }
        : prev));
      setDraft('');
      refreshSessions();
    } catch (err: any) {
      addToast(err?.message || 'Message failed to send', 'error');
    } finally {
      setBusy(false);
    }
  };

  const messages = filter === 'closed'
    ? (closedThread?.id === selectedId ? closedThread.messages : [])
    : (thread?.id === selectedId ? thread.messages : []);

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr_280px]">
      {/* Conversation list */}
      <section className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="Conversations">
        <h2 className="text-base font-bold text-foreground">Conversations</h2>
        <label className="sr-only" htmlFor="agent-chat-search">Search chats</label>
        <input
          id="agent-chat-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search chats"
          className="mt-3 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm outline-none focus:border-primary"
        />
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter chats">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => { setFilter(f.id); setSelectedId(null); selectedRef.current = null; }}
              className={`min-h-11 whitespace-nowrap rounded-full px-3.5 text-sm font-semibold ${
                filter === f.id
                  ? 'bg-[var(--dash-sidebar)] text-white'
                  : 'border border-primary text-primary hover:bg-ember-soft'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <ul className="mt-3 divide-y divide-hairline">
          {filter === 'closed' ? (
            closedLoading ? (
              <li className="space-y-2 py-3" role="status" aria-label="Loading closed chats">
                {[1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}
              </li>
            ) : closedError ? (
              <li className="py-3">
                <ErrorBanner message={closedError} onRetry={() => void loadClosed()} />
              </li>
            ) : closed.length === 0 ? (
              <li className="py-6 text-sm text-muted-foreground">No closed chats yet.</li>
            ) : closed.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => selectClosed(c)}
                  className={`flex min-h-11 w-full items-center gap-3 rounded-2xl px-2 py-3 text-start hover:bg-surface-2 ${selectedId === c.id ? 'bg-ember-soft' : ''}`}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ember-soft text-xs font-bold text-primary">✓</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-foreground">
                      Closed chat · {c.messageCount} messages
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.resolvedAt ? new Date(c.resolvedAt).toLocaleDateString() : ''}
                      {c.lastMessage ? ` · ${c.lastMessage}` : ''}
                    </span>
                  </span>
                </button>
              </li>
            ))
          ) : visible.length === 0 ? (
            <li className="py-6 text-sm text-muted-foreground">
              {sessions.length === 0
                ? 'No chats assigned to you yet. New visitor chats that need a person will appear here.'
                : 'No chats match this filter.'}
            </li>
          ) : visible.map((s) => {
            const chip = stateChip(s, myId);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => select(s)}
                  aria-current={selectedId === s.id || undefined}
                  className={`flex min-h-11 w-full items-center gap-3 rounded-2xl px-2 py-3 text-start hover:bg-surface-2 ${selectedId === s.id ? 'bg-ember-soft' : ''}`}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ember-soft text-xs font-bold text-primary">
                    {initials(displayName(s))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-foreground"><bdi>{displayName(s)}</bdi></span>
                    <span dir="auto" className="block truncate text-xs text-muted-foreground">{s.lastMessage || 'No messages yet'}</span>
                  </span>
                  <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold ${chip.cls}`}>{chip.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Thread */}
      <section className="flex min-h-[480px] flex-col rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="Chat thread">
        {!selectedId ? (
          <div className="flex flex-1 items-center justify-center text-center">
            <p className="max-w-xs text-sm text-muted-foreground">
              Pick a chat to read it. Chats assigned to a teammate never appear here.
            </p>
          </div>
        ) : (
          <>
            <h2 className="text-base font-bold text-foreground">
              {filter === 'closed' ? 'Closed chat' : <bdi>{selected ? displayName(selected) : 'Chat'}</bdi>}
            </h2>
            {threadError && filter !== 'closed' && (
              <ErrorBanner
                className="mt-3"
                message={threadError}
                onRetry={() => { if (selectedId) void loadThread(selectedId); }}
              />
            )}
            {closedThreadError && filter === 'closed' && (
              <ErrorBanner
                className="mt-3"
                message={closedThreadError}
                onRetry={() => {
                  const c = closed.find((x) => x.id === selectedId);
                  if (c) void selectClosed(c);
                }}
              />
            )}
            <div className="mt-4 flex-1 space-y-3 overflow-y-auto pe-1">
              {messages.length === 0 && threadLoading ? (
                <div className="space-y-3" role="status" aria-label="Loading messages">
                  <Skeleton className="h-12 w-3/5" />
                  <Skeleton className="ms-auto h-12 w-2/5" />
                  <Skeleton className="h-12 w-1/2" />
                </div>
              ) : messages.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {threadError || closedThreadError
                    ? 'Messages could not be loaded — use Retry above.'
                    : 'No messages in this chat yet.'}
                </p>
              ) : messages.map((m) => {
                const visitor = m.role === 'user';
                const human = m.sender === 'agent';
                return (
                  <div key={m.id} className={`flex ${visitor ? 'justify-start' : 'justify-end'}`}>
                    <div
                      dir="auto"
                      className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        visitor
                          ? 'bg-[var(--dash-cream)] text-foreground'
                          : 'bg-[var(--dash-sidebar)] text-white'
                      }`}
                    >
                      {!visitor && (
                        <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide opacity-80">
                          {human ? 'You / team' : 'AI agent'}
                        </span>
                      )}
                      {m.content}
                    </div>
                  </div>
                );
              })}
              <div ref={threadEndRef} />
            </div>
            {filter !== 'closed' && selected && (
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
                {mine ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act(() => releaseTakeover(selected.id), 'Handed back — the AI agent is replying again')}
                    className="min-h-11 shrink-0 rounded-full border border-primary px-4 text-sm font-semibold text-primary disabled:opacity-50"
                  >
                    Hand back
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || selected.sessionState === 'closed'}
                    onClick={() => act(() => initiateTakeover(selected.id), 'You are replying now — AI answers are paused')}
                    className="min-h-11 shrink-0 rounded-full border border-primary px-4 text-sm font-semibold text-primary disabled:opacity-50"
                  >
                    Take over
                  </button>
                )}
                <label className="sr-only" htmlFor="agent-reply">Write a reply</label>
                <input
                  id="agent-reply"
                  dir="auto"
                  value={draft}
                  disabled={!mine}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
                  placeholder={mine ? 'Write a reply' : 'Take over to reply yourself'}
                  className="min-h-11 min-w-0 flex-1 rounded-full border border-hairline bg-surface px-4 text-sm outline-none focus:border-primary disabled:bg-surface-2"
                />
                <button
                  type="button"
                  disabled={busy || !mine || !draft.trim()}
                  onClick={send}
                  className="min-h-11 shrink-0 rounded-full bg-[var(--dash-sidebar)] px-5 text-sm font-semibold text-white disabled:opacity-50"
                >
                  Send
                </button>
              </div>
            )}
            {filter !== 'closed' && selected && (
              <button
                type="button"
                disabled={busy}
                onClick={() => act(async () => {
                  await resolveSession(selected.id);
                  setSelectedId(null);
                  selectedRef.current = null;
                }, 'Chat resolved')}
                className="mt-2 min-h-11 self-start text-sm font-semibold text-muted-foreground underline disabled:opacity-50"
              >
                Resolve chat
              </button>
            )}
          </>
        )}
      </section>

      {/* Visitor panel */}
      <aside className="rounded-3xl border border-hairline bg-surface p-5 shadow-soft" aria-label="About this visitor">
        <h2 className="text-base font-bold text-foreground">About this visitor</h2>
        {!selected || filter === 'closed' ? (
          <p className="mt-3 text-sm text-muted-foreground">Select a chat to see who you are talking to.</p>
        ) : (
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Name</dt>
              <dd className="font-medium text-foreground"><bdi>{displayName(selected)}</bdi></dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Email</dt>
              <dd className="break-all font-medium text-foreground">{selected.visitorEmail || 'Not shared yet'}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">AI score</dt>
              <dd className="font-medium text-foreground">{selected.leadScore ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Buying intent</dt>
              <dd className="font-medium capitalize text-foreground">{selected.buyingIntent || '—'}</dd>
            </div>
            {contact?.id === selected.id && (
              <>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Chats with us</dt>
                  <dd className="font-medium text-foreground">{contact.profile.history.conversations}</dd>
                </div>
                {contact.profile.contact?.company && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">Company</dt>
                    <dd className="font-medium text-foreground">{contact.profile.contact.company}</dd>
                  </div>
                )}
              </>
            )}
          </dl>
        )}
        {(selected?.tags || []).length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {selected!.tags!.map((t) => (
              <span key={t} className="rounded-full bg-ember-soft px-2.5 py-1 text-xs font-semibold text-primary">{t}</span>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={onOpenLead}
          className="mt-4 min-h-11 w-full rounded-full border border-primary text-sm font-semibold text-primary hover:bg-ember-soft"
        >
          Open lead record
        </button>
      </aside>
    </div>
  );
}
