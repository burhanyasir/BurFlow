// @vitest-environment jsdom
// Team4 2026-12-28 00:32 PKT — widget image referrer class (privacy).
// Every outbound widget LINK already carries rel="noopener noreferrer"
// (message links, citations, product cards, window.open), and custom CSS
// external-resource vectors are blocked, but the three <img> loads the
// widget itself makes — header logo (initial render), header logo
// (remote-config arrival, the normal embed path) and product-card
// image — set no referrerPolicy at all. They therefore inherit the
// host page's policy / the UA default: on older browsers and embedded
// webviews whose default is no-referrer-when-downgrade, a cross-origin
// image host (tenant CDN, scraped third-party product image) receives
// the FULL host-page URL — path and query included — for a visitor who
// may be on a checkout, account or password-reset page. The widget is
// embedded on pages it does not control, so it must cap what its own
// subresource loads disclose instead of inheriting the host's policy.
// strict-origin-when-cross-origin: cross-origin image hosts see only
// the store origin (domain-whitelist hotlink protection still passes,
// unlike no-referrer), the path/query never leaves, and an https->http
// downgrade sends nothing. jsdom evidence only — no live/visual claim.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): any {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget as any;
}

function renderCards(w: any, cards: any[]): HTMLDivElement {
  const msg = w.addMessage({ role: 'assistant', content: 'Here' });
  w.uiState = { buttons: [], suggestedActions: [], productCards: cards, citations: [] };
  const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
  w.renderProductCards(msgEl);
  return msgEl;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.unstubAllGlobals();
});

describe('widget image referrer policy (fe0032)', () => {
  it('EN initial-render header logo caps referrer at origin, src untouched', () => {
    mount({ locale: 'en', logoUrl: 'https://cdn.example.com/logo.png' });
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(logo.src).toBe('https://cdn.example.com/logo.png');
    expect(logo.alt).toBe('');
  });

  it('EN remote-config-arrived logo caps referrer too (normal embed path)', () => {
    const w = mount({ locale: 'en' });
    expect(document.querySelector('.cw-logo')).toBeNull();
    w.config.logoUrl = 'https://cdn.example.com/logo.png';
    w.updateHeaderText();
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.referrerPolicy).toBe('strict-origin-when-cross-origin');
    // A later config src swap on the same element keeps the cap.
    w.config.logoUrl = 'https://cdn.example.com/logo-v2.png';
    w.updateHeaderText();
    expect(logo.src).toContain('logo-v2.png');
    expect(logo.referrerPolicy).toBe('strict-origin-when-cross-origin');
  });

  it('EN product-card image caps referrer; card link stays noreferrer', () => {
    const w = mount({ locale: 'en' });
    const msgEl = renderCards(w, [
      {
        title: 'Cooling Vest',
        price: 'A$59.95',
        url: 'https://shop.example/vest',
        imageUrl: 'https://images.third-party.example/vest.jpg',
      },
    ]);
    const img = msgEl.querySelector('.cw-product-cards img') as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(img.src).toBe('https://images.third-party.example/vest.jpg');
    expect(img.alt).toBe('');
    const card = msgEl.querySelector('.cw-product-cards > a') as HTMLAnchorElement;
    expect(card.rel).toContain('noreferrer');
  });

  it('RTL (ar) logo + card image cap referrer, panel stays dir=rtl', () => {
    const w = mount({ locale: 'ar', logoUrl: 'https://cdn.example.com/logo.png' });
    const container = document.querySelector('.cw-container') as HTMLElement;
    expect(container.getAttribute('dir')).toBe('rtl');
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo.referrerPolicy).toBe('strict-origin-when-cross-origin');
    const msgEl = renderCards(w, [
      {
        title: 'سترة تبريد',
        price: 'A$59.95',
        url: 'https://shop.example/vest',
        imageUrl: 'https://images.third-party.example/vest.jpg',
      },
    ]);
    const img = msgEl.querySelector('.cw-product-cards img') as HTMLImageElement;
    expect(img.referrerPolicy).toBe('strict-origin-when-cross-origin');
  });

  it('guard: data-URI logo still renders (policy is inert for data:)', () => {
    mount({
      locale: 'en',
      logoUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    });
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.src.startsWith('data:image/png')).toBe(true);
  });
});
