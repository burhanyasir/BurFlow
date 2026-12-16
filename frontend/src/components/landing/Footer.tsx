import { Link } from 'react-router-dom';
import { BRAND, FOOTER_COLUMNS } from '../../config/landing-content';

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

export function Footer() {
  return (
    <footer className="border-t border-hairline">
      <div className="mx-auto max-w-6xl px-4 py-16">
        <div className="grid gap-10 md:grid-cols-6">
          <div className="md:col-span-2">
            <div className="flex items-center gap-2">
              <Logo />
              <span className="text-[15px] font-medium tracking-tight">{BRAND.name}</span>
            </div>
            <p className="mt-4 max-w-xs text-sm text-muted-foreground">
              AI website sales agents that help businesses turn visits into qualified conversations.
            </p>
            <div className="mt-6 inline-flex items-center gap-2 text-xs text-muted-foreground">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
              Service status
            </div>
          </div>
          {FOOTER_COLUMNS.map((col) => (
            <div key={col.title}>
              <div className="text-[11px] uppercase tracking-[0.2em] text-muted-foreground">{col.title}</div>
              <ul className="mt-4 space-y-2.5">
                {col.links.map((link) => (
                  <li key={link.label}>
                    <Link to={link.href} className="text-sm text-foreground/80 hover:text-foreground transition">
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-14 flex flex-col items-start justify-between gap-4 border-t border-hairline pt-6 text-xs text-muted-foreground md:flex-row md:items-center">
          <div>&copy; {new Date().getFullYear()} {BRAND.name}. All rights reserved.</div>
          <div className="flex items-center gap-4">
            <Link to="/trust" className="hover:text-foreground">Trust center</Link>
            <Link to="/privacy" className="hover:text-foreground">Privacy</Link>
            <Link to="/terms" className="hover:text-foreground">Terms</Link>
            <Link to="/cookies" className="hover:text-foreground">Cookies</Link>
            <span>Made with care</span>
          </div>
        </div>
      </div>
    </footer>
  );
}