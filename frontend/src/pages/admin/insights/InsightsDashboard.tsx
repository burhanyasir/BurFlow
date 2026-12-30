import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Gauge, Lightbulb, MessageSquare, RefreshCw } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard } from '../../../components/dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';
import { progressAttrs } from '../../../hooks/progressCore';
import { conversationScanCoverageNote, usageHistoryCoverageNote, usageHistoryQuotaView, insightTrendPeriodLabel, insightTrendValueLabel, insightTrendChangeTone, type ConversationScanCoverage } from '../../../lib/visitor-insights-core';

interface UsageCurrent {
  currentMonthConversations: number;
  monthlyQuota: number;
  usagePercent: number;
  periodStart: string;
  periodEnd: string;
}

interface UsageHistoryItem {
  month: string;
  conversations: number;
  // dash1453: only the current period carries the current plan's
  // quota/percent; past months ship null (their limit at the time
  // is recorded nowhere).
  quota: number | null;
  percent: number | null;
}

interface InsightItem {
  id: string;
  type: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  text: string;
  dateGenerated: string;
}

interface TrendItem {
  metric: string;
  currentPeriod: number;
  previousPeriod: number;
  // null = previous period was zero; growth from zero has no
  // percent, so the server refuses it instead of inventing +100%.
  change: number | null;
  // dash1353: what the period values measure (the intent rate is
  // a percent, not a count) and whether an increase is bad news
  // (human handoffs). Absent on a legacy payload.
  unit?: 'count' | 'percent' | 'average';
  lowerIsBetter?: boolean;
}

type Section = 'usage' | 'history' | 'insights' | 'trends';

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

function Chip({ label, tone }: { label: string; tone: 'success' | 'warning' | 'error' | 'info' | 'neutral' }) {
  const styles = {
    success: 'bg-ember-soft',
    warning: 'bg-warning-300/25',
    error: 'bg-error-300/25',
    info: 'bg-info-300/25',
    neutral: 'bg-surface-2',
  }[tone];
  const dot = {
    success: 'bg-success',
    warning: 'bg-warning-500',
    error: 'bg-error-500',
    info: 'bg-info-500',
    neutral: 'bg-muted-foreground',
  }[tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold capitalize text-foreground ${styles}`}>
      <span className={`size-2 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  );
}

function usageTone(pct: number): 'success' | 'warning' | 'error' {
  if (pct >= 90) return 'error';
  if (pct >= 80) return 'warning';
  return 'success';
}

function getUsageLabel(pct: number): string {
  if (pct >= 100) return 'Over limit';
  if (pct >= 90) return 'Nearly at limit';
  if (pct >= 80) return 'Getting close';
  return 'Within limit';
}

