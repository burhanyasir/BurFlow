import { type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles } from 'lucide-react';

/**
 * Shared auth form style (dash tokens, pill shape like the dashboard
 * and widget editor). Every auth page uses these instead of its own
 * neutral/accent palette so login, signup, reset, verify and invite
 * cannot drift apart again. Logical properties only (pe-/end-) so
 * the password eye button mirrors in RTL.
 */
export const authInputClass =
  'min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm text-foreground placeholder:text-muted-foreground outline-none transition hover:border-foreground/25 focus:border-primary/40 focus:ring-2 focus:ring-ring';
export const authInputWithEyeClass = `${authInputClass} pe-11`;
export const authEyeButtonClass =
  'absolute end-2.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
export const authButtonClass =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-60';
export const authLabelClass = 'block text-sm font-medium text-foreground';
export const authLinkClass = 'font-semibold text-primary transition hover:underline';
export const authAlertClass =
  'rounded-3xl border border-destructive/25 bg-destructive/[0.05] px-4 py-3 text-sm text-foreground';

const trustItems = [
  { label: 'Workspace', desc: 'Access controls' },
  { label: 'Tenant', desc: 'Data isolation' },
  { label: 'Answers', desc: 'Grounded in your content' },
];

export function AuthLayout({
  children,
  title,
  subtitle,
  showTrustBadges = false,
  wide = false,
}: {
  children: ReactNode;
  title: string;
  subtitle?: string;
  showTrustBadges?: boolean;
  /** Wider card for text-heavy pages (invite acceptance). */
  wide?: boolean;
}) {
  return (
    <div className="auth-shell flex min-h-dvh flex-col items-center justify-center bg-[var(--dash-cream)] px-4 py-12">
      <div className={`w-full ${wide ? 'max-w-lg' : 'max-w-sm'}`}>
        {/* Command Centre format (Claude agent-invite screen): dark-green
            banner block, lime accent, white card below. Login, signup,
            reset and invite all share this shell. */}
        <div className="overflow-hidden rounded-3xl border border-hairline bg-surface shadow-soft">
          <div className="bg-[var(--dash-banner)] px-6 py-6 text-white sm:px-8">
            <Link to="/" className="inline-flex min-h-11 items-center gap-2 font-display text-xl font-bold tracking-tight text-white">
              <span className="grid size-9 place-items-center rounded-xl bg-[var(--dash-lime)] text-[var(--dash-banner)]">
                <Sparkles className="size-4" aria-hidden="true" />
              </span>
              BurFlow
            </Link>
            <h1 className="mt-4 text-2xl font-bold leading-tight tracking-tight">{title}</h1>
            {subtitle && (
              <p className="mt-1 text-sm leading-relaxed text-white/80">{subtitle}</p>
            )}
          </div>
          <div className="px-6 py-6 sm:px-8">{children}</div>
        </div>

        {showTrustBadges && (
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            {trustItems.map((item) => (
              <div key={item.label} className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <div className="flex h-5 w-5 items-center justify-center rounded-full bg-ember-soft">
                  <div className="h-2 w-2 rounded-full bg-primary" />
                </div>
                <span className="font-medium">{item.label}</span>
                <span aria-hidden="true">·</span>
                <span>{item.desc}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
