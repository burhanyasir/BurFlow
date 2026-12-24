import { type HTMLAttributes, useMemo } from 'react';
import { DashboardChartCard } from '../DashboardChartCard';

export interface DailySeries {
  date: string;
  value: number;
}

export interface DashboardConversationChartSectionProps extends HTMLAttributes<HTMLDivElement> {
  data: DailySeries[];
  label?: string;
  loading?: boolean;
  empty?: boolean;
  height?: number;
  barColor?: string;
}

export function DashboardConversationChartSection({
  data, label = 'Last 7 Days', loading, empty, height = 160, barColor, className, ...props
}: DashboardConversationChartSectionProps) {
  const max = useMemo(() => Math.max(...data.map((d) => d.value), 1), [data]);
  const days = useMemo(() => data.map((d) => new Date(d.date).toLocaleDateString(undefined, { weekday: 'short' })), [data]);
  // aria-label on a plain div is ignored by AT; the chart is one img
  // whose name carries every day/value, columns decorative-hidden.
  const summary = data.length === 0
    ? 'Conversations per day: no data'
    : `Conversations per day: ${data.map((d, i) => `${days[i]} ${d.value}`).join(', ')}`;

  return (
    <DashboardChartCard
      title="Conversations"
      subtitle={label}
      loading={loading}
      empty={empty}
      className={className}
      {...props}
    >
      <div role="img" aria-label={summary} className="flex items-end justify-between gap-1.5" style={{ height }}>
        {data.map((d, i) => (
          <div key={d.date} aria-hidden="true" className="flex flex-1 flex-col items-center gap-1">
            <span className="text-[10px] tabular-nums text-muted-foreground">{d.value}</span>
            <div
              className="w-full rounded-t-md motion-safe:transition-all motion-safe:duration-500"
              style={{
                height: `${(d.value / max) * 100}%`,
                minHeight: d.value > 0 ? '4px' : '0',
                background: barColor || 'linear-gradient(180deg, var(--primary), color-mix(in oklab, var(--primary) 45%, transparent))',
              }}
            />
            <span className="text-[10px] text-muted-foreground/60">{days[i]}</span>
          </div>
        ))}
      </div>
    </DashboardChartCard>
  );
}
