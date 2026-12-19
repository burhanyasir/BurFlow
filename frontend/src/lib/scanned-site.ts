/**
 * Scanned-site carry: a visitor who scanned their website before
 * signup must land in onboarding with that site pre-filled, on BOTH
 * the email and Google paths. Email signup writes the carry straight
 * into the new account's user-scoped onboarding key. Google signup
 * leaves the browser, so the URL is stashed in sessionStorage before
 * redirect and transferred into the user-scoped key by the callback
 * once the account is known. A global (unscoped) key is never used:
 * it leaked one account's site into the next account on the browser.
 */
const PENDING_KEY = 'burflow_pending_scanned_site';

export function stashPendingScannedSite(url: string): void {
  if (!url) return;
  try {
    sessionStorage.setItem(PENDING_KEY, url);
  } catch { /* storage unavailable — signup still works */ }
}

export function consumePendingScannedSite(): string {
  try {
    const url = sessionStorage.getItem(PENDING_KEY) || '';
    sessionStorage.removeItem(PENDING_KEY);
    return url;
  } catch {
    return '';
  }
}

/**
 * Write the scanned site into this user's onboarding progress.
 * Fresh account (no progress yet): seed workspace website + first
 * knowledge source. Existing progress (e.g. a returning Google user):
 * only fill an empty website and add the source — never wipe steps
 * the user already completed.
 */
export function writeScannedSiteCarry(userId: string, url: string): void {
  if (!userId || !url) return;
  try {
    const key = `onboarding_v2_progress:${userId}`;
    const raw = localStorage.getItem(key);
    let existing: any = null;
    try { existing = raw ? JSON.parse(raw) : null; } catch { existing = null; }
    if (existing && Array.isArray(existing.completedSteps) && existing.completedSteps.length > 0) {
      const workspace = { ...(existing.workspace || {}) };
      if (!workspace.website) workspace.website = url;
      const knowledge = { ...(existing.knowledge || {}) };
      const websites = Array.isArray(knowledge.websites) ? knowledge.websites : [];
      if (!websites.includes(url)) knowledge.websites = [url, ...websites];
      localStorage.setItem(key, JSON.stringify({ ...existing, workspace, knowledge }));
    } else {
      localStorage.setItem(key, JSON.stringify({
        currentStep: 0,
        completedSteps: [],
        workspace: { name: '', website: url, industry: '', tenantId: null, slug: null },
        knowledge: { files: [], websites: [url], faqs: '', uploaded: false, knowledgeBaseId: null },
        onboardingComplete: false,
        demoDataLoaded: false,
      }));
    }
    localStorage.removeItem('onboarding_v2_progress');
  } catch { /* storage unavailable — signup still works */ }
}
