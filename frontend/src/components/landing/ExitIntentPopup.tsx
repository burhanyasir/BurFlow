import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { track } from '../../lib/analytics';
import { API_BASE } from '../../lib/api-client';
import { useFocusTrap } from '../../hooks/useFocusTrap';

export function ExitIntentPopup() {
  const [isVisible, setIsVisible] = useState(false);
  const [email, setEmail] = useState('');
  const [url, setUrl] = useState('https://');
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);

  // Modal dialog behaviour (team4 2026-12-22): trap Tab inside the panel,
  // take focus on appear (close button first — unsolicited popup), and
  // restore focus to where the visitor was on dismiss. Previously there
  // was no dialog role, no Escape and no trap at all.
  useFocusTrap(dialogRef, isVisible);

  // Success swap unmounts the focused submit button; re-home focus to the
  // panel instead of dropping it to <body> with the dialog still open.
  useEffect(() => {
    if (isVisible && isSubmitted) dialogRef.current?.focus();
  }, [isVisible, isSubmitted]);

  const handleMouseLeave = useCallback((e: MouseEvent) => {
    // Only trigger when mouse leaves from the top of the viewport
    if (e.clientY <= 0 && !isVisible) {
      setIsVisible(true);
      track('exit_intent_popup_shown');
    }
  }, [isVisible]);

  const handleBeforeUnload = useCallback((e: BeforeUnloadEvent) => {
    // Show popup on page unload (mobile/back button)
    if (!isVisible && !isSubmitted) {
      setIsVisible(true);
      track('exit_intent_popup_shown');
    }
  }, [isVisible, isSubmitted]);

  useEffect(() => {
    // Don't show if already submitted or dismissed in this session
    if (sessionStorage.getItem('exit_intent_dismissed')) return;
    if (sessionStorage.getItem('exit_intent_submitted')) return;

    document.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      document.removeEventListener('mouseleave', handleMouseLeave);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [handleMouseLeave, handleBeforeUnload]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url || url === 'https://' || !email.trim()) return;

    const websiteUrl = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    setIsSubmitting(true);
    setSubmitError('');
    try {
      // Public lead capture only accepts source contact/demo/scan/tool;
      // a website-URL submission is a 'scan' lead (email optional).
      const res = await fetch(`${API_BASE}/public/leads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim() || undefined,
          websiteUrl,
          source: 'scan',
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || `Request failed (${res.status})`);
      }
      setIsSubmitted(true);
      sessionStorage.setItem('exit_intent_submitted', 'true');
      track('exit_intent_popup_submitted', { url, hasEmail: !!email });
    } catch (err) {
      // Never fake success: the lead was not captured, keep the form open.
      setSubmitError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      track('exit_intent_popup_error', { url });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDismiss = () => {
    setIsVisible(false);
    sessionStorage.setItem('exit_intent_dismissed', 'true');
    track('exit_intent_popup_dismissed');
  };

  // Escape dismisses (same path as the Close button); body scroll locks
  // while the modal is up, matching Modal/LeadCaptureModal.
  useEffect(() => {
    if (!isVisible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleDismiss();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
    // handleDismiss only flips state + session flag; safe to rebind per show.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible]);

  if (!isVisible) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="exit-intent-title"
        tabIndex={-1}
        className="relative w-full max-w-lg rounded-3xl bg-white p-8 shadow-2xl"
      >
        {/* Close button */}
        <button
          onClick={handleDismiss}
          className="absolute right-4 top-4 text-[var(--color-neutral-400)] hover:text-[var(--color-neutral-600)] transition-colors"
          aria-label="Close"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        {isSubmitted ? (
          /* Success state */
          <div className="text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[var(--color-accent-600)]/10">
              <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h3 id="exit-intent-title" className="text-2xl font-bold text-[var(--color-neutral-900)]">
              You're all set!
            </h3>
            <p className="mt-3 text-[var(--color-neutral-500)]">
              Request received. Your website and email are saved for our team to review —
              no scan has run yet and no results email is on its way. Want to see it sooner?
              You can start setup yourself right now, free.
            </p>
            <Link
              to="/signup"
              onClick={() => handleDismiss()}
              className="mt-6 inline-flex h-12 items-center justify-center rounded-full bg-[var(--color-accent-600)] px-8 text-sm font-semibold text-white transition-all hover:-translate-y-0.5 hover:shadow-lg"
            >
              Or start setup yourself →
            </Link>
          </div>
        ) : (
          /* Form state */
          <>
            <div className="mb-6">
              <span className="inline-block rounded-full bg-[var(--color-accent-600)]/10 px-3 py-1 text-xs font-semibold text-[var(--color-accent-600)]">
                Free website review
              </span>
              <h3 id="exit-intent-title" className="mt-3 text-2xl font-bold text-[var(--color-neutral-900)]">
                Don't lose another visitor
              </h3>
              <p className="mt-2 text-[var(--color-neutral-500)]">
                Leave your website and email and our team will review how a digital sales
                employee would help turn your traffic into qualified demo requests.
                This saves a review request — it does not run an instant scan or send
                automated results. No card required.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label htmlFor="exit-url" className="block text-sm font-medium text-[var(--color-neutral-700)] mb-1">
                  Your website URL
                </label>
                <input
                  id="exit-url"
                  type="text"
                  inputMode="url"
                  autoComplete="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://yourcompany.com"
                  required
                  className="w-full rounded-xl border border-[var(--color-neutral-200)] bg-[var(--color-neutral-0)] px-4 py-3 text-sm outline-none focus:border-[var(--color-accent-600)] focus:ring-2 focus:ring-[var(--color-accent-600)]/20"
                />
              </div>

              <div>
                <label htmlFor="exit-email" className="block text-sm font-medium text-[var(--color-neutral-700)] mb-1">
                  Email <span className="text-[var(--color-neutral-400)]">(so our team can reply)</span>
                </label>
                <input
                  id="exit-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  required
                  className="w-full rounded-xl border border-[var(--color-neutral-200)] bg-[var(--color-neutral-0)] px-4 py-3 text-sm outline-none focus:border-[var(--color-accent-600)] focus:ring-2 focus:ring-[var(--color-accent-600)]/20"
                />
              </div>

              {submitError && (
                <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-600">
                  {submitError}
                </p>
              )}

              <button
                type="submit"
                disabled={isSubmitting || !url || url === 'https://' || !email.trim()}
                className="w-full rounded-xl bg-[var(--color-accent-600)] px-6 py-3 text-sm font-semibold text-white transition-all hover:-translate-y-0.5 hover:shadow-lg disabled:pointer-events-none disabled:opacity-60"
              >
                {isSubmitting ? 'Sending request...' : 'Request my free review →'}
              </button>
            </form>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-4 text-xs text-[var(--color-neutral-400)]">
              <span>✓ No credit card</span>
              <span>✓ Reviewed by our team</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
