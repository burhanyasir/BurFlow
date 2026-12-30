/**
 * Security155 (frontend twin): branding-safe isPrivateHostname claims
 * to mirror the API's isPrivateHostname, and safeImageUrl /
 * safeWebsiteHref are the render-time fences for stored logo/website
 * values in the owner dashboard (auto-loaded Settings preview,
 * clickable signup website). The mirror only classified plain IPv4,
 * ::1, ::ffff:<v4> and fc/fe/ff forms, so embedded-IPv4 forms the
 * server guard refuses — NAT64 64:ff9b::a9fe:a9fe (169.254.169.254
 * through a translator), 6to4 2002:c0a8:101:: (192.168.1.1),
 * IPv4-translated ::ffff:0:7f00:1, IPv4-compatible ::7f00:1 — plus
 * Teredo/documentation/discard/site-local and special IPv4 ranges
 * (TEST-NETs, 192.0.0.0/29) in a legacy/other-writer row still
 * auto-loaded / linkified in staff browsers. Mirror now classifies
 * exactly like the server guard.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore - frontend helpers, pure modules, imported to pin the mirror
import { safeImageUrl, isPrivateHostname } from '../../../../../frontend/src/lib/branding-safe';
// @ts-ignore - frontend helper, pure module
import { safeWebsiteHref } from '../../../../../frontend/src/lib/safe-url';

const EMBEDDED_PRIVATE = [
  'http://[64:ff9b::a9fe:a9fe]/logo.png',
  'http://[64:ff9b:1::a9fe:a9fe]/logo.png',
  'http://[2002:a9fe:a9fe::]/logo.png',
  'http://[2002:c0a8:101::]/logo.png',
  'http://[::ffff:0:7f00:1]/logo.png',
  'http://[::7f00:1]/logo.png',
  'http://[2001::1]/logo.png',
  'http://[2001:db8::1]/logo.png',
  'http://[100::1]/logo.png',
  'http://[fec0::1]/logo.png',
  'http://192.0.2.10/logo.png',
  'http://198.51.100.10/logo.png',
  'http://203.0.113.10/logo.png',
  'http://192.0.0.1/logo.png',
];

describe('security155 frontend embedded-IPv4 intranet forms', () => {
  it('safeImageUrl and safeWebsiteHref refuse embedded/special private hosts', () => {
    for (const url of EMBEDDED_PRIVATE) {
      expect(safeImageUrl(url), url).toBeUndefined();
      expect(safeWebsiteHref(url), url).toBeUndefined();
      expect(isPrivateHostname(new URL(url).hostname), url).toBe(true);
    }
  });

  it('keeps ordinary public values byte-identical', () => {
    for (const url of [
      'https://cdn.example.com/logo.png',
      'http://8.8.8.8/logo.png',
      'http://[2606:4700:4700::1111]/logo.png',
      'http://[2002:808:808::]/logo.png', // 6to4 of a public IPv4
      'http://203.0.114.10/logo.png',
    ]) {
      expect(safeImageUrl(url), url).toBe(url);
      expect(safeWebsiteHref(url), url).toBe(url);
    }
    expect(safeImageUrl('/uploads/logo.png')).toBe('/uploads/logo.png');
  });
});
