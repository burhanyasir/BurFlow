// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeWidgetImageUrl } from '../chat-ui';

// security132 (widget layer): product-card / logo / avatar image URLs
// are scraped, tenant- or model-supplied and auto-load in the
// visitor's browser with no click. sanitizeWidgetImageUrl fenced
// scheme + credentials (security129) but not the host, so a scraped
// `http://192.168.1.1/...` or `http://169.254.169.254/...` image fired
// a GET from every visitor's browser at an intranet address. Absolute
// (incl. protocol-relative) image URLs must name a public host;
// relative URLs inherit the host page's own origin (the visitor is
// already there) and stay allowed, incl. local-dev embeds.
describe('security132 widget image intranet probe', () => {
  it('refuses absolute private/loopback/link-local/local image hosts', () => {
    for (const url of [
      'http://127.0.0.1:2375/probe.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/admin.png',
      'http://10.0.0.5/p.png',
      'http://[::1]/p.png',
      'http://[::ffff:127.0.0.1]/p.png',
      'http://localhost:8080/p.png',
      'https://printer.local/p.png',
      'https://metadata.google.internal/p.png',
      '//192.168.1.1/p.png',
    ]) {
      expect(sanitizeWidgetImageUrl(url, 'https://shop.example/'), url).toBeNull();
    }
  });

  it('control: public absolute and relative images stay allowed', () => {
    expect(sanitizeWidgetImageUrl('https://cdn.example.com/p.png', 'https://shop.example/'))
      .toBe('https://cdn.example.com/p.png');
    expect(sanitizeWidgetImageUrl('/images/p.png', 'https://shop.example/'))
      .toBe('https://shop.example/images/p.png');
    // Relative on a local-dev host page inherits that origin — allowed.
    expect(sanitizeWidgetImageUrl('/images/p.png', 'http://localhost:3000/'))
      .toBe('http://localhost:3000/images/p.png');
    expect(sanitizeWidgetImageUrl('data:image/png;base64,iVBORw0KGgo='))
      .toBe('data:image/png;base64,iVBORw0KGgo=');
  });
});
