import type { ReactNode } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';

/**
 * Command Centre reference head (2027-01-02 unification): every
 * dashboard section opens with the same dark-green banner hero as
 * the Command Centre live-agent banner — lime eyebrow/stats, white
 * title, pill actions. `variant="plain"` is only for the Command
 * Centre itself, which already carries that banner. Stats are
 * optional and must be real measured values, never decoration.
 */
export function PageHead({
  title,
  sub,
  eyebrow,
  actions,
  stats,
  variant = 'banner',
}: {
  title: string;
  sub?: string;
  eyebrow?: string;
  actions?: ReactNode;
  stats?: { value: string; label: string }[];
  variant?: 'banner' | 'plain';
}) {
  if (variant === 'plain') {
    return (
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 sm:mb-5">
        <div className="min-w-0">
          {eyebrow ? <p className="eyebrow mb-1.5">{eyebrow}</p> : null}
          <h1 className="text-2xl font-bold leading-tight tracking-tight sm:text-3xl">{title}</h1>
          {sub ? <p className="mt-1 text-sm text-muted-foreground">{sub}</p> : null}
        </div>
        {actions ? <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto [&>*]:min-h-11">{actions}</div> : null}
      </div>
    );
  }
  return (
    <div className="mb-4 rounded-3xl bg-[var(--dash-banner)] p-5 text-white shadow-soft sm:mb-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-64">
          {eyebrow ? <p className="mb-1 text-[11px] font-bold uppercase tracking-[0.18em] text-[var(--dash-lime)]">{eyebrow}</p> : null}
          <h1 className="text-2xl font-bold leading-tight tracking-tight sm:text-3xl">{title}</h1>
          {sub ? <p className="mt-1 text-sm text-white/80">{sub}</p> : null}
        </div>
        {stats && stats.length > 0 ? (
          <dl className="flex flex-wrap items-center gap-x-8 gap-y-3">
            {stats.map((s) => (
              <div key={s.label}>
                <dd className="font-display text-2xl font-bold tabular-nums tracking-tight text-[var(--dash-lime)]">{s.value}</dd>
                <dt className="text-xs text-white/70">{s.label}</dt>
              </div>
            ))}
          </dl>
        ) : null}
        {actions ? <div className="banner-head-actions flex w-full flex-wrap items-center gap-2 sm:w-auto [&>*]:min-h-11">{actions}</div> : null}
      </div>
    </div>
  );
}

/** Alias naming the reference pattern explicitly for new sections. */
export const BannerHead = PageHead;

export type DashButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const BUTTON_VARIANTS: Record<DashButtonVariant, string> = {
  primary:
    'bg-primary text-primary-foreground shadow-soft hover:-translate-y-0.5 hover:shadow-lift active:translate-y-0',
  secondary:
    'border border-hairline bg-surface-2 text-foreground hover:border-foreground/25 hover:bg-ember-soft',
  ghost:
    'border border-hairline bg-surface text-foreground hover:border-foreground/25 hover:bg-surface-2/60',
  danger:
    'bg-destructive text-destructive-foreground shadow-soft hover:-translate-y-0.5 hover:shadow-lift hover:brightness-105 active:translate-y-0',
};

export function DashButton({
  children,
  variant = 'primary',
  size = 'md',
  onClick,
  className = '',
  disabled = false,
  type = 'button',
  title,
  ariaLabel,
  ariaPressed,
  loading = false,
}: {
  children: ReactNode;
  variant?: DashButtonVariant;
  size?: 'md' | 'sm';
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
  ariaLabel?: string;
  ariaPressed?: boolean;
  loading?: boolean;
}) {
  const sizing =
    size === 'sm'
      ? 'min-h-11 gap-1.5 px-3.5 text-[13px]'
      : 'min-h-11 gap-2 px-4 text-sm sm:px-5';
  return (
    <button
      type={type}
      onClick={disabled || loading ? undefined : onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      title={title}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      aria-disabled={disabled || undefined}
      className={`inline-flex items-center justify-center rounded-full font-semibold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${sizing} ${BUTTON_VARIANTS[variant]} ${
        disabled || loading ? 'pointer-events-none cursor-not-allowed opacity-60' : ''
      } ${className}`}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export type PanelVariant = 'default' | 'flat' | 'accent' | 'danger';

const PANEL_VARIANTS: Record<PanelVariant, string> = {
  default: 'border-hairline bg-surface shadow-soft',
  flat: 'border-hairline bg-surface-2/50',
  accent: 'border-primary/25 bg-ember-soft/60',
  danger: 'border-destructive/25 bg-destructive/[0.05]',
};

export function Panel({
  children,
  className = '',
  variant = 'default',
  padding = 'md',
}: {
  children: ReactNode;
  className?: string;
  variant?: PanelVariant;
  padding?: 'none' | 'sm' | 'md';
}) {
  const pad =
    padding === 'none' ? '' : padding === 'sm' ? 'p-5' : 'p-5 sm:p-6';
  return (
    <div
      className={`min-w-0 rounded-3xl border ${PANEL_VARIANTS[variant]} ${pad} ${className}`}
    >
      {children}
    </div>
  );
}

export function PanelHead({
  title,
  sub,
  icon,
  actions,
  className = '',
}: {
  title: string;
  sub?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mb-4 flex flex-wrap items-start justify-between gap-3 ${className}`}>
      <div className="flex min-w-0 items-start gap-3">
        {icon ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-ember-soft text-primary">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold tracking-tight">{title}</h2>
          {sub ? <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton ${className}`} />;
}

export function ErrorBanner({
  message,
  title,
  onRetry,
  retryLabel = 'Retry',
  className = '',
}: {
  message: string;
  title?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center gap-3 rounded-3xl border border-destructive/25 bg-destructive/[0.05] px-5 py-4 ${className}`}
    >
      <AlertCircle className="size-5 shrink-0 text-destructive" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title ? <p className="text-sm font-semibold text-foreground">{title}</p> : null}
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry ? (
        <DashButton variant="secondary" size="sm" onClick={onRetry}>
          <RefreshCw className="size-3.5" aria-hidden="true" /> {retryLabel}
        </DashButton>
      ) : null}
    </div>
  );
}

export type ChipTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';

const CHIP_TONES: Record<ChipTone, string> = {
  neutral: 'border-hairline bg-surface-2/70 text-muted-foreground',
  primary: 'border-primary/25 bg-ember-soft text-foreground',
  success: 'border-success/30 bg-success/10 text-foreground',
  warning: 'border-warning/35 bg-warning/10 text-foreground',
  danger: 'border-destructive/30 bg-destructive/10 text-foreground',
};

export function Chip({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: ReactNode;
  tone?: ChipTone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${CHIP_TONES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatCard({
  icon,
  label,
  value,
  hint,
  help,
  onClick,
  ariaLabel,
  children,
}: {
  icon?: ReactNode;
  label: string;
  value: string;
  hint?: string;
  /** One plain sentence saying what this number means for the owner. */
  help?: string;
  onClick?: () => void;
  ariaLabel?: string;
  children?: ReactNode;
}) {
  // Command Centre KPI card: label first, big tabular value, plain
  // sub-line. Big on mobile (p-5, text-3xl) like the home cards.
  const body = (
    <>
      <span className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-medium text-muted-foreground">{label}</span>
        {icon ? (
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-ember-soft text-primary">
            {icon}
          </span>
        ) : null}
      </span>
      <span className="mt-1 block break-words font-display text-3xl font-bold tabular-nums tracking-tight sm:text-4xl">{value}</span>
      {hint ? <span className="mt-1 block text-xs text-muted-foreground">{hint}</span> : null}
      {help ? <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">{help}</span> : null}
      {children}
    </>
  );
  const base =
    'min-w-0 rounded-3xl border border-hairline bg-surface p-5 text-start shadow-soft';
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel || `${label}: ${value}`}
        className={`${base} w-full transition duration-200 hover:-translate-y-0.5 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background`}
      >
        {body}
      </button>
    );
  }
  return <div className={base}>{body}</div>;
}

export function EmptyState({
  icon,
  title,
  body,
  actions,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  actions?: ReactNode;
}) {
  return (
    <div className="aurora relative overflow-hidden rounded-3xl border border-hairline bg-surface px-5 py-10 text-center shadow-soft sm:px-6 sm:py-12">
      <div className="aurora-layer opacity-60" />
      <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-ember-soft text-primary">
        {icon}
      </span>
      <h2 className="mt-5 text-xl font-bold tracking-tight">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">{body}</p>
      {actions ? (
        <div className="mt-6 flex flex-wrap justify-center gap-3">{actions}</div>
      ) : null}
    </div>
  );
}
