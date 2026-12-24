import { isProductionLikeNodeEnv } from '../utils/env-config';

/**
 * Base URL for links a human opens in a browser (password reset,
 * email verification, Google token handoff).
 *
 * APP_URL is the operator-configured public URL, but in production it
 * has repeatedly been set to the API host (burflow.onrender.com),
 * which has no frontend routes — reset links landed on
 * "Cannot GET /reset-password". An .onrender.com host is therefore
 * never a valid frontend: fall back to the Google redirect origin
 * when configured, else the production frontend.
 *
 * Same trap, wider host class (ops 1432): APP_URL on localhost, an
 * example/reserved domain, a private/loopback IP or an intranet
 * suffix (*.local / *.internal) passed preflight (https + host) and
 * was put verbatim into every verify/reset link — delivered mail
 * whose link no customer can open, so flipping
 * REQUIRE_EMAIL_VERIFICATION on it locks unverified users out. In a
 * production-like env such a host falls back like the API host;
 * dev/test keep localhost for local work.
 */
const NON_PUBLIC_SUFFIXES = [
  'localhost', 'local', 'internal', 'home.arpa', 'arpa', 'onion',
  'alt', 'example', 'invalid', 'test',
  'example.com', 'example.org', 'example.net', 'example.co.uk',
];

/** Can a customer's browser resolve/reach this host on the public
 *  internet? Reserved/example names, intranet suffixes, single-label
 *  intranet names and private/loopback/link-local IPs cannot.
 *  Label-boundary suffix match: notexample.com and
 *  example.com.burflow.co stay public. Mirror in
 *  engine/scripts/validate-env.js — keep the two in sync. */
export function isPublicFrontendHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (NON_PUBLIC_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
    return false;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return false;
    return !(a === 0 || a === 10 || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || a >= 240);
  }
  if (host.includes(':')) {
    // IPv6 literal: loopback, unspecified, link-local, unique-local.
    return !(host === '::1' || host === '::'
      || /^fe[89ab]/.test(host) || /^f[cd]/.test(host));
  }
  // Single-label names are intranet-only; a public frontend host
  // always carries a dot.
  return host.includes('.');
}

function usableFrontendOrigin(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.hostname.endsWith('.onrender.com')) return false;
  if (isProductionLikeNodeEnv(process.env.NODE_ENV)
    && !isPublicFrontendHost(url.hostname)) return false;
  return true;
}

export function frontendBaseUrl(configured?: string): string {
  const raw = (configured ?? process.env.APP_URL ?? '').replace(/\/+$/, '');
  if (raw) {
    try {
      const url = new URL(raw);
      // Canonical origin only: every caller appends a route
      // (`${base}/reset-password…`), so a near-miss APP_URL with a
      // path/query/hash/whitespace produced broken email links and
      // userinfo leaked its credential into them. Normal config is
      // unchanged; a non-default port is kept.
      if (usableFrontendOrigin(url)) return url.origin;
    } catch {
      /* malformed APP_URL: fall through to the safe default */
    }
  }
  const redirect = process.env.GOOGLE_REDIRECT_URI;
  if (redirect) {
    try {
      const url = new URL(redirect);
      // http(s) only: a non-web scheme (ftp://…) has an origin too,
      // and returning it would put that scheme in every email link.
      if (usableFrontendOrigin(url)) return url.origin;
    } catch { /* ignore malformed redirect URI */ }
  }
  return 'https://bur-flow.vercel.app';
}
