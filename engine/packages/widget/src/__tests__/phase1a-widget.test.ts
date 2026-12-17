// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, sanitizeWidgetImageUrl, sanitizeWidgetUrl } from '../chat-ui';

let widget: ChatWidget | null = null;
function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1', ...config } as any);
  widget.mount();
  return widget;
}
beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

describe('sanitizeWidgetUrl (click-XSS)', () => {
  it.each([
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', '  javascript:alert(1)',
    'java\tscript:alert(1)', 'java\nscript:alert(1)', '\x01javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)',
    'file:///etc/passwd', 'blob:https://x/1', '', '   ', null, undefined, 42, {},
  ])('blocks %j', (u) => { expect(sanitizeWidgetUrl(u as any)).toBeNull(); });

  it('allows http/https/mailto/tel/relative and normalizes', () => {
    expect(sanitizeWidgetUrl('https://shop.example/p/1?x="onmouseover="y')).not.toContain('"');
    expect(sanitizeWidgetUrl('http://shop.example/p')).toBe('http://shop.example/p');
    expect(sanitizeWidgetUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeWidgetUrl('tel:+923001234567')).toBe('tel:+923001234567');
    expect(sanitizeWidgetUrl('/products/vest')).toContain('/products/vest');
    expect(sanitizeWidgetUrl('mailto:')).toBeNull();
  });

  it('image URLs: raster data ok, svg/javascript blocked', () => {
    expect(sanitizeWidgetImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBeTruthy();
    expect(sanitizeWidgetImageUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBeNull();
    expect(sanitizeWidgetImageUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeWidgetImageUrl('https://cdn.example/a.jpg')).toBe('https://cdn.example/a.jpg');
  });

  it('product cards + citations never render clickable malicious URLs', () => {
    const w = mount(); w.toggle();
    (w as any).addMessage({ role: 'user', content: 'vest?' });
    const msg = (w as any).addMessage({ role: 'assistant', content: 'Here' });
    (w as any).uiState = {
      buttons: [], suggestedActions: [],
      productCards: [
        { title: 'Evil', url: 'javascript:alert(1)', imageUrl: 'data:image/svg+xml,<svg onload=alert(1)>' },
        { title: 'Good', url: 'https://shop.example/vest', imageUrl: 'https://cdn.example/v.jpg' },
      ],
      citations: [
        { label: 'Evil source', url: 'JaVaScRiPt:alert(2)' },
        { label: 'Good source', url: 'https://shop.example/faq' },
      ],
    };
    const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
    (w as any).renderProductCards(msgEl);
    const anchors = [...msgEl.querySelectorAll('a')] as HTMLAnchorElement[];
    expect(anchors.length).toBe(2); // good card + good citation only
    for (const a of anchors) expect(a.href).toMatch(/^https:/);
    expect(msgEl.innerHTML).not.toContain('javascript:');
    expect(msgEl.querySelectorAll('img').length).toBe(1);
    expect(msgEl.textContent).toContain('Evil'); // card still shown, just not clickable
    expect(msgEl.textContent).toContain('Evil source');
  });

  it('CTA/chip navigate opens nothing for malicious payloads', () => {
    const w = mount(); w.toggle();
    const open = vi.fn(); vi.stubGlobal('open', open);
    expect((w as any).openSafeUrl('javascript:alert(1)')).toBe(false);
    expect((w as any).openSafeUrl('data:text/html,x')).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect((w as any).openSafeUrl('https://shop.example')).toBe(true);
    expect(open).toHaveBeenCalledWith('https://shop.example/', '_blank', 'noopener,noreferrer');
  });
});

describe('config polling preserves UI state', () => {
  it('poll does not wipe turn UI, composer draft, messages, or identity', () => {
    const w = mount({ widgetToken: 'tok-1', tenantId: 'tenant-1' }); w.toggle();
    (w as any).addMessage({ role: 'user', content: 'price?' });
    (w as any).uiState = { buttons: [], suggestedActions: [], activeCard: { type: 'pricing', data: { summary: 'Plans' } } };
    (w as any).cta = { label: 'Buy now', link: 'https://shop.example/buy' };
    (w as any).renderUiState();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'draft I am still typing';
    const panelBefore = document.querySelector('.cw-action-panel')!.innerHTML;
    expect(panelBefore).toContain('Buy now');

    // Two polls, second with null/identity-clobbering fields.
    (w as any).applyRemoteConfig({ companyName: 'Acme Pets', greeting: 'Hi!', suggestedActions: [] });
    (w as any).applyRemoteConfig({ sessionId: 'hijacked', tenantId: 'other', apiUrl: 'https://evil.example', widgetToken: null, greeting: null });

    expect(document.querySelector('.cw-action-panel')!.innerHTML).toContain('Buy now');
    expect((w as any).uiState?.activeCard?.type).toBe('pricing');
    expect((w as any).cta?.label).toBe('Buy now');
    expect(input.value).toBe('draft I am still typing');
    expect(w.getMessages().some((m) => m.content === 'price?')).toBe(true);
    expect((w as any).config.sessionId).toBe('sess-1');
    expect((w as any).config.tenantId).toBe('tenant-1');
    expect((w as any).config.apiUrl).toBe('http://test');
    expect((w as any).config.widgetToken).toBe('tok-1');
    expect((w as any).config.greeting).toBe('Hi!');
  });
});

describe('human handoff button', () => {
  it('header button posts summary to request-human, honest copy, composer unblocked, form shown', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, handoffId: 'h1' }) });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount({ widgetToken: 'tok-1', tenantId: 'tenant-1' }); w.toggle();
    (w as any).addMessage({ role: 'user', content: 'My order is late' });
    const btn = document.querySelector('.cw-human') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.getAttribute('aria-label')).toBe('Talk to a human');
    btn.click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    const [url, init] = fetchMock.mock.calls.find((c: any[]) => String(c[0]).includes('request-human'));
    expect(url).toContain('/api/support/request-human');
    const body = JSON.parse(init.body);
    expect(body.sessionId).toBe('sess-1');
    expect(body.message).toContain('My order is late'); // conversation summary
    const text = document.querySelector('.cw-messages')!.textContent || '';
    expect(text).toContain('request has been sent');
    expect(text).toContain('No one has joined yet');
    expect(text).not.toContain('will join this conversation shortly');
    expect((w as any).isStreaming).toBe(false); // regression: was stuck true
    expect(document.querySelector('.cw-handoff-email')).toBeTruthy(); // leave-email form
  });

  it('failure shows honest error and unblocks', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const w = mount({ widgetToken: 'tok-1' }); w.toggle();
    await (w as any).requestHumanAgent();
    expect((w as any).isStreaming).toBe(false);
    expect(document.querySelector('.cw-messages')!.textContent).toContain("wasn't able to reach a human");
  });
});
