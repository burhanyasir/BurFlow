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
 */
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
      if ((url.protocol === 'http:' || url.protocol === 'https:')
        && !url.hostname.endsWith('.onrender.com')) return url.origin;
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
      if ((url.protocol === 'http:' || url.protocol === 'https:')
        && !url.hostname.endsWith('.onrender.com')) return url.origin;
    } catch { /* ignore malformed redirect URI */ }
  }
  return 'https://bur-flow.vercel.app';
}
