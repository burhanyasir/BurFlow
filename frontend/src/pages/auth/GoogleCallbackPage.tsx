import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthLayout } from './AuthLayout';
import { useAuth } from '../../lib/auth-context';
import { useToast } from '../../components/ui/Toast';
import { consumePendingScannedSite, writeScannedSiteCarry } from '../../lib/scanned-site';

/**
 * Landing page for the Google sign-in redirect. The API sends the
 * session tokens in the URL fragment (never sent to servers); we
 * store them, load the profile, and continue to the dashboard.
 */
export default function GoogleCallbackPage() {
  const { completeGoogleLogin } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const token = params.get('token');
    const next = params.get('next');
    const safeNext = next && /^\/(dashboard|onboarding)([/?#].*)?$/.test(next) ? next : '/dashboard';
    // Clear the fragment so tokens do not linger in the address bar.
    window.history.replaceState(null, '', window.location.pathname);
    if (!token) {
      navigate('/login?error=google_failed', { replace: true });
      return;
    }
    completeGoogleLogin(token)
      .then((userId) => {
        // Scanned-site signup via Google: transfer the stashed URL
        // into this account's onboarding carry (email path parity).
        const scanned = consumePendingScannedSite();
        if (scanned && userId) writeScannedSiteCarry(userId, scanned);
        addToast('Welcome to BurFlow.', 'success');
        navigate(safeNext, { replace: true });
      })
      .catch(() => navigate('/login?error=google_failed', { replace: true }));
  }, [completeGoogleLogin, navigate, addToast]);

  return (
    <AuthLayout title="Signing you in" subtitle="Finishing Google sign-in…">
      <div className="flex items-center justify-center py-6">
        <svg className="animate-spin h-6 w-6 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" aria-label="Loading">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      </div>
    </AuthLayout>
  );
}
