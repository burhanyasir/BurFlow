// CRM pipeline board + lead detail panel (design/crm-jan1, PDF pp.4-6).
// Every value rendered here comes from the real lead payload: score,
// tags, assignee, follow-up and value only when the backend recorded
// them. Actions call back into the page, which owns the API writes.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import type { LeadSummary, SessionDetail } from '../../../types/conversation-intelligence';
import { apiClient } from '../../../lib/api-client';
import { safeMailtoHref, safeTelHref } from '../../../lib/safe-url';
import { leadScoreReasonsView } from '../../../lib/owner-powers-core';
import { Chip } from '../../../components/dash/ui';
import {
  PIPELINE_COLUMNS, CRM_STAGE_OPTIONS, columnValueTotals, followUpLabel,
  followUpState, formatMoney, formatMoneyCompact, initialsOf,
  assigneeLabel, leadDisplayName, nextStage, stageLabel,
  type PipelineColumn,
} from './crm-board-core';

export interface TeamMemberOption {
  userId: string;
  name: string | null;
  email: string;
  role: string;
}

export type LeadPatch = {
  stage?: string;
  tags?: string[];
  assignedToUserId?: string | null;
  nextFollowUpAt?: string | null;
  activityNote?: string;
  revenue?: { amount: number; currency: string };
  expectedValue?: { amount: number; currency: string };
};

const CARD_CAP = 10;

function needLine(lead: LeadSummary): string | null {
  if (lead.buyingIntentReason) return lead.buyingIntentReason;
  if (lead.company && lead.name) return lead.company;
  return null;
}

function TagChip({ children, tone = 'tag' }: { children: React.ReactNode; tone?: 'tag' | 'overdue' | 'ai' }) {
  return (
    <Chip tone={tone === 'overdue' ? 'danger' : tone === 'ai' ? 'warning' : 'primary'} className="max-w-full truncate px-2 py-0.5 text-[11px]">
      {children}
    </Chip>
  );
}

