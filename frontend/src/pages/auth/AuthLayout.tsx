import { type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles } from 'lucide-react';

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
}: {
  children: ReactNode;
  title: string;
  subtitle?: string;
  showTrustBadges?: boolean;
}) {
  return (
    <div className="auth-shell flex min-h-screen flex-col items-center justify-center bg-[var(--dash-cream)] px-4 py-12">
      <div className="w-full max-w-sm">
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
                <div className="flex h-5 w-5 items-center justify-center rounded-full bg-wine/20">
                  <div className="h-2 w-2 rounded-full bg-wine" />
                </div>
                <span className="font-medium">{item.label}</span>
                <span className="text-subtle">·</span>
                <span className="text-subtle">{item.desc}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
