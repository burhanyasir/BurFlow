import { promises as dns } from 'dns';
import * as http from 'http';
import * as https from 'https';
import { isIP } from 'net';
import { Readable } from 'stream';
import * as zlib from 'zlib';

/**
 * SSRF guard + pinned fetch for the knowledge crawler.
 *
 * MIRROR of engine/packages/saas-core/src/services/ssrf-guard.ts and
 * safe-fetch.ts: this package cannot depend on saas-core (its barrel
 * pulls in pg/bcrypt/repositories), so the classification is duplicated
 * here instead of the previous regex list, which missed NAT64
 * (64:ff9b::/96), multicast, site-local, hex IPv4-mapped forms
 * (::ffff:7f00:1), documentation/benchmark ranges and bracketed IPv6
 * literals entirely. Keep the two in sync — both are covered by the
 * same test vectors (ssrf.test.ts here, ssrf-and-token-hashing in
 * saas-core). Extracting a shared leaf package is the long-term fix.
 *
 * fetchPublicUrl pins the connection to the guard-validated address
 * set (custom lookup), closing the DNS-rebinding TOCTOU; redirects are
 * manual-only so every hop is re-validated, and only the scheme's
 * standard port (80/443) is allowed.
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
  return n >>> 0;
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
  ['192.12.109.0', 24],  // AS112-v4 anycast
  ['192.31.196.0', 24],  // AS112 anycast
  ['192.52.193.0', 24],  // AMT anycast
  ['192.88.99.0', 24],   // deprecated 6to4 relay anycast
  ['192.168.0.0', 16],   // RFC 1918
  ['192.175.48.0', 24],  // direct delegation AS112
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // TEST-NET-2 documentation
  ['203.0.113.0', 24],   // TEST-NET-3 documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved (incl. broadcast)
];

function isPrivateIpv4Int(n: number): boolean {
  return BLOCKED_V4.some(([base, prefix]) => inV4Range(n, base, prefix));
}

/** Expand an IPv6 literal to its 8 hextets, or null if unparseable. */
function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0];
  // Embedded IPv4 tail (::ffff:127.0.0.1) -> two hextets.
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
  // ::/128 unspecified, ::1/128 loopback.
  if (h.every((x) => x === 0)) return true;
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true;
  // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::a.b.c.d (incl. hex
  // forms like ::ffff:7f00:1 / ::7f00:1): judge the embedded address.
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return isPrivateIpv4Int(embeddedV4);
  if (h.slice(0, 6).every((x) => x === 0)) return isPrivateIpv4Int(embeddedV4);
  // IPv4-translated ::ffff:0:0:0/96.
  if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) {
    return isPrivateIpv4Int(embeddedV4);
  }
  // NAT64: 64:ff9b::/96 (well-known) and 64:ff9b:1::/48 (local-use) —
  // the translator can reach the embedded (possibly private) IPv4.
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true;
  // 100::/64 discard-only.
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  // 2001::/32 Teredo (embeds an IPv4), 2001:2::/48 benchmarking,
  // 2001:db8::/32 documentation, 2001:10::/28 + 2001:20::/28 ORCHID.
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8
    || (h[1] >= 0x0010 && h[1] <= 0x002f))) return true;
  // 2002::/16 6to4: judge the embedded IPv4 in hextets 1-2.
  if (h[0] === 0x2002) return isPrivateIpv4Int(((h[1] << 16) | h[2]) >>> 0);
  // 5f00::/16 SRv6 segment IDs.
  if (h[0] === 0x5f00) return true;
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

export function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const kind = isIP(clean);
  if (kind === 4) {
    const n = ipv4ToInt(clean);
    if (n === null) return true;
    return isPrivateIpv4Int(n);
  }
  if (kind === 6) return isPrivateIpv6(clean);
  return true; // unparseable — fail closed
}

