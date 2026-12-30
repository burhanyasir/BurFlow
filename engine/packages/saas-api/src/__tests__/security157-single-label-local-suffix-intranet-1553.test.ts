/**
 * Security157: single-label and local-only-suffix hostnames bypassed
 * every private-host fence (security131-137/150/155/156 class, new
 * host form).
 *
 * isPrivateHostname (saas-core ssrf-guard) and its four mirrors
 * (knowledge-pipeline ssrf, frontend branding-safe, widget chat-ui,
 * extension background) refused localhost/.local/.internal/.intranet/
 * .home.arpa and private IP literals, but a hostname with NO dot at
 * all — `https://nas/logo.png`, `https://router/admin`,
 * `https://intranet/` — and the local-only suffixes routers actually
 * hand out (.lan, .home, .corp, .localdomain; none is delegated in
 * public DNS, they resolve only through the viewer's LAN resolver /
 * search domains) classified as public. So an agency admin could
 * plant `https://nas/logo.png` or `https://fritz.lan/logo.png` as a
 * client workspace logo (isSafeImageUrl gate), the public read served
 * it verbatim, and client staff / widget visitors auto-loaded it from
 * their own LAN on page view — the security132 intranet probe with a
 * name only the viewer's network can resolve. The same gap let a
 * webhook/DB/scanner target name a single-label internal service and
 * let the lead extension open a scraped `https://nas/` in the
 * operator's browser (security150 surface). A public hostname is a
 * dotted FQDN; a dotless name can only ever be intranet.
 *
 * Fix: every mirror classifies a dotless hostname and the
 * .lan/.home/.corp/.localdomain suffixes as private. Dotted public
 * hosts, public IP literals and root-relative paths stay identical.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { isPrivateHostname } from '@conversation-engine/saas-core';
import { isSafeImageUrl, publicImageUrl } from '../utils/branding-validation';
import { isPublicHttpUrl } from '../utils/website-url';
import { validateWebhookUrl } from '../routes/webhooks';
// @ts-ignore - knowledge-pipeline mirror, pure module
import { isPrivateHostname as kpIsPrivateHostname } from '../../../knowledge-pipeline/src/parsers/ssrf';
// @ts-ignore - frontend helper, pure module, imported to pin the mirror
import { safeImageUrl, isPrivateHostname as feIsPrivateHostname } from '../../../../../frontend/src/lib/branding-safe';
// @ts-ignore - frontend helper, pure module
import { safeWebsiteHref } from '../../../../../frontend/src/lib/safe-url';

const backgroundSource = readFileSync(
  join(__dirname, '../../../../../extension/background.js'),
  'utf8',
);
function loadExtensionGuard(): (rawUrl: unknown) => boolean {
  const start = backgroundSource.indexOf('// ── Public-website guard');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = backgroundSource.indexOf('// ── Tab Helpers', start);
  expect(end).toBeGreaterThan(start);
  const block = backgroundSource.slice(start, end);
  return new Function(`${block}; return isPublicWebsiteUrl;`)() as (
    rawUrl: unknown,
  ) => boolean;
}
const isPublicWebsiteUrl = loadExtensionGuard();

const LOCAL_NAMES = [
  'nas',
  'router',
  'intranet',
  'metadata',
  'fritz.lan',
  'nas.lan',
  'printer.home',
  'wiki.corp',
  'server.localdomain',
  'deep.sub.domain.lan',
];

describe('security157 single-label / local-suffix intranet hosts', () => {
  it('core + knowledge-pipeline + frontend mirrors classify them private', () => {
    for (const host of LOCAL_NAMES) {
      expect(isPrivateHostname(host), host).toBe(true);
      expect(kpIsPrivateHostname(host), host).toBe(true);
      expect(feIsPrivateHostname(host), host).toBe(true);
    }
  });

  it('branding image, stored-link and webhook gates refuse them', () => {
    for (const host of LOCAL_NAMES) {
      const img = `https://${host}/logo.png`;
      expect(isSafeImageUrl(img), img).toBe(false);
      expect(publicImageUrl(img), img).toBeUndefined();
      expect(safeImageUrl(img), img).toBeUndefined();
      expect(isPublicHttpUrl(`https://${host}/page`), host).toBe(false);
      expect(safeWebsiteHref(`https://${host}/page`), host).toBeUndefined();
      expect(validateWebhookUrl(`https://${host}/hook`), host).not.toBeNull();
      expect(isPublicWebsiteUrl(`https://${host}/`), host).toBe(false);
    }
  });

  it('control: dotted public hosts and public IPs stay allowed verbatim', () => {
    for (const host of ['cdn.example.com', 'images.example.co.uk', 'example.com', '8.8.8.8', 'home.example.com', 'lan.example.com']) {
      expect(isPrivateHostname(host), host).toBe(false);
      expect(kpIsPrivateHostname(host), host).toBe(false);
      expect(feIsPrivateHostname(host), host).toBe(false);
    }
    expect(isSafeImageUrl('https://cdn.example.com/logo.png')).toBe(true);
    expect(publicImageUrl('https://cdn.example.com/logo.png')).toBe('https://cdn.example.com/logo.png');
    expect(safeImageUrl('https://cdn.example.com/logo.png')).toBe('https://cdn.example.com/logo.png');
    expect(isPublicHttpUrl('https://example.com/page')).toBe(true);
    expect(validateWebhookUrl('https://hooks.example.com/hook')).toBeNull();
    expect(isPublicWebsiteUrl('https://example.com/')).toBe(true);
    // Root-relative branding paths are not hostnames at all.
    expect(isSafeImageUrl('/uploads/logo.png')).toBe(true);
  });
});
