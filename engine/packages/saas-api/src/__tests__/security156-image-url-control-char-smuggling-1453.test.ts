/**
 * Security156: ASCII tab/CR/LF smuggled into a "root-relative" branding
 * image URL bypassed the security132 private-host fence.
 *
 * isSafeImageUrl/publicImageUrl (utils/branding-validation) and the
 * frontend mirror safeImageUrl (lib/branding-safe) allowed any value
 * starting with a single '/' (not '//', no backslash) as a root-relative
 * path, without rejecting control characters. The WHATWG URL parser
 * strips ASCII tab/CR/LF anywhere in the input before parsing, so
 * `/<TAB>/192.168.1.1/logo.png` — which passes the single-slash check —
 * is parsed by the browser as the protocol-relative
 * `//192.168.1.1/logo.png` and auto-loaded as an <img> from the
 * viewer's own LAN. An agency admin could plant it as a client
 * workspace's logo/avatar (agency branding write, tenant
 * settings.branding, widget config all gate on isSafeImageUrl), the
 * public read (publicWidgetConfig logo/avatar) served it verbatim,
 * and the client staff Settings preview (frontend safeImageUrl) fired
 * the intranet GET on page view, no click — the exact probe
 * security132 closed for the plain `http://192.168.1.1/...` spelling.
 * (The widget bundle itself already refused control characters in
 * sanitizeWidgetUrl, so widget visitors were shielded by that layer;
 * the dashboard preview and every other consumer of the stored/public
 * value were not.)
 *
 * Fix: both guards refuse any ASCII control character (U+0000–U+001F,
 * U+007F) in a non-data-URI image URL — the same fence the widget
 * sanitizer already applies — so the value the guard judges is the
 * value the browser parses. Public URLs, root-relative paths and
 * raster data URIs (whose base64 may legitimately wrap) stay
 * byte-identical.
 */
import { describe, it, expect } from 'vitest';
import { isSafeImageUrl, publicImageUrl } from '../utils/branding-validation';
import { publicWidgetConfig } from '../routes/widget';
// @ts-ignore - frontend helper, pure module, imported to pin the mirror
import { safeImageUrl } from '../../../../../frontend/src/lib/branding-safe';

const SMUGGLED = [
  '/\t/192.168.1.1/logo.png',
  '/\n/169.254.169.254/latest/meta-data/',
  '/\r/127.0.0.1:2375/v1.24/containers/json',
  '/\t\\192.168.1.1/logo.png',
  '/\n/printer.local/logo.png',
  // Control chars anywhere else in a non-data URL are refused too:
  // the guard must judge the same string the browser parses.
  'https://cdn.example.com/lo\tgo.png',
  '/uploads/lo\ngo.png',
  '/uploads/logo.png\u0000',
  '/uploads/logo.png\u007f',
];

describe('security156 image URL control-char smuggling', () => {
  it('control: public https/http, root-relative and raster data URIs stay allowed verbatim', () => {
    for (const url of [
      'https://cdn.example.com/logo.png',
      'http://images.example.co.uk/avatar.jpg?v=2',
      '/uploads/logo.png',
      '/uploads/my logo.png',
      'data:image/png;base64,iVBORw0KGgo=',
      'data:image/png;base64,iVBORw0K\nGgo=',
    ]) {
      expect(isSafeImageUrl(url), url).toBe(true);
      expect(publicImageUrl(url), url).toBe(url);
      expect(safeImageUrl(url), url).toBe(url);
    }
  });

  it('tab/CR/LF-smuggled protocol-relative private hosts are refused at write, public read and dashboard render', () => {
    for (const url of SMUGGLED) {
      expect(isSafeImageUrl(url), JSON.stringify(url)).toBe(false);
      expect(publicImageUrl(url), JSON.stringify(url)).toBeUndefined();
      expect(safeImageUrl(url), JSON.stringify(url)).toBeUndefined();
    }
  });

  it('legacy stored smuggled logo/avatar are dropped from the public widget config', () => {
    const config = publicWidgetConfig({
      logoUrl: '/\t/192.168.1.1/logo.png',
      avatarUrl: '/\n/169.254.169.254/avatar.png',
    });
    expect(config?.logoUrl).toBeUndefined();
    expect(config?.avatarUrl).toBeUndefined();
  });

  it('plain private-host and protocol-relative spellings stay refused (security132 guard)', () => {
    for (const url of [
      'http://192.168.1.1/logo.png',
      '//192.168.1.1/logo.png',
      '/\\192.168.1.1/logo.png',
    ]) {
      expect(isSafeImageUrl(url), url).toBe(false);
      expect(safeImageUrl(url), url).toBeUndefined();
    }
  });
});