/** Literal-hostname check (no DNS). DNS answers are checked separately. */
export function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) return true;
  // security158: the bare home.arpa apex (RFC 8375 special-use) too —
  // endsWith('.home.arpa') only caught subdomains, and the dotless
  // rule below cannot catch a dotted name.
  if (lower.endsWith('.internal') || lower.endsWith('.intranet')
    || lower === 'home.arpa' || lower.endsWith('.home.arpa')) return true;
  // security157: mirror of saas-core — local-only suffixes
  // (.lan/.home/.corp/.localdomain) and dotless single-label names
  // resolve only on a LAN, never on the public internet.
  if (lower.endsWith('.lan') || lower.endsWith('.home')
    || lower.endsWith('.corp') || lower.endsWith('.localdomain')) return true;
  const bare = lower.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return isPrivateIpAddress(bare);
  if (!bare.includes('.')) return true;
  return false;
}

/**
 * Only the scheme's standard port is allowed by default: a tenant URL
 * like https://public-host:2379/ or :6379/ must not become a probe of
 * whatever service happens to listen there. `allowedPorts: 'any'` is an
 * operator escape hatch (e.g. self-hosted webhook receivers on :5678),
 * never tenant-controlled.
 */
export function isAllowedUrlPort(url: URL, allowedPorts?: number[] | 'any'): boolean {
  if (allowedPorts === 'any') return true;
  const standard = url.protocol === 'https:' ? 443 : 80;
  const port = url.port ? Number(url.port) : standard;
  if (allowedPorts) return allowedPorts.includes(port);
  return port === standard;
}

/**
 * Redirect policy for content-ingesting fetchers (scanner, crawler,
 * sitemap, preview, verify-install): a redirect may only stay on the
 * same site as the ORIGINAL url (same host or www<->apex variant) and
 * may never downgrade https -> http. SSRF validation alone allowed a
 * tenant page (parked domain, compromised page, affiliate bounce) to
 * 30x to a foreign site whose text/prices were then ingested as the
 * tenant's own page under the pre-redirect URL. Subdomains other than
 * www are a different site for this purpose, matching the existing
 * child-sitemap policy. Keep in sync with the mirrored copy in
 * knowledge-pipeline/src/parsers/ssrf.ts.
 */
export function isAllowedRedirectTarget(initial: URL, target: URL): boolean {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
  if (initial.protocol === 'https:' && target.protocol !== 'https:') return false;
  const key = (h: string) => h.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  return key(target.hostname) === key(initial.hostname);
}

export type DnsLookupAll = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: DnsLookupAll = (hostname) =>
  dns.lookup(hostname, { all: true, verbatim: true });

export interface AssertPublicUrlOptions {
  /** Local-dev escape hatch (ALLOW_LOCALHOST_CRAWL). Never set in prod. */
  allowPrivateHosts?: boolean;
  lookupImpl?: DnsLookupAll;
  /** Extra/any ports beyond the scheme standard. Operator-set only. */
  allowedPorts?: number[] | 'any';
  /**
   * Bound on DNS resolution (ops 0953). Callers arm their fetch timer
   * only after validation, so a hung resolver wedged a scan past
   * every deadline (sequential due-scan tick held until restart).
   * Timeout fails closed exactly like a resolution error.
   */
  dnsTimeoutMs?: number;
}

/** Default DNS bound: generous for a cold resolver, far below any
 *  caller deadline (scanner hop 10s, crawl cap 600s). */
export const DEFAULT_DNS_TIMEOUT_MS = 5_000;

