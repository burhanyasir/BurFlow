import type { ReactNode } from 'react';

export function PageHead({
  title,
  sub,
  actions,
}: {
  title: string;
  sub: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3 sm:mb-8 sm:gap-4">
      <div className="min-w-0">
        <h1 className="text-[1.65rem] font-bold leading-tight tracking-tight sm:text-2xl md:text-3xl">{title}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">{sub}</p>
      </div>
      {actions ? <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto [&>*]:min-h-11">{actions}</div> : null}
    </div>
  );
}

export function DashButton({
  children,
  variant = 'primary',
  onClick,
  className = '',
  disabled = false,
  type = 'button',
  title,
}: {
  children: ReactNode;
  variant?: 'primary' | 'ghost';
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
}) {
  const styles =
    variant === 'primary'
      ? 'bg-primary text-primary-foreground shadow-soft hover:-translate-y-0.5 hover:shadow-lift'
      : 'border border-hairline bg-surface text-foreground hover:border-foreground/25';
  return (
    <button
      type={type}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      title={title}
      aria-disabled={disabled || undefined}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold sm:px-5 transition-all duration-200 ${styles} ${
        disabled ? 'pointer-events-none cursor-not-allowed opacity-60' : ''
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function Panel({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`min-w-0 rounded-2xl border border-hairline bg-surface p-4 shadow-soft sm:rounded-3xl sm:p-6 md:p-8 ${className}`}
    >
      {children}
    </div>
  );
}

export function StatCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-2xl border border-hairline bg-surface p-4 shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift sm:p-5">
      <span className="grid size-8 place-items-center rounded-xl bg-ember-soft text-primary sm:size-9">
        {icon}
      </span>
      <p className="mt-3 break-words font-display text-2xl font-bold tracking-tight sm:mt-4 sm:text-3xl">{value}</p>
      <p className="mt-1 text-[13px] leading-snug text-muted-foreground sm:text-sm">{label}</p>
      {hint ? <p className="mt-2 text-xs text-muted-foreground/80">{hint}</p> : null}
    </div>
  );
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
