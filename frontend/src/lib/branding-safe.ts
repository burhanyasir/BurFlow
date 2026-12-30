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
 * mirroring the API's isPrivateHostname — including, since
 * security155, the embedded-IPv4 forms the first mirror missed:
 * NAT64 (64:ff9b::a9fe:a9fe translates to 169.254.169.254), 6to4,
 * IPv4-translated/compatible, Teredo, documentation/discard/
 * site-local and the special IPv4 ranges (TEST-NETs, 192.0.0.0/29,
 * AS112/AMT anycast). Keep the ranges in sync with saas-core
 * ssrf-guard BLOCKED_V4/isPrivateIpv6. DNS names resolving private
 * are not resolved here.
 */
const BLOCKED_V4: Array<[number, number]> = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
  [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 29], [0xc0000200, 24],
  [0xc00c6d00, 24], [0xc01fc400, 24], [0xc034c100, 24], [0xc0586300, 24],
  [0xc0a80000, 16], [0xc0af3000, 24], [0xc6120000, 15], [0xc6336400, 24],
  [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    n = n * 256 + Number(part);
  }
  return n >>> 0;
}

function isPrivateIpv4Int(n: number): boolean {
  return BLOCKED_V4.some(([base, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (n & mask) === (base & mask);
  });
}

/** Expand an IPv6 literal to its 8 hextets, or null if unparseable. */
function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0];
  const v4Tail = addr.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Tail) {
    const n = ipv4ToInt(v4Tail[1]);
    if (n === null) return null;
    addr = addr.slice(0, addr.length - v4Tail[1].length)
      + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const out: number[] = [];
    for (const part of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const head = parseSide(halves[0]);
  const tail = halves.length === 2 ? parseSide(halves[1]) : [];
  if (head === null || tail === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isPrivateIpv6(ip: string): boolean {
  const h = expandIpv6(ip);
  if (!h) return true; // unparseable — fail closed
  const embeddedV4 = ((h[6] << 16) | h[7]) >>> 0;
  if (h.every((x) => x === 0)) return true; // :: unspecified
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::a.b.c.d and
  // IPv4-translated ::ffff:0:0:0/96: judge the embedded address.
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return isPrivateIpv4Int(embeddedV4);
  }
  if (h.slice(0, 6).every((x) => x === 0)) return isPrivateIpv4Int(embeddedV4);
  if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) {
    return isPrivateIpv4Int(embeddedV4);
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true; // NAT64
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard
  // Teredo, benchmarking, documentation, ORCHID.
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8
    || (h[1] >= 0x0010 && h[1] <= 0x002f))) return true;
  if (h[0] === 0x2002) { // 6to4: judge the embedded IPv4
    return isPrivateIpv4Int(((h[1] << 16) | h[2]) >>> 0);
  }
  if (h[0] === 0x5f00) return true; // SRv6 SIDs
  return (h[0] & 0xfe00) === 0xfc00 // fc00::/7 unique local
    || (h[0] & 0xffc0) === 0xfe80 // fe80::/10 link-local
    || (h[0] & 0xffc0) === 0xfec0 // fec0::/10 site-local
    || (h[0] & 0xff00) === 0xff00; // ff00::/8 multicast
}

export function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  // security158: bare home.arpa apex too (mirror of the API guard).
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')
    || lower.endsWith('.internal') || lower.endsWith('.intranet')
    || lower === 'home.arpa' || lower.endsWith('.home.arpa')) return true;
  // security157: mirror of the API guard — local-only suffixes
  // (.lan/.home/.corp/.localdomain) and dotless single-label names
  // resolve only on the viewer's LAN, never on the public internet.
  if (lower.endsWith('.lan') || lower.endsWith('.home')
    || lower.endsWith('.corp') || lower.endsWith('.localdomain')) return true;
  const bare = lower.replace(/^\[|\]$/g, '');
  const v4 = ipv4ToInt(bare);
  if (v4 !== null) return isPrivateIpv4Int(v4);
  if (bare.includes(':')) return isPrivateIpv6(bare);
  if (!bare.includes('.')) return true;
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
  // security156: refuse ASCII control characters (mirror of the API
  // guard). The browser's URL parser strips tab/CR/LF before parsing,
  // so `/<TAB>/192.168.1.1/logo.png` passed the single-slash check
  // below yet loaded as protocol-relative `//192.168.1.1/logo.png`
  // from the viewer's LAN — the security132 probe, smuggled.
  if (/[\u0000-\u001f\u007f]/.test(clean)) return undefined;
  if (clean.startsWith('/') && !clean.startsWith('//') && !clean.includes('\\')) return clean;
  let url: URL;
  try { url = new URL(clean); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password) return undefined;
  if (!url.hostname || isPrivateHostname(url.hostname)) return undefined;
  return clean;
}
