// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// Team4 2026-12-27 22:32 PKT — card compare-at price class. The text
// answer says "was A$74.90" (advanced-sales), but the product card
// rendered both amounts bare in the same bold style
// ("A$59.95  A$74.90"): a visitor cannot tell which price they pay,
// a screen reader hears two unexplained amounts, in an RTL panel the
// un-isolated runs reorder, and a stale compare-at at/below the
// current price still printed as a fake discount. Fix: current price
// + <s> muted compare-at with a localized sr-only "was" label, both
// amounts <bdi>-isolated, compare-at hidden when it parses at/below
// the current price. jsdom evidence only — no live/visual claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function renderCards(w: ChatWidget, cards: any[]): HTMLDivElement {
  const msg = (w as any).addMessage({ role: 'assistant', content: 'Here' });
  (w as any).uiState = { buttons: [], suggestedActions: [], productCards: cards, citations: [] };
  const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
  (w as any).renderProductCards(msgEl);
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

describe('card compare-at price (fe2232)', () => {
  it('compare-at is struck, muted, sr-labelled "was", both amounts bdi-isolated', () => {
    const w = mount();
    const msgEl = renderCards(w, [
      { title: 'Cooling Vest', price: 'A$59.95', compareAtPrice: 'A$74.90', url: 'https://shop.example/vest' },
    ]);
    const card = msgEl.querySelector('.cw-product-cards > a') as HTMLElement;
    const struck = card.querySelector('s') as HTMLElement;
    expect(struck).toBeTruthy();
    expect(struck.textContent).toContain('A$74.90');
    expect(struck.textContent).toContain(t('product.was' as any, 'en'));
    expect(struck.style.textDecoration).toContain('line-through');
    const bdis = [...card.querySelectorAll('bdi')].map((b) => b.textContent);
    expect(bdis).toContain('A$59.95');
    expect(bdis.some((x) => x?.includes('A$74.90'))).toBe(true);
    // Current price is not inside the struck element.
    expect(struck.textContent).not.toContain('A$59.95');
  });

  it('compare-at at or below current price is never shown as a discount', () => {
    const w = mount();
    const msgEl = renderCards(w, [
      { title: 'Vest', price: 'A$59.95', compareAtPrice: 'A$49.95' },
      { title: 'Mat', price: '€29,95', compareAtPrice: '€29,95' },
    ]);
    expect(msgEl.textContent).not.toContain('A$49.95');
    expect(msgEl.querySelectorAll('s').length).toBe(0);
    expect(msgEl.textContent).toContain('A$59.95');
    expect(msgEl.textContent).toContain('€29,95');
  });

  it('european decimal-comma compare-at above price still shows struck', () => {
    const w = mount();
    const msgEl = renderCards(w, [
      { title: 'Kleid', price: '€29,95', compareAtPrice: '€39,95' },
    ]);
    const struck = msgEl.querySelector('s') as HTMLElement;
    expect(struck?.textContent).toContain('€39,95');
  });

  it('no compare-at: plain current price, no struck element (guard)', () => {
    const w = mount();
    const msgEl = renderCards(w, [{ title: 'Vest', price: 'A$59.95' }]);
    expect(msgEl.querySelector('s')).toBeNull();
    expect(msgEl.textContent).toContain('A$59.95');
  });

  it('arabic locale: was label localized, availability self-directs', () => {
    const w = mount({ locale: 'ar' });
    const msgEl = renderCards(w, [
      { title: 'سترة', price: 'A$59.95', compareAtPrice: 'A$74.90', availability: 'In stock' },
    ]);
    const struck = msgEl.querySelector('s') as HTMLElement;
    expect(struck?.textContent).toContain(t('product.was' as any, 'ar'));
    expect(t('product.was' as any, 'ar')).not.toBe(t('product.was' as any, 'en'));
    const avail = [...msgEl.querySelectorAll('div')].find((d) => d.textContent === 'In stock');
    expect(avail?.getAttribute('dir')).toBe('auto');
  });
});
