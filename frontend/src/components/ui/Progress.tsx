import { cn } from '../../utils/cn';
import { progressAttrs } from '../../hooks/progressCore';

export interface ProgressProps {
  /** 0..max for determinate; negative/non-finite = indeterminate. */
  value: number;
  max?: number;
  variant?: 'default' | 'success' | 'warning' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
  /** Accessible name, e.g. "Uploading report.pdf". Falls back to "Progress". */
  label?: string;
  /** Purely visual (e.g. inside a button whose text already says it). */
  decorative?: boolean;
  className?: string;
}

const variantStyles = {
  default: 'bg-[var(--color-accent-600)]',
  success: 'bg-[var(--color-success-500)]',
  warning: 'bg-[var(--color-warning-500)]',
  danger: 'bg-[var(--color-error-500)]'
};

const sizeStyles = { sm: 'h-1.5', md: 'h-2.5', lg: 'h-4' };

export function Progress({ value, max = 100, variant = 'default', size = 'md', showLabel, label, decorative, className }: ProgressProps) {
  const { indeterminate, pct, attrs } = progressAttrs(value, max, label, decorative);
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div className={cn('flex-1 bg-[var(--color-neutral-50)] rounded-full overflow-hidden', sizeStyles[size])} {...attrs}>
        <div
          className={cn(
            'h-full rounded-full motion-safe:transition-all motion-safe:duration-300',
            variantStyles[variant],
            // Indeterminate used to render an empty 0% bar (looks stuck);
            // a partial pulsing bar says "working, amount unknown".
            indeterminate && 'w-2/5 motion-safe:animate-pulse'
          )}
          style={indeterminate ? undefined : { width: `${pct}%` }}
        />
      </div>
      {showLabel && !indeterminate && pct !== null && <span className="text-sm text-[var(--color-neutral-500)] shrink-0">{Math.round(pct)}%</span>}
    </div>
  );
}
