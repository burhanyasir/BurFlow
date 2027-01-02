import { type HTMLAttributes } from 'react';
import { cn } from '../../../utils/cn';
import { DashboardChartCard } from '../DashboardChartCard';
import { AlertCircle, Lightbulb, ArrowRight } from 'lucide-react';

export interface Recommendation {
  id: string;
  message: string;
  href?: string;
  onClick?: () => void;
  severity: 'info' | 'warning' | 'error';
}

export interface DashboardRecommendationsSectionProps extends HTMLAttributes<HTMLDivElement> {
  recommendations: Recommendation[];
  loading?: boolean;
  empty?: boolean;
}

const severityMeta = {
  info: { icon: Lightbulb, border: 'border-border', bg: 'bg-surface-2/50', dot: 'bg-primary' },
  warning: { icon: AlertCircle, border: 'border-warning/20', bg: 'bg-warning/[0.04]', dot: 'bg-warning' },
  error: { icon: AlertCircle, border: 'border-destructive/20', bg: 'bg-destructive/[0.04]', dot: 'bg-destructive' },
};

export function DashboardRecommendationsSection({ recommendations, loading, empty, className, ...props }: DashboardRecommendationsSectionProps) {
  return (
    <DashboardChartCard title="Recommendations" subtitle={loading ? undefined : `${recommendations.length} active`} loading={loading} empty={empty} className={cn('h-full', className)} {...props}>
      {recommendations.length === 0 ? (
        <div className="flex h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Lightbulb className="h-4 w-4" /> All clear
        </div>
      ) : (
        <div className="space-y-2">
          {recommendations.map((r) => {
            const meta = severityMeta[r.severity];
            // Actionable rows are real controls (keyboard + AT name/role);
            // a plain div only when the row does nothing.
            const RowTag = r.onClick ? 'button' : r.href ? 'a' : 'div';
            return (
              <RowTag
                key={r.id}
                {...(r.onClick
                  ? { type: 'button' as const, onClick: r.onClick }
                  : r.href
                    ? { href: r.href }
                    : {})}
                className={cn(
                  'group flex w-full items-center gap-3 rounded-xl border p-3 text-start transition',
                  meta.border, meta.bg,
                  (r.onClick || r.href) && 'cursor-pointer hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                )}
              >
                <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', meta.dot)} />
                <span className="flex-1 text-sm text-foreground/80">
                  <span className="sr-only">{r.severity}: </span>
                  {r.message}
                </span>
                {(r.onClick || r.href) && (
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100" />
                )}
              </RowTag>
            );
          })}
        </div>
      )}
    </DashboardChartCard>
  );
}
