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
 *
 * security133: the host must also be public. The stored website is
 * linkified in the platform owner's SignupDashboard ("open their
 * website"), seeded into the widget allowlist and handed to the
 * crawl queue, so a private/loopback/link-local/local host
 * (192.168.1.1, 169.254.169.254, router.local) planted at
 * unauthenticated signup turned the owner's click into a navigation
 * into the owner's own LAN — the security131/132 class in the
 * shared website guard. A business website is public or it is not
 * the business's website. Literal-host check only
 * (isPrivateHostname); DNS names resolving private are not resolved
 * here.
 */
import { isPrivateHostname } from '@conversation-engine/saas-core';
export function normalizeWebsiteUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const raw = value.trim();
  if (raw.length > 2048) return undefined;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (!url.hostname.includes('.')) return undefined;
    if (isPrivateHostname(url.hostname)) return undefined;
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * security136: a stored document sourceUrl is rendered as a clickable
 * dashboard link for other staff and handed to the crawl queue on
 * retry, so it gets the same public-host fence as the website URL
 * above — http(s), no embedded credentials, no private/loopback/
 * link-local/local literal host. Unlike normalizeWebsiteUrl the
 * value is judged verbatim (no scheme invention, no rewriting), so
 * a public source URL stays byte-identical. Literal-host check only,
 * same residual as security131-135.
 */
export function isPublicHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (!url.hostname || isPrivateHostname(url.hostname)) return false;
  return true;
}

/** Returns the value when safe to serve as a link, else undefined. */
export function publicHttpUrl(value: unknown): string | undefined {
  return isPublicHttpUrl(value) ? (value as string).trim() : undefined;
}
