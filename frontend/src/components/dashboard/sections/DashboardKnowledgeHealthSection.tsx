import { type HTMLAttributes } from 'react';
import { cn } from '../../../utils/cn';
import { DashboardChartCard } from '../DashboardChartCard';
import { DashboardEmptyState } from '../DashboardEmptyState';
import { Book, CheckCircle, XCircle, Clock } from 'lucide-react';
import { progressAttrs } from '../../../hooks/progressCore';

export interface KnowledgeSource {
  name: string;
  // Absent when the API does not report citations — never invent 0.
  citationCount?: number;
  status: 'indexed' | 'failed' | 'processing';
}

export interface DashboardKnowledgeHealthSectionProps extends HTMLAttributes<HTMLDivElement> {
  sources: KnowledgeSource[];
  // null = monitoring data unavailable (distinct from a real 0 docs).
  totalDocs: number | null;
  indexedDocs: number | null;
  failedDocs?: number | null;
  coverage: number | null;
  loading?: boolean;
  empty?: boolean;
  onSourceClick?: (source: KnowledgeSource) => void;
}

const statusMeta = {
  indexed: { icon: CheckCircle, color: 'text-success', label: 'Indexed' },
  failed: { icon: XCircle, color: 'text-destructive', label: 'Failed' },
  processing: { icon: Clock, color: 'text-warning', label: 'Processing' },
};

export function DashboardKnowledgeHealthSection({
  sources, totalDocs, indexedDocs, failedDocs, coverage, loading, empty, onSourceClick, className, ...props
}: DashboardKnowledgeHealthSectionProps) {
  // Label + docs count + % subtitle are adjacent text; bar decorative,
  // unknown coverage => no fake 0% fill.
  const coverageBar = progressAttrs(coverage ?? -1, 100, undefined, true);
  return (
    <DashboardChartCard title="Knowledge Health" subtitle={coverage === null ? 'Coverage unavailable' : `${coverage}% coverage`} loading={loading} empty={empty} className={cn('h-full', className)} {...props}>
      {totalDocs === null ? (
        <DashboardEmptyState
          title="Knowledge data unavailable"
          description="Document counts could not be loaded, so coverage is not shown rather than guessed."
          icon={<Book className="h-6 w-6 text-muted-foreground" />}
        />
      ) : totalDocs === 0 ? (
        <DashboardEmptyState
          title="No documents yet"
          description="Upload documents to start building your knowledge base."
          icon={<Book className="h-6 w-6 text-muted-foreground" />}
        />
      ) : (
        <div className="space-y-3">
          {/* Coverage bar */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Indexing progress</span>
              <span className={cn('font-medium tabular-nums', coverage !== null && coverage >= 80 ? 'text-success' : coverage !== null && coverage >= 50 ? 'text-warning' : 'text-destructive')}>
                {indexedDocs ?? '\u2014'}/{totalDocs} docs
              </span>
            </div>
            <div aria-hidden className="h-2 overflow-hidden rounded-full bg-surface-2">
              {coverageBar.pct !== null && (
                <div
                  className={cn(
                    'h-full rounded-full motion-safe:transition-all motion-safe:duration-500',
                    coverage !== null && coverage >= 80 ? 'bg-success' : coverage !== null && coverage >= 50 ? 'bg-warning' : 'bg-destructive',
                  )}
                  style={{ width: `${coverageBar.pct}%` }}
                />
              )}
            </div>
          </div>

          {/* Source list */}
          <div className="space-y-1">
            {sources.map((s, i) => {
              const meta = statusMeta[s.status];
              const Icon = meta.icon;
              // Real button when clickable (keyboard + AT name/role);
              // plain div when there is no handler.
              const RowTag = onSourceClick ? 'button' : 'div';
              return (
                <RowTag
                  key={`${s.name}-${i}`}
                  {...(onSourceClick ? { type: 'button' as const, onClick: () => onSourceClick?.(s) } : {})}
                  className={cn(
                    'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition',
                    onSourceClick && 'cursor-pointer hover:bg-surface-2/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon aria-hidden="true" className={cn('h-3.5 w-3.5 shrink-0', meta.color)} />
                    <span className="text-sm text-foreground/80 truncate">{s.name}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{s.citationCount === undefined ? meta.label : `${s.citationCount} citation${s.citationCount !== 1 ? 's' : ''}`}</span>
                </RowTag>
              );
            })}
          </div>

          {failedDocs != null && failedDocs > 0 && (
            <p className="text-xs text-destructive/80">{failedDocs} document{failedDocs !== 1 ? 's' : ''} failed to index</p>
          )}
        </div>
      )}
    </DashboardChartCard>
  );
}
