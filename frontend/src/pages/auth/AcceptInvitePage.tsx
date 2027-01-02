import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AuthLayout, authButtonClass, authLinkClass } from './AuthLayout';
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
 *
 * There is no invite-preview endpoint, so the invited role is not
 * known until acceptance returns it — the sales-agent line is shown
 * only when the signed-in account already carries that role, never
 * promised to every invitee.
 */
export default function AcceptInvitePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const { addToast } = useToast();
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSalesAgent = user?.role === 'support_agent';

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
    <AuthLayout
      title="Join the workspace"
      subtitle="This link works once and expires in 48 hours."
      wide
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        You are signed in as{' '}
        <span className="font-semibold text-foreground">{user?.email || 'your account'}</span> —
        the invitation only works for the exact email address it was issued to.
        If that is not this account, sign out, sign in (or sign up) with the
        invited email, verify it, then open the invite link again.
      </p>
      {user && user.emailVerified === false && (
        <p role="alert" className="mt-4 rounded-3xl border border-warning/35 bg-warning/10 px-5 py-4 text-sm text-foreground">
          This account's email is not verified yet. Verify it from the link in
          your inbox, then open the invite link again.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 rounded-3xl border border-destructive/25 bg-destructive/[0.05] px-5 py-4 text-sm text-destructive">{error}</p>
      )}
      {isSalesAgent && (
        <p className="mt-5 text-sm font-semibold text-primary">
          As a sales agent you will see only your own leads, chats, tasks and results.
        </p>
      )}
      <button
        type="button"
        onClick={handleAccept}
        disabled={!token || accepting}
        className={`${authButtonClass} mt-5 min-h-12 w-full`}
      >
        {accepting ? 'Accepting…' : 'Accept invite'}
      </button>
      <p className="mt-4 text-center text-sm text-muted-foreground">
        Not ready?{' '}
        <Link to={isSalesAgent ? '/agent' : '/dashboard'} className={authLinkClass}>
          Go to your workspace
        </Link>
      </p>
    </AuthLayout>
  );
}
