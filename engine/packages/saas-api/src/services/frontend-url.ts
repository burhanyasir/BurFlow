import { isPrivateHostname } from '@conversation-engine/saas-core';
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
 *  engine/scripts/validate-env.js — keep the two in sync.
 *
 *  security159: the private/intranet half delegates to the shared
 *  isPrivateHostname instead of a hand-rolled copy — the copy never
 *  received the security155/157/158 updates, so .lan/.home/.corp/
 *  .localdomain names, trailing-dot spellings (localhost., nas.),
 *  CGNAT/TEST-NET addresses and embedded-IPv4 IPv6 literals
 *  ([::ffff:7f00:1]) classified public and carried reset/verify
 *  links to hosts only the operator's network resolves. The
 *  reserved/example suffix list above stays local: those names are
 *  not private, they are simply never a real frontend. */
export function isPublicFrontendHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase()
    .replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  if (NON_PUBLIC_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
    return false;
  }
  // A dotted all-numeric host that is not a valid IPv4 literal
  // (999.1.1.1) is not a public name either; URL parsing normally
  // rejects/normalises it before here, direct callers still fail
  // closed like the old hand-rolled check did.
  if (/^\d+(\.\d+)+$/.test(host)
    && host.split('.').some((part) => Number(part) > 255)) return false;
  return !isPrivateHostname(host);
}

function usableFrontendOrigin(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  // security159: burflow.onrender.com. is the same API host — the
  // root dot defeated the suffix check and live reset tokens landed
  // in the API host's access logs.
  if (url.hostname.toLowerCase().replace(/\.$/, '').endsWith('.onrender.com')) return false;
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
