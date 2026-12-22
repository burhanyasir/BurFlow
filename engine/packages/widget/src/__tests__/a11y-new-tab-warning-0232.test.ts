// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t, LOCALES } from '../i18n';

// Team4 2026-12-22 02:32 PKT — new-context warning class. Every
// target="_blank" surface (markdown links, product cards, citations,
// cross-origin CTA) and every button that window.open()s a new tab
// (navigate chips / action buttons) gave a screen-reader visitor no
// warning that activating it leaves the chat for a new tab (WCAG
// G200/G201). mailto:/tel: markdown links also carried target="_blank"
// for no reason. Fix: a localized visually-hidden "(opens in a new
// tab)" suffix on exactly the surfaces that really open one — never on
// same-tab, mailto/tel, or store-funnel-fallback surfaces.
// jsdom evidence only — no real SR/device claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

const warning = () => `(${t('link.new_tab' as any, 'en')})`;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('new-tab warning (0232)', () => {
  it('markdown http link warns; mailto/tel do not open a new tab at all', () => {
    const w = mount();
    const html = (w as any).renderMarkdown(
      'See [the vest](https://shop.example/vest), [mail us](mailto:a@example.com) or [call](tel:+61200000000).',
    );
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const [web, mail, tel] = [...tmp.querySelectorAll('a')] as HTMLAnchorElement[];
    expect(web.target).toBe('_blank');
    expect(web.textContent).toContain('the vest');
    expect(web.textContent).toContain(warning());
    const sr = web.querySelector('.cw-sr-only') as HTMLElement;
    expect(sr).toBeTruthy();
    expect(sr.style.position).toBe('absolute');
    expect(mail.target).not.toBe('_blank');
    expect(mail.textContent).not.toContain(warning());
    expect(tel.target).not.toBe('_blank');
    expect(tel.textContent).not.toContain(warning());
  });

  it('bare URL in a reply warns too', () => {
    const w = mount();
    const tmp = document.createElement('div');
    tmp.innerHTML = (w as any).renderMarkdown('Order here: https://shop.example/vest today');
    const a = tmp.querySelector('a') as HTMLAnchorElement;
    expect(a.target).toBe('_blank');
    expect(a.textContent).toContain(warning());
  });

  it('product card + citation anchors warn; non-clickable card does not', () => {
    const w = mount();
    const msg = (w as any).addMessage({ role: 'assistant', content: 'Here' });
    (w as any).uiState = {
      buttons: [], suggestedActions: [],
      productCards: [
        { title: 'Cooling Vest', price: 'A$59.95', url: 'https://shop.example/vest' },
        { title: 'No Link Mat', price: 'A$39.95' },
      ],
      citations: [{ label: 'Shipping policy', url: 'https://shop.example/shipping' }],
    };
    const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
    (w as any).renderProductCards(msgEl);
    const anchors = [...msgEl.querySelectorAll('a')] as HTMLAnchorElement[];
    expect(anchors.length).toBe(2);
    for (const a of anchors) {
      expect(a.target).toBe('_blank');
      expect(a.textContent).toContain(warning());
    }
    expect(anchors[0].textContent).toContain('Cooling Vest');
    expect(anchors[1].textContent).toContain('Shipping policy');
    // The URL-less card's ask-in-chat button stays in the chat: no warning.
    const ask = msgEl.querySelector('button.cw-card-order') as HTMLButtonElement;
    expect(ask).toBeTruthy();
    expect(ask.textContent).not.toContain(warning());
    expect(ask.getAttribute('aria-label') || '').not.toContain(warning());
  });

  it('cross-origin CTA warns; same-origin CTA does not', () => {
    const w = mount();
    (w as any).cta = { label: 'Buy the vest', link: 'https://shop.example/vest' };
    (w as any).renderUiState();
    let cta = document.querySelector('.cw-cta') as HTMLAnchorElement;
    expect(cta.target).toBe('_blank');
    expect(cta.textContent).toContain('Buy the vest');
    expect(cta.textContent).toContain(warning());

    (w as any).cta = { label: 'Start Free', link: '/signup' };
    (w as any).renderUiState();
    cta = document.querySelector('.cw-cta') as HTMLAnchorElement;
    expect(cta.target).not.toBe('_blank');
    expect(cta.textContent).not.toContain(warning());
  });

  it('navigate chip to cross-origin warns; same-origin and chat chips do not', () => {
    const w = mount();
    const msg = (w as any).addMessage({ role: 'assistant', content: 'Links' });
    const msgEl = document.querySelector(`[data-message-id="${msg.id}"]`) as HTMLDivElement;
    (w as any).renderMessageChips(msgEl, [
      { label: 'View vest', action: 'navigate', payload: 'https://shop.example/vest', variant: 'secondary' },
      { label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'secondary' },
      { label: 'Ask about sizes', action: 'send_text', payload: 'What sizes?', variant: 'secondary' },
    ], []);
    const chips = [...msgEl.querySelectorAll('button.cw-chip')] as HTMLButtonElement[];
    expect(chips.length).toBe(3);
    expect(chips[0].getAttribute('aria-label')).toContain('View vest');
    expect(chips[0].getAttribute('aria-label')).toContain(warning());
    // Visible label unchanged — warning is for AT only.
    expect(chips[0].textContent).toBe('View vest');
    expect(chips[1].getAttribute('aria-label') || '').not.toContain(warning());
    expect(chips[2].getAttribute('aria-label') || '').not.toContain(warning());
  });

  it('navigate action button warns only when it really opens a new tab', () => {
    const w = mount();
    const external = (w as any).createActionButton({
      id: 'buy', label: 'Buy now', action: 'navigate', payload: 'https://shop.example/vest', variant: 'primary',
    }) as HTMLButtonElement;
    expect(external.getAttribute('aria-label')).toContain('Buy now');
    expect(external.getAttribute('aria-label')).toContain(warning());
    const internal = (w as any).createActionButton({
      id: 'signup', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary',
    }) as HTMLButtonElement;
    expect(internal.getAttribute('aria-label') || '').not.toContain(warning());
    const chat = (w as any).createActionButton({
      id: 'demo', label: 'Book a demo', action: 'send_text', payload: 'I want a demo', variant: 'secondary',
    }) as HTMLButtonElement;
    expect(chat.getAttribute('aria-label') || '').not.toContain(warning());
  });

  it('link.new_tab is translated in every locale, no English fallback', () => {
    const failures: string[] = [];
    for (const locale of LOCALES) {
      const value = t('link.new_tab' as any, locale);
      if (!value || value === 'link.new_tab') failures.push(`${locale}: empty/key`);
      else if (locale !== 'en' && value === t('link.new_tab' as any, 'en')) {
        failures.push(`${locale}: English fallback`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('German visitor gets the warning in German', () => {
    const w = mount({ locale: 'de' });
    const tmp = document.createElement('div');
    tmp.innerHTML = (w as any).renderMarkdown('[Weste](https://shop.example/vest)');
    const a = tmp.querySelector('a') as HTMLAnchorElement;
    expect(a.textContent).toContain(`(${t('link.new_tab' as any, 'de')})`);
    expect(a.textContent).not.toContain(warning());
  });
});
