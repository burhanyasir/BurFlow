// @vitest-environment jsdom
// Team4 2026-12-25 08:32 PKT: VM visual 07:53 (live PR #220) defects
// jari — restart tofu, chevron clipped, footer "Powered byBurFlow".
// Restart (0432, 2e5ad322) aur teaser chevron (0632, 6b31b82a) local
// stack mein pehle se SVG/border-box fixed hain, live par ship na
// honay ki wajah se dikhtay hain. Is round usi host-font class ki
// baqi rendered chrome audit: assistant/agent message icon (✨/👤
// har bubble mein), suggested-action category emoji (💰🧠🎯🤝❓📦),
// takeover banner 👤, source label 📄, recommendation card icon —
// emoji font na ho (VM/host) to ye sab tofu box bantay hain.
// Footer: source string mein space hai ("Powered by <b>BurFlow</b>")
// lekin separation sirf ek collapsible space par thi; <b> ko
// margin-inline-start se guaranteed separation milni chahiye,
// literal space text/AT ke liye barkarar, RTL mein bhi sahi side.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, buildRecommendationCardFromMessage, buildSourceAttribution } from '../chat-ui';

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

let widget: ChatWidget | null = null;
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

function mount(locale = 'en') {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
  widget.mount();
  (widget as any).toggle();
  return widget as any;
}

describe('fe0832 host-font independence: remaining emoji chrome + footer', () => {
  it('footer keeps literal space in text and guarantees visual separation on <b>', () => {
    mount('en');
    const footer = document.querySelector('.cw-footer') as HTMLElement;
    expect(footer).not.toBeNull();
    expect(footer.textContent).toContain('Powered by BurFlow');
    const b = footer.querySelector('b') as HTMLElement;
    expect(b).not.toBeNull();
    expect(b.style.cssText).toContain('margin-inline-start');
  });

  it('suggested-action category buttons render SVG icons, no emoji text', () => {
    const w = mount('en');
    for (const category of ['demo', 'plans', 'guidance', 'sales', 'faq', 'products']) {
      const btn = w.createActionButton({
        id: category, label: `Label ${category}`, action: 'send_text',
        payload: 'x', category,
      }) as HTMLButtonElement;
      const svg = btn.querySelector('svg');
      expect(svg, category).not.toBeNull();
      expect(svg!.getAttribute('aria-hidden')).toBe('true');
      expect(btn.textContent).toContain(`Label ${category}`);
      expect(btn.textContent).not.toMatch(EMOJI);
    }
  });

  it('assistant and agent message icons are SVG, no ✨/👤 glyph', () => {
    const w = mount('en');
    w.addMessage({ role: 'assistant', content: 'Hello there' });
    w.addMessage({ role: 'assistant', content: 'Human here', sender: 'agent' });
    const bubbles = [...document.querySelectorAll('.cw-message-bubble')];
    const withText = bubbles.filter((b) => /Hello there|Human here/.test(b.textContent || ''));
    expect(withText.length).toBe(2);
    for (const bubble of withText) {
      expect(bubble.querySelector('svg')).not.toBeNull();
      expect(bubble.textContent).not.toMatch(EMOJI);
    }
  });

  it('takeover banner icon is SVG, no 👤 glyph', () => {
    const w = mount('en');
    w.showTakeoverBanner();
    const banner = document.querySelector('.cw-takeover') as HTMLElement;
    expect(banner.querySelector('svg')).not.toBeNull();
    expect(banner.textContent).not.toMatch(EMOJI);
  });

  it('source attribution label and recommendation card icon carry no emoji', () => {
    const source = buildSourceAttribution('pricing', { sourceUrls: { pricing: 'https://example.com/pricing' } });
    expect(source?.label).toBe('Pricing');
    for (const msg of ['compare pricing plans', 'what products do you offer', 'common questions faq', 'contact about trust', 'service support']) {
      const card = buildRecommendationCardFromMessage(msg, { companyName: 'Acme' });
      expect(card, msg).not.toBeNull();
      expect(card!.icon, msg).not.toMatch(EMOJI);
      expect(card!.source?.label || '').not.toMatch(EMOJI);
    }
  });

  it('RTL Arabic guard: dir=rtl, footer separation logical, action SVG decorative', () => {
    const w = mount('ar');
    const container = document.querySelector('.cw-container') as HTMLElement;
    expect(container.getAttribute('dir')).toBe('rtl');
    const b = document.querySelector('.cw-footer b') as HTMLElement;
    expect(b.style.cssText).toContain('margin-inline-start');
    const btn = w.createActionButton({
      id: 'plans', label: 'الخطط', action: 'send_text', payload: 'x', category: 'plans',
    }) as HTMLButtonElement;
    expect(btn.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(btn.textContent).not.toMatch(EMOJI);
  });
});
