/**
 * Render-time guards for stored tenant branding (logo URL, colours).
 *
 * The API validates branding on save and sanitizes the public widget
 * config, but dashboard rows written before that validation — or by
 * another writer (scanner, agency white-label, seed/import) — can still
 * hold `javascript:`/`data:text/html` URLs or CSS payloads. Anything the
 * dashboard renders from storage must pass through here first. Mirrors
 * engine/packages/saas-api/src/utils/branding-validation.ts.
 */

const HEX_COLOR_RE = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;

/** Returns the colour when it is a plain hex value, else undefined. */
export function safeHexColor(value: unknown): string | undefined {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim())
    ? value.trim().toLowerCase()
    : undefined;
}

/**
 * Image URLs safe to put in an <img src>: http(s) without embedded
 * credentials, root-relative paths, or inline raster data URIs. SVG data
 * URIs are excluded (scriptable when navigated to directly); hosted SVG
 * over https is fine in an <img> context. Returns undefined otherwise,
 * so callers render no preview instead of fetching an attacker-chosen
 * URL (tracker / intranet probe) from the admin's browser.
 */
export function safeImageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim();
  if (!clean) return undefined;
  if (/^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(clean)) return clean;
  if (clean.startsWith('/') && !clean.startsWith('//') && !clean.includes('\\')) return clean;
  let url: URL;
  try { url = new URL(clean); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password) return undefined;
  return url.hostname ? clean : undefined;
}
