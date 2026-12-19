import { useEffect, useState } from 'react';
import { API_BASE } from '../../lib/api-client';

/**
 * "Continue with Google" button. Asks the API whether Google sign-in
 * is configured on the server; until the operator sets the Google
 * client credentials the button stays honestly disabled instead of
 * sending people into a broken flow.
 */
export function GoogleButton({ next = '/dashboard', onBeforeNavigate }: { next?: string; onBeforeNavigate?: () => void }) {
  // Enabled by default: the status check only disables the button when
  // the server explicitly says Google is unconfigured. Starting greyed
  // out made a working button look broken on every page load.
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // A single transient failure (cold backend, rate limit, deploy in
    // flight) must not grey the button out for the whole page view:
    // retry a few times with a per-attempt timeout before giving up.
    const check = async (attempt: number): Promise<void> => {
      try {
        const res = await fetch(`${API_BASE}/auth/google/status`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const data = await res.json();
        if (!cancelled) setEnabled(Boolean(data.enabled));
      } catch {
        if (cancelled) return;
        if (attempt < 4) {
          setTimeout(() => { if (!cancelled) void check(attempt + 1); }, 1500 * attempt);
        } else {
          // Status check unreachable (cold backend etc.) is not proof
          // Google is unconfigured: stay optimistic and let the server
          // redirect with an honest error if it truly is not set up.
          setEnabled(true);
        }
      }
    };
    void check(1);
    return () => { cancelled = true; };
  }, []);

  const baseClass =
    'w-full h-10 inline-flex items-center justify-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-neutral-200)] bg-[var(--color-neutral-100)] text-sm font-semibold text-[var(--color-neutral-900)] transition-all duration-150';
  const icon = (
    <svg className="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true" width="18" height="18">
      <path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.45a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.57-5.17 3.57-8.81z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.08.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.96H1.29v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.29 14.28a7.2 7.2 0 0 1 0-4.56V6.62H1.29a12 12 0 0 0 0 10.76l4-3.1z" />
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.35.61 4.6 1.8l3.42-3.42A11.98 11.98 0 0 0 12 0 12 12 0 0 0 1.29 6.62l4 3.1C6.23 6.87 8.88 4.76 12 4.76z" />
    </svg>
  );

  if (!enabled) {
    return (
      <button
        type="button"
        disabled
        title="Google sign-in is not available right now"
        className={`${baseClass} opacity-50 cursor-not-allowed`}
      >
        {icon}
        Continue with Google
      </button>
    );
  }

  return (
    <a
      href={`${API_BASE}/auth/google?next=${encodeURIComponent(next)}`}
      onClick={() => onBeforeNavigate?.()}
      className={`${baseClass} bg-white hover:border-[var(--color-neutral-300)] hover:shadow-sm active:scale-[0.98]`}
    >
      {icon}
      Continue with Google
    </a>
  );
}

export function AuthDivider() {
  return (
    <div className="flex items-center gap-3" aria-hidden="true">
      <span className="h-px flex-1 bg-[var(--color-neutral-200)]" />
      <span className="text-xs font-medium uppercase tracking-wide text-[var(--color-neutral-400)]">or</span>
      <span className="h-px flex-1 bg-[var(--color-neutral-200)]" />
    </div>
  );
}
