import type { ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

export function PageHead({
  title,
  sub,
  eyebrow,
  actions,
}: {
  title: string;
  sub?: string;
  eyebrow?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3 sm:mb-8 sm:gap-4">
      <div className="min-w-0">
        {eyebrow ? <p className="eyebrow mb-1.5">{eyebrow}</p> : null}
        <h1 className="text-[1.65rem] font-bold leading-tight tracking-tight sm:text-2xl md:text-3xl">{title}</h1>
        {sub ? <p className="mt-1.5 text-sm text-muted-foreground">{sub}</p> : null}
      </div>
      {actions ? <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto [&>*]:min-h-11">{actions}</div> : null}
    </div>
  );
}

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
}) {
  const sizing =
    size === 'sm'
      ? 'min-h-11 gap-1.5 px-3.5 text-[13px]'
      : 'min-h-11 gap-2 px-4 text-sm sm:px-5';
  return (
    <button
      type={type}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      aria-disabled={disabled || undefined}
      className={`inline-flex items-center justify-center rounded-full font-semibold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${sizing} ${BUTTON_VARIANTS[variant]} ${
        disabled ? 'pointer-events-none cursor-not-allowed opacity-60' : ''
      } ${className}`}
    >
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
    padding === 'none' ? '' : padding === 'sm' ? 'p-4 sm:p-5' : 'p-4 sm:p-6 md:p-8';
  return (
    <div
      className={`min-w-0 rounded-2xl border sm:rounded-3xl ${PANEL_VARIANTS[variant]} ${pad} ${className}`}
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
          <h2 className="text-base font-bold tracking-tight sm:text-lg">{title}</h2>
          {sub ? <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p> : null}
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
      className={`flex flex-wrap items-center gap-3 rounded-2xl border border-destructive/25 bg-destructive/[0.05] px-4 py-3.5 ${className}`}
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
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
  /** One plain sentence saying what this number means for the owner. */
  help?: string;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const body = (
    <>
      <span className="grid size-8 place-items-center rounded-xl bg-ember-soft text-primary sm:size-9">
        {icon}
      </span>
      <p className="mt-3 break-words font-display text-2xl font-bold tabular-nums tracking-tight sm:mt-4 sm:text-3xl">{value}</p>
      <p className="mt-1 text-[13px] leading-snug text-muted-foreground sm:text-sm">{label}</p>
      {hint ? <p className="mt-2 text-xs text-muted-foreground">{hint}</p> : null}
      {help ? <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{help}</p> : null}
    </>
  );
  const base =
    'min-w-0 rounded-2xl border border-hairline bg-surface p-4 shadow-soft sm:p-5';
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel || `${label}: ${value}`}
        className={`${base} w-full text-left transition duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background`}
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
    <div className="aurora relative overflow-hidden rounded-3xl border border-hairline bg-surface px-4 py-10 text-center shadow-soft sm:px-6 sm:py-16">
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
