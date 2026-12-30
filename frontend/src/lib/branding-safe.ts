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
 * Literal private/loopback/link-local/local host check (security132;
 * shared with safe-url.ts website links since security133),
 * mirroring the API's isPrivateHostname for the ranges a stored image
 * URL can name. DNS names resolving private are not resolved here.
 */
export function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')
    || lower.endsWith('.internal') || lower.endsWith('.intranet')
    || lower.endsWith('.home.arpa')) return true;
  const bare = lower.replace(/^\[|\]$/g, '');
  const v4 = bare.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || a >= 224;
  }
  if (bare.includes(':')) {
    if (bare === '::' || bare === '::1') return true;
    const mapped = bare.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateHostname(mapped[1]);
    // URL parsers normalize ::ffff:127.0.0.1 to ::ffff:7f00:1.
    const mappedHex = bare.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateHostname(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const first = parseInt(bare.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 // fc00::/7 unique local
      || (first & 0xffc0) === 0xfe80 // fe80::/10 link-local
      || (first & 0xff00) === 0xff00; // ff00::/8 multicast
  }
  return false;
}

/**
 * Image URLs safe to put in an <img src>: http(s) without embedded
 * credentials on a public host, root-relative paths, or inline raster
 * data URIs. SVG data URIs are excluded (scriptable when navigated to
 * directly); hosted SVG over https is fine in an <img> context.
 * Returns undefined otherwise, so callers render no preview instead of
 * fetching an attacker-chosen URL (tracker / intranet probe —
 * security132: the private-host check this comment always claimed)
 * from the admin's browser.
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
  if (!url.hostname || isPrivateHostname(url.hostname)) return undefined;
  return clean;
}
