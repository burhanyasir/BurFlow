import { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, FileText, Gauge, Quote, RefreshCw } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';

interface OverviewData {
  totalCitations: number;
  uniqueDocuments: number;
  averageConfidence: number;
}

interface ConfidenceBucket {
  range: string;
  count: number;
  percentage: number;
}

interface TopDocument {
  documentName: string;
  citationCount: number;
  avgConfidence: number;
  lastCited: string;
}

type Section = 'overview' | 'distribution' | 'documents';

const CONFIDENCE_LABELS = ['low', 'medium', 'high'] as const;
const CONFIDENCE_TEXT: Record<string, string> = { low: 'Low (<30%)', medium: 'Medium (30–70%)', high: 'High (>70%)' };
const CONFIDENCE_BAR: Record<string, string> = { low: 'bg-error-500', medium: 'bg-warning-500', high: 'bg-success' };
const CONFIDENCE_DOT: Record<string, string> = { low: 'bg-error-500', medium: 'bg-warning-500', high: 'bg-success' };
const pct = (v: number) => Math.round((v ?? 0) * ((v ?? 1) <= 1 ? 100 : 1));

function formatDate(iso: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function confidenceTextClass(value: number): string {
  if (value < 40) return 'text-error-500';
  if (value < 70) return 'text-warning-600';
  return 'text-success-500';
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

export default function CitationDashboard() {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [distribution, setDistribution] = useState<ConfidenceBucket[]>([]);
  const [topDocs, setTopDocs] = useState<TopDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    const [overviewRes, distRes, docsRes] = await Promise.allSettled([
      fetchWithAuth('/api/admin/citations/overview'),
      fetchWithAuth('/api/admin/citations/confidence-distribution'),
      fetchWithAuth('/api/admin/citations/top-documents'),
    ]);
    const nextErrors: Partial<Record<Section, string>> = {};

    if (overviewRes.status === 'fulfilled' && overviewRes.value.ok) {
      setOverview(await overviewRes.value.json());
    } else {
      setOverview(null);
      nextErrors.overview = 'Citation overview could not be loaded, so these totals are unavailable — not zero.';
    }

    if (distRes.status === 'fulfilled' && distRes.value.ok) {
      const body = await distRes.value.json();
      setDistribution(body.distribution || []);
    } else {
      setDistribution([]);
      nextErrors.distribution = 'The confidence distribution could not be loaded.';
    }

    if (docsRes.status === 'fulfilled' && docsRes.value.ok) {
      const body = await docsRes.value.json();
      const sorted = (body.documents || []).sort((a: TopDocument, b: TopDocument) => b.citationCount - a.citationCount);
      setTopDocs(sorted);
    } else {
      setTopDocs([]);
      nextErrors.documents = 'Top cited documents could not be loaded.';
    }

    setErrors(nextErrors);
    setLoading(false);
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const avgConfidence = overview ? pct(overview.averageConfidence ?? 0) : null;
  const distributionTotal = distribution.reduce((sum, b) => sum + (b.count ?? 0), 0);
  const allEmpty = !loading && !errors.overview && !errors.distribution && !errors.documents
    && (overview?.totalCitations ?? 0) === 0 && distribution.length === 0 && topDocs.length === 0;

  return (
    <DashboardLayout>
      <PageHead
        title="Citations"
        sub="Which knowledge sources your sales agent actually quoted, and how confident those matches were."
        actions={
          <DashButton variant="ghost" onClick={loadData} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </DashButton>
        }
      />

      <div className="space-y-6">
        {loading ? (
          <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-3" aria-label="Loading citations">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-36 animate-pulse rounded-2xl border border-hairline bg-surface" />
            ))}
          </div>
        ) : allEmpty ? (
          <EmptyState
            icon={<Quote className="size-6" />}
            title="No citations yet"
            body="When your sales agent answers from your knowledge base, the sources it quoted and their match confidence will appear here."
            actions={
              <DashButton variant="ghost" onClick={loadData}>
                <RefreshCw className="size-4" /> Refresh
              </DashButton>
            }
          />
        ) : (
          <>
            {errors.overview ? (
              <SectionError message={errors.overview} onRetry={loadData} />
            ) : (
              <div className="grid grid-cols-1 gap-3 tabular-nums sm:gap-4 md:grid-cols-3">
                <StatCard
                  icon={<Quote className="size-4" />}
                  label="Total citations"
                  value={String(overview?.totalCitations ?? '—')}
                  hint="Across all conversations"
                />
                <StatCard
                  icon={<FileText className="size-4" />}
                  label="Unique documents referenced"
                  value={String(overview?.uniqueDocuments ?? '—')}
                  hint="Knowledge sources cited"
                />
                <StatCard
                  icon={<Gauge className="size-4" />}
                  label="Average citation confidence"
                  value={avgConfidence === null ? '—' : `${avgConfidence}%`}
                  hint={avgConfidence === null ? 'Not measured yet' : 'Mean match score of cited passages'}
                />
              </div>
            )}

            <Panel>
              <h2 className="text-lg font-bold tracking-tight">Confidence distribution</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                How strongly the cited passages matched the questions they answered. A large low-confidence
                share usually means the knowledge base is missing content visitors ask about.
              </p>
              <div className="mt-5">
                {errors.distribution ? (
                  <SectionError message={errors.distribution} onRetry={loadData} />
                ) : distribution.length === 0 || distributionTotal === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    No citation data yet — the distribution appears once citations are recorded.
                  </p>
                ) : (
                  <>
                    <div
                      className="flex h-4 w-full overflow-hidden rounded-full bg-surface-2"
                      role="img"
                      aria-label={CONFIDENCE_LABELS.map((label) => {
                        const bucket = distribution.find((d) => d.range === label);
                        return `${CONFIDENCE_TEXT[label]}: ${bucket?.percentage ?? 0}%`;
                      }).join(', ')}
                    >
                      {CONFIDENCE_LABELS.map((label) => {
                        const bucket = distribution.find((d) => d.range === label);
                        const share = bucket?.percentage ?? 0;
                        if (share <= 0) return null;
                        return (
                          <div
                            key={label}
                            className={`h-full ${CONFIDENCE_BAR[label]} transition-all duration-500`}
                            style={{ width: `${share}%` }}
                          />
                        );
                      })}
                    </div>
                    <ul className="mt-4 space-y-2">
                      {CONFIDENCE_LABELS.map((label) => {
                        const bucket = distribution.find((d) => d.range === label);
                        const count = bucket?.count ?? 0;
                        const share = bucket?.percentage ?? 0;
                        return (
                          <li key={label} className="flex items-center justify-between gap-3 text-sm">
                            <span className="flex items-center gap-2 font-medium">
                              <span className={`size-2.5 shrink-0 rounded-full ${CONFIDENCE_DOT[label]}`} aria-hidden />
                              {CONFIDENCE_TEXT[label]}
                            </span>
                            <span className="tabular-nums text-muted-foreground">
                              {count} {count === 1 ? 'document' : 'documents'} · {share}%
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            </Panel>

            <Panel>
              <h2 className="text-lg font-bold tracking-tight">Top cited documents</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                The sources your sales agent leans on most. Keep these accurate and up to date first.
              </p>
              <div className="mt-5">
                {errors.documents ? (
                  <SectionError message={errors.documents} onRetry={loadData} />
                ) : topDocs.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    No documents cited yet — they will appear here as citations are recorded in conversations.
                  </p>
                ) : (
                  <>
                    {/* Mobile cards */}
                    <ul className="space-y-3 md:hidden">
                      {topDocs.map((doc, i) => (
                        <li key={i} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                          <p className="break-words text-sm font-semibold">{doc.documentName || 'Deleted document'}</p>
                          <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                            <div>
                              <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Citations</dt>
                              <dd className="mt-0.5 text-sm font-bold tabular-nums">{doc.citationCount}</dd>
                            </div>
                            <div>
                              <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Avg confidence</dt>
                              <dd className={`mt-0.5 text-sm font-bold tabular-nums ${confidenceTextClass(pct(doc.avgConfidence))}`}>
                                {pct(doc.avgConfidence)}%
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Last cited</dt>
                              <dd className="mt-0.5 text-sm tabular-nums text-muted-foreground">{formatDate(doc.lastCited)}</dd>
                            </div>
                          </dl>
                        </li>
                      ))}
                    </ul>
                    {/* Table on wider screens */}
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full text-sm">
                        <caption className="sr-only">Documents ranked by how often they were cited, with average match confidence and last cited date</caption>
                        <thead>
                          <tr className="border-b border-hairline">
                            <th scope="col" className="py-2 pr-4 text-left font-medium text-muted-foreground">Document</th>
                            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">Citations</th>
                            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">Avg confidence</th>
                            <th scope="col" className="py-2 pl-4 text-right font-medium text-muted-foreground">Last cited</th>
                          </tr>
                        </thead>
                        <tbody>
                          {topDocs.map((doc, i) => (
                            <tr key={i} className="border-b border-hairline/60 transition-colors hover:bg-surface-2/60">
                              <td className="py-3 pr-4 font-medium">{doc.documentName || 'Deleted document'}</td>
                              <td className="px-4 py-3 text-right">
                                <span className="inline-flex min-w-8 justify-center rounded-full bg-ember-soft px-2 py-0.5 text-xs font-semibold tabular-nums">
                                  {doc.citationCount}
                                </span>
                              </td>
                              <td className={`px-4 py-3 text-right font-semibold tabular-nums ${confidenceTextClass(pct(doc.avgConfidence))}`}>
                                {pct(doc.avgConfidence)}%
                              </td>
                              <td className="py-3 pl-4 text-right tabular-nums text-muted-foreground">{formatDate(doc.lastCited)}</td>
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
      </div>
    </DashboardLayout>
  );
}
