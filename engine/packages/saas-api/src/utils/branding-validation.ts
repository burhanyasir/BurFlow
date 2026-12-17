/**
 * Shared validation for tenant-controlled branding values (widget config,
 * agency white-label branding, tenant settings.branding).
 *
 * These values are rendered on the tenant's public site (widget) and in
 * the BurFlow dashboard, and agency admins can set them for client
 * workspaces — so a stored `javascript:`/`data:text/html` URL or a CSS
 * payload with external-resource vectors must never be persisted, and
 * legacy stored values must be dropped at public read time.
 */

export const HEX_COLOR_RE = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim());
}

/**
 * Image URLs for logos/avatars/favicons: http(s) without embedded
 * credentials, root-relative paths, or inline raster data URIs.
 * SVG data URIs are excluded (scriptable when navigated to directly);
 * hosted SVG over https is fine in an <img> context.
 */
export function isSafeImageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const clean = value.trim();
  if (!clean) return false;
  if (/^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(clean)) return true;
  if (clean.startsWith('/') && !clean.startsWith('//') && !clean.includes('\\')) return true;
  let url: URL;
  try { url = new URL(clean); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  return !!url.hostname;
}

/** Returns the value when safe to serve publicly, else undefined. */
export function publicImageUrl(value: unknown): string | undefined {
  return isSafeImageUrl(value) ? (value as string).trim() : undefined;
}

export function publicHexColor(value: unknown): string | undefined {
  return isHexColor(value) ? (value as string).trim().toLowerCase() : undefined;
}

export function publicCappedString(value: unknown, maxLen: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, maxLen) : undefined;
}

/**
 * Tenant custom CSS is a feature (restyle the widget on their own site),
 * but external-resource vectors turn it into a tracking/exfil channel on
 * every visitor: url(), @import, @font-face, image-set()/cross-fade()
 * (string-form bypasses of the url() strip), plus legacy script vectors.
 * Returns an error message, or null when acceptable.
 */
const CSS_DANGER_RE = /(url\s*\(|@import\b|@font-face\b|image-set\s*\(|cross-fade\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding\s*:)/i;

export function customCssError(field: string, value: string): string | null {
  if (CSS_DANGER_RE.test(value)) {
    return `${field} must not contain url(), @import, @font-face, image-set() or script vectors`;
  }
  return null;
}

/** Strip the same vectors from legacy stored CSS before serving it. */
export function sanitizePublicCss(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value
    .slice(0, maxLen)
    .replace(/url\s*\([^)]*\)/gi, 'url()')
    .replace(/image-set\s*\([^)]*\)/gi, 'none')
    .replace(/cross-fade\s*\([^)]*\)/gi, 'none')
    .replace(/@import\b[^;{]*/gi, '')
    .replace(/@font-face\s*\{[^}]*\}/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
    .replace(/behavior\s*:/gi, '')
    .replace(/-moz-binding\s*:/gi, '');
}