function plainWords(value: string): string {
  const words = value.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function plainSeverity(severity: string): string {
  const map: Record<string, string> = {
    critical: 'Needs attention', warning: 'Worth checking',
    success: 'Good news', info: 'For your information',
  };
  return map[severity] || plainWords(severity);
}

function severityTone(severity: string): 'success' | 'warning' | 'error' | 'info' {
  switch (severity) {
    case 'critical': return 'error';
    case 'warning': return 'warning';
    case 'success': return 'success';
    default: return 'info';
  }
}

function ChangeDisplay({ value, lowerIsBetter }: { value: number | null; lowerIsBetter?: boolean }) {
  // dash1353: tone follows the row's polarity — more human
  // handoffs is not good news, "New" included.
  const toneClass = {
    success: 'text-success-500', error: 'text-error-500', muted: 'text-muted-foreground',
  }[insightTrendChangeTone(value, lowerIsBetter)];
  if (value === null) {
    return <span className={`text-sm font-medium ${toneClass}`}>New</span>;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return <span className="text-sm font-medium text-muted-foreground">—</span>;
  }
  const tone = toneClass;
  const arrow = value > 0 ? '↑' : value < 0 ? '↓' : '→';
  return (
    <span className={`inline-flex items-center gap-0.5 text-sm font-medium tabular-nums ${tone}`}>
      <span aria-hidden>{arrow}</span> {Math.abs(value).toFixed(1)}%
    </span>
  );
}

function UsageBar({ pct }: { pct: number }) {
  const barClass = pct >= 90 ? 'bg-error-500' : pct >= 80 ? 'bg-warning-500' : 'bg-success';
  const bar = progressAttrs(Math.round(pct), 100, 'Monthly conversation usage');
  return (
    <div className="h-2.5 overflow-hidden rounded-full bg-surface-2" {...bar.attrs}>
      <div className={`h-full rounded-full motion-safe:transition-all motion-safe:duration-500 ${barClass}`} style={{ width: `${bar.pct ?? 0}%` }} />
    </div>
  );
}

export default function InsightsDashboard() {
  const navigate = useNavigate();
  const [usage, setUsage] = useState<UsageCurrent | null>(null);
  const [history, setHistory] = useState<UsageHistoryItem[]>([]);
  const [historyTotalMonths, setHistoryTotalMonths] = useState<number | undefined>(undefined);
  // dash1453: the one period the shipped quota belongs to.
  const [historyCurrentPeriod, setHistoryCurrentPeriod] = useState<string | undefined>(undefined);
  const [insights, setInsights] = useState<InsightItem[]>([]);
  const [trends, setTrends] = useState<TrendItem[]>([]);
  // dash1353: shipped window lengths ("Last 15 days compared
  // with the 15 days before"); null on a legacy payload.
  const [trendPeriod, setTrendPeriod] = useState<string | null>(null);
  const [scanCoverage, setScanCoverage] = useState<ConversationScanCoverage | null>(null);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    const [usageRes, historyRes, insightsRes, trendsRes] = await Promise.allSettled([
      fetchWithAuth('/api/admin/usage/current'),
      fetchWithAuth('/api/admin/usage/history'),
      fetchWithAuth('/api/admin/insights/overview'),
      fetchWithAuth('/api/admin/insights/trend'),
    ]);
    const nextErrors: Partial<Record<Section, string>> = {};

    // fe1553: ok + non-JSON body must land in the section error,
    // not reject unhandled (SyntaxError snippet in console, loading
    // never settles).
    const usageBody = usageRes.status === 'fulfilled' && usageRes.value.ok
      ? await usageRes.value.json().catch(() => null) : null;
    if (usageBody) {
      setUsage(usageBody);
    } else {
      setUsage(null);
      nextErrors.usage = 'Current usage could not be loaded, so the figures below are unavailable — not zero.';
    }

    const historyBody = historyRes.status === 'fulfilled' && historyRes.value.ok
      ? await historyRes.value.json().catch(() => null) : null;
    if (historyBody) {
      // dash1153-dec29: the route ships the full month total beside
      // the newest-12 page; a legacy bare-array payload still renders
      // its rows, with no total invented for the coverage note.
      setHistory(Array.isArray(historyBody) ? historyBody : historyBody.history || []);
      setHistoryTotalMonths(Array.isArray(historyBody) ? undefined : historyBody.totalMonths);
      setHistoryCurrentPeriod(Array.isArray(historyBody) ? undefined : historyBody.currentPeriod);
    } else {
      setHistory([]);
      setHistoryTotalMonths(undefined);
      setHistoryCurrentPeriod(undefined);
      nextErrors.history = 'Usage history could not be loaded.';
    }

    // dash1032: keep the shipped scanned/total beside the flag so
    // the banner can name newest N of M, not a vague "newest only".
    // Overview and trend run the same bounded scan; if they ever
    // disagree, the larger total (with its scanned count) wins.
    let coverage: ConversationScanCoverage | null = null;
    const mergeCoverage = (body: any) => {
      if (!body || Array.isArray(body)) return;
      const next: ConversationScanCoverage = {
        scannedConversations: body.scannedConversations,
        totalConversations: body.totalConversations,
        sampled: body.sampled === true,
        truncated: body.truncated === true,
        messageCappedConversations: body.messageCappedConversations,
        perConversationMessageLimit: body.perConversationMessageLimit,
      };
      if (!coverage) { coverage = next; return; }
      const keepNext = (next.totalConversations ?? -1) > (coverage.totalConversations ?? -1);
      coverage = {
        ...(keepNext ? next : coverage),
        sampled: coverage.sampled === true || next.sampled === true,
        truncated: coverage.truncated === true || next.truncated === true,
      };
    };
    const data = insightsRes.status === 'fulfilled' && insightsRes.value.ok
      ? await insightsRes.value.json().catch(() => null) : null;
    if (data) {
      mergeCoverage(data);
      setInsights((Array.isArray(data) ? data : data.insights || []).sort(
        (a: InsightItem, b: InsightItem) => new Date(b.dateGenerated).getTime() - new Date(a.dateGenerated).getTime(),
      ));
    } else {
      setInsights([]);
      nextErrors.insights = 'Notes from your chats could not be loaded.';
    }

    const trendsData = trendsRes.status === 'fulfilled' && trendsRes.value.ok
      ? await trendsRes.value.json().catch(() => null) : null;
    if (trendsData) {
      const data = trendsData;
      mergeCoverage(data);
      setTrends(Array.isArray(data) ? data : data.trends || []);
      setTrendPeriod(Array.isArray(data)
        ? null
        : insightTrendPeriodLabel(data.currentPeriodDays, data.previousPeriodDays));
    } else {
      setTrends([]);
      setTrendPeriod(null);
      nextErrors.trends = 'How things are changing could not be loaded.';
    }

    setScanCoverage(coverage);
    setErrors(nextErrors);
    setLoading(false);
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const usagePct = usage?.usagePercent ?? 0;

  return (
    <DashboardLayout>
      <PageHead
        title="Usage"
        sub="How many conversations you have used this month, plus notes from recent chats."
        actions={
          <DashButton variant="ghost" onClick={loadData} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </DashButton>
        }
      />

      {loading ? (
        <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 lg:grid-cols-3" aria-label="Loading usage">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-36 animate-pulse rounded-2xl border border-hairline bg-surface" />
          ))}
        </div>
      ) : (
        <div className="space-y-6">
          {conversationScanCoverageNote(scanCoverage, 'Notes and trends below') && (
            <div role="alert" className="rounded-2xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm font-medium text-warning-600">
              {conversationScanCoverageNote(scanCoverage, 'Notes and trends below')}
            </div>
          )}
          <Panel>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold tracking-tight">This month</h2>
              {usage && <Chip label={getUsageLabel(usagePct)} tone={usageTone(usagePct)} />}
            </div>
            <div className="mt-5">
              {errors.usage ? (
                <SectionError message={errors.usage} onRetry={loadData} />
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-3 tabular-nums sm:gap-4 md:grid-cols-3">
                    <StatCard
                      icon={<MessageSquare className="size-4" />}
                      label="Conversations this month"
                      value={usage?.currentMonthConversations?.toLocaleString() ?? '—'}
                      hint={usage ? `${new Date(usage.periodStart).toLocaleDateString()} – ${new Date(usage.periodEnd).toLocaleDateString()}` : undefined}
                    />
                    <StatCard
                      icon={<Gauge className="size-4" />}
                      label="Monthly limit"
                      value={usage?.monthlyQuota?.toLocaleString() ?? '—'}
                      hint={usage ? 'Conversations included each month' : undefined}
                    />
                    <StatCard
                      icon={<Lightbulb className="size-4" />}
                      label="Limit used"
                      value={usage ? `${usagePct.toFixed(1)}%` : '—'}
                      hint={!usage ? 'Usage unavailable' : usagePct >= 100 ? `${Math.round(usagePct - 100)}% over limit` : `${Math.round(100 - usagePct)}% remaining`}
                    />
                  </div>
                  <div className="mt-6">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">Monthly limit used</span>
                      <span className="text-xs font-medium tabular-nums">{usage ? `${usagePct.toFixed(1)}%` : '—'}</span>
                    </div>
                    <UsageBar pct={usage ? usagePct : 0} />
                    {usage && usagePct >= 80 && (
                      <div
                        role="alert"
                        className={`mt-3 rounded-2xl border px-4 py-3 text-sm text-foreground ${
                          usagePct >= 90 ? 'border-error-300/40 bg-error-300/10' : 'border-warning-300/40 bg-warning-300/10'
                        }`}
                      >
                        {usagePct >= 100
                          ? 'You have reached your monthly limit. New conversations are paused until next month or until you move to a bigger plan — there are no extra per-conversation charges.'
                          : usagePct >= 90
                            ? `You have used ${usagePct.toFixed(0)}% of your monthly limit. Consider a bigger plan so new conversations are not paused when the limit runs out.`
                            : `You have used ${usagePct.toFixed(0)}% of your monthly limit. Keep an eye on it so you do not hit the limit.`}
                        {' '}
                        <button
                          onClick={() => navigate('/dashboard/billing')}
                          className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
                        >
                          See plans and billing
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </Panel>

          <Panel>
            <h2 className="text-lg font-bold tracking-tight">Usage history</h2>
            <div className="mt-5">
              {errors.history ? (
                <SectionError message={errors.history} onRetry={loadData} />
              ) : history.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No usage history yet — it will appear as visitors chat with your agent.
                </p>
              ) : (
                <>
                  <ul className="space-y-3 md:hidden">
                    {history.map((item, i) => {
                      const quotaView = usageHistoryQuotaView(item, historyCurrentPeriod);
                      return (
                        <li key={item.month || i} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-semibold">{item.month}</p>
                            {quotaView.statusLabel && quotaView.statusTone && (
                              <Chip label={quotaView.statusLabel} tone={quotaView.statusTone} />
                            )}
                          </div>
                          <p className="mt-2 text-sm tabular-nums text-muted-foreground">
                            {quotaView.quotaLabel
                              ? `${item.conversations.toLocaleString()} of ${quotaView.quotaLabel} conversations · ${quotaView.percentLabel} of monthly limit`
                              : `${item.conversations.toLocaleString()} conversations`}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Monthly conversations used against your monthly limit</caption>
                      <thead>
                        <tr className="border-b border-hairline">
                          <th scope="col" className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">Month</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">Conversations</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">Monthly limit</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">% of limit</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((item, i) => {
                          const quotaView = usageHistoryQuotaView(item, historyCurrentPeriod);
                          return (
                            <tr key={item.month || i} className="border-b border-hairline/60 transition-colors hover:bg-surface-2/60">
                              <td className="px-3 py-2.5 font-medium">{item.month}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{item.conversations.toLocaleString()}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{quotaView.quotaLabel ?? '—'}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{quotaView.percentLabel ?? '—'}</td>
                              <td className="px-3 py-2.5 text-right">
                                {quotaView.statusLabel && quotaView.statusTone
                                  ? <Chip label={quotaView.statusLabel} tone={quotaView.statusTone} />
                                  : <span className="text-muted-foreground">—</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {historyCurrentPeriod && history.some((item) => item.month !== historyCurrentPeriod) && (
                    <p className="mt-3 text-xs text-muted-foreground">
                      The monthly limit is shown for the current month only — the limit in force in earlier months isn&apos;t recorded, so past months show conversations only.
                    </p>
                  )}
                  {usageHistoryCoverageNote(history.length, historyTotalMonths) && (
                    <p className="mt-3 text-xs text-muted-foreground">{usageHistoryCoverageNote(history.length, historyTotalMonths)}</p>
                  )}
                </>
              )}
            </div>
          </Panel>

          <Panel>
            <h2 className="text-lg font-bold tracking-tight">Notes from your chats</h2>
            <div className="mt-5">
              {errors.insights ? (
                <SectionError message={errors.insights} onRetry={loadData} />
              ) : insights.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No notes yet — they appear as visitors chat with your agent.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {insights.map((insight) => (
                    <article key={insight.id} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                      <div className="mb-2 flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 text-xs font-medium uppercase tracking-wider text-muted-foreground">{plainWords(insight.type)}</span>
                          <Chip label={plainSeverity(insight.severity)} tone={severityTone(insight.severity)} />
                        </div>
                        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                          {new Date(insight.dateGenerated).toLocaleDateString()}
                        </span>
                      </div>
                      <p className="text-sm">{insight.text}</p>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </Panel>

          <Panel>
            <h2 className="text-lg font-bold tracking-tight">How things are changing</h2>
            {trendPeriod && !errors.trends && trends.length > 0 && (
              <p className="mt-0.5 text-sm text-muted-foreground">{trendPeriod}</p>
            )}
            <div className="mt-5">
              {errors.trends ? (
                <SectionError message={errors.trends} onRetry={loadData} />
              ) : trends.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  Nothing to compare yet — this appears once there are earlier periods to compare with.
                </p>
              ) : (
                <>
                  <ul className="space-y-3 md:hidden">
                    {trends.map((item, i) => (
                      <li key={item.metric || i} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-semibold">{plainWords(item.metric)}</p>
                          <ChangeDisplay value={item.change} lowerIsBetter={item.lowerIsBetter} />
                        </div>
                        <p className="mt-2 text-sm tabular-nums text-muted-foreground">
                          {insightTrendValueLabel(item.currentPeriod, item.unit)} this period · {insightTrendValueLabel(item.previousPeriod, item.unit)} previous
                        </p>
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Measures compared with the previous period</caption>
                      <thead>
                        <tr className="border-b border-hairline">
                          <th scope="col" className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">Measure</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">Current period</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">Previous period</th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">Change</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trends.map((item, i) => (
                          <tr key={item.metric || i} className="border-b border-hairline/60 transition-colors hover:bg-surface-2/60">
                            <td className="px-3 py-2.5 font-medium">{plainWords(item.metric)}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{insightTrendValueLabel(item.currentPeriod, item.unit)}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{insightTrendValueLabel(item.previousPeriod, item.unit)}</td>
                            <td className="px-3 py-2.5 text-right"><ChangeDisplay value={item.change} lowerIsBetter={item.lowerIsBetter} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </Panel>
        </div>
      )}
    </DashboardLayout>
  );
}
