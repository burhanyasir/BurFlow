/**
 * Render-time guard for stored user-supplied website values.
 *
 * The API normalizes website URLs on write (signup + tenant routes),
 * but rows written before that — or by another writer — can still
 * hold `data:text/html`, `javascript:` or credential-bearing values.
 * React blocks javascript: hrefs, not data:. Anything linkified from
 * storage must pass through here first; undefined means render the
 * value as inert text, never as a link. Mirrors the write-side rule
 * in engine/packages/saas-api/src/utils/website-url.ts.
 */
export function safeWebsiteHref(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim();
  if (!clean) return undefined;
  let url: URL;
  try { url = new URL(clean); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password) return undefined;
  return url.hostname ? clean : undefined;
}