async function lookupBounded(
  lookup: DnsLookupAll,
  hostname: string,
  dnsTimeoutMs?: number,
): Promise<Array<{ address: string; family: number }>> {
  const budgetMs = Number.isFinite(dnsTimeoutMs) && (dnsTimeoutMs as number) > 0
    ? Math.min(30_000, Math.max(10, dnsTimeoutMs as number))
    : DEFAULT_DNS_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookup(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timed out')), budgetMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ResolvedPublicUrl {
  url: URL;
  /** Validated public addresses; pin the connection to these. */
  addresses: Array<{ address: string; family: number }>;
}

/**
 * Validates a user-supplied URL for server-side fetching, including DNS
 * resolution of the hostname, and returns the validated address set so
 * the caller can pin the connection (see fetchPublicUrl). Throws
 * SsrfBlockedError when blocked. Call immediately before every fetch
 * and every redirect hop.
 */
export async function resolvePublicUrl(
  rawUrl: string | URL,
  options: AssertPublicUrlOptions = {},
): Promise<ResolvedPublicUrl> {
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
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  if (options.allowPrivateHosts) {
    // Dev/test only: still resolve so a pinned fetch has an address set.
    if (isIP(bare)) return { url, addresses: [{ address: bare, family: isIP(bare) }] };
    try {
      const answers = await lookupBounded(options.lookupImpl || defaultLookup, bare, options.dnsTimeoutMs);
      if (answers.length) return { url, addresses: answers };
    } catch { /* fall through to hostname-as-address for the lookup pin */ }
    return { url, addresses: [] };
  }
  if (!isAllowedUrlPort(url, options.allowedPorts)) {
    throw new SsrfBlockedError('URL port is not allowed');
  }
  if (isPrivateHostname(url.hostname)) {
    throw new SsrfBlockedError('Local and private network addresses are not allowed');
  }
  if (isIP(bare)) {
    return { url, addresses: [{ address: bare, family: isIP(bare) }] };
  }

  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await lookupBounded(options.lookupImpl || defaultLookup, bare, options.dnsTimeoutMs);
  } catch {
    throw new SsrfBlockedError('Could not resolve hostname');
  }
  if (!answers.length) throw new SsrfBlockedError('Could not resolve hostname');
  for (const answer of answers) {
    if (isPrivateIpAddress(answer.address)) {
      throw new SsrfBlockedError('Hostname resolves to a private network address');
    }
  }
  return { url, addresses: answers };
}

export async function assertPublicUrl(
  rawUrl: string | URL,
  options: AssertPublicUrlOptions = {},
): Promise<URL> {
  return (await resolvePublicUrl(rawUrl, options)).url;
}

export interface FetchPublicUrlOptions extends AssertPublicUrlOptions {
  /**
   * Address set already validated by resolvePublicUrl for this exact
   * origin (ops 1353, mirroring saas-core safe-fetch ops 1153).
   * Threading it avoids a second DNS resolution inside the fetch —
   * the assert-then-fetch sequence previously resolved twice per
   * hop, so a transient DNS failure on the redundant lookup killed
   * fetches of healthy sites. Fail-closed: an origin mismatch or a
   * private address in the set throws instead of fetching.
   */
  resolved?: ResolvedPublicUrl;
}

function normaliseHeaders(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  const headers = init?.headers as any;
  if (!headers) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value: string, key: string) => { out[key.toLowerCase()] = value; });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value);
  } else {
    for (const [key, value] of Object.entries(headers)) {
      if (value !== undefined) out[key.toLowerCase()] = String(value);
    }
  }
  // Host/content-length are derived from the URL/body by the request
  // itself; a caller-supplied Host would desync routing from the
  // validated hostname. Accept-Encoding is ours: we decompress.
  delete out.host;
  delete out['content-length'];
  delete out.connection;
  out['accept-encoding'] = 'gzip, deflate, br';
  return out;
}

function bodyBuffer(body: RequestInit['body']): Buffer | null {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new Error('fetchPublicUrl: unsupported request body type');
}

