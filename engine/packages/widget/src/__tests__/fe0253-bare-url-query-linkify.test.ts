// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0253 hunt: bare URLs in assistant answers were linkified from the
// HTML-escaped text with a character class that excludes '&', so the
// match stopped at the '&' of '&amp;' — a multi-parameter product
// link (variant + discount, utm pairs) rendered as a truncated href
// with the remaining '&param=value' left as plain text beside it.
// The same match also swallowed sentence punctuation: a URL ending
// a sentence linked to '.../vest.' and a parenthesised URL linked
// to '.../vest)'. Markdown links with the same query worked, so
// chip/typed parity held but bare-link answers sent visitors to
// the wrong (or a 404) destination.
let widget: ChatWidget | null = null;
function render(text: string): HTMLDivElement {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1' } as any);
  const el = document.createElement('div');
  el.innerHTML = (widget as any).renderMarkdown(text);
  return el;
}
beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

describe('fe0253 bare URL linkify', () => {
  it('keeps every query parameter of a bare multi-param URL in the href', () => {
    const url = 'https://shop.example/products/vest?variant=xl&discount=CHRISTMAS10';
    const el = render(`Order the XL here: ${url} and it ships free.`);
    const a = el.querySelector('a');
    expect(a?.getAttribute('href')).toBe(url);
    expect(a?.textContent).toContain(url);
    // No orphaned '&discount=...' plain text beside the link.
    a?.remove();
    expect(el.textContent).not.toContain('discount');
  });

  it('does not swallow the sentence-final period into the href', () => {
    const el = render('Order at https://shop.example/products/vest.');
    const a = el.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://shop.example/products/vest');
    // The period survives as sentence punctuation after the link
    // (the sr-only new-tab warning sits between them in textContent).
    a?.remove();
    expect(el.textContent?.trimEnd().endsWith('.')).toBe(true);
  });

  it('does not swallow a closing parenthesis that wraps the URL', () => {
    const el = render('Details (https://shop.example/products/vest) inside.');
    const a = el.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://shop.example/products/vest');
  });

  it('guard: balanced parentheses inside the URL stay in the href', () => {
    const url = 'https://en.example/wiki/Vest_(dog)';
    const el = render(`See ${url} for background.`);
    expect(el.querySelector('a')?.getAttribute('href')).toBe(url);
  });

  it('guard: credential-bearing bare URL with a query stays inert (security129)', () => {
    const el = render('Pay at https://trusted-shop.example@evil.example/checkout?a=1&b=2 now');
    expect(el.querySelector('a')).toBeNull();
  });

  it('guard: markdown link with a multi-param query still resolves fully', () => {
    const url = 'https://shop.example/products/vest?variant=xl&discount=CHRISTMAS10';
    const el = render(`[Order the XL](${url})`);
    expect(el.querySelector('a')?.getAttribute('href')).toBe(url);
  });

  it('guard: an escaped "<" right after a bare URL is not swallowed', () => {
    const el = render('Go https://shop.example/a<b>now</b>');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('https://shop.example/a');
  });
});
