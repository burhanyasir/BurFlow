import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { apiClient } from '../../lib/api-client';
import { useAuth } from '../../lib/auth-context';
import { useToast } from '../../components/ui/Toast';

/**
 * Landing page for team invite links (/invite/:token), design p20.
 * The link works once, expires in 48 hours, and is bound to the
 * invited email: the API requires the signed-in account to be that
 * exact, verified address (an unverified account could be someone
 * squatting the invitee's email). This route sits behind
 * ProtectedRoute, so a signed-out invitee is sent to login/signup
 * and returned here afterwards. A sales agent lands in /agent and
 * sees only their own leads, chats, tasks and results.
 */
export default function AcceptInvitePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const { addToast } = useToast();
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAccept = async () => {
    if (!token || accepting) return;
    setAccepting(true);
    setError(null);
    try {
      const res = await apiClient.post<{ member?: { role?: string } }>(
        `/team/invitations/accept/${encodeURIComponent(token)}`,
      );
      addToast('Invitation accepted — welcome to the workspace', 'success');
      try { await refreshUser(); } catch { /* workspace reload will refresh */ }
      navigate(res.member?.role === 'support_agent' ? '/agent' : '/dashboard', { replace: true });
    } catch (err: any) {
      setError(err?.message || 'This invitation could not be accepted. It may have expired, you may be signed in with a different email than the one invited, or your email may not be verified yet.');
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="auth-shell flex min-h-dvh items-center justify-center bg-[var(--dash-cream,#edf3ee)] px-4 py-12">
      <div className="w-full max-w-lg rounded-3xl border border-hairline bg-surface p-6 shadow-soft sm:p-8">
        <p className="text-xl font-extrabold tracking-tight text-primary">BurFlow</p>
        <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-foreground">
          Join the workspace
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          This link works once and expires in 48 hours. You are signed in as{' '}
          <span className="font-semibold text-foreground">{user?.email || 'your account'}</span> —
          the invitation only works for the exact email address it was issued to.
          If that is not this account, sign out, sign in (or sign up) with the
          invited email, verify it, then open the invite link again.
        </p>
        {user && user.emailVerified === false && (
          <p role="alert" className="mt-4 rounded-3xl bg-warning-300/20 px-5 py-4 text-sm text-warning-600">
            This account's email is not verified yet. Verify it from the link in
            your inbox, then open the invite link again.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-4 rounded-3xl bg-error-300/20 px-5 py-4 text-sm text-error-500">{error}</p>
        )}
        <p className="mt-5 text-sm font-semibold text-primary">
          As a sales agent you will see only your own leads, chats, tasks and results.
        </p>
        <button
          type="button"
          onClick={handleAccept}
          disabled={!token || accepting}
          className="mt-3 min-h-12 w-full rounded-full bg-primary px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {accepting ? 'Accepting…' : 'Accept invite'}
        </button>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Not ready?{' '}
          <Link to="/agent" className="font-semibold text-primary underline">
            Go to your workspace
          </Link>
        </p>
      </div>
    </div>
  );
}
