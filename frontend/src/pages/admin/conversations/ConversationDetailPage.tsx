import { useState, useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge } from '../../../components/ui/Badge';
import { DashboardLayout } from '../../../components/dashboard';
import { DashButton, EmptyState, Panel, PanelHead } from '../../../components/dash/ui';
import { useSessionDetail, updateSessionStatus, assignSessionOwner, toggleSessionFlag, toggleSessionArchive, createSessionNote, updateSessionTags } from '../../../hooks/useConversationIntelligence';
import { personaLabel, funnelLabel, sentimentLabel, statusLabel, statusVariant, eventTypeLabel, PREDEFINED_TAG_SET } from '../../../types/conversation-intelligence';
import type { Note, TimelineEvent } from '../../../types/conversation-intelligence';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { useBusinessKind, intentLabel } from '../../../lib/business-kind';
import { progressAttrs } from '../../../hooks/progressCore';

const STATUS_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'working', label: 'Working' },
  { value: 'qualified', label: 'Ready to contact' },
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
];

const OWNER_OPTIONS = [
  { value: '', label: 'Unassigned' },
  { value: 'me', label: 'Assign to me' },
];

const selectClass =
  'min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary';
const inputClass =
  'min-h-11 min-w-0 flex-1 rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary';

/** "sales_qualified" -> "Sales qualified"; already-human labels pass through. */
function humanise(value: string): string {
  if (!value.includes('_') && !value.includes('-')) return value;
  const words = value.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function SectionPanel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Panel padding="sm">
      <PanelHead title={title} />
      {children}
    </Panel>
  );
}

