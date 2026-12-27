import { useState, useMemo, useEffect, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SEO } from '../../components/SEO';
import { AuthLayout } from './AuthLayout';
import { useAuth } from '../../lib/auth-context';
import { useToast } from '../../components/ui/Toast';
import { GoogleButton, AuthDivider } from './GoogleButton';
import { planIntentFromSearchParams, postSignupPathForPlan, planDisplayName } from '../../lib/plan-intent';
import { stashPendingScannedSite, writeScannedSiteCarry } from '../../lib/scanned-site';
import { API_BASE } from '../../lib/api-client';
import { publicFetchJson } from '../../lib/public-fetch-core';

function PasswordStrength({ password }: { password: string }) {
  const strength = useMemo(() => {
    let score = 0;
    if (password.length >= 8) score++;
    if (password.length >= 12) score++;
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
    if (/\d/.test(password)) score++;
    if (/[^a-zA-Z0-9]/.test(password)) score++;
    return Math.min(score, 4);
  }, [password]);

  if (!password) return null;

  const labels = ['Weak', 'Fair', 'Good', 'Strong', 'Very strong'];
  const colors = [
    'bg-[var(--color-error-500)]',
    'bg-[var(--color-warning-500)]',
    'bg-[var(--color-warning-500)]',
    'bg-[var(--color-success-500)]',
    'bg-[var(--color-success-500)]',
  ];
  const textColors = [
    'text-[var(--color-error-500)]',
    'text-[var(--color-warning-500)]',
    'text-[var(--color-warning-500)]',
    'text-[var(--color-success-500)]',
    'text-[var(--color-success-500)]',
  ];

  return (
    <div className="mt-2 space-y-1">
      <div className="flex gap-1">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className={`h-1 flex-1 rounded-full transition-all duration-300 ${
              i <= strength ? colors[strength] : 'bg-[var(--color-neutral-200)]'
            }`}
          />
        ))}
      </div>
      <p className={`text-xs font-medium ${textColors[strength]} animate-fade-in`}>
        {labels[strength]} password
      </p>
    </div>
  );
}

