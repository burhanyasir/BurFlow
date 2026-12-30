// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeWidgetImageUrl, sanitizeWidgetUrl } from '../chat-ui';

// security155: the widget private-host check (security132 images,
// security134 links) claimed to mirror the API's isPrivateHostname
// but only classified plain IPv4, ::1, ::ffff:<v4> and fc/fe/ff
// first-hextet forms. The server SSRF guard (and the extension guard,
// security150) also refuse the embedded-IPv4 forms a browser on a
// NAT64/6to4 network translates back to a private IPv4 —
// 64:ff9b::a9fe:a9fe is 169.254.169.254 through a NAT64 translator,
// 2002:a9fe:a9fe:: is the same via 6to4, ::ffff:0:7f00:1 is the
// IPv4-translated loopback, ::7f00:1 the IPv4-compatible loopback —
// plus Teredo/documentation/discard/site-local and the special IPv4
// ranges (192.0.2.0/24 TEST-NET-1, 198.51.100.0/24, 203.0.113.0/24,
// 192.0.0.0/29, AS112/AMT anycast). sanitizeWidgetUrl/ImageUrl are
// the only fences for scraped/model-supplied card CTAs, citations,
// chat links and auto-loaded card images, so those forms reached
// every visitor's browser. Client mirrors now classify exactly like
// the server guard; ordinary public hosts stay byte-identical.
const EMBEDDED_PRIVATE = [
  'http://[64:ff9b::a9fe:a9fe]/latest/meta-data/', // NAT64 -> 169.254.169.254
  'http://[64:ff9b:1::a9fe:a9fe]/', // local-use NAT64
  'http://[64:ff9b::169.254.169.254]/',
  'http://[2002:a9fe:a9fe::]/admin', // 6to4 -> 169.254.169.254
  'http://[2002:c0a8:101::]/admin', // 6to4 -> 192.168.1.1
  'http://[::ffff:0:7f00:1]/admin', // IPv4-translated loopback
  'http://[::7f00:1]/admin', // IPv4-compatible loopback
  'http://[2001::1]/admin', // Teredo
  'http://[2001:db8::1]/admin', // documentation
  'http://[2001:2::1]/admin', // benchmarking
  'http://[100::1]/admin', // discard-only
  'http://[fec0::1]/admin', // site-local (deprecated)
  'http://[5f00::1]/admin', // SRv6 SIDs
  'http://192.0.2.10/admin', // TEST-NET-1
  'http://198.51.100.10/admin', // TEST-NET-2
  'http://203.0.113.10/admin', // TEST-NET-3
  'http://192.0.0.1/admin', // IETF protocol assignments
  'http://192.88.99.1/admin', // deprecated 6to4 relay anycast
];

describe('security155 widget embedded-IPv4 intranet forms', () => {
  it('refuses embedded/special private link hosts like the server guard', () => {
    for (const url of EMBEDDED_PRIVATE) {
      expect(sanitizeWidgetUrl(url, 'https://shop.example/'), url).toBeNull();
    }
  });

  it('refuses the same forms as auto-loaded card/logo images', () => {
    for (const url of EMBEDDED_PRIVATE) {
      const img = url.replace(/\/[^/]*$/, '/x.png');
      expect(sanitizeWidgetImageUrl(img, 'https://shop.example/'), img).toBeNull();
    }
  });

  it('keeps public hosts (incl. public embedded forms) byte-identical', () => {
    for (const url of [
      'https://shop.example/p/1?x=1',
      'http://8.8.8.8/p',
      'http://[2606:4700:4700::1111]/p',
      // 6to4 / mapped forms of a PUBLIC IPv4 stay allowed, exactly
      // like the server guard judges the embedded address.
      'http://[2002:808:808::]/p',
      'http://[::ffff:808:808]/p',
      'http://203.0.114.10/p', // just outside TEST-NET-3
    ]) {
      expect(sanitizeWidgetUrl(url, 'https://shop.example/'), url).toBe(url);
    }
    expect(sanitizeWidgetImageUrl('https://cdn.example.com/logo.png'))
      .toBe('https://cdn.example.com/logo.png');
    expect(sanitizeWidgetUrl('/products/vest', 'http://localhost:3000/'))
      .toBe('http://localhost:3000/products/vest');
  });
});
