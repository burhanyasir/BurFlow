// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Burhan live report 2026-12-20: homepage widget big "Start Free" CTA did
// not take the visitor to /signup. Root class: funnel navigation went
// through window.open(url, '_blank'), which popup blockers / in-app
// browsers silently drop, and the CTA was a <button>, not a link.
// Same-origin destinations must navigate the SAME tab; cross-origin
// (product/order) links keep opening a new tab. Store tenants must
// never get platform funnel navigation.

let widget: ChatWidget | null = null;
function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'BurFlow', sessionId: 'sess-1',
    businessProfile: { business_type: 'saas', industry: 'SaaS' },
    ...config,
  } as any);
  widget.mount();
  return widget;
}
beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Start Free signup navigation', () => {
  it('big CTA is a same-tab anchor to /signup on the SaaS homepage tenant', () => {
    const w = mount(); w.toggle();
    (w as any).cta = { primaryCTA: 'start_free_trial', label: 'Start Free', link: '/signup' };
    (w as any).renderUiState();
    const cta = document.querySelector('.cw-cta') as HTMLAnchorElement;
    expect(cta).toBeTruthy();
    expect(cta.tagName).toBe('A');
    expect(cta.getAttribute('href')).toContain('/signup');
    expect(cta.target).not.toBe('_blank');
  });

  it('openSafeUrl navigates same-origin paths in the same tab, not window.open', () => {
    const w = mount(); w.toggle();
    const open = vi.fn(); vi.stubGlobal('open', open);
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...window.location, href: 'http://localhost:3000/', origin: 'http://localhost:3000', hostname: 'localhost', assign },
      writable: true, configurable: true,
    });
    expect((w as any).openSafeUrl('/signup')).toBe(true);
    expect(assign).toHaveBeenCalledWith('http://localhost:3000/signup');
    expect(open).not.toHaveBeenCalled();
  });

  it('openSafeUrl keeps cross-origin product links in a new tab', () => {
    const w = mount(); w.toggle();
    const open = vi.fn(); vi.stubGlobal('open', open);
    expect((w as any).openSafeUrl('https://shop.example/products/vest')).toBe(true);
    expect(open).toHaveBeenCalledWith('https://shop.example/products/vest', '_blank', 'noopener,noreferrer');
  });

  it('Start Free / Watch Demo chips navigate to /signup instead of sending chat text', () => {
    const w = mount(); w.toggle();
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...window.location, href: 'http://localhost:3000/', origin: 'http://localhost:3000', hostname: 'localhost', assign },
      writable: true, configurable: true,
    });
    const msg = (w as any).addMessage({ role: 'assistant', content: 'Free plan' });
    const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
    (w as any).renderMessageChips(msgEl, [
      { id: 'starter_2', label: 'Watch Demo', action: 'navigate', payload: '/signup', variant: 'secondary' },
      { id: 'starter_3', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'secondary' },
    ], []);
    const chips = [...msgEl.querySelectorAll('button.cw-chip')] as HTMLButtonElement[];
    expect(chips.length).toBe(2);
    chips[1].click();
    expect(assign).toHaveBeenCalledWith('http://localhost:3000/signup');
  });

  it('starter funnel chips navigate on SaaS, pricing/features stay chat answers', () => {
    const w = mount({
      starterOptions: ['View Pricing', 'See Features', 'Watch Demo', 'Start Free'],
    });
    w.toggle();
    (w as any).renderInitialActions();
    const chips = [...document.querySelectorAll('button.cw-chip')] as HTMLButtonElement[];
    const byLabel = new Map(chips.map((c) => [c.textContent?.trim(), c]));
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...window.location, href: 'http://localhost:3000/', origin: 'http://localhost:3000', hostname: 'localhost', assign },
      writable: true, configurable: true,
    });
    byLabel.get('Start Free')!.click();
    expect(assign).toHaveBeenCalledWith('http://localhost:3000/signup');
  });

  it('store tenant never renders the platform funnel CTA', () => {
    const w = mount({
      companyName: 'WagBreeze',
      businessProfile: { business_type: 'pet', industry: 'E-commerce' },
    });
    w.toggle();
    (w as any).cta = { primaryCTA: 'start_free_trial', label: 'Start Free', link: '/signup' };
    (w as any).renderUiState();
    expect(document.querySelector('.cw-cta')).toBeNull();
  });

  it('store tenant starter chips never navigate to /signup', () => {
    const w = mount({
      companyName: 'WagBreeze',
      businessProfile: { business_type: 'pet', industry: 'E-commerce' },
      starterOptions: ['How much is the cooling vest?', 'Start Free'],
    });
    w.toggle();
    (w as any).renderInitialActions();
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...window.location, href: 'http://localhost:3000/', origin: 'http://localhost:3000', hostname: 'localhost', assign },
      writable: true, configurable: true,
    });
    const chip = [...document.querySelectorAll('button.cw-chip')]
      .find((c) => c.textContent?.trim() === 'Start Free') as HTMLButtonElement;
    chip.click();
    expect(assign).not.toHaveBeenCalled();
  });
});
