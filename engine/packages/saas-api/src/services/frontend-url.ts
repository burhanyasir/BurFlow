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
      const host = new URL(raw).hostname;
      if (!host.endsWith('.onrender.com')) return raw;
    } catch {
      /* malformed APP_URL: fall through to the safe default */
    }
  }
  const redirect = process.env.GOOGLE_REDIRECT_URI;
  if (redirect) {
    try {
      const origin = new URL(redirect).origin;
      if (!new URL(origin).hostname.endsWith('.onrender.com')) return origin;
    } catch { /* ignore malformed redirect URI */ }
  }
  return 'https://bur-flow.vercel.app';
}
