import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, HelpCircle, Lightbulb, RefreshCw, Sparkles, Tags } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { useToast } from '../../../components/ui/Toast';
import { fetchWithAuth } from '../../../lib/api-client';
import { KnowledgeQualityPanel } from '../../../components/dashboard/knowledge/KnowledgeQualityPanel';

interface UnansweredStats {
  totalUnanswered: number;
  trend: number;
  mostRequestedTopic: string;
  mostRequestedTopicCount: number;
  resolutionRate: number;
  averageConfidence: number;
  period: string;
}

interface Cluster {
  topic: string;
  questionPattern: string;
  occurrenceCount: number;
  averageConfidence: number;
  resolutionCount: number;
}

interface UnansweredQuestion {
  id: string;
  question: string;
  confidence: number;
  status: 'open' | 'reviewing' | 'resolved';
  escalated: boolean;
  createdAt: string;
  clusterTopic?: string;
}

interface Suggestion {
  id: string;
  question: string;
  answer: string;
  impactScore: number;
  status: 'pending' | 'applied' | 'dismissed';
  createdAt: string;
}

function normalizeSuggestion(s: any): Suggestion {
  return {
    id: s.id,
    question: s.title || s.question || 'Suggestion',
    answer: s.description || s.answer || '',
    impactScore: s.impactScore ?? 0,
    // Stored suggestions use 'active' for pending review; the UI
    // vocabulary is pending/applied/dismissed, so map before filtering.
    status: s.status === 'active' || !s.status ? 'pending' : s.status,
    createdAt: s.createdAt,
  };
}

type PeriodFilter = 'today' | 'week' | 'month' | undefined;
type Section = 'stats' | 'clusters' | 'questions' | 'suggestions';

const PERIODS: { key: PeriodFilter; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: undefined, label: 'All' },
];

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-error-300/40 bg-error-300/10 px-4 py-6 text-center">
      <AlertTriangle className="size-5 text-error-500" aria-hidden />
      <p className="text-sm text-foreground">{message}</p>
      <DashButton variant="ghost" onClick={onRetry}>
        <RefreshCw className="size-4" /> Retry
      </DashButton>
    </div>
  );
}

function Chip({ label, tone }: { label: string; tone: 'success' | 'warning' | 'error' | 'neutral' }) {
  const styles = {
    success: 'bg-ember-soft',
    warning: 'bg-warning-300/25',
    error: 'bg-error-300/25',
    neutral: 'bg-surface-2',
  }[tone];
  const dot = {
    success: 'bg-success',
    warning: 'bg-warning-500',
    error: 'bg-error-500',
    neutral: 'bg-muted-foreground',
  }[tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold capitalize text-foreground ${styles}`}>
      <span className={`size-2 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  );
}

function FrequencyChip({ count }: { count: number }) {
  if (count >= 20) return <Chip label="Asked very often" tone="error" />;
  if (count >= 10) return <Chip label="Asked often" tone="warning" />;
  return <Chip label="Asked a few times" tone="neutral" />;
}

function plainStatus(status: UnansweredQuestion['status']): string {
  if (status === 'resolved') return 'Answered';
  if (status === 'reviewing') return 'Being reviewed';
  return 'Needs an answer';
}

