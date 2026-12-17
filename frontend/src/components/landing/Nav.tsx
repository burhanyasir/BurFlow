import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles } from 'lucide-react';
import { BRAND, NAV_LINKS } from '../../config/landing-content';

function Logo() {
  return (
    <div
      className="relative flex h-8 w-8 items-center justify-center rounded-lg"
      style={{ background: 'var(--gradient-wine)', boxShadow: 'var(--shadow-wine)' }}
    >
      <div className="absolute inset-0.5 rounded-[7px] border border-white/15" />
      <span className="font-display text-lg italic leading-none text-white">{BRAND.logo}</span>
    </div>
  );
}

export function Nav() {
  return (
    <header className="sticky top-0 z-40">
      <div className="mx-auto mt-4 max-w-6xl px-4">
        <nav className="glass flex items-center justify-between rounded-full px-4 py-2.5">
          <Link to="/" className="flex items-center gap-2 pl-2">
            <Logo />
            <span className="text-[15px] font-medium tracking-tight">{BRAND.name}</span>
          </Link>
          <div className="hidden items-center gap-7 text-sm text-muted-foreground md:flex">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.label}
                to={link.href}
                className="hover:text-foreground transition"
              >
                {link.label}
              </Link>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/login"
              className="hidden text-sm text-muted-foreground hover:text-foreground md:inline-block"
            >
              Sign in
            </Link>
            <Link
              to="/signup"
              className="btn-wine inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium"
            >
              Start Free
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </nav>
      </div>
    </header>
  );
}
