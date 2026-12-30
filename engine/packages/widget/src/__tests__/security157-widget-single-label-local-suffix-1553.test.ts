// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeWidgetImageUrl, sanitizeWidgetUrl } from '../chat-ui';

// security157 (widget twin): the widget private-host mirror refused
// localhost/.local/.internal/.intranet/.home.arpa and private IP
// literals, but a dotless hostname (https://nas/logo.png) and the
// local-only router suffixes (.lan/.home/.corp/.localdomain, none
// delegated in public DNS) classified as public — so a scraped or
// tenant-planted card image auto-loaded from the visitor's own LAN
// and a chat link navigated into it, the security132/134 probe with
// a name only the visitor's network can resolve. A public hostname
// is a dotted FQDN; dotless/local-suffix names are intranet-only.
const LOCAL_URLS = [
  'https://nas/logo.png',
  'http://router/admin',
  'https://intranet/page',
  'https://fritz.lan/logo.png',
  'https://printer.home/logo.png',
  'https://wiki.corp/page',
  'https://server.localdomain/page',
  '//nas.lan/logo.png',
];

describe('security157 widget single-label / local-suffix hosts', () => {
  it('sanitizeWidgetUrl and sanitizeWidgetImageUrl refuse them', () => {
    for (const url of LOCAL_URLS) {
      expect(sanitizeWidgetUrl(url, 'https://shop.example.com/'), url).toBeNull();
      expect(sanitizeWidgetImageUrl(url, 'https://shop.example.com/'), url).toBeNull();
    }
  });

  it('control: dotted public hosts and relative links stay identical', () => {
    expect(sanitizeWidgetUrl('https://cdn.example.com/logo.png', 'https://shop.example.com/'))
      .toBe('https://cdn.example.com/logo.png');
    expect(sanitizeWidgetImageUrl('https://cdn.example.com/logo.png', 'https://shop.example.com/'))
      .toBe('https://cdn.example.com/logo.png');
    expect(sanitizeWidgetUrl('/products/vest', 'https://shop.example.com/'))
      .toBe('https://shop.example.com/products/vest');
    expect(sanitizeWidgetUrl('https://home.example.com/page', 'https://shop.example.com/'))
      .toBe('https://home.example.com/page');
  });
});
