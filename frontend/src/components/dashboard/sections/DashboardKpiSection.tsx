import { type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../../utils/cn';
import { DashboardMetricGrid } from '../DashboardMetricGrid';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';

export interface MetricCardData {
  id: string;
  icon?: ReactNode;
  label: string;
  value: string | number;
  trend?: { value: number; direction: 'up' | 'down' | 'neutral' };
  variant?: 'default' | 'success' | 'warning' | 'error';
  onClick?: () => void;
}

export interface DashboardKpiSectionProps extends HTMLAttributes<HTMLDivElement> {
  metrics: MetricCardData[];
  columns?: 2 | 3 | 4 | 5 | 6;
  loading?: boolean;
}

function KpiCardSkeleton() {
  return (
    <div className="rounded-3xl border border-hairline bg-surface shadow-soft p-5 space-y-3">
      <div className="skeleton h-9 w-9 rounded-xl" />
      <div className="skeleton h-8 w-24" />
      <div className="skeleton h-3 w-20" />
    </div>
  );
}

export function DashboardKpiSection({ metrics, columns = 4, loading, className, ...props }: DashboardKpiSectionProps) {
  if (loading) {
    return (
      <DashboardMetricGrid columns={columns} className={className} {...props}>
        {Array.from({ length: columns }).map((_, i) => <KpiCardSkeleton key={i} />)}
      </DashboardMetricGrid>
    );
  }

  return (
    <DashboardMetricGrid columns={columns} className={className} {...props}>
      {metrics.map((m) => {
        const variantStyles = {
          default: 'bg-ember-soft text-primary',
          success: 'bg-success/[0.1] text-success',
          warning: 'bg-warning/[0.14] text-warning-600',
          error: 'bg-destructive/[0.1] text-destructive',
        };
        const TrendIcon = m.trend?.direction === 'up' ? TrendingUp : m.trend?.direction === 'down' ? TrendingDown : Minus;
        const trendColor = m.trend?.direction === 'up'
          ? 'text-success'
          : m.trend?.direction === 'down'
          ? 'text-destructive'
          : 'text-muted-foreground';
        const CardTag = m.onClick ? 'button' : 'div';
        return (
          <CardTag
            key={m.id}
            {...(m.onClick ? { type: 'button' as const, onClick: m.onClick, 'aria-label': `${m.label}: ${m.value}${m.trend ? `, trend ${m.trend.direction} ${m.trend.value}%` : ''}` } : {})}
            className={cn(
              'w-full rounded-3xl border border-hairline bg-surface shadow-soft p-5 text-start transition duration-200',
              m.onClick && 'cursor-pointer hover:-translate-y-0.5 hover:border-border-strong hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            )}
          >
            <div className="flex items-start justify-between">
              <div className={cn('flex h-9 w-9 items-center justify-center rounded-xl text-base', variantStyles[m.variant || 'default'])}>
                {m.icon}
              </div>
              {m.trend && (
                <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium', trendColor)}>
                  <TrendIcon className="h-3 w-3" aria-hidden="true" /> {m.trend.value}%
                </span>
              )}
            </div>
            <span className="mt-3 block text-2xl font-bold text-foreground tabular-nums">{m.value}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{m.label}</span>
          </CardTag>
        );
      })}
    </DashboardMetricGrid>
  );
}
