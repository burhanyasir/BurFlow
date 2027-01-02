import { type ReactNode, type HTMLAttributes } from 'react';
import { cn } from '../../utils/cn';

export interface ActivityItem {
  id: string;
  icon?: ReactNode;
  title: string;
  description?: string;
  timestamp: string | Date;
  href?: string;
  onClick?: () => void;
  variant?: 'default' | 'success' | 'warning' | 'error';
}

export interface DashboardActivityPanelProps extends HTMLAttributes<HTMLDivElement> {
  items: ActivityItem[];
  title?: string;
  maxItems?: number;
  loading?: boolean;
  emptyState?: ReactNode;
  onViewAll?: () => void;
}

const dotColors = {
  default: 'bg-muted-foreground',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-destructive',
};

export function DashboardActivityPanel({
  items, title, maxItems = 10, loading, emptyState, onViewAll, className, ...props
}: DashboardActivityPanelProps) {
  const displayItems = items.slice(0, maxItems);

  return (
    <div className={cn('rounded-3xl border border-hairline bg-surface shadow-soft p-5', className)} {...props}>
      {title && (
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-semibold tracking-tight text-foreground">{title}</h3>
          {onViewAll && items.length > maxItems && (
            <button type="button" onClick={onViewAll} className="inline-flex min-h-6 items-center rounded text-xs text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              View all
            </button>
          )}
        </div>
      )}
      {loading ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-start gap-3">
              <div className="skeleton h-6 w-6 shrink-0 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <div className="skeleton h-3 w-3/4" />
                <div className="skeleton h-2 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : displayItems.length === 0 ? (
        emptyState || (
          <div className="flex h-24 items-center justify-center">
            <p className="text-sm text-muted-foreground">No recent activity</p>
          </div>
        )
      ) : (
        <div className="space-y-0">
          {displayItems.map((item, i) => {
            // Actionable rows are real controls (keyboard + AT name/role,
            // visible focus); a plain div only when the row does nothing.
            const RowTag = item.onClick ? 'button' : item.href ? 'a' : 'div';
            return (
            <RowTag
              key={item.id}
              {...(item.onClick
                ? { type: 'button' as const, onClick: item.onClick }
                : item.href
                  ? { href: item.href }
                  : {})}
              className={cn(
                'flex w-full items-start gap-3 py-2.5 text-start transition',
                i < displayItems.length - 1 && 'border-b border-hairline',
                (item.onClick || item.href) && 'cursor-pointer hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              )}
            >
              {item.icon ? (
                <span aria-hidden="true" className="shrink-0">{item.icon}</span>
              ) : (
                <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', dotColors[item.variant || 'default'])} aria-hidden="true" />
              )}
              <span className="flex-1 min-w-0">
                <span className="block text-sm text-foreground/90">{item.title}</span>
                {item.description && <span className="mt-0.5 block text-xs text-muted-foreground">{item.description}</span>}
              </span>
              <time className="shrink-0 text-xs text-muted-foreground">
                {typeof item.timestamp === 'string' ? item.timestamp : item.timestamp.toLocaleDateString()}
              </time>
            </RowTag>
            );
          })}
        </div>
      )}
    </div>
  );
}