export default function SignupPage() {
  const { signup } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const scannedUrl = searchParams.get('url') || '';
  // Paid plan chosen on pricing, carried through signup (validated).
  const planIntent = planIntentFromSearchParams(searchParams);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // ?url= may be a bare domain or garbage — never let it white-screen signup.
  const [companyName, setCompanyName] = useState(() => {
    if (!scannedUrl) return '';
    try {
      const withScheme = /^https?:\/\//i.test(scannedUrl) ? scannedUrl : `https://${scannedUrl}`;
      return new URL(withScheme).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  });
  const normalizedScannedUrl = (() => {
    if (!scannedUrl) return '';
    try {
      const withScheme = /^https?:\/\//i.test(scannedUrl) ? scannedUrl : `https://${scannedUrl}`;
      return new URL(withScheme).toString();
    } catch { return ''; }
  })();
  // Carry the scanned site into onboarding: workspace website + first
  // knowledge source, so setup starts with it already filled in.
  // A ?url= signup is a NEW account for THIS site: any saved progress on
  // this browser belongs to a previous account/site (stale tenantId,
  // embed snippet, completed steps) and must not leak into it, and the
  // freshly scanned URL must win over a stale saved website.
  // The scanned-site carry is written AFTER signup into the new
  // account's own scoped onboarding key (see handleSubmit). Writing a
  // global key here leaked it into whichever account used this browser
  // next (audit P0).
  // Same gate as pricing/landing: only a server-confirmed configured
  // checkout may be promised here. While checkout is unconfigured (or
  // unknown), the banner must say activation request, not checkout —
  // promising checkout that does not exist breaks the first impression.
  const [checkoutConfigured, setCheckoutConfigured] = useState(false);
  useEffect(() => {
    if (!planIntent) return;
    let cancelled = false;
    publicFetchJson<{ checkoutConfigured?: unknown }>(`${API_BASE}/public/billing-config`)
      .then(data => {
        if (!cancelled && data && data.checkoutConfigured === true) {
          setCheckoutConfigured(true);
        }
      })
      .catch(() => { /* unknown — keep activation-request wording */ });
    return () => { cancelled = true; };
  }, [planIntent?.plan, planIntent?.interval]);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function validate() {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = 'Name is required';
    if (!email.trim()) e.email = 'Email is required';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) e.email = 'Invalid email address';
    if (!password) e.password = 'Password is required';
    else if (password.length < 8) e.password = 'Password must be at least 8 characters';
    if (!confirmPassword) e.confirmPassword = 'Please confirm your password';
    else if (password !== confirmPassword) e.confirmPassword = 'Passwords do not match';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    setLoading(true);
    try {
      const userId = await signup(
        email.trim().toLowerCase(), password, name.trim(),
        companyName.trim() || undefined,
        normalizedScannedUrl || undefined,
      );
      if (normalizedScannedUrl && userId) {
        writeScannedSiteCarry(userId, normalizedScannedUrl);
      }
      addToast('Welcome to BurFlow. Your sales agent workspace is ready.', 'success');
      // Scanned-site signups go straight into setup with the URL
      // pre-filled; landing on the empty dashboard discarded the carry.
      navigate(
        planIntent && !normalizedScannedUrl
          ? postSignupPathForPlan(planIntent)
          : normalizedScannedUrl ? '/dashboard/onboarding' : '/dashboard',
        { replace: true },
      );
    } catch (err: any) {
      addToast(err.message || 'Signup failed', 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <SEO
        title="Sign Up | BurFlow"
        description="Create your BurFlow account on the Free plan — no credit card required. Live on your site in under 10 minutes."
        canonicalPath="/signup"
      />
      <AuthLayout
        title="Create your account"
        subtitle="Start on the Free plan — no credit card required."
        showTrustBadges
      >
      {planIntent && (
        <div className="mb-4 rounded-[var(--radius-md)] border border-[var(--color-accent-600)]/40 bg-[var(--color-accent-600)]/10 px-3 py-2.5 text-sm text-[var(--color-neutral-900)]">
          You chose the <span className="font-semibold">{planDisplayName(planIntent.plan)}</span> plan
          ({planIntent.interval === 'year' ? 'annual' : 'monthly'}). Your account starts on the Free
          plan — after signup you'll land on billing to{' '}
          {checkoutConfigured
            ? <>complete {planDisplayName(planIntent.plan)} checkout.</>
            : <>submit your {planDisplayName(planIntent.plan)} activation request for owner review. No payment is collected yet.</>}
        </div>
      )}
      {normalizedScannedUrl && (
        <div className="mb-4 rounded-[var(--radius-md)] border border-[var(--color-success-500)]/40 bg-[var(--color-success-500)]/10 px-3 py-2.5 text-sm text-[var(--color-neutral-900)]">
          Setting up your sales agent for <span className="font-semibold">{normalizedScannedUrl}</span> — this site is saved and will be pre-filled during setup.
        </div>
      )}
      <div className="space-y-4 mb-4">
        <GoogleButton
          next={planIntent && !normalizedScannedUrl ? postSignupPathForPlan(planIntent) : normalizedScannedUrl ? '/dashboard/onboarding' : '/dashboard'}
          onBeforeNavigate={() => stashPendingScannedSite(normalizedScannedUrl)}
        />
        <AuthDivider />
      </div>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="signup-name" className="block text-sm font-medium text-[var(--color-neutral-900)] mb-1.5">
            Full name
          </label>
          <input
            id="signup-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-neutral-200)] bg-[var(--color-neutral-100)] px-3 text-sm text-[var(--color-neutral-900)] placeholder:text-[var(--color-neutral-500)] hover:border-[var(--color-neutral-300)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent-600)] focus:border-[var(--color-accent-600)] transition-all duration-150"
            placeholder="Jane Smith"
            autoComplete="name"
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'signup-name-error' : undefined}
          />
          {errors.name && (
            <p id="signup-name-error" className="mt-1.5 text-sm text-[var(--color-error-500)] flex items-center gap-1.5 animate-fade-in" role="alert">
              <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {errors.name}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="signup-email" className="block text-sm font-medium text-[var(--color-neutral-900)] mb-1.5">
            Email
          </label>
          <input
            id="signup-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-neutral-200)] bg-[var(--color-neutral-100)] px-3 text-sm text-[var(--color-neutral-900)] placeholder:text-[var(--color-neutral-500)] hover:border-[var(--color-neutral-300)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent-600)] focus:border-[var(--color-accent-600)] transition-all duration-150"
            placeholder="jane@company.com"
            autoComplete="email"
            aria-invalid={!!errors.email}
            aria-describedby={errors.email ? 'signup-email-error' : undefined}
          />
          {errors.email && (
            <p id="signup-email-error" className="mt-1.5 text-sm text-[var(--color-error-500)] flex items-center gap-1.5 animate-fade-in" role="alert">
              <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {errors.email}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="signup-password" className="block text-sm font-medium text-[var(--color-neutral-900)] mb-1.5">
            Password
          </label>
          <div className="relative">
            <input
              id="signup-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-neutral-200)] bg-[var(--color-neutral-100)] px-3 pr-10 text-sm text-[var(--color-neutral-900)] placeholder:text-[var(--color-neutral-500)] hover:border-[var(--color-neutral-300)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent-600)] focus:border-[var(--color-accent-600)] transition-all duration-150"
              placeholder="At least 8 characters"
              autoComplete="new-password"
              aria-invalid={!!errors.password}
              aria-describedby={errors.password ? 'signup-password-error' : undefined}
            />
            <button
              type="button"
              onClick={() => setShowPassword((p) => !p)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-neutral-400)] hover:text-[var(--color-neutral-600)] transition-colors"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? (
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.878 9.878L3 3m6.878 6.878L21 21" />
                </svg>
              ) : (
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                </svg>
              )}
            </button>
          </div>
          <PasswordStrength password={password} />
          {errors.password && (
            <p id="signup-password-error" className="mt-1.5 text-sm text-[var(--color-error-500)] flex items-center gap-1.5 animate-fade-in" role="alert">
              <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {errors.password}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="signup-confirm" className="block text-sm font-medium text-[var(--color-neutral-900)] mb-1.5">
            Confirm password
          </label>
          <input
            id="signup-confirm"
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-neutral-200)] bg-[var(--color-neutral-100)] px-3 text-sm text-[var(--color-neutral-900)] placeholder:text-[var(--color-neutral-500)] hover:border-[var(--color-neutral-300)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent-600)] focus:border-[var(--color-accent-600)] transition-all duration-150"
            placeholder="Repeat your password"
            autoComplete="new-password"
            aria-invalid={!!errors.confirmPassword}
            aria-describedby={errors.confirmPassword ? 'signup-confirm-error' : undefined}
          />
          {errors.confirmPassword && (
            <p id="signup-confirm-error" className="mt-1.5 text-sm text-[var(--color-error-500)] flex items-center gap-1.5 animate-fade-in" role="alert">
              <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {errors.confirmPassword}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="signup-company" className="block text-sm font-medium text-[var(--color-neutral-900)] mb-1.5">
            Company name <span className="text-[var(--color-neutral-400)]">(optional)</span>
          </label>
          <input
            id="signup-company"
            type="text"
            value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-neutral-200)] bg-[var(--color-neutral-100)] px-3 text-sm text-[var(--color-neutral-900)] placeholder:text-[var(--color-neutral-500)] hover:border-[var(--color-neutral-300)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent-600)] focus:border-[var(--color-accent-600)] transition-all duration-150"
            placeholder="Acme Inc."
            autoComplete="organization"
          />
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full h-10 inline-flex items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent-600)] text-white text-sm font-semibold hover:bg-[var(--color-accent-700)] active:bg-[var(--color-accent-800)] active:scale-[0.98] transition-all duration-150 shadow-sm hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? (
            <span className="flex items-center gap-2">
              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              Creating account...
            </span>
          ) : (
            'Create account'
          )}
        </button>

        <p className="text-center text-sm text-[var(--color-neutral-500)]">
          Already have an account?{' '}
          <Link to="/login" className="text-[var(--color-accent-600)] hover:text-[var(--color-accent-700)] font-semibold transition-colors">
            Log in
          </Link>
        </p>
      </form>
      </AuthLayout>
    </>
  );
}
