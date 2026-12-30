// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeWidgetUrl } from '../chat-ui';

// security134: sanitizeWidgetUrl is the sink for every clickable widget
// URL — product-card CTAs, citations, chat links and navigate/open_modal
// button payloads, all scraped, tenant- or model-supplied. It fenced
// scheme (phase1a) and embedded credentials (security129), and
// security132 fenced the host for auto-loaded IMAGES, but a clickable
// link could still name a private/loopback/link-local host: a scraped
// `http://192.168.1.1/admin` card CTA or `http://169.254.169.254/`
// citation turned one visitor click into a navigation from the
// visitor's browser into their own LAN/loopback. Absolute (incl.
// protocol-relative and backslash) http(s) links must name a public
// host; relative links inherit the host page's own origin (visitor is
// already there, incl. local-dev embeds) and stay allowed.
describe('security134 widget link intranet navigation', () => {
  it('refuses absolute private/loopback/link-local/local link hosts', () => {
    for (const url of [
      'http://127.0.0.1:2375/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/admin',
      'https://10.0.0.5/internal',
      'http://172.16.0.9/router',
      'http://[::1]/admin',
      'http://[::ffff:127.0.0.1]/admin',
      'http://printer.local/admin',
      'https://wiki.internal/page',
      '//192.168.1.1/admin',
      '\\\\192.168.1.1\\admin',
    ]) {
      expect(sanitizeWidgetUrl(url, 'https://shop.example/'), url).toBeNull();
    }
  });

  it('keeps public, relative and same-origin links byte-identical', () => {
    expect(sanitizeWidgetUrl('https://shop.example/p/1?x=1')).toBe('https://shop.example/p/1?x=1');
    expect(sanitizeWidgetUrl('http://8.8.8.8/p')).toBe('http://8.8.8.8/p');
    expect(sanitizeWidgetUrl('/products/vest', 'https://shop.example/'))
      .toBe('https://shop.example/products/vest');
    // Relative link on a local-dev embed inherits the page origin.
    expect(sanitizeWidgetUrl('/products/vest', 'http://localhost:3000/'))
      .toBe('http://localhost:3000/products/vest');
    expect(sanitizeWidgetUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeWidgetUrl('tel:+923001234567')).toBe('tel:+923001234567');
  });

  it('keeps the scheme and credential fences', () => {
    expect(sanitizeWidgetUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeWidgetUrl('https://trusted-shop.example@evil.example/checkout')).toBeNull();
  });
});
