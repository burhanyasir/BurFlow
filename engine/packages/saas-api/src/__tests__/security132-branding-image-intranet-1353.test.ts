/**
 * Security132: branding image URLs (logo/avatar/favicon) auto-loaded in
 * other people's browsers were fenced to http(s) without credentials
 * but never to a public host — the residual of security131's class in
 * the shared image guard.
 *
 * isSafeImageUrl/publicImageUrl (utils/branding-validation) gate every
 * write (agency white-label branding set by an agency admin for a
 * CLIENT workspace, tenant settings.branding, widget config) and the
 * public read (publicWidgetConfig logo/avatar served to every visitor),
 * yet `http://192.168.1.1/...`, `http://169.254.169.254/...`,
 * `http://127.0.0.1:2375/...` or a `.local` host passed. The widget
 * then fired a GET from every visitor's browser at that intranet
 * address on page load, and the client staff Settings preview
 * (frontend safeImageUrl, same gap) fired it from the client's
 * browser — an agency admin (or a legacy/scanner-written row) probing
 * networks they do not own, no click. A branding image is hosted
 * publicly or it is not viewable by visitors anyway.
 *
 * Fix: the shared server guard rejects private/loopback/link-local/
 * local literal hosts (isPrivateHostname, the SSRF guard's check),
 * which closes write + public-read in one place; frontend
 * safeImageUrl mirrors it. Root-relative paths and inline raster data
 * URIs stay allowed; ordinary public URLs stay byte-identical. DNS
 * names resolving private are not resolved here (literal check, same
 * residual as security131).
 */
import { describe, it, expect } from 'vitest';
import { isSafeImageUrl, publicImageUrl } from '../utils/branding-validation';
import { publicWidgetConfig } from '../routes/widget';
// @ts-ignore - frontend helper, pure module, imported to pin the mirror
import { safeImageUrl } from '../../../../../frontend/src/lib/branding-safe';

const PRIVATE = [
  'http://127.0.0.1:2375/v1.24/containers/json',
  'http://169.254.169.254/latest/meta-data/',
  'http://192.168.1.1/admin/logo.png',
  'http://10.0.0.5/logo.png',
  'http://172.16.0.9/logo.png',
  'http://[::1]/logo.png',
  'http://[::ffff:127.0.0.1]/logo.png',
  'http://localhost:8080/logo.png',
  'https://printer.local/logo.png',
  'https://metadata.google.internal/logo.png',
  'https://nas.home.arpa/logo.png',
];

describe('security132 branding image intranet probe', () => {
  it('control: public https/http, root-relative and raster data URIs stay allowed verbatim', () => {
    for (const url of [
      'https://cdn.example.com/logo.png',
      'http://images.example.co.uk/avatar.jpg?v=2',
      '/uploads/logo.png',
      'data:image/png;base64,iVBORw0KGgo=',
    ]) {
      expect(isSafeImageUrl(url), url).toBe(true);
      expect(publicImageUrl(url), url).toBe(url);
      expect(safeImageUrl(url), url).toBe(url);
    }
  });

  it('private/loopback/link-local/local image hosts are rejected by the shared guard', () => {
    for (const url of PRIVATE) {
      expect(isSafeImageUrl(url), url).toBe(false);
      expect(publicImageUrl(url), url).toBeUndefined();
    }
  });

  it('legacy stored private logo/avatar never reach the public widget config', () => {
    const pub = publicWidgetConfig(
      { logoUrl: 'http://192.168.1.1/logo.png', avatarUrl: 'http://169.254.169.254/a.png' },
      false,
      { logoUrl: 'https://printer.local/logo.png' } as any,
    );
    expect(pub?.logoUrl).toBeUndefined();
    expect(pub?.avatarUrl).toBeUndefined();
  });

  it('frontend safeImageUrl mirrors the private-host rejection (Settings preview / owner inbox)', () => {
    for (const url of PRIVATE) {
      expect(safeImageUrl(url), url).toBeUndefined();
    }
  });
});
