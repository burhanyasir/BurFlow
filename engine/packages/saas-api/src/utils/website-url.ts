/**
 * Shared normalization for a business website supplied by a user
 * (signup, tenant create/update, onboarding primaryWebsite). The stored value is later rendered
 * as a link in the operator/owner dashboards, seeded into the widget
 * domain allowlist and handed to the crawl queue, so it must never be
 * a raw attacker string: only a bare domain or an http(s) URL with a
 * dotted hostname survives, capped at 2048 chars, with any embedded
 * credentials stripped (a stored website never needs them, and
 * `https://trusted@evil.example` is a phishing shape). Anything else
 * — `javascript:`, `data:text/html`, non-strings, oversized input —
 * returns undefined; callers that received a non-empty value treat
 * that as a validation error.
 */
export function normalizeWebsiteUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const raw = value.trim();
  if (raw.length > 2048) return undefined;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (!url.hostname.includes('.')) return undefined;
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return undefined;
  }
}