export async function fetchPublicUrl(
  rawUrl: string | URL,
  init: RequestInit = {},
  options: FetchPublicUrlOptions = {},
): Promise<Response> {
  if (init.redirect && init.redirect !== 'manual') {
    // Automatic redirects would bypass per-hop SSRF validation and can
    // forward signed payloads cross-origin. Callers follow manually.
    throw new Error('fetchPublicUrl: redirect must be manual');
  }
  let url: URL;
  let addresses: Array<{ address: string; family: number }>;
  if (options.resolved) {
    try {
      url = typeof rawUrl === 'string' ? new URL(rawUrl) : rawUrl;
    } catch {
      throw new SsrfBlockedError('Invalid URL');
    }
    if (options.resolved.url.origin !== url.origin) {
      throw new SsrfBlockedError('Resolved address set does not match the fetch URL origin');
    }
    if (url.username || url.password) {
      throw new SsrfBlockedError('URLs with embedded credentials are not allowed');
    }
    if (!options.allowPrivateHosts) {
      if (!isAllowedUrlPort(url, options.allowedPorts)) {
        throw new SsrfBlockedError('URL port is not allowed');
      }
      if (isPrivateHostname(url.hostname)) {
        throw new SsrfBlockedError('Local and private network addresses are not allowed');
      }
      if (!options.resolved.addresses.length) {
        throw new SsrfBlockedError('Resolved address set is empty');
      }
      for (const answer of options.resolved.addresses) {
        if (isPrivateIpAddress(answer.address)) {
          throw new SsrfBlockedError('Hostname resolves to a private network address');
        }
      }
    }
    addresses = options.resolved.addresses;
  } else {
    ({ url, addresses } = await resolvePublicUrl(rawUrl, options));
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const isHttps = url.protocol === 'https:';
  const port = url.port ? Number(url.port) : (isHttps ? 443 : 80);
  const payload = bodyBuffer(init.body);
  const headers = normaliseHeaders(init);
  if (payload) headers['content-length'] = String(payload.length);

  const signal = init.signal || undefined;
  if (signal?.aborted) {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  }

  return new Promise<Response>((resolve, reject) => {
    const mod = isHttps ? https : http;
    const req = mod.request({
      hostname,
      port,
      path: url.pathname + url.search,
      method: (init.method || 'GET').toUpperCase(),
      headers,
      // Pin: the resolver only ever sees the validated address set.
      // NOTE: `lookup` is an Agent option — passed at request level it
      // is silently ignored and the connection re-resolves (verified
      // empirically; the agency scanner's original pin had this bug).
      // A fresh agent per request also prevents pooled-socket reuse
      // across different pins. Empty address set happens only on the
      // allowPrivateHosts dev path when resolution failed there.
      ...(addresses.length ? {
        agent: new (mod as any).Agent({
          lookup: (_host: string, lookupOptions: any, callback: any) => {
            if (lookupOptions && lookupOptions.all) return callback(null, addresses);
            const first = addresses[0];
            return callback(null, first.address, first.family);
          },
          autoSelectFamily: true,
        }),
      } : {}),
      ...(isHttps && !isIP(hostname) ? { servername: hostname } : {}),
    } as http.RequestOptions, (res) => {
      const status = res.statusCode || 0;
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      // 101/204/205/304 must not carry a body in a Response.
      if (status === 101 || status === 204 || status === 205 || status === 304) {
        res.resume();
        resolve(new Response(null, { status, headers: responseHeaders }));
        return;
      }
      let stream: NodeJS.ReadableStream = res;
      const encoding = String(res.headers['content-encoding'] || '').toLowerCase().trim();
      if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      if (stream !== res) {
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
        // A corrupt compressed body must error the reader, not hang it.
        res.on('error', (err) => (stream as any).destroy(err));
      }
      const webStream = Readable.toWeb(stream as Readable) as unknown as ReadableStream;
      resolve(new Response(webStream, { status, headers: responseHeaders }));
    });

    const onAbort = () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      req.destroy(err);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => signal.removeEventListener('abort', onAbort));
    }
    req.on('error', reject);
    req.on('close', () => { try { (req as any).agent?.destroy?.(); } catch { /* already gone */ } });
    if (payload) req.write(payload);
    req.end();
  });
}
