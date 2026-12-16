import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AuthLayout } from './AuthLayout';
import { apiClient } from '../../lib/api-client';
import { useAuth } from '../../lib/auth-context';
import { useToast } from '../../components/ui/Toast';

/**
 * Landing page for team invite links (/invite/:token) created in
 * Settings -> Team Members. No invitation email is sent, so this link is
 * the only delivery path. The API requires the signed-in account's email
 * to match the invited address; this route sits behind ProtectedRoute, so
 * a signed-out invitee is sent to login and returned here afterwards.
 * A brand-new invitee should sign up with the invited email first, then
 * open the link again.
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
      await apiClient.post(`/team/invitations/accept/${encodeURIComponent(token)}`);
      addToast('Invitation accepted — welcome to the workspace', 'success');
      try { await refreshUser(); } catch { /* dashboard reload will refresh */ }
      navigate('/dashboard', { replace: true });
    } catch (err: any) {
      setError(err?.message || 'This invitation could not be accepted. It may have expired, or you may be signed in with a different email than the one invited.');
    } finally {
      setAccepting(false);
    }
  };

  return (
    <AuthLayout title="Accept workspace invitation">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          You are signed in as <span className="font-medium text-foreground">{user?.email || 'your account'}</span>.
          The invitation only works for the exact email address it was issued to. If that is not
          this account, sign out, sign in (or sign up) with the invited email, then open the
          invite link again.
        </p>
        {error && (
          <p role="alert" className="rounded-xl border border-error-300/40 bg-error-300/10 px-4 py-3 text-sm">{error}</p>
        )}
        <button
          onClick={handleAccept}
          disabled={!token || accepting}
          className="inline-flex h-11 w-full items-center justify-center rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground transition disabled:cursor-not-allowed disabled:opacity-50"
        >
          {accepting ? 'Accepting…' : 'Accept invitation'}
        </button>
        <p className="text-center text-sm text-muted-foreground">
          Not ready? <Link to="/dashboard" className="font-medium text-foreground underline">Go to your dashboard</Link>
        </p>
      </div>
    </AuthLayout>
  );
}
