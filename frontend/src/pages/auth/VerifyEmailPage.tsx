import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AuthLayout, authButtonClass, authInputClass, authLabelClass, authLinkClass,
} from './AuthLayout';
import { authClient } from '../../lib/auth-client';
import { useAuth } from '../../lib/auth-context';

export default function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const { user, refreshUser } = useAuth();

  const [status, setStatus] = useState<'verifying' | 'success' | 'error'>('verifying');
  const [message, setMessage] = useState('');
  // Bumping this re-runs verification with the same token — a transient
  // failure (cold backend, dropped connection) should not strand the
  // user on a dead link when the token itself may still be valid.
  const [attempt, setAttempt] = useState(0);
  const [resendEmail, setResendEmail] = useState('');
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('No verification token provided. Request a new verification link below.');
      return;
    }

    let cancelled = false;
    setStatus('verifying');
    async function verify() {
      try {
        await authClient.verifyEmail(token);
        if (!cancelled) {
          await refreshUser();
          setStatus('success');
          setMessage('Your email has been verified successfully!');
        }
      } catch (err: any) {
        if (!cancelled) {
          setStatus('error');
          setMessage(err.message || 'Failed to verify email.');
        }
      }
    }
    verify();
    return () => { cancelled = true; };
  }, [token, refreshUser, attempt]);

  async function handleResend(e: FormEvent) {
    e.preventDefault();
    if (resending) return;
    // Signed in: the authed resend knows the address. Signed out (the
    // usual case for an expired link): the by-email resend, which the
    // API answers generically either way.
    const email = (user?.email || resendEmail).trim();
    if (!user?.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setResendError('Enter the email address you signed up with.');
      return;
    }
    setResending(true);
    setResendError(null);
    try {
      if (user?.email) await authClient.resendVerification();
      else await authClient.resendVerificationByEmail(email);
      setResent(true);
    } catch (err: any) {
      setResendError(err.message || 'Could not send the verification email. Please try again in a few minutes.');
    } finally {
      setResending(false);
    }
  }

  return (
    <AuthLayout title="Email Verification" subtitle={status === 'verifying' ? 'Verifying your email...' : undefined}>
      <div className="space-y-4 text-center">
        {status === 'verifying' && (
          <div className="flex justify-center" role="status" aria-label="Verifying your email">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        )}
        {status === 'success' && (
          <>
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-ember-soft text-primary">
              <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
            </div>
            <p className="text-sm text-muted-foreground">{message}</p>
            <Link to="/dashboard" className={authButtonClass}>Go to dashboard</Link>
          </>
        )}
        {status === 'error' && (
          <>
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </div>
            <p role="alert" className="text-sm text-destructive">{message}</p>
            {token && (
              <button
                type="button"
                onClick={() => setAttempt((a) => a + 1)}
                className={`${authButtonClass} w-full`}
              >
                Try verifying again
              </button>
            )}
            {resent ? (
              <p className="text-sm text-muted-foreground">
                If that email is registered and unverified, a new verification link has been sent.
              </p>
            ) : (
              <form onSubmit={handleResend} className="space-y-3 text-start">
                {!user?.email && (
                  <div>
                    <label htmlFor="verify-resend-email" className={`${authLabelClass} mb-1.5`}>
                      Email address
                    </label>
                    <input
                      id="verify-resend-email"
                      type="email"
                      value={resendEmail}
                      onChange={(e) => setResendEmail(e.target.value)}
                      className={authInputClass}
                      placeholder="you@company.com"
                      autoComplete="email"
                    />
                  </div>
                )}
                {resendError && (
                  <p role="alert" className="text-sm text-destructive">{resendError}</p>
                )}
                <button
                  type="submit"
                  disabled={resending}
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-hairline bg-surface px-5 text-sm font-semibold text-foreground transition hover:border-foreground/25 hover:bg-ember-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {resending ? 'Sending...' : 'Resend verification email'}
                </button>
              </form>
            )}
            <p>
              <Link to="/login" className={`text-sm ${authLinkClass}`}>Back to login</Link>
            </p>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
