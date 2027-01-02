import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Gauge, Lightbulb, RefreshCw } from 'lucide-react';
import { Panel, DashButton, StatCard } from '../../dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';
import {
  panelStateForStatuses,
  parseQualitySummary,
  parseRankedGaps,
  scoreLabel,
  flagRows,
  type KnowledgeQualityPanelState,
  type QualitySummaryView,
  type RankedGapsView,
} from './knowledgeQualityCore';

/**
 * Team 8 — P0 Phase 1 owner panel: knowledge gaps + quality score.
 *
 * Dark by construction: the API routes mount only when
 * BURFLOW_KNOWLEDGE_QUALITY is ON (backend wiring.ts). Flag OFF both
 * reads 404 and this renders null — no live dashboard change, no error
 * noise. Flag ON the owner sees the weekly quality summary, the worst
 * conversations, and ranked gaps they can fix: draft a suggestion,
 * write the answer themselves, approve — the KB is never auto-filled.
 */

interface DraftState {
  suggestionId: string;
  title: string;
  description: string;
  answer: string;
  busy: boolean;
  error: string | null;
}

export function KnowledgeQualityPanel() {
  const [state, setState] = useState<KnowledgeQualityPanelState | 'loading'>('loading');
  const [summary, setSummary] = useState<QualitySummaryView | null>(null);
  const [gapsPage, setGapsPage] = useState<RankedGapsView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const [summaryRes, gapsRes] = await Promise.all([
        fetchWithAuth('/api/knowledge-quality/quality/summary?days=7'),
        fetchWithAuth('/api/knowledge-quality/gaps?limit=10'),
      ]);
      const next = panelStateForStatuses(summaryRes.status, gapsRes.status);
      if (next !== 'ready') {
        setState(next);
        return;
      }
      setSummary(parseQualitySummary(await summaryRes.json()));
      setGapsPage(parseRankedGaps(await gapsRes.json()));
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (state === 'hidden' || state === 'loading') return null;

  if (state === 'error' || !summary || !gapsPage) {
    return (
      <Panel>
        <div role="alert" className="flex flex-col items-center gap-3 py-4 text-center">
          <AlertTriangle className="size-5 text-error-500" aria-hidden />
          <p className="text-sm text-foreground">
            Answer quality could not be loaded, so it is unavailable — not zero.
          </p>
          <DashButton variant="ghost" onClick={load}>
            <RefreshCw className="size-4" aria-hidden /> Retry
          </DashButton>
        </div>
      </Panel>
    );
  }

  const startDraft = async (clusterId: string) => {
    setDrafts((prev) => ({
      ...prev,
      [clusterId]: { suggestionId: '', title: '', description: '', answer: '', busy: true, error: null },
    }));
    try {
      const res = await fetchWithAuth(`/api/knowledge-quality/gaps/${encodeURIComponent(clusterId)}/draft`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('draft failed');
      const data = await res.json();
      setDrafts((prev) => ({
        ...prev,
        [clusterId]: {
          suggestionId: String(data.suggestionId || ''),
          title: String(data.title || ''),
          description: String(data.description || ''),
          answer: '',
          busy: false,
          error: null,
        },
      }));
    } catch {
      setDrafts((prev) => ({
        ...prev,
        [clusterId]: { suggestionId: '', title: '', description: '', answer: '', busy: false, error: 'Could not start a draft. Try again.' },
      }));
    }
  };

  const approveDraft = async (clusterId: string) => {
    const draft = drafts[clusterId];
    if (!draft || draft.answer.trim().length < 3) return;
    setDrafts((prev) => ({ ...prev, [clusterId]: { ...draft, busy: true, error: null } }));
    try {
      const res = await fetchWithAuth(
        `/api/knowledge-quality/suggestions/${encodeURIComponent(draft.suggestionId)}/approve`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: draft.answer }) },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(typeof data.error === 'string' ? data.error : 'approve failed');
      }
      setNotice('Answer added to your business info. Your agent can use it now.');
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[clusterId];
        return next;
      });
      load();
    } catch (err) {
      setDrafts((prev) => ({
        ...prev,
        [clusterId]: { ...draft, busy: false, error: err instanceof Error ? err.message : 'Could not add the answer.' },
      }));
    }
  };

  const dismissDraft = async (clusterId: string) => {
    const draft = drafts[clusterId];
    if (!draft?.suggestionId) return;
    try {
      await fetchWithAuth(
        `/api/knowledge-quality/suggestions/${encodeURIComponent(draft.suggestionId)}/dismiss`,
        { method: 'POST' },
      );
    } catch {
      // Dismiss is best-effort; closing the draft locally is the visible part.
    }
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[clusterId];
      return next;
    });
  };

  return (
    <Panel>
      <h2 className="text-[15px] font-bold tracking-tight">Answer quality (last {summary.days} days)</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        How well your agent answered, and the missing answers worth adding first.
      </p>
      {notice && (
        <p role="status" className="mt-3 rounded-xl bg-ember-soft px-3 py-2 text-sm text-foreground">{notice}</p>
      )}

      <div className="mt-5 grid grid-cols-2 gap-3 tabular-nums sm:gap-4 lg:grid-cols-4">
        <StatCard
          icon={<Gauge className="size-4" aria-hidden />}
          label="Quality score"
          value={summary.avgScore === null ? '—' : String(summary.avgScore)}
          hint={scoreLabel(summary.avgScore)}
        />
        <StatCard
          icon={<Gauge className="size-4" aria-hidden />}
          label="Answers checked"
          value={String(summary.turnCount)}
          hint={`${summary.conversationCount} conversations`}
        />
        <StatCard
          icon={<Lightbulb className="size-4" aria-hidden />}
          label="Missing-answer turns"
          value={String(summary.knowledgeGapTurns)}
          hint="Questions your info could not answer"
        />
        <StatCard
          icon={<AlertTriangle className="size-4" aria-hidden />}
          label="Open gap groups"
          value={String(gapsPage.totalOpenClusters)}
          hint={gapsPage.hasMore ? 'Showing the biggest groups first' : 'All groups shown'}
        />
      </div>

      <ul className="mt-5 space-y-2 text-sm">
        {flagRows(summary.flags).map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-3 border-b border-hairline/60 pb-2">
            <span className="text-muted-foreground">{row.label}</span>
            <span className="font-semibold tabular-nums">{row.count}</span>
          </li>
        ))}
      </ul>

      {summary.worst.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-bold tracking-tight">Conversations to review first</h3>
          <ul className="mt-3 space-y-2">
            {summary.worst.map((c) => (
              <li key={c.conversationId} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-surface-2/60 px-4 py-3 text-sm">
                <span className="min-w-0 truncate text-muted-foreground">{c.turns} answers checked</span>
                <span className="font-semibold tabular-nums">
                  Score {c.avgScore} <span className="font-normal text-muted-foreground">({scoreLabel(c.avgScore)})</span>
                </span>
              </li>
            ))}
          </ul>
          {summary.worstTruncated && (
            <p className="mt-2 text-xs text-muted-foreground">More conversations exist in this period than are shown.</p>
          )}
        </div>
      )}

      <div className="mt-6">
        <h3 className="text-sm font-bold tracking-tight">Missing answers, biggest group first</h3>
        {gapsPage.gaps.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No missing answers recorded yet.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {gapsPage.gaps.map((gap) => {
              const draft = drafts[gap.clusterId];
              return (
                <li key={gap.clusterId} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-semibold capitalize">{gap.topic}</p>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      Asked {gap.openCount} times, still unanswered
                    </span>
                  </div>
                  {gap.exampleQuestions.map((q) => (
                    <p key={q} className="mt-1.5 break-words text-xs italic text-muted-foreground">“{q}”</p>
                  ))}
                  {gap.exampleQuestionsTruncated && (
                    <p className="mt-1 text-xs text-muted-foreground">More example questions exist than are shown.</p>
                  )}
                  {!draft && (
                    <div className="mt-3">
                      <DashButton size="sm" onClick={() => startDraft(gap.clusterId)}>
                        Write the answer
                      </DashButton>
                    </div>
                  )}
                  {draft && (
                    <div className="mt-3 space-y-3">
                      {draft.title && <p dir="auto" className="text-sm font-medium">{draft.title}</p>}
                      {draft.description && <p dir="auto" className="text-xs text-muted-foreground">{draft.description}</p>}
                      <label className="block text-xs font-semibold text-muted-foreground" htmlFor={`kq-answer-${gap.clusterId}`}>
                        Your answer (added to your business info only when you approve)
                      </label>
                      <textarea
                        id={`kq-answer-${gap.clusterId}`}
                        dir="auto"
                        className="w-full rounded-full border border-hairline bg-surface px-4 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        rows={3}
                        value={draft.answer}
                        onChange={(e) => setDrafts((prev) => ({
                          ...prev,
                          [gap.clusterId]: { ...draft, answer: e.target.value },
                        }))}
                      />
                      {draft.error && <p role="alert" className="text-xs text-error-500">{draft.error}</p>}
                      <div className="flex flex-wrap gap-2">
                        <DashButton
                          size="sm"
                          disabled={draft.busy || draft.answer.trim().length < 3}
                          onClick={() => approveDraft(gap.clusterId)}
                        >
                          Approve and add
                        </DashButton>
                        <DashButton size="sm" variant="ghost" disabled={draft.busy} onClick={() => dismissDraft(gap.clusterId)}>
                          Dismiss
                        </DashButton>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {gapsPage.candidatesTruncated && (
          <p className="mt-2 text-xs text-muted-foreground">
            There are more gap groups than could be ranked at once — this order covers the biggest groups.
          </p>
        )}
      </div>
    </Panel>
  );
}
