// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, sanitizeWidgetImageUrl, sanitizeWidgetUrl } from '../chat-ui';

// security129: credential-bearing http(s) URLs passed the widget guard.
// Every other URL guard in the codebase rejects them — frontend
// safeWebsiteHref (security125) and the API website-url normalizer both
// refuse url.username/url.password — but sanitizeWidgetUrl returned
// parsed.href untouched, so a scraped/prompt-injected answer or card
// could linkify https://trusted-shop.example@evil.example/checkout:
// the real host is evil.example, the trusted-looking name is just the
// username, and the visitor who hovers/clicks reads it as the shop.
// A user:pass@ form also ships those credentials to the destination
// host as Basic auth, and via sanitizeWidgetImageUrl an <img> fires
// that request automatically with no click at all.
let widget: ChatWidget | null = null;
function render(text: string): string {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1' } as any);
  return (widget as any).renderMarkdown(text);
}
beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

describe('security129 widget credential-bearing URLs', () => {
  it('sanitizeWidgetUrl refuses a trusted-name username masking the real host', () => {
    expect(sanitizeWidgetUrl('https://trusted-shop.example@evil.example/checkout')).toBeNull();
    expect(sanitizeWidgetUrl('http://trusted-shop.example@evil.example/')).toBeNull();
  });

  it('sanitizeWidgetUrl refuses user:password credentials', () => {
    expect(sanitizeWidgetUrl('https://user:secret@evil.example/')).toBeNull();
    expect(sanitizeWidgetUrl('//user:secret@evil.example/x', 'https://shop.example/')).toBeNull();
  });

  it('sanitizeWidgetImageUrl refuses credential-bearing images (auto-load, no click)', () => {
    expect(sanitizeWidgetImageUrl('https://user:secret@evil.example/pixel.png')).toBeNull();
    expect(sanitizeWidgetImageUrl('https://trusted-shop.example@evil.example/p.png')).toBeNull();
  });

  it('markdown credential link does not render as a live href to the real host', () => {
    const html = render('[Order here](https://trusted-shop.example@evil.example/checkout)');
    expect(html).not.toContain('href="https://trusted-shop.example@evil.example/checkout"');
    expect(html).not.toContain('@evil.example');
  });

  it('bare credential URL in message text does not linkify', () => {
    const html = render('Pay at https://trusted-shop.example@evil.example/checkout now');
    expect(html).not.toContain('href="https://trusted-shop.example@evil.example/checkout"');
    expect(html).not.toContain('<a ');
  });

  it('ordinary http(s) links, @ in path/query, and relative URLs stay exact', () => {
    expect(sanitizeWidgetUrl('https://shop.example/p?x=1')).toBe('https://shop.example/p?x=1');
    expect(sanitizeWidgetUrl('https://shop.example/@creator')).toBe('https://shop.example/@creator');
    expect(sanitizeWidgetUrl('https://shop.example/search?q=a@b.example'))
      .toBe('https://shop.example/search?q=a@b.example');
    expect(sanitizeWidgetUrl('/products/vest', 'https://shop.example/'))
      .toBe('https://shop.example/products/vest');
    expect(sanitizeWidgetImageUrl('https://cdn.example/p.png')).toBe('https://cdn.example/p.png');
    const html = render('[Shop](https://shop.example/products)');
    expect(html).toContain('href="https://shop.example/products"');
  });
});