export function PipelineCard({ lead, members, now, onOpen }: {
  lead: LeadSummary;
  members: TeamMemberOption[];
  now: Date;
  onOpen: (lead: LeadSummary) => void;
}) {
  const name = leadDisplayName(lead);
  const need = needLine(lead);
  const tags = lead.crm?.tags || [];
  const score = lead.scoring ? lead.scoring.decayedScore : lead.leadScore;
  const value = lead.scoring?.value || null;
  const assignee = assigneeLabel(lead, members);
  const initials = initialsOf(assignee);
  const fuState = followUpState(lead, now);
  const fuLabel = followUpLabel(lead.crm?.nextFollowUpAt, now);
  return (
    <button
      type="button"
      onClick={() => onOpen(lead)}
      aria-label={`Open lead \u2068${name}\u2069`}
      className="block w-full rounded-3xl border border-hairline bg-surface shadow-soft p-3 text-start transition hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-semibold text-foreground">
          <bdi>{name}</bdi>
        </span>
        <TagChip tone="ai">AI {score}</TagChip>
      </span>
      {need && (
        <span dir="auto" className="mt-0.5 block truncate text-xs text-muted-foreground">{need}</span>
      )}
      {lead.crm?.stage === 'proposal' && (
        <span className="mt-1 block text-[11px] font-semibold text-primary">Proposal sent</span>
      )}
      <span className="mt-2 flex items-center gap-1.5">
        {fuState === 'overdue' ? (
          <TagChip tone="overdue">Overdue</TagChip>
        ) : tags.length > 0 ? (
          <TagChip><bdi>{tags[0]}</bdi>{tags.length > 1 ? ` +${tags.length - 1}` : ''}</TagChip>
        ) : null}
        {value && (
          <span
            className="text-xs font-semibold tabular-nums text-foreground"
            title={value.basis === 'recorded_revenue' ? 'Recorded revenue' : 'Team-entered expected value'}
          >
            {formatMoney(value.amount, value.currency)}
          </span>
        )}
        <span className="ms-auto flex items-center gap-1.5">
          {fuState !== 'overdue' && fuLabel && fuState !== 'closed' && (
            <span className="text-[11px] tabular-nums text-muted-foreground">{fuLabel}</span>
          )}
          {initials && (
            <span
              title={assignee || undefined}
              className="inline-flex size-6 items-center justify-center rounded-full bg-ember-soft text-[10px] font-bold text-foreground/80"
            >
              {initials}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

export function PipelineBoard({ groups, members, now, peopleLabel = 'leads', onOpen }: {
  groups: Record<PipelineColumn, LeadSummary[]>;
  members: TeamMemberOption[];
  now: Date;
  /** Owner noun per business kind: a store has customers, not leads. */
  peopleLabel?: string;
  onOpen: (lead: LeadSummary) => void;
}) {
  return (
    <div className="hidden gap-3 lg:grid lg:grid-cols-5">
      {PIPELINE_COLUMNS.map(col => {
        const leads = groups[col.id];
        const totals = columnValueTotals(leads);
        return (
          <section key={col.id} aria-label={`${col.label} ${peopleLabel}`} className="min-w-0">
            <header className="flex items-baseline gap-1.5 px-1 pb-2">
              <h3 className="text-sm font-bold text-foreground">{col.label}</h3>
              <span className="text-xs tabular-nums text-muted-foreground">{leads.length}</span>
              {totals.length > 0 && (
                <span
                  className="ms-auto text-xs font-semibold tabular-nums text-muted-foreground"
                  title={`Recorded + expected value on ${totals.reduce((n, t) => n + t.count, 0)} lead(s) with a value`}
                >
                  {totals.map(t => formatMoneyCompact(t.amount, t.currency)).join(' · ')}
                </span>
              )}
            </header>
            <div className="space-y-2">
              {leads.slice(0, CARD_CAP).map(lead => (
                <PipelineCard key={lead.sessionId} lead={lead} members={members} now={now} onOpen={onOpen} />
              ))}
              {leads.length === 0 && (
                <p className="rounded-2xl border border-dashed border-hairline px-3 py-4 text-center text-xs text-muted-foreground">
                  No {peopleLabel} here
                </p>
              )}
              {leads.length > CARD_CAP && (
                <p className="px-1 text-xs text-muted-foreground">
                  +{leads.length - CARD_CAP} more in Contacts below
                </p>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** Mobile pipeline: stage selector pills + cards for the chosen stage. */
export function MobilePipeline({ groups, members, now, peopleLabel = 'leads', stage, onStage, onOpen }: {
  groups: Record<PipelineColumn, LeadSummary[]>;
  members: TeamMemberOption[];
  now: Date;
  peopleLabel?: string;
  stage: string;
  onStage: (stage: string) => void;
  onOpen: (lead: LeadSummary) => void;
}) {
  const columns = stage === 'proposal'
    ? PIPELINE_COLUMNS.filter(c => c.id === 'qualified')
    : stage
      ? PIPELINE_COLUMNS.filter(c => c.id === stage)
      : PIPELINE_COLUMNS;
  return (
    <div className="lg:hidden">
      <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Pipeline stage">
        <button
          type="button"
          aria-pressed={stage === ''}
          onClick={() => onStage('')}
          className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${stage === '' ? 'border-primary bg-primary text-primary-foreground' : 'border-hairline bg-surface text-foreground'}`}
        >
          All stages
        </button>
        {PIPELINE_COLUMNS.map(col => (
          <button
            key={col.id}
            type="button"
            aria-pressed={stage === col.id}
            onClick={() => onStage(stage === col.id ? '' : col.id)}
            className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${stage === col.id ? 'border-primary bg-primary text-primary-foreground' : 'border-hairline bg-surface text-foreground'}`}
          >
            {col.label} <span className="tabular-nums opacity-70">{groups[col.id].length}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-4">
        {columns.map(col => (
          <section key={col.id} aria-label={`${col.label} ${peopleLabel}`}>
            {columns.length > 1 && (
              <h3 className="pb-2 text-sm font-bold text-foreground">
                {col.label} <span className="text-xs font-medium tabular-nums text-muted-foreground">{groups[col.id].length}</span>
              </h3>
            )}
            <div className="space-y-2">
              {groups[col.id].slice(0, CARD_CAP).map(lead => (
                <div key={lead.sessionId}>
                  <PipelineCard lead={lead} members={members} now={now} onOpen={onOpen} />
                  <div className="mt-1.5 flex gap-2">
                    <Link
                      to={`/dashboard/conversations/${lead.sessionId}`}
                      className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      Open chat
                    </Link>
                    <button
                      type="button"
                      onClick={() => onOpen(lead)}
                      className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      Details &amp; notes
                    </button>
                  </div>
                </div>
              ))}
              {groups[col.id].length === 0 && (
                <p className="rounded-2xl border border-dashed border-hairline px-3 py-4 text-center text-xs text-muted-foreground">
                  No {peopleLabel} here
                </p>
              )}
              {groups[col.id].length > CARD_CAP && (
                <p className="px-1 text-xs text-muted-foreground">
                  +{groups[col.id].length - CARD_CAP} more in Contacts below
                </p>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function ChatHistory({ lead }: { lead: LeadSummary }) {
  const [turns, setTurns] = useState<SessionDetail['turns'] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setTurns(null);
    setFailed(false);
    apiClient.get<SessionDetail>(`/admin/sessions/${encodeURIComponent(lead.sessionId)}`)
      .then(res => { if (!cancelled) setTurns(Array.isArray(res.turns) ? res.turns : []); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [lead.sessionId]);
  if (failed) {
    return (
      <p className="text-sm text-muted-foreground">
        Chat history could not be loaded here.{' '}
        <Link to={`/dashboard/conversations/${lead.sessionId}`} className="font-semibold text-primary hover:underline">
          Open the full conversation
        </Link>
      </p>
    );
  }
  if (turns === null) {
    return <div className="h-20 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" aria-label="Loading chat history" />;
  }
  if (turns.length === 0) {
    return <p className="text-sm text-muted-foreground">No chat messages recorded for this lead yet.</p>;
  }
  return (
    <div className="max-h-80 space-y-2 overflow-y-auto pe-1">
      {turns.map((turn, i) => {
        const isVisitor = turn.role !== 'assistant';
        return (
          <div key={i} className={`flex ${isVisitor ? 'justify-start' : 'justify-end'}`}>
            <div className={`max-w-[88%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${isVisitor ? 'rounded-bl-md border border-hairline bg-surface-2/60 text-foreground' : 'rounded-br-md bg-primary text-primary-foreground'}`}>
              <p dir="auto" className="whitespace-pre-wrap break-words">{turn.content}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const fieldClass = 'mt-1 block min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary';

export function LeadDetailPanel({ lead, members, membersError, now, onClose, onPatch }: {
  lead: LeadSummary;
  members: TeamMemberOption[];
  membersError: boolean;
  now: Date;
  onClose: () => void;
  onPatch: (lead: LeadSummary, patch: LeadPatch) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [valueAmount, setValueAmount] = useState('');
  const [valueCurrency, setValueCurrency] = useState('USD');
  const [valueMsg, setValueMsg] = useState<string | null>(null);
  const saveValue = async (kind: 'revenue' | 'expectedValue') => {
    const amount = Number(valueAmount);
    if (!Number.isFinite(amount) || amount <= 0) { setValueMsg('Enter an amount greater than 0.'); return; }
    if (!/^[A-Za-z]{3}$/.test(valueCurrency.trim())) { setValueMsg('Currency must be a 3-letter code, e.g. USD.'); return; }
    setValueMsg(null);
    try {
      await run(kind, { [kind]: { amount, currency: valueCurrency.trim().toUpperCase() } } as LeadPatch);
      setValueAmount('');
      setValueMsg(kind === 'revenue' ? 'Recorded — counts under Results.' : 'Expected value saved as a team estimate.');
    } catch { setValueMsg('That did not save. Try again.'); }
  };
  const name = leadDisplayName(lead);
  const stage = lead.crm?.stage || 'new';
  const next = nextStage(stage);
  const tags = lead.crm?.tags || [];
  const score = lead.scoring ? lead.scoring.decayedScore : lead.leadScore;
  const reasons = leadScoreReasonsView(lead.scoring?.reasons);
  const value = lead.scoring?.value || null;
  const activity = [...(lead.crm?.activity || [])].reverse();
  const followUpLocal = lead.crm?.nextFollowUpAt
    ? new Date(new Date(lead.crm.nextFollowUpAt).getTime() - new Date().getTimezoneOffset() * 60000)
      .toISOString().slice(0, 16)
    : '';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (key: string, patch: LeadPatch, after?: () => void) => {
    setBusy(key);
    try {
      await onPatch(lead, patch);
      after?.();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Lead details for \u2068${name}\u2069`}>
      <button type="button" aria-label="Close lead details" onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div className="relative flex h-full w-full max-w-xl flex-col overflow-y-auto bg-surface shadow-xl sm:m-3 sm:h-auto sm:rounded-3xl sm:border sm:border-hairline">
        <div className="sticky top-0 z-10 border-b border-hairline bg-surface px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-bold tracking-tight text-foreground"><bdi>{name}</bdi></h2>
              <p className="text-xs text-muted-foreground">CRM / {stageLabel(stage)}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-hairline text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <X className="size-5" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {next && (
              <button
                type="button"
                disabled={busy !== null || !lead.leadId}
                onClick={() => run('move', { stage: next })}
                className="inline-flex min-h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {busy === 'move' ? 'Saving…' : `Move to ${stageLabel(next)}`}
              </button>
            )}
            {stage !== 'lost' && (
              <button
                type="button"
                disabled={busy !== null || !lead.leadId}
                onClick={() => run('lost', { stage: 'lost' })}
                className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-error-500 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {busy === 'lost' ? 'Saving…' : 'Mark lost'}
              </button>
            )}
            <Link
              to={`/dashboard/conversations/${lead.sessionId}`}
              className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Open full conversation
            </Link>
          </div>
          {!lead.leadId && (
            <p className="mt-2 text-xs text-muted-foreground">
              This lead has no CRM record yet, so stage, notes and assignment cannot be saved.
            </p>
          )}
        </div>

        <div className="space-y-5 px-5 py-4">
          <section aria-label="Contact">
            <h3 className="text-sm font-bold text-foreground">Contact</h3>
            <div className="mt-2 space-y-1 text-sm">
              {lead.email
                ? <a href={safeMailtoHref(lead.email)} className="block break-all text-primary hover:underline">{lead.email}</a>
                : <p className="text-muted-foreground">No email on file</p>}
              {lead.phone
                ? <a href={safeTelHref(lead.phone)} className="block text-primary hover:underline">{lead.phone}</a>
                : <p className="text-muted-foreground">No phone on file</p>}
              {lead.company && <p className="text-foreground/80"><bdi>{lead.company}</bdi></p>}
              {needLine(lead) && <p dir="auto" className="text-foreground/80">{needLine(lead)}</p>}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {tags.map(tag => (
                <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-ember-soft px-2 py-0.5 text-[11px] font-semibold text-foreground/80">
                  <bdi>{tag}</bdi>
                  <button
                    type="button"
                    disabled={busy !== null || !lead.leadId}
                    aria-label={`Remove tag \u2068${tag}\u2069`}
                    onClick={() => run('tags', { tags: tags.filter(t => t !== tag) })}
                    className="rounded-full px-0.5 text-foreground/60 hover:text-error-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    ×
                  </button>
                </span>
              ))}
              {tags.length === 0 && <span className="text-xs text-muted-foreground">No tags yet</span>}
            </div>
            <form
              className="mt-2 flex gap-2"
              onSubmit={e => {
                e.preventDefault();
                const tag = tagDraft.trim().toLowerCase();
                if (!tag || tags.includes(tag)) { setTagDraft(''); return; }
                run('tags', { tags: [...tags, tag] }, () => setTagDraft(''));
              }}
            >
              <label className="sr-only" htmlFor="crm-add-tag">Add a tag</label>
              <input
                id="crm-add-tag"
                className="min-h-11 flex-1 rounded-full border border-hairline bg-surface px-4 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="Add a tag, e.g. wholesale"
                maxLength={40}
                value={tagDraft}
                onChange={e => setTagDraft(e.target.value)}
              />
              <button
                type="submit"
                disabled={busy !== null || !lead.leadId || !tagDraft.trim()}
                className="inline-flex min-h-11 items-center rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Add tag
              </button>
            </form>
          </section>

          <section aria-label="Pipeline" className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-foreground/80">
              Stage
              <select
                className={fieldClass}
                value={stage}
                disabled={busy !== null || !lead.leadId}
                onChange={e => run('stage', { stage: e.target.value })}
              >
                {CRM_STAGE_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-foreground/80">
              Assigned to
              <select
                className={fieldClass}
                value={lead.crm?.assignedToUserId || ''}
                disabled={busy !== null || !lead.leadId}
                onChange={e => run('assign', { assignedToUserId: e.target.value || null })}
              >
                <option value="">Unassigned</option>
                <option value="me">Assign to me</option>
                {members.map(m => (
                  <option key={m.userId} value={m.userId} dir="auto">
                    {m.name || m.email} ({m.role})
                  </option>
                ))}
                {lead.crm?.assignedToUserId
                  && !members.some(m => m.userId === lead.crm?.assignedToUserId) && (
                  <option value={lead.crm.assignedToUserId}>
                    {lead.crm.assignedToEmail || 'Assigned teammate'}
                  </option>
                )}
              </select>
            </label>
            <label className="text-xs font-medium text-foreground/80">
              Follow-up
              <input
                type="datetime-local"
                className={fieldClass}
                value={followUpLocal}
                disabled={busy !== null || !lead.leadId}
                onChange={e => {
                  const v = e.target.value;
                  run('followup', { nextFollowUpAt: v ? new Date(v).toISOString() : null });
                }}
              />
            </label>
            <div className="text-xs font-medium text-foreground/80">
              Value
              <p className="mt-1 flex min-h-11 items-center text-sm text-foreground">
                {value
                  ? `${formatMoney(value.amount, value.currency)} ${value.basis === 'recorded_revenue' ? 'recorded' : 'expected'}`
                  : 'No value recorded'}
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs">Amount
                  <input className="mt-1 block min-h-11 w-28 rounded-full border border-hairline bg-surface px-3 text-sm" inputMode="decimal" placeholder="2500" value={valueAmount} onChange={e => setValueAmount(e.target.value)} />
                </label>
                <label className="text-xs">Currency
                  <input className="mt-1 block min-h-11 w-20 rounded-full border border-hairline bg-surface px-3 text-sm uppercase" maxLength={3} value={valueCurrency} onChange={e => setValueCurrency(e.target.value)} />
                </label>
                <button type="button" disabled={busy !== null || !lead.leadId} onClick={() => saveValue('revenue')} className="min-h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50">Record revenue</button>
                <button type="button" disabled={busy !== null || !lead.leadId} onClick={() => saveValue('expectedValue')} className="min-h-11 rounded-full border border-hairline px-4 text-sm font-semibold disabled:opacity-50">Set expected</button>
              </div>
              {valueMsg && <p className="mt-2 text-xs" role="status">{valueMsg}</p>}
            </div>
          </section>
          {membersError && (
            <p className="text-xs text-muted-foreground">
              Team list could not be loaded, so only “Assign to me” and “Unassigned” are available.
            </p>
          )}
          {lead.crm?.nextFollowUpAt && (
            <p className={`text-xs ${followUpState(lead, now) === 'overdue' ? 'font-semibold text-error-500' : 'text-muted-foreground'}`}>
              Follow-up {followUpLabel(lead.crm.nextFollowUpAt, now)}
              {' · '}{new Date(lead.crm.nextFollowUpAt).toLocaleString()}
            </p>
          )}

          <section aria-label="AI read on this lead" className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
            <h3 className="text-sm font-bold text-foreground">AI read on this lead</h3>
            <p className="mt-1 text-sm text-foreground">
              <span className="text-2xl font-bold tabular-nums">{score}</span>
              <span className="text-muted-foreground"> out of 100</span>
            </p>
            {reasons.length > 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {reasons.map((reason, i) => (
                  <span key={i}>{i > 0 ? ' · ' : ''}<bdi>{reason}</bdi></span>
                ))}
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">No scoring signals recorded yet.</p>
            )}
          </section>

          <section aria-label="Chat history">
            <h3 className="pb-2 text-sm font-bold text-foreground">Chat history</h3>
            <ChatHistory lead={lead} />
            <p className="mt-2 text-xs text-muted-foreground">
              Reply from the full conversation — replies are not sent from this panel.
            </p>
          </section>

          <section aria-label="Notes and activity">
            <h3 className="text-sm font-bold text-foreground">Notes &amp; activity</h3>
            {activity.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">No notes or activity recorded yet.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {activity.slice(0, 20).map((entry, i) => (
                  <li key={i} className="rounded-2xl border border-hairline bg-surface-2/60 p-3">
                    <p dir="auto" className="whitespace-pre-wrap text-sm text-foreground">
                      {entry.detail || entry.type}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {entry.by ? <><bdi>{entry.by}</bdi>{' · '}</> : null}
                      {new Date(entry.at).toLocaleString()}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="mt-3"
              onSubmit={e => {
                e.preventDefault();
                if (!note.trim()) return;
                run('note', { activityNote: note.trim() }, () => setNote(''));
              }}
            >
              <label className="sr-only" htmlFor="crm-add-note">Add a note</label>
              <textarea
                id="crm-add-note"
                className="block min-h-20 w-full rounded-full border border-hairline bg-surface px-4 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="Add a note for your team…"
                maxLength={2000}
                value={note}
                onChange={e => setNote(e.target.value)}
              />
              <button
                type="submit"
                disabled={busy !== null || !lead.leadId || !note.trim()}
                className="mt-2 inline-flex min-h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {busy === 'note' ? 'Saving…' : 'Add note'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
