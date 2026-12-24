import { type HTMLAttributes } from 'react';
import { cn } from '../../../utils/cn';
import { DashboardChartCard } from '../DashboardChartCard';
import { progressAttrs } from '../../../hooks/progressCore';

export interface AiHealthMetric {
  label: string;
  value: number | null;
  max?: number;
  variant: 'success' | 'warning' | 'error' | 'default';
}

export interface DashboardAiHealthSectionProps extends HTMLAttributes<HTMLDivElement> {
  score: number | null;
  metrics?: AiHealthMetric[];
  loading?: boolean;
  empty?: boolean;
}

const variantColors = {
  success: { text: 'text-success', bar: 'bg-success', glow: 'shadow-success/30' },
  warning: { text: 'text-warning', bar: 'bg-warning', glow: 'shadow-warning/30' },
  error: { text: 'text-destructive', bar: 'bg-destructive', glow: 'shadow-destructive/30' },
  default: { text: 'text-muted-foreground', bar: 'bg-muted', glow: 'shadow-muted/30' },
};

// Metric state is colour-coded; sr-only text carries it to AT (1.4.1).
const variantSrText = { success: ' (good)', warning: ' (warning)', error: ' (critical)', default: '' };

const scoreMeta = (s: number) =>
  s >= 70 ? { label: 'Healthy', variant: 'success' as const }
    : s >= 40 ? { label: 'Needs attention', variant: 'warning' as const }
    : { label: 'Critical', variant: 'error' as const };

export function DashboardAiHealthSection({ score, metrics, loading, empty, className, ...props }: DashboardAiHealthSectionProps) {
  // null = nothing measured yet. Render "—", never a fake 0/"Critical".
  const meta = score === null ? { label: 'Not measured yet', variant: 'default' as const } : scoreMeta(score);
  const c = variantColors[meta.variant];
  // Score number + label are adjacent text; ring/bars decorative.
  const ringPct = progressAttrs(score ?? -1, 100, undefined, true).pct ?? 0;

  return (
    <DashboardChartCard title="AI Health" subtitle={loading ? undefined : meta.label} loading={loading} empty={empty} className={cn('h-full', className)} {...props}>
      <div className="flex flex-col items-center py-4">
        {/* Ring gauge */}
        <div className="relative mb-4 flex h-28 w-28 items-center justify-center">
          <svg aria-hidden className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="52" fill="none" stroke="oklch(1 0 0 / 0.06)" strokeWidth="8" />
            <circle
              cx="60" cy="60" r="52" fill="none"
              stroke={c.bar.includes('success') ? 'oklch(0.72 0.1 165)' : c.bar.includes('warning') ? 'oklch(0.78 0.1 80)' : 'oklch(0.58 0.16 25)'}
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray={`${(ringPct / 100) * 326.7} 326.7`}
              className="motion-safe:transition-all motion-safe:duration-1000 motion-safe:ease-out"
            />
          </svg>
          <span className={cn('text-3xl font-bold tabular-nums', c.text)}>
            <span className="sr-only">AI health score: </span>
            <span aria-hidden="true">{score ?? '\u2014'}</span>
            <span className="sr-only">{score === null ? 'not measured yet' : score}</span>
            {score !== null && <span className="sr-only"> out of 100</span>}
          </span>
        </div>

        {/* Sub-metrics */}
        {metrics && metrics.length > 0 && (
          <div className="w-full space-y-2.5">
            {metrics.map((m) => {
              const mc = variantColors[m.variant];
              const bar = progressAttrs(m.value ?? -1, m.max ?? 100, undefined, true);
              return (
                <div key={m.label} className="flex items-center gap-3">
                  <span className="w-24 text-xs text-muted-foreground">{m.label}</span>
                  <div aria-hidden className="flex-1 h-1.5 rounded-full bg-surface-2 overflow-hidden">
                    {bar.pct !== null && (
                      <div
                        className={cn('h-full rounded-full motion-safe:transition-all motion-safe:duration-500', mc.bar)}
                        style={{ width: `${bar.pct}%` }}
                      />
                    )}
                  </div>
                  <span className={cn('w-8 text-right text-xs tabular-nums font-medium', mc.text)}>{m.value === null ? '\u2014' : `${m.value}${m.max ? `/${m.max}` : '%'}`}<span className="sr-only">{variantSrText[m.variant]}</span></span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DashboardChartCard>
  );
}
