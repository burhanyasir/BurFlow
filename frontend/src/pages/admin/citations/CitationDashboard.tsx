import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, FileText, Gauge, Quote, RefreshCw } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';
import { progressAttrs } from '../../../hooks/progressCore';

interface OverviewData {
  totalCitations: number;
  uniqueDocuments: number;
  // dash2353: null = no citations measured yet (render —), not 0%.
  averageConfidence: number | null;
}

interface ConfidenceBucket {
  range: string;
  // dash1653-dec29: answers quoted from documents in this match
  // band (citation-weighted), not a document count.
  count: number;
  documents?: number;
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
const CONFIDENCE_TEXT: Record<string, string> = { low: 'Weak match (under 30%)', medium: 'Fair match (30–70%)', high: 'Strong match (over 70%)' };
const CONFIDENCE_BAR: Record<string, string> = { low: 'bg-error-500', medium: 'bg-warning-500', high: 'bg-success' };
const CONFIDENCE_DOT: Record<string, string> = { low: 'bg-error-500', medium: 'bg-warning-500', high: 'bg-success' };
const pct = (v: number) => Math.round((v ?? 0) * ((v ?? 1) <= 1 ? 100 : 1));

function formatDate(iso: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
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
  const navigate = useNavigate();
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

    // fe1553: ok + non-JSON body must land in the section error,
    // not reject unhandled (SyntaxError snippet in console, loading
    // never settles).
    const overviewBody = overviewRes.status === 'fulfilled' && overviewRes.value.ok
      ? await overviewRes.value.json().catch(() => null) : null;
    if (overviewBody) {
      setOverview(overviewBody);
    } else {
      setOverview(null);
      nextErrors.overview = 'These totals could not be loaded, so they are unavailable — not zero.';
    }

    const distBody = distRes.status === 'fulfilled' && distRes.value.ok
      ? await distRes.value.json().catch(() => null) : null;
    if (distBody) {
      setDistribution(distBody.distribution || []);
    } else {
      setDistribution([]);
      nextErrors.distribution = 'How well answers matched could not be loaded.';
    }

    const docsBody = docsRes.status === 'fulfilled' && docsRes.value.ok
      ? await docsRes.value.json().catch(() => null) : null;
    if (docsBody) {
      const sorted = (docsBody.documents || []).sort((a: TopDocument, b: TopDocument) => b.citationCount - a.citationCount);
      setTopDocs(sorted);
    } else {
      setTopDocs([]);
      nextErrors.documents = 'Documents used most could not be loaded.';
    }

    setErrors(nextErrors);
    setLoading(false);
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const avgConfidence = overview && overview.averageConfidence != null
    ? pct(overview.averageConfidence) : null;
  const distributionTotal = distribution.reduce((sum, b) => sum + (b.count ?? 0), 0);
  const allEmpty = !loading && !errors.overview && !errors.distribution && !errors.documents
    && (overview?.totalCitations ?? 0) === 0 && distribution.length === 0 && topDocs.length === 0;

  return (
    <DashboardLayout>
      <PageHead
        title="Where answers came from"
        sub="Which of your business-info documents your agent quoted when answering visitors."
        actions={
          <DashButton variant="ghost" onClick={loadData} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </DashButton>
        }
      />

      <div className="space-y-6">
        {loading ? (
          <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-3" aria-label="Loading answer sources">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-36 animate-pulse rounded-2xl border border-hairline bg-surface" />
            ))}
          </div>
        ) : allEmpty ? (
          <EmptyState
            icon={<Quote className="size-6" />}
            title="No answers quoted yet"
            body="When your agent answers from your business info, the documents it quoted will appear here. Adding clear business info helps it answer more questions."
            actions={
              <>
                <DashButton onClick={() => navigate('/dashboard/knowledge')}>
                  Review business info
                </DashButton>
                <DashButton variant="ghost" onClick={loadData}>
                  <RefreshCw className="size-4" /> Refresh
                </DashButton>
              </>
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
                  label="Answers quoted"
                  value={String(overview?.totalCitations ?? '—')}
                  hint="Across all conversations"
                />
                <StatCard
                  icon={<FileText className="size-4" />}
                  label="Documents used"
                  value={String(overview?.uniqueDocuments ?? '—')}
                  hint="Business-info documents quoted"
                />
                <StatCard
                  icon={<Gauge className="size-4" />}
                  label="Average match strength"
                  value={avgConfidence === null ? '—' : `${avgConfidence}%`}
                  hint={avgConfidence === null ? 'Not measured yet' : 'How closely quoted text matched the question'}
                />
              </div>
            )}

            <Panel>
              <h2 className="text-lg font-bold tracking-tight">How well answers matched</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                How closely the quoted text matched each question, grouped by each
                document's average match. Many weak matches usually
                mean your business info is missing something visitors ask about.
              </p>
              <div className="mt-5">
                {errors.distribution ? (
                  <SectionError message={errors.distribution} onRetry={loadData} />
                ) : distribution.length === 0 || distributionTotal === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    Nothing here yet — this appears once your agent quotes your business info in answers.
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
                            aria-hidden
                            className={`h-full ${CONFIDENCE_BAR[label]} motion-safe:transition-all motion-safe:duration-500`}
                            style={{ width: `${progressAttrs(share, 100, undefined, true).pct ?? 0}%` }}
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
                              {count.toLocaleString('en-US')} {count === 1 ? 'answer' : 'answers'} quoted
                              {typeof bucket?.documents === 'number'
                                ? ` from ${bucket.documents.toLocaleString('en-US')} ${bucket.documents === 1 ? 'document' : 'documents'}`
                                : ''} · {share}%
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
              <h2 className="text-lg font-bold tracking-tight">Documents used most</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                The documents your agent uses most. Keep these accurate and up to date first.
              </p>
              <div className="mt-5">
                {errors.documents ? (
                  <SectionError message={errors.documents} onRetry={loadData} />
                ) : topDocs.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    No documents quoted yet — they will appear here as your agent answers from your business info.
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
                              <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Times quoted</dt>
                              <dd className="mt-0.5 text-sm font-bold tabular-nums">{doc.citationCount}</dd>
                            </div>
                            <div>
                              <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Match</dt>
                              <dd className={`mt-0.5 text-sm font-bold tabular-nums ${confidenceTextClass(pct(doc.avgConfidence))}`}>
                                {pct(doc.avgConfidence)}%
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Last used</dt>
                              <dd className="mt-0.5 text-sm tabular-nums text-muted-foreground">{formatDate(doc.lastCited)}</dd>
                            </div>
                          </dl>
                        </li>
                      ))}
                    </ul>
                    {/* Table on wider screens */}
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full text-sm">
                        <caption className="sr-only">Documents ranked by how often they were quoted in answers</caption>
                        <thead>
                          <tr className="border-b border-hairline">
                            <th scope="col" className="py-2 pr-4 text-left font-medium text-muted-foreground">Document</th>
                            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">Times quoted</th>
                            <th scope="col" className="px-4 py-2 text-right font-medium text-muted-foreground">Match</th>
                            <th scope="col" className="py-2 pl-4 text-right font-medium text-muted-foreground">Last used</th>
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
