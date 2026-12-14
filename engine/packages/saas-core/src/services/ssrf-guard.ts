import { promises as dns } from 'dns';
import { isIP } from 'net';

/**
 * SSRF guard for server-side fetching of user-supplied URLs (website
 * scanner, preview scan, knowledge crawler entry points).
 *
 * Checks, in order: http/https only, no embedded credentials, hostname is
 * not a private/loopback/link-local literal or local name, and — the part
 * a literal check cannot do — every DNS answer for the hostname is a
 * public address. A public name resolving to 169.254.169.254 or a LAN
 * address is blocked.
 *
 * Residual risk (documented): resolution is checked immediately before
 * each fetch/redirect hop, which narrows but does not eliminate DNS
 * rebinding TOCTOU — the fetch itself re-resolves. Fully pinning the
 * validated address requires a custom HTTP dispatcher/agent with a lookup
 * override (undici Agent), which is not a declared dependency today; add
 * it as one and pin per-request to close the window completely.
 */

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function inV4Range(ip: number, base: string, prefix: number): boolean {
  const baseInt = ipv4ToInt(base)!;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) === (baseInt & mask);
}

const BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],        // "this host" / unspecified
  ['10.0.0.0', 8],       // RFC 1918
  ['100.64.0.0', 10],    // CGNAT shared address space
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local (cloud metadata)
  ['172.16.0.0', 12],    // RFC 1918
  ['192.0.0.0', 29],     // IETF protocol assignments
  ['192.0.2.0', 24],     // TEST-NET-1 documentation
  ['192.168.0.0', 16],   // RFC 1918
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // TEST-NET-2 documentation
  ['203.0.113.0', 24],   // TEST-NET-3 documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved (incl. broadcast)
];

export function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const kind = isIP(clean);
  if (kind === 4) {
    const n = ipv4ToInt(clean);
    if (n === null) return true;
    return BLOCKED_V4.some(([base, prefix]) => inV4Range(n, base, prefix));
  }
  if (kind === 6) {
    if (clean === '::' || clean === '::1') return true;
    // IPv4-mapped / compatible: judge by the embedded IPv4 address.
    const mapped = clean.match(/^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateIpAddress(mapped[1]);
    const firstHextet = parseInt(clean.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (clean.startsWith('2001:db8:') || clean === '2001:db8::') return true; // documentation
    if (clean.startsWith('100::') || clean.startsWith('0100:')) return true; // 100::/64 discard-only (approx.)
    if (clean.startsWith('64:ff9b:')) return true; // NAT64 well-known prefix can embed private v4
    return false;
  }
  return true; // unparseable — fail closed
}

/** Literal-hostname check (no DNS). DNS answers are checked separately. */
export function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) return true;
  if (lower.endsWith('.internal') || lower.endsWith('.intranet') || lower.endsWith('.home.arpa')) return true;
  const bare = lower.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return isPrivateIpAddress(bare);
  return false;
}

export type DnsLookupAll = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: DnsLookupAll = (hostname) =>
  dns.lookup(hostname, { all: true, verbatim: true });

export interface AssertPublicUrlOptions {
  /** Local-dev escape hatch (ALLOW_LOCALHOST_CRAWL). Never set in prod. */
  allowPrivateHosts?: boolean;
  lookupImpl?: DnsLookupAll;
}

/**
 * Validates a user-supplied URL for server-side fetching, including DNS
 * resolution of the hostname. Throws SsrfBlockedError when blocked.
 * Call immediately before every fetch and every redirect hop.
 */
export async function assertPublicUrl(
  rawUrl: string | URL,
  options: AssertPublicUrlOptions = {},
): Promise<URL> {
  let url: URL;
  try {
    url = typeof rawUrl === 'string' ? new URL(rawUrl) : rawUrl;
  } catch {
    throw new SsrfBlockedError('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfBlockedError('URL must use http or https');
  }
  if (url.username || url.password) {
    throw new SsrfBlockedError('URLs with embedded credentials are not allowed');
  }
  if (!url.hostname) throw new SsrfBlockedError('URL must include a hostname');
  if (options.allowPrivateHosts) return url;

  if (isPrivateHostname(url.hostname)) {
    throw new SsrfBlockedError('Local and private network addresses are not allowed');
  }
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return url; // literal already judged above

  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await (options.lookupImpl || defaultLookup)(bare);
  } catch {
    throw new SsrfBlockedError('Could not resolve hostname');
  }
  if (!answers.length) throw new SsrfBlockedError('Could not resolve hostname');
  for (const answer of answers) {
    if (isPrivateIpAddress(answer.address)) {
      throw new SsrfBlockedError('Hostname resolves to a private network address');
    }
  }
  return url;
}