export default function UnansweredDashboard() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [period, setPeriod] = useState<PeriodFilter>(undefined);
  const [stats, setStats] = useState<UnansweredStats | null>(null);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [questions, setQuestions] = useState<UnansweredQuestion[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [generatingSuggestions, setGeneratingSuggestions] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    const params = period ? `?period=${period}` : '';
    const [statsRes, clustersRes, questionsRes, suggestionsRes] = await Promise.allSettled([
      fetchWithAuth(`/api/admin/unanswered/stats${params}`),
      fetchWithAuth(`/api/admin/unanswered/clusters${params}`),
      fetchWithAuth(`/api/admin/unanswered${params}`),
      fetchWithAuth('/api/admin/knowledge/suggestions'),
    ]);
    const nextErrors: Partial<Record<Section, string>> = {};

    // fe1553: ok + non-JSON body must land in the section error,
    // not reject unhandled (SyntaxError snippet in console, loading
    // never settles).
    const statsData = statsRes.status === 'fulfilled' && statsRes.value.ok
      ? await statsRes.value.json().catch(() => null) : null;
    if (statsData) {
      const data = statsData;
      setStats({
        // Still-open gaps only; resolved rows are not "unanswered".
        totalUnanswered: data.unresolvedCount ?? data.totalUnanswered ?? 0,
        trend: 0,
        mostRequestedTopic: data.mostRequestedTopic || '',
        mostRequestedTopicCount: data.mostRequestedTopicCount ?? 0,
        resolutionRate: data.resolutionRate ?? 0,
        // API confidence is 0-1; UI renders percent.
        averageConfidence: Math.round((data.avgConfidence ?? data.averageConfidence ?? 0) * ((data.avgConfidence ?? 1) <= 1 ? 100 : 1)),
        period: period || 'all',
      });
    } else {
      setStats(null);
      nextErrors.stats = 'These figures could not be loaded, so they are unavailable — not zero.';
    }

    const clustersData = clustersRes.status === 'fulfilled' && clustersRes.value.ok
      ? await clustersRes.value.json().catch(() => null) : null;
    if (clustersData) {
      const data = clustersData;
      setClusters((data.clusters || data).map((c: any) => ({
        ...c,
        averageConfidence: Math.round((c.avgConfidence ?? c.averageConfidence ?? 0) * ((c.avgConfidence ?? 1) <= 1 ? 100 : 1)),
      })));
    } else {
      setClusters([]);
      nextErrors.clusters = 'Similar questions could not be loaded.';
    }

    const questionsData = questionsRes.status === 'fulfilled' && questionsRes.value.ok
      ? await questionsRes.value.json().catch(() => null) : null;
    if (questionsData) {
      const data = questionsData;
      setQuestions((data.questions || data).map((q: any) => ({
        id: q.id,
        question: q.question,
        confidence: Math.round((q.confidence ?? 0) * ((q.confidence ?? 1) <= 1 ? 100 : 1)),
        status: q.resolvedAt ? 'resolved' : 'open',
        escalated: q.escalationStatus === 'escalated',
        createdAt: q.createdAt,
        clusterTopic: q.clusterTopic,
      })));
    } else {
      setQuestions([]);
      nextErrors.questions = 'Unanswered questions could not be loaded.';
    }

    const suggestionsData = suggestionsRes.status === 'fulfilled' && suggestionsRes.value.ok
      ? await suggestionsRes.value.json().catch(() => null) : null;
    if (suggestionsData) {
      const data = suggestionsData;
      setSuggestions((data.suggestions || data).map(normalizeSuggestion));
    } else {
      setSuggestions([]);
      nextErrors.suggestions = 'Suggested answers could not be loaded.';
    }

    setErrors(nextErrors);
    setLoading(false);
  }, [period]);

  useEffect(() => { loadData(); }, [loadData]);

  const handleResolve = async (id: string) => {
    try {
      const res = await fetchWithAuth(`/api/admin/unanswered/${id}/resolve`, { method: 'PUT' });
      if (!res.ok) { addToast('Could not mark this as answered', 'error'); return; }
      setQuestions(prev => prev.map(q => q.id === id ? { ...q, status: 'resolved' as const } : q));
      addToast('Marked as answered', 'success');
    } catch {
      addToast('Could not mark this as answered', 'error');
    }
  };

  const handleGenerateSuggestions = async () => {
    setGeneratingSuggestions(true);
    try {
      const res = await fetchWithAuth('/api/admin/knowledge/suggestions/generate', { method: 'POST' });
      if (!res.ok) { addToast('Could not suggest answers', 'error'); return; }
      const data = await res.json();
      const generated = (Array.isArray(data) ? data : data.suggestions || []).map(normalizeSuggestion);
      if (generated.length) setSuggestions(prev => [...generated, ...prev]);
      setErrors(prev => ({ ...prev, suggestions: undefined }));
      addToast(generated.length ? 'Suggested answers ready' : 'No new suggestions yet — not enough similar questions', generated.length ? 'success' : 'info');
    } catch {
      addToast('Could not suggest answers', 'error');
    } finally {
      setGeneratingSuggestions(false);
    }
  };

  const handleDismissSuggestion = async (id: string) => {
    try {
      const res = await fetchWithAuth(`/api/admin/knowledge/suggestions/${id}/dismiss`, { method: 'PUT' });
      if (!res.ok) { addToast('Failed to dismiss suggestion', 'error'); return; }
      setSuggestions(prev => prev.map(s => s.id === id ? { ...s, status: 'dismissed' as const } : s));
      addToast('Suggestion dismissed', 'success');
    } catch {
      addToast('Failed to dismiss suggestion', 'error');
    }
  };

  const handleApplySuggestion = async (id: string) => {
    try {
      const res = await fetchWithAuth(`/api/admin/knowledge/suggestions/${id}/apply`, { method: 'PUT' });
      if (!res.ok) { addToast('Failed to apply suggestion', 'error'); return; }
      setSuggestions(prev => prev.map(s => s.id === id ? { ...s, status: 'applied' as const } : s));
      addToast('Marked as used — add it in Business info so your agent can use it', 'success');
    } catch {
      addToast('Failed to apply suggestion', 'error');
    }
  };

  const sortedClusters = [...clusters].sort((a, b) => b.occurrenceCount - a.occurrenceCount);
  const sortedSuggestions = [...suggestions].filter(s => s.status === 'pending').sort((a, b) => b.impactScore - a.impactScore);
  const allClear = !loading && !errors.stats && !errors.questions
    && questions.length === 0 && (stats?.totalUnanswered ?? 0) === 0;

  return (
    <DashboardLayout>
      <PageHead
        title="Questions it couldn't answer"
        sub="Questions your agent could not answer from your business info. Add the missing answer so it can help next time."
        actions={
          <div
            className="grid w-full grid-cols-4 gap-1 rounded-full border border-hairline bg-surface p-1 sm:inline-flex sm:w-auto"
            role="group"
            aria-label="Period"
          >
            {PERIODS.map(({ key, label }) => (
              <button
                key={label}
                type="button"
                aria-pressed={period === key}
                onClick={() => setPeriod(key)}
                className={`min-h-11 rounded-full px-3 text-xs transition sm:px-4 ${
                  period === key
                    ? 'bg-ember-soft font-semibold text-foreground'
                    : 'font-medium text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        }
      />

      {loading ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4" aria-label="Loading questions it could not answer">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-36 animate-pulse rounded-2xl border border-hairline bg-surface" />
          ))}
        </div>
      ) : (
        <div className="space-y-6">
          {errors.stats ? (
            <SectionError message={errors.stats} onRetry={loadData} />
          ) : (
            <div className="grid grid-cols-2 gap-3 tabular-nums sm:gap-4 lg:grid-cols-3">
              <StatCard
                icon={<HelpCircle className="size-4" />}
                label="Still unanswered"
                value={String(stats?.totalUnanswered ?? '—')}
                hint="In selected period"
              />
              <StatCard
                icon={<Tags className="size-4" />}
                label="Most requested topic"
                value={stats?.mostRequestedTopic || '—'}
                hint={stats?.mostRequestedTopicCount ? `Asked ${stats.mostRequestedTopicCount} times` : 'No data yet'}
              />
              <StatCard
                icon={<CheckCircle2 className="size-4" />}
                label="Answered since"
                value={stats ? `${Math.round(stats.resolutionRate)}%` : '—'}
                hint="Share of these questions now answered"
              />
            </div>
          )}

          {/* P0 Phase 1 quality/gaps panel: self-hiding while the
              knowledge-quality flag is OFF (API not mounted -> 404). */}
          <KnowledgeQualityPanel />

          {allClear ? (
            <EmptyState
              icon={<CheckCircle2 className="size-6" />}
              title="Nothing unanswered"
              body="Your agent answered everything visitors asked in this period. New questions it cannot answer will appear here."
              actions={
                <DashButton variant="ghost" onClick={() => navigate('/dashboard/knowledge')}>
                  Review business info
                </DashButton>
              }
            />
          ) : (
            <>
              <Panel>
                <h2 className="text-lg font-bold tracking-tight">Similar questions</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Similar questions grouped together — answer the biggest group first.
                </p>
                <div className="mt-5">
                  {errors.clusters ? (
                    <SectionError message={errors.clusters} onRetry={loadData} />
                  ) : sortedClusters.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      No similar questions in this period.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 lg:grid-cols-3">
                      {sortedClusters.map((cluster, i) => (
                        <article key={i} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                          <div className="flex items-center justify-between gap-2">
                            <p className="min-w-0 truncate text-sm font-semibold">{cluster.topic}</p>
                            <FrequencyChip count={cluster.occurrenceCount} />
                          </div>
                          <p className="mt-1.5 text-xs italic text-muted-foreground">“{cluster.questionPattern}”</p>
                          <div className="mt-3 flex items-center justify-between gap-2 border-t border-hairline pt-3 text-xs tabular-nums text-muted-foreground">
                            <span>Asked {cluster.occurrenceCount} times</span>
                            <span>{cluster.resolutionCount} answered</span>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              </Panel>

              <Panel>
                <h2 className="text-lg font-bold tracking-tight">Questions to answer</h2>
                <div className="mt-5">
                  {errors.questions ? (
                    <SectionError message={errors.questions} onRetry={loadData} />
                  ) : questions.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      No questions waiting for an answer in this period.
                    </p>
                  ) : (
                    <>
                      <ul className="space-y-3 md:hidden">
                        {questions.map((q) => (
                          <li key={q.id} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                            <p className="break-words text-sm font-medium">{q.question}</p>
                            {q.clusterTopic && <p className="mt-0.5 text-xs text-muted-foreground">{q.clusterTopic}</p>}
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <Chip label={plainStatus(q.status)} tone={q.status === 'resolved' ? 'success' : q.status === 'reviewing' ? 'warning' : 'neutral'} />
                              {q.escalated && <Chip label="Waiting for you" tone="error" />}
                              <span className="text-xs tabular-nums text-muted-foreground">{formatDate(q.createdAt)}</span>
                            </div>
                            {q.status !== 'resolved' && (
                              <div className="mt-3 flex flex-col gap-2">
                                <DashButton className="w-full" onClick={() => navigate('/dashboard/knowledge')}>
                                  Add answer
                                </DashButton>
                                <DashButton variant="ghost" className="w-full" onClick={() => handleResolve(q.id)}>
                                  Mark answered
                                </DashButton>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                      <div className="hidden overflow-x-auto md:block">
                        <table className="w-full text-sm">
                          <caption className="sr-only">Visitor questions waiting for an answer</caption>
                          <thead>
                            <tr className="border-b border-hairline">
                              <th scope="col" className="px-2 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Question</th>
                                                            <th scope="col" className="px-2 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Status</th>
                              <th scope="col" className="px-2 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Needs you</th>
                              <th scope="col" className="px-2 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Created</th>
                              <th scope="col" className="px-2 py-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {questions.map((q) => (
                              <tr key={q.id} className="border-b border-hairline/60 transition-colors hover:bg-surface-2/60">
                                <td className="px-2 py-3">
                                  <p className="max-w-[280px] truncate text-sm" title={q.question}>{q.question}</p>
                                  {q.clusterTopic && <p className="mt-0.5 text-xs text-muted-foreground">{q.clusterTopic}</p>}
                                </td>
                                <td className="px-2 py-3">
                                  <Chip label={plainStatus(q.status)} tone={q.status === 'resolved' ? 'success' : q.status === 'reviewing' ? 'warning' : 'neutral'} />
                                </td>
                                <td className="px-2 py-3">
                                  {q.escalated ? <Chip label="Waiting for you" tone="error" /> : <span className="text-xs text-muted-foreground">—</span>}
                                </td>
                                <td className="whitespace-nowrap px-2 py-3 text-sm tabular-nums text-muted-foreground">{formatDate(q.createdAt)}</td>
                                <td className="px-2 py-3">
                                  {q.status !== 'resolved' && (
                                    <div className="flex flex-wrap gap-2">
                                      <DashButton onClick={() => navigate('/dashboard/knowledge')}>
                                        Add answer
                                      </DashButton>
                                      <DashButton variant="ghost" onClick={() => handleResolve(q.id)}>
                                        Mark answered
                                      </DashButton>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              </Panel>
            </>
          )}

          <Panel>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold tracking-tight">Suggested answers</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Draft answers based on similar questions, most useful first.
                </p>
              </div>
              <DashButton variant="ghost" onClick={handleGenerateSuggestions} disabled={generatingSuggestions}>
                <Sparkles className="size-4" /> {generatingSuggestions ? 'Working…' : 'Suggest answers'}
              </DashButton>
            </div>
            <div className="mt-5">
              {errors.suggestions ? (
                <SectionError message={errors.suggestions} onRetry={loadData} />
              ) : sortedSuggestions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-hairline px-4 py-8 text-center">
                  <Lightbulb className="mx-auto size-5 text-muted-foreground" aria-hidden />
                  <p className="mt-2 text-sm font-medium">
                    {suggestions.length === 0 ? 'No suggested answers yet' : 'All suggested answers have been reviewed'}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Suggest answers from these questions to improve your business info.
                  </p>
                </div>
              ) : (
                <ul className="space-y-3">
                  {sortedSuggestions.map((s) => (
                    <li key={s.id} className="flex flex-col gap-3 rounded-2xl border border-hairline bg-surface-2/60 p-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium">{s.question}</p>
                          <span className="inline-flex shrink-0 rounded-full bg-ember-soft px-2.5 py-0.5 text-xs font-semibold tabular-nums">
                            Priority: {s.impactScore.toFixed(1)}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-xs text-muted-foreground">{s.answer}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <DashButton variant="ghost" onClick={() => handleDismissSuggestion(s.id)}>Dismiss</DashButton>
                        <DashButton onClick={() => handleApplySuggestion(s.id)}>Mark as used</DashButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Panel>
        </div>
      )}
    </DashboardLayout>
  );
}
