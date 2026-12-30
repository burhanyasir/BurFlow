/**
 * Security158: the bare `home.arpa` name bypassed every private-host
 * fence (security131-137/150/155/156/157 class, new host form).
 *
 * isPrivateHostname (saas-core ssrf-guard) and its mirrors
 * (knowledge-pipeline ssrf, frontend branding-safe, widget chat-ui,
 * extension background, lib ssrf-guard) refuse `*.home.arpa` via
 * endsWith('.home.arpa'), but the bare special-use domain itself —
 * `home.arpa`, RFC 8375, reserved for home-network naming and
 * resolved by the local resolver/HNCP, never delegated as a public
 * website — has no leading label, so the suffix check missed it and
 * the dotless rule (security157) does not apply: it contains a dot.
 * So `https://home.arpa/logo.png` classified as public everywhere
 * `https://router.home.arpa/logo.png` was refused: an agency admin
 * could plant it as a client workspace logo and client staff /
 * widget visitors auto-loaded it from their own home network on page
 * view, and a webhook/scanner/DB target could name the bare
 * home-network apex the subdomain form already blocks.
 *
 * Fix: every mirror classifies the exact `home.arpa` host (after the
 * existing lowercase + single-trailing-dot normalisation) as
 * private, alongside the existing `*.home.arpa` suffix. Dotted
 * public hosts that merely contain the labels (home.arpa.example.com,
 * arpa.example.com) stay allowed verbatim.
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

describe('security158 bare home.arpa intranet host', () => {
  it('core + knowledge-pipeline + frontend mirrors classify it private', () => {
    for (const host of ['home.arpa', 'HOME.ARPA', 'home.arpa.', 'router.home.arpa']) {
      expect(isPrivateHostname(host), host).toBe(true);
      expect(kpIsPrivateHostname(host), host).toBe(true);
      expect(feIsPrivateHostname(host), host).toBe(true);
    }
  });

  it('branding image, stored-link, webhook and extension gates refuse it', () => {
    const img = 'https://home.arpa/logo.png';
    expect(isSafeImageUrl(img)).toBe(false);
    expect(publicImageUrl(img)).toBeUndefined();
    expect(safeImageUrl(img)).toBeUndefined();
    expect(isPublicHttpUrl('https://home.arpa/page')).toBe(false);
    expect(safeWebsiteHref('https://home.arpa/page')).toBeUndefined();
    expect(validateWebhookUrl('https://home.arpa/hook')).not.toBeNull();
    expect(isPublicWebsiteUrl('https://home.arpa/')).toBe(false);
  });

  it('control: public hosts containing the labels stay allowed verbatim', () => {
    for (const host of ['home.arpa.example.com', 'arpa.example.com', 'home.example.com', 'example.com']) {
      expect(isPrivateHostname(host), host).toBe(false);
      expect(kpIsPrivateHostname(host), host).toBe(false);
      expect(feIsPrivateHostname(host), host).toBe(false);
    }
    expect(isSafeImageUrl('https://home.arpa.example.com/logo.png')).toBe(true);
    expect(publicImageUrl('https://home.arpa.example.com/logo.png'))
      .toBe('https://home.arpa.example.com/logo.png');
    expect(safeImageUrl('https://home.arpa.example.com/logo.png'))
      .toBe('https://home.arpa.example.com/logo.png');
    expect(isPublicHttpUrl('https://example.com/page')).toBe(true);
    expect(validateWebhookUrl('https://hooks.example.com/hook')).toBeNull();
    expect(isPublicWebsiteUrl('https://example.com/')).toBe(true);
  });
});
