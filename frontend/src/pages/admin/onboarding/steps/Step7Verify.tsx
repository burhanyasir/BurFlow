import { useState } from 'react';
import { motion } from 'framer-motion';
import { Button } from '../../../../components/ui/Button';
import { Progress } from '../../../../components/ui/Progress';
import { classifyBusinessType } from '../../../../lib/business-kind-core';

interface Props {
  industry?: string;
  verified: boolean;
  skipped?: boolean;
  snippet: string | null;
  website?: string;
  onVerify: (siteUrl?: string) => Promise<boolean>;
  onSkip?: () => void;
}

export function Step7Verify({ industry, verified, skipped, snippet, website, onVerify, onSkip }: Props) {
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [siteUrl, setSiteUrl] = useState(website || '');

  const handleVerify = async () => {
    setVerifying(true);
    setError(null);
    try {
      await onVerify(siteUrl);
      setAttempts(a => a + 1);
    } catch (err: any) {
      setError(err.message || "Check failed. Make sure the install code is on your website.");
    } finally {
      setVerifying(false);
    }
  };

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-foreground mb-2">Check it's live on your site</h2>
      <p className="text-sm text-muted-foreground mb-8">Confirm the install code is on your site so your agent can start answering visitors, capturing leads, and {classifyBusinessType(industry) === 'saas' ? 'taking demo requests' : classifyBusinessType(industry) === 'booking' ? 'taking booking requests' : classifyBusinessType(industry) === 'store' ? 'capturing orders and sign-ups' : 'helping visitors take the next step'}. Continue unlocks only when this check passes — or when you explicitly skip.</p>

      <div className="space-y-6">
        <div className="bg-surface-2 rounded-2xl p-4 border border-hairline">
          <h4 className="text-sm font-semibold text-foreground mb-2">Before you check</h4>
          <ul className="space-y-2 text-xs text-muted-foreground">
            <li className="flex items-start gap-2">
              <svg className="w-4 h-4 text-primary shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              Make sure you've saved and published your website changes
            </li>
            <li className="flex items-start gap-2">
              <svg className="w-4 h-4 text-primary shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              Open your website in a new tab and check the chat button appears
            </li>
            <li className="flex items-start gap-2">
              <svg className="w-4 h-4 text-primary shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              If using a CDN or cache, it may take a few minutes to propagate
            </li>
          </ul>
        </div>

        <div className="rounded-2xl border border-hairline p-6">
          <label className="block text-sm font-medium text-foreground mb-1.5" htmlFor="verify-site-url">
            Website where you added the install code
          </label>
          <input
            id="verify-site-url"
            value={siteUrl}
            onChange={e => setSiteUrl(e.target.value)}
            placeholder="https://your-website.com"
            className="min-h-11 w-full rounded-full border border-hairline bg-surface px-4 text-sm mb-4 outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:ring-2 focus:ring-ring"
          />
          <p className="text-xs text-muted-foreground mb-4">
            We fetch this page and check it contains your BurFlow install code. That proves the code is published on the page — please also open the site and confirm the chat button actually appears, since theme scripts or consent blockers can still stop it showing.
          </p>
          <div className="flex items-center gap-4">
            <Button onClick={handleVerify} disabled={verifying || verified} size="lg" className="flex-1">
              {verifying ? (
                <span className="flex items-center gap-2">
                  <Progress value={-1} size="sm" className="w-5" decorative />
                  Checking…
                </span>
              ) : verified ? "It's live ✓" : "Check it's live"}
            </Button>
          </div>

          {verified && (
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mt-4 p-4 rounded-2xl bg-success-300/20 border border-success-500/30">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-success-300/25 flex items-center justify-center">
                  <svg className="w-5 h-5 text-success-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div>
                  <p className="text-sm font-semibold text-success-500">Install code found on your page</p>
                  <p className="text-xs text-success-500 mt-0.5">We fetched your page and found your BurFlow install code. Open the site once to confirm the chat button appears for visitors.</p>
                </div>
              </div>
            </motion.div>
          )}

          {!verified && attempts > 0 && !verifying && (
            <div className="mt-4 p-3 rounded-2xl bg-warning-300/20 border border-warning-500/30">
              <p className="text-sm text-warning-600">
                Chat not found yet. This could mean:
              </p>
              <ul className="text-xs text-warning-600 mt-1 space-y-1">
                <li>• The install code hasn't been added to your site yet</li>
                <li>• Your site is cached and needs a hard refresh</li>
                <li>• The install code was changed or has a mistake in it</li>
                <li>• If you deployed recently, wait 1-2 minutes and try again</li>
              </ul>
            </div>
          )}

          {error && (
            <div className="mt-4 p-3 rounded-2xl bg-error-300/20 border border-error-500/30 text-sm text-error-500">
              {error}
              <p className="text-xs mt-1">If the problem persists, check that your website is publicly accessible and the install code is correctly placed before the &lt;/body&gt; tag.</p>
            </div>
          )}
        </div>

        {!verified && (
          <div className="rounded-2xl border border-dashed border-hairline p-4">
            {skipped ? (
              <p className="text-sm text-muted-foreground">
                Skipped for now — your install is <span className="font-semibold">not checked yet</span>. You can continue and check later from the dashboard once the install code is published.
              </p>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">Not ready to publish the install code yet?</p>
                <Button variant="secondary" size="sm" onClick={onSkip}>
                  Skip for now — I&apos;ll install it later
                </Button>
              </div>
            )}
          </div>
        )}

        {snippet && !verified && (
          <details className="rounded-2xl border border-hairline">
            <summary className="px-4 py-3 text-sm font-medium text-foreground cursor-pointer hover:bg-surface-2">
              Show install code
            </summary>
            <pre className="p-4 text-xs text-muted-foreground bg-surface-2 overflow-x-auto border-t border-hairline"><code>{snippet}</code></pre>
          </details>
        )}
      </div>
    </motion.div>
  );
}
