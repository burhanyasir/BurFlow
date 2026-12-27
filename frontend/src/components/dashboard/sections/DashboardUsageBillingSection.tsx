import { type HTMLAttributes } from 'react';
import { cn } from '../../../utils/cn';
import { DashboardChartCard } from '../DashboardChartCard';
import { Zap, BarChart3, CalendarDays } from 'lucide-react';
import { progressAttrs } from '../../../hooks/progressCore';

export interface PlanInfo {
  // null = billing data unavailable; render "—", never a fake
  // "Free" plan or 0/0 usage.
  name: string | null;
  onTrial?: boolean;
  usageThisMonth: number | null;
  usageLimit: number | null;
  periodStart?: string;
  periodEnd?: string;
  // Honest billing-state warning (scheduled cancellation, past due,
  // cancelled/expired) — never let those read as plain active.
  notice?: string | null;
}

export interface DashboardUsageBillingSectionProps extends HTMLAttributes<HTMLDivElement> {
  plan: PlanInfo;
  totalConversations?: number;
  avgConfidence?: number;
  resolutionRate?: number;
  loading?: boolean;
  empty?: boolean;
  onUpgrade?: () => void;
  onBilling?: () => void;
}

export function DashboardUsageBillingSection({
  plan, totalConversations, avgConfidence, resolutionRate, loading, empty, onUpgrade, onBilling, className, ...props
}: DashboardUsageBillingSectionProps) {
  const usagePct = plan.usageThisMonth !== null && plan.usageLimit !== null && plan.usageLimit > 0
    ? Math.round((plan.usageThisMonth / plan.usageLimit) * 100)
    : null;
  // Label + x/y + % text adjacent; bar decorative, unknown => no fill.
  const usageBar = progressAttrs(usagePct ?? -1, 100, undefined, true);

  return (
    <DashboardChartCard title="Usage & Billing" subtitle={plan.name ?? 'Plan unavailable'} loading={loading} empty={empty} className={cn('h-full', className)} {...props}>
      <div className="space-y-4">
        {plan.notice && (
          <p role="alert" className="rounded-xl bg-warning/10 px-3 py-2 text-xs font-medium text-warning">
            {plan.notice}
          </p>
        )}
        {(plan.periodStart || plan.periodEnd) && (
          <p className="text-xs text-muted-foreground">
            Current period
            {plan.periodStart ? ` from ${new Date(plan.periodStart).toLocaleDateString()}` : ''}
            {plan.periodEnd ? ` to ${new Date(plan.periodEnd).toLocaleDateString()}` : ''}
          </p>
        )}
        {/* Usage bar */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              <Zap aria-hidden="true" className="mr-1 inline h-3 w-3" />
              Monthly usage
            </span>
            <span className={cn('font-medium tabular-nums', usagePct !== null && usagePct >= 90 ? 'text-destructive' : usagePct !== null && usagePct >= 75 ? 'text-warning' : 'text-foreground/80')}>
              {plan.usageThisMonth === null || plan.usageLimit === null ? '\u2014' : `${plan.usageThisMonth.toLocaleString()} / ${plan.usageLimit.toLocaleString()}`}
            </span>
          </div>
          <div aria-hidden className="h-2 overflow-hidden rounded-full bg-surface-2">
            {usageBar.pct !== null && (
              <div
                className={cn('h-full rounded-full motion-safe:transition-all motion-safe:duration-500', usagePct !== null && usagePct >= 90 ? 'bg-destructive' : usagePct !== null && usagePct >= 75 ? 'bg-warning' : 'bg-primary')}
                style={{ width: `${usageBar.pct}%` }}
              />
            )}
          </div>
          <p className="mt-1 text-[10px] text-muted-foreground">{usagePct === null ? 'Usage unavailable' : `${usagePct}% consumed${usagePct >= 90 ? ' \u00b7 near limit' : usagePct >= 75 ? ' \u00b7 approaching limit' : ''}`}</p>
        </div>

        {/* Stats grid */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-surface-2/60 p-3 text-center">
            <BarChart3 aria-hidden="true" className="mx-auto mb-1 h-4 w-4 text-muted-foreground" />
            <p className="text-sm font-bold tabular-nums text-foreground">{totalConversations ?? '—'}</p>
            <p className="text-[10px] text-muted-foreground">Conversations</p>
          </div>
          <div className="rounded-xl bg-surface-2/60 p-3 text-center">
            <Zap aria-hidden="true" className="mx-auto mb-1 h-4 w-4 text-muted-foreground" />
            <p className="text-sm font-bold tabular-nums text-foreground">{avgConfidence != null ? `${avgConfidence}%` : '—'}</p>
            <p className="text-[10px] text-muted-foreground">Confidence</p>
          </div>
          <div className="rounded-xl bg-surface-2/60 p-3 text-center">
            <CalendarDays aria-hidden="true" className="mx-auto mb-1 h-4 w-4 text-muted-foreground" />
            <p className="text-sm font-bold tabular-nums text-foreground">{resolutionRate != null ? `${resolutionRate}%` : '—'}</p>
            <p className="text-[10px] text-muted-foreground">Qualification</p>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2">
          {plan.onTrial && onUpgrade && (
            <button type="button" onClick={onUpgrade} className="flex-1 rounded-full bg-primary py-2.5 text-xs font-semibold text-primary-foreground shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring text-center">
              Upgrade plan
            </button>
          )}
          {onBilling && (
            <button type="button" onClick={onBilling} className="flex-1 rounded-xl border border-hairline py-2 text-xs text-foreground transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring text-center">
              View billing
            </button>
          )}
        </div>
      </div>
    </DashboardChartCard>
  );
}
