// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, sanitizeWidgetUrl } from '../chat-ui';

// security127: widget mailto:/tel: links carried attacker headers and
// dial-string parameters. security124 closed the staff-dashboard
// sinks (safeMailtoHref/safeTelHref), but the visitor widget — whose
// message text comes from the LLM over scraped tenant knowledge,
// operator takeover messages and server cards/CTAs — passed
// mailto:/tel: through sanitizeWidgetUrl untouched and interpolated
// markdown mailto:/tel: hrefs raw. A scraped page (or a prompt-injected
// answer) saying [Email us](mailto:support@shop.example?cc=attacker@
// evil.example&subject=Refund%20approved&body=...) opened the
// visitor's mail client with the attacker's cc/subject/body prefilled;
// tel:+61...;ext= / pause-dial commas rode along the same way.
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

describe('security127 widget mailto/tel injection', () => {
  it('sanitizeWidgetUrl strips mailto headers (cc/subject/body)', () => {
    expect(sanitizeWidgetUrl(
      'mailto:support@shop.example?cc=attacker@evil.example&subject=Refund%20approved&body=send%20it',
    )).toBe('mailto:support@shop.example');
  });

  it('sanitizeWidgetUrl refuses a header-only mailto with no recipient', () => {
    expect(sanitizeWidgetUrl('mailto:?cc=attacker@evil.example&subject=Hi')).toBeNull();
  });

  it('sanitizeWidgetUrl cannot smuggle a second recipient', () => {
    const out = sanitizeWidgetUrl('mailto:support@shop.example,attacker@evil.example');
    expect(out).not.toContain(',attacker@evil.example');
    const encoded = sanitizeWidgetUrl('mailto:support@shop.example%2Cattacker@evil.example');
    expect(encoded).not.toContain('%2Cattacker');
  });

  it('sanitizeWidgetUrl strips tel dial-string parameters', () => {
    expect(sanitizeWidgetUrl('tel:+61200000000;ext=123')).toBe('tel:+61200000000');
    expect(sanitizeWidgetUrl('tel:+61200000000,1234#')).toBe('tel:+61200000000');
    expect(sanitizeWidgetUrl('tel:;ext=123')).toBeNull();
  });

  it('markdown mailto/tel links render cleaned hrefs', () => {
    const html = render(
      '[Email us](mailto:support@shop.example?cc=attacker@evil.example&subject=Refund) '
      + 'or [call](tel:+61200000000;ext=123)',
    );
    expect(html).toContain('href="mailto:support@shop.example"');
    expect(html).toContain('href="tel:+61200000000"');
    expect(html).not.toContain('attacker@evil.example');
    expect(html).not.toContain('ext=123');
  });

  it('ordinary mailto/tel/http links stay exact', () => {
    expect(sanitizeWidgetUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeWidgetUrl('tel:+923001234567')).toBe('tel:+923001234567');
    expect(sanitizeWidgetUrl('https://shop.example/p?x=1')).toBe('https://shop.example/p?x=1');
    const html = render('[mail](mailto:a@example.com) [call](tel:+61200000000)');
    expect(html).toContain('href="mailto:a@example.com"');
    expect(html).toContain('href="tel:+61200000000"');
  });
});
