// @vitest-environment jsdom
// Burhan 2026-12-30: WagBreeze header par logo hai, BurFlow par nahi;
// WagBreeze widget width mein zyada hai; card pics nahi, letter D/C.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

let widget: ChatWidget | null = null;
beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

function mount(config: any) {
  widget = new ChatWidget({ apiUrl: 'http://test', locale: 'en', ...config } as any);
  widget.mount();
  (widget as any).toggle();
  return widget as any;
}

describe('logo slot + consistent width + card fallback', () => {
  it('no logoUrl still gets a 30px monogram avatar (BurFlow header)', () => {
    mount({ companyName: 'BurFlow' });
    const mono = document.querySelector('.cw-header .cw-logo-monogram');
    expect(mono).not.toBeNull();
    expect(mono?.textContent).toBe('B');
    expect((mono as HTMLElement).style.width).toBe('30px');
  });

  it('logoUrl renders the tenant logo image in the same slot', () => {
    mount({ companyName: 'WagBreeze', logoUrl: 'https://cdn.example/logo.png' });
    const img = document.querySelector('.cw-header img.cw-logo') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.src).toContain('logo.png');
    // Homepage Logo is rounded-square (rx 32/160), not a circle:
    // circle crop + cover distorted it (Burhan 2026-12-30).
    expect(img.style.borderRadius).toBe('8px');
    expect(img.style.objectFit).toBe('contain');
    expect(document.querySelector('.cw-logo-monogram')).toBeNull();
  });

  it('panel width is one consistent 380px rule for every tenant', () => {
    mount({ companyName: 'BurFlow' });
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toMatch(/\.cw-container \{[^}]*width:min\(380px,calc\(100vw - 24px\)\) !important/);
    expect(css).toMatch(/@media \(max-width:640px\) \{[^}]*\.cw-container \{[^}]*width:auto !important/);
  });

  it('card fallback is icon + initial, price uses tenant accent not hardcoded teal', async () => {
    const stream = new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'complete', fullContent: 'Here.', turnId: 't1', uiState: { productCards: [
          { title: 'Cooling Bandana 2-Pack', price: 'A$24.95', url: 'https://shop.example/products/bandana' },
        ] } })}\n\n`));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('/api/chat/stream')
      ? { ok: true, body: stream }
      : { ok: false, status: 404, json: async () => ({}) }));
    const w = mount({ companyName: 'WagBreeze', primaryColor: '#123456' });
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'bandana';
    w.send();
    await vi.waitFor(() => expect(document.querySelector('.cw-product-cards')).toBeTruthy());
    const ph = document.querySelector('.cw-card-media-placeholder');
    expect(ph?.querySelector('svg')).not.toBeNull();
    expect(ph?.textContent).toContain('C');
    const card = document.querySelector('.cw-product-cards') as HTMLElement;
    expect(card.innerHTML).not.toContain('#0f766e');
    expect(card.innerHTML).toContain('var(--cw-primary-color');
  });
});