export default function ConversationDetailPage() {
  const { kind } = useBusinessKind();
  const { sessionId } = useParams<{ sessionId: string }>();
  const { data, loading, error, reload } = useSessionDetail(sessionId ?? null);

  const [noteAuthor, setNoteAuthor] = useState('me');
  const [noteMessage, setNoteMessage] = useState('');
  const [customTag, setCustomTag] = useState('');
  const [localTags, setLocalTags] = useState<string[]>([]);
  const [selectedTag, setSelectedTag] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (data?.tags) setLocalTags(data.tags);
  }, [data?.tags]);

  // Every mutation surfaces its failure inline instead of failing silently.
  const runMutation = async (action: () => Promise<unknown>, failure: string) => {
    setActionError(null);
    try {
      await action();
      reload();
    } catch (err: any) {
      setActionError(err?.message || failure);
      reload();
    }
  };

  const handleStatusChange = (status: string) => {
    if (!sessionId) return;
    void runMutation(() => updateSessionStatus(sessionId, status), 'Failed to update status');
  };

  const handleOwnerAssign = (owner: string) => {
    if (!sessionId) return;
    void runMutation(() => assignSessionOwner(sessionId, owner), 'Failed to assign owner');
  };

  const handleToggleFlag = () => {
    if (!sessionId || data === null) return;
    void runMutation(() => toggleSessionFlag(sessionId, !data.flagged), 'Failed to update flag');
  };

  const handleToggleArchive = () => {
    if (!sessionId || data === null) return;
    void runMutation(() => toggleSessionArchive(sessionId, !data.archived), 'Failed to update archive state');
  };

  const handleAddNote = async () => {
    if (!sessionId || !noteMessage.trim()) return;
    setActionError(null);
    try {
      await createSessionNote(sessionId, noteAuthor, noteMessage);
      setNoteMessage('');
      reload();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to add note');
    }
  };

  const handleAddTag = (tag: string) => {
    if (!sessionId || !tag) return;
    const next = localTags.includes(tag) ? localTags.filter(t => t !== tag) : [...localTags, tag];
    setLocalTags(next);
    void runMutation(() => updateSessionTags(sessionId, next), 'Failed to update tags');
  };

  const handleAddCustomTag = () => {
    if (!sessionId || !customTag.trim()) return;
    const tag = customTag.trim();
    if (localTags.includes(tag)) return;
    const next = [...localTags, tag];
    setLocalTags(next);
    setCustomTag('');
    void runMutation(() => updateSessionTags(sessionId, next), 'Failed to update tags');
  };

  const backLink = (
    <Link
      to="/dashboard/conversations"
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground transition hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <ArrowLeft className="size-4" /> All conversations
    </Link>
  );

  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-4" aria-label="Loading conversation">
          <div className="h-11 w-48 animate-pulse rounded-full border border-hairline bg-surface-2/60" />
          <div className="h-72 animate-pulse rounded-3xl border border-hairline bg-surface-2/60" />
          <div className="h-40 animate-pulse rounded-3xl border border-hairline bg-surface-2/60" />
        </div>
      </DashboardLayout>
    );
  }

  if (!data) {
    return (
      <DashboardLayout>
        <div className="space-y-5">
          {backLink}
          <EmptyState
            icon={<MessageSquare className="size-6" />}
            title="Conversation not found"
            body={error ? `This conversation could not be loaded: ${error}` : 'This chat may have been removed, or the link is out of date.'}
            actions={<DashButton variant="ghost" onClick={reload}>Retry</DashButton>}
          />
        </div>
      </DashboardLayout>
    );
  }

  const intel = data as any;
  const turns = Array.isArray(data?.turns) ? data.turns : [];
  const timeline = (data.timeline ?? []) as TimelineEvent[];
  const notes = (data.notes ?? []) as Note[];
  const score = intel.conversationIntelligence?.score;
  const scoreBar = typeof score === 'number' && Number.isFinite(score)
    ? progressAttrs(Math.round(score * 10), 100, 'Conversation quality score')
    : null;
  const qualification = intel.conversationIntelligence?.qualificationProgress;

  return (
    <DashboardLayout>
      <div className="space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {backLink}
            <h1 className="mt-3 text-2xl font-bold tracking-tight">Conversation detail</h1>
            {sessionId ? (
              <Link
                to={`/dashboard/visitors/${sessionId}`}
                className="mt-2 inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-primary transition hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Visitor detail — journey, transcript &amp; consent
              </Link>
            ) : null}
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="font-mono text-xs">{sessionId?.slice(0, 8)}…</span>
              <span>· {data.turns.length} messages</span>
              <Badge variant={statusVariant(data.status || 'new')} size="sm">{statusLabel(data.status || 'new')}</Badge>
              {data.flagged && <Badge variant="warning" size="sm">Flagged</Badge>}
              {data.archived && <Badge variant="neutral" size="sm">Archived</Badge>}
            </p>
          </div>
        </div>

        {actionError && (
          <div role="alert" className="rounded-2xl border border-error-500/50 bg-error-300/20 px-4 py-3 text-sm font-medium text-error-500">
            {actionError}
          </div>
        )}

        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* Transcript first */}
          <div className="min-w-0 space-y-5">
            <Panel>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-bold tracking-tight">Messages</h2>
                <span className="rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold tabular-nums">{turns.length} messages</span>
              </div>
              {turns.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">No messages in this conversation yet.</p>
              ) : (
                <div className="mt-4 space-y-3">
                  {turns.map((turn, i) => {
                    const isVisitor = turn.role !== 'assistant';
                    return (
                      <div key={i} className={`flex ${isVisitor ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[78%] ${
                            isVisitor
                              ? 'rounded-br-md bg-primary text-primary-foreground'
                              : 'rounded-bl-md border border-hairline bg-surface-2/60 text-foreground'
                          }`}
                        >
                          <div className={`mb-1 text-[10px] font-semibold uppercase tracking-wide ${isVisitor ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>
                            {isVisitor ? 'Visitor' : 'Assistant'} · Message {i + 1}
                          </div>
                          <p dir="auto" className="whitespace-pre-wrap break-words">{turn.content}</p>
                          {turn.metadata && typeof turn.metadata === 'object' && Object.keys(turn.metadata).length > 0 && (
                            <details className={`mt-2 text-xs ${isVisitor ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>
                              <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium">Details</summary>
                              <pre className="mt-1 overflow-x-auto rounded-xl bg-surface p-2 text-foreground">{JSON.stringify(turn.metadata, null, 2)}</pre>
                            </details>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>

            <SectionPanel title="Notes">
              <div className="space-y-3">
                {notes.length === 0 && <p className="text-sm text-muted-foreground">No notes yet. Add one for your team below.</p>}
                {notes.map(n => (
                  <div key={n.id} className="rounded-2xl border border-hairline bg-surface-2/60 p-3">
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground/80">{humanise(n.author)}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">{new Date(n.createdAt).toLocaleString()}</span>
                    </div>
                    <p dir="auto" className="whitespace-pre-wrap text-sm text-foreground">{n.message}</p>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="shrink-0">
                  <label htmlFor="note-author" className="mb-1 block text-xs font-medium text-muted-foreground">Author</label>
                  <select id="note-author" className={`${selectClass} sm:w-36`} value={noteAuthor} onChange={e => setNoteAuthor(e.target.value)}>
                    {OWNER_OPTIONS.filter(o => o.value).map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 flex-1">
                  <label htmlFor="note-message" className="mb-1 block text-xs font-medium text-muted-foreground">Note</label>
                  <input
                    id="note-message"
                    dir="auto"
                    className={`${inputClass} w-full`}
                    placeholder="Add a note…"
                    value={noteMessage}
                    onChange={e => setNoteMessage(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleAddNote(); } }}
                  />
                </div>
                <DashButton disabled={!noteMessage.trim()} onClick={() => void handleAddNote()}>Add note</DashButton>
              </div>
            </SectionPanel>
          </div>

          {/* Metadata rail */}
          <div className="min-w-0 space-y-5">
            <SectionPanel title="Actions">
              <div className="space-y-3">
                <div>
                  <label htmlFor="detail-status" className="mb-1 block text-xs font-medium text-muted-foreground">Status</label>
                  <select id="detail-status" className={selectClass} value={data.status || 'new'} onChange={e => handleStatusChange(e.target.value)}>
                    {STATUS_OPTIONS.map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="detail-owner" className="mb-1 block text-xs font-medium text-muted-foreground">Who is handling this?</label>
                  <select id="detail-owner" className={selectClass} value={data.owner || ''} onChange={e => handleOwnerAssign(e.target.value)}>
                    {OWNER_OPTIONS.map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap gap-2">
                  <DashButton variant="ghost" onClick={handleToggleFlag}>{data.flagged ? 'Remove mark' : 'Mark for follow-up'}</DashButton>
                  <DashButton variant="ghost" onClick={handleToggleArchive}>{data.archived ? 'Unarchive' : 'Archive'}</DashButton>
                </div>
              </div>
            </SectionPanel>

            <SectionPanel title="About this chat">
              <dl className="space-y-4 text-sm">
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Conversation quality</dt>
                  <dd className="mt-1 text-3xl font-bold tracking-tight text-primary">{score ?? '—'}<span className="text-base text-muted-foreground">/10</span></dd>
                  {scoreBar && (
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2" {...scoreBar.attrs}>
                      <div className="h-full rounded-full bg-primary motion-safe:transition-all" style={{ width: `${scoreBar.pct ?? 0}%` }} />
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-2xl bg-surface-2/60 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">{intentLabel(kind)}</dt>
                    <dd className={`mt-1 text-lg font-bold ${intel.buyingIntentDetected ? 'text-success-500' : 'text-muted-foreground'}`}>
                      {intel.buyingIntentDetected ? 'Yes' : 'No'}
                    </dd>
                    <dd dir="auto" className="mt-0.5 text-xs text-muted-foreground">{data.buyingIntentReason || 'No reason provided'}</dd>
                  </div>
                  <div className="rounded-2xl bg-surface-2/60 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">Where they are</dt>
                    <dd className="mt-1 text-lg font-bold">{humanise(funnelLabel(intel.funnelStage || 'unknown', kind))}</dd>
                  </div>
                  <div className="rounded-2xl bg-surface-2/60 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">Visitor type</dt>
                    <dd className="mt-1.5"><Badge variant="info" size="sm">{humanise(personaLabel(intel.persona || 'unknown'))}</Badge></dd>
                    {intel.conversationIntelligence?.personaReason && (
                      <dd dir="auto" className="mt-1 text-xs text-muted-foreground">{intel.conversationIntelligence.personaReason}</dd>
                    )}
                  </div>
                  <div className="rounded-2xl bg-surface-2/60 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">Details collected</dt>
                    <dd className="mt-1.5">
                      <Badge variant={qualification === 'completed' ? 'success' : qualification === 'in_progress' ? 'warning' : 'neutral'} size="sm">
                        {humanise(qualification || 'not_started')}
                      </Badge>
                    </dd>
                  </div>
                </div>
                {intel.conversationIntelligence?.sentiment && (
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Mood</dt>
                    <dd className="mt-1.5 flex items-center gap-2">
                      <Badge variant={intel.conversationIntelligence.sentiment.polarity > 0.2 ? 'success' : intel.conversationIntelligence.sentiment.polarity < -0.2 ? 'error' : 'neutral'} size="sm">
                        {humanise(sentimentLabel(intel.conversationIntelligence.sentiment.polarity))}
                      </Badge>
                    </dd>
                  </div>
                )}
                {intel.conversationIntelligence?.topObjections?.length > 0 && (
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Main concerns</dt>
                    <dd className="mt-1.5 space-y-1.5">
                      {intel.conversationIntelligence.topObjections.map((o: any, i: number) => (
                        <span key={i} className="flex items-center justify-between gap-2 rounded-xl bg-surface-2/60 px-3 py-2">
                          <span>{humanise(String(o.objection))}</span>
                          <span className="text-xs tabular-nums text-muted-foreground">{o.count}x</span>
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </SectionPanel>

            <SectionPanel title="Tags">
              {localTags.length === 0 ? (
                <p className="text-sm text-muted-foreground">No tags yet.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {localTags.map(tag => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => handleAddTag(tag)}
                      aria-label={`Remove tag \u2068${humanise(tag)}\u2069`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-ember-soft px-3.5 text-sm font-semibold text-foreground transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      {humanise(tag)} <span aria-hidden="true">×</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-3">
                <label htmlFor="predefined-tag" className="mb-1 block text-xs font-medium text-muted-foreground">Add a suggested tag</label>
                <select
                  id="predefined-tag"
                  className={selectClass}
                  value={selectedTag}
                  onChange={e => { setSelectedTag(e.target.value); if (e.target.value) { handleAddTag(e.target.value); setSelectedTag(''); } }}
                >
                  <option value="">Choose a tag…</option>
                  {PREDEFINED_TAG_SET.map(t => (
                    <option key={t} value={t}>{humanise(t)}</option>
                  ))}
                </select>
              </div>
              <div className="mt-3 flex gap-2">
                <label htmlFor="custom-tag" className="sr-only">Custom tag</label>
                <input
                  id="custom-tag"
                  dir="auto"
                  className={inputClass}
                  placeholder="Custom tag…"
                  value={customTag}
                  onChange={e => setCustomTag(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleAddCustomTag(); }}
                />
                <DashButton variant="ghost" disabled={!customTag.trim()} onClick={handleAddCustomTag}>Add</DashButton>
              </div>
            </SectionPanel>

            {timeline.length > 0 && (
              <SectionPanel title="Timeline">
                <div className="space-y-3">
                  {timeline.map(e => {
                    // fe0753: detail values may carry visitor/owner
                    // text, so each value is its own first-strong
                    // <bdi>; keys, ': ' and ', ' stay outside.
                    let detail: React.ReactNode = e.details;
                    try {
                      const d = JSON.parse(e.details);
                      detail = Object.entries(d).map(([k, v], i) => (
                        <span key={k}>{i > 0 ? ', ' : ''}{humanise(k)}: <bdi>{humanise(String(v))}</bdi></span>
                      ));
                    } catch { /* keep raw details text */ }
                    return (
                      <div key={e.id} className="flex items-start gap-3 text-sm">
                        <Badge variant="neutral" size="sm" className="mt-0.5 shrink-0">{humanise(eventTypeLabel(e.eventType))}</Badge>
                        <div className="min-w-0">
                          <p className="break-words text-foreground/80">{detail}</p>
                          <p className="text-xs tabular-nums text-muted-foreground">{e.actor ? <><bdi>{humanise(e.actor)}</bdi>{' · '}</> : ''}{new Date(e.createdAt).toLocaleString()}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </SectionPanel>
            )}
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}
