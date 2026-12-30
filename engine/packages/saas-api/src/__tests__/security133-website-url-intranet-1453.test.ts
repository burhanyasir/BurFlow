/**
 * Security133: the stored business website was fenced to a dotted
 * http(s) hostname without credentials (security33/34) but never to a
 * PUBLIC host — the residual of security131/132's class in the shared
 * website guard.
 *
 * normalizeWebsiteUrl gates every website write (unauthenticated
 * signup websiteUrl, tenant create/update, onboarding
 * primaryWebsite), yet `http://192.168.1.1/admin`,
 * `http://169.254.169.254/`, `http://127.0.0.1:2375/` or a `.local`
 * host passed and was stored verbatim. signup_events is what the
 * platform owner's SignupDashboard renders as a link ("open their
 * website to see the business"), so a stranger's signup planted a
 * one-click navigation from the owner's browser into the owner's own
 * LAN / loopback services; the same value seeds the widget domain
 * allowlist and is handed to the crawl queue. A business website is
 * public or it is not the business's website.
 *
 * Fix: the shared server guard rejects private/loopback/link-local/
 * local literal hosts (isPrivateHostname, the SSRF guard's check),
 * and the frontend render guard safeWebsiteHref mirrors it so legacy
 * rows stay inert text in the owner dashboard (and in the signature
 * generator). Ordinary public URLs and bare domains stay
 * byte-identical. DNS names resolving private are not resolved here
 * (literal check, same residual as security131/132).
 */
import { describe, it, expect } from 'vitest';
import { normalizeWebsiteUrl } from '../utils/website-url';
// @ts-ignore - frontend helper, pure module, imported to pin the mirror
import { safeWebsiteHref } from '../../../../../frontend/src/lib/safe-url';

const PRIVATE = [
  'http://127.0.0.1:2375/v1.24/containers/json',
  'http://169.254.169.254/latest/meta-data/',
  'http://192.168.1.1/admin',
  '192.168.0.1/router',
  'http://10.0.0.5/internal',
  'http://172.16.0.9/internal',
  'http://100.64.0.1/internal',
  'https://router.local/admin',
  'https://nas.internal/files',
  'https://printer.home.arpa/',
  'http://[::ffff:127.0.0.1]/admin',
];

describe('security133 website URL intranet host', () => {
  it('server guard refuses private/loopback/link-local/local website hosts at write', () => {
    for (const url of PRIVATE) {
      expect(normalizeWebsiteUrl(url), url).toBeUndefined();
    }
  });

  it('frontend render guard keeps legacy private-host rows inert', () => {
    for (const url of PRIVATE) {
      expect(safeWebsiteHref(url), url).toBeUndefined();
    }
  });

  it('public websites stay byte-identical', () => {
    expect(normalizeWebsiteUrl('https://acme.example.com/pricing')).toBe('https://acme.example.com/pricing');
    expect(normalizeWebsiteUrl('acme.example.com')).toBe('https://acme.example.com/');
    expect(normalizeWebsiteUrl('https://8.8.8.8/status')).toBe('https://8.8.8.8/status');
    expect(safeWebsiteHref('https://acme.example.com/pricing')).toBe('https://acme.example.com/pricing');
    expect(safeWebsiteHref('https://8.8.8.8/status')).toBe('https://8.8.8.8/status');
  });

  it('existing fences unchanged: scheme, credentials, dotted host', () => {
    expect(normalizeWebsiteUrl('javascript:alert(1)')).toBeUndefined();
    expect(normalizeWebsiteUrl('https://trusted.example@evil.example/')).toBe('https://evil.example/');
    expect(normalizeWebsiteUrl('https://localhost/admin')).toBeUndefined();
    expect(safeWebsiteHref('data:text/html,<script>1</script>')).toBeUndefined();
    expect(safeWebsiteHref('https://user:pass@acme.example.com/')).toBeUndefined();
  });
});
