// @vitest-environment jsdom
// Team4 2026-12-25 06:32 PKT: VM visual 05:53 (live PR #220) — dono
// sites teaser chevron right edge par clipped/fragmented, WagBreeze
// card row right-cut bina scrollbar, 2nd/3rd card image blank.
// Root causes hunted in local code:
// 1) Teaser row width:100% + padding 14px, lekin widget apna
//    box-sizing set nahi karta — host page border-box na de to
//    content-box row panel se 28px bahar, panel overflow:hidden
//    chevron (aakhri flex item) clip kar deta hai. Embed widget ko
//    host CSS par depend nahi karna chahiye.
// 2) Chevron 11px font glyph '›' — Restart U+21BB wali hi class,
//    font environment par fragmented. Inline SVG hona chahiye,
//    RTL mirror class barkarar.
// 3) Card img loading=lazy horizontal-scroll row mein: offscreen
//    2nd/3rd card ki image defer/blank, onerror handler bhi nahi
//    to broken image 92px blank chor deti hai; imageUrl missing ho
//    to card mein koi media area hi nahi (row uneven/blank).
// 4) Card row scrollable hai lekin scrollbar affordance nahi —
//    right-cut broken lagta hai. Thin visible scrollbar chahiye.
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
afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.unstubAllGlobals();
});

function mount(locale = 'en') {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
  widget.mount();
  return widget as any;
}

function streamOf(events: any[]) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

async function mountWithCards(cards: any[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/api/chat/stream')) {
      return {
        ok: true,
        body: streamOf([
          { type: 'token', content: 'Here are the options.' },
          { type: 'complete', fullContent: 'Here are the options.', turnId: 't0632', uiState: { productCards: cards } },
        ]),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  const w = mount('en');
  w.toggle();
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'show products';
  w.send();
  await vi.waitFor(() => expect(document.querySelector('.cw-product-cards')).toBeTruthy());
  return document.querySelector('.cw-product-cards') as HTMLElement;
}

describe('fe0632 teaser chevron + card image', () => {
  it('widget sets its own border-box so host CSS cannot clip the teaser row', () => {
    mount('en');
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toMatch(/\.cw-preopen-panel[^{]*\*[^}]*box-sizing:\s*border-box/);
    expect(css).toMatch(/\.cw-container[^{]*\*[^}]*box-sizing:\s*border-box/);
  });

  it('teaser chevron is inline SVG, not a font glyph, RTL mirror class kept', () => {
    const w = mount('ar');
    w.renderPreOpenOptions(['الأسعار']);
    const chevron = document.querySelector('.cw-preopen-chevron');
    expect(chevron).not.toBeNull();
    expect(chevron?.querySelector('svg')).not.toBeNull();
    expect(chevron?.textContent).not.toContain('›');
    expect(chevron?.getAttribute('aria-hidden')).toBe('true');
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toMatch(/\[dir=rtl\][^{]*\.cw-preopen-chevron[^{]*\{[^}]*scaleX\(-1\)/);
    expect(document.querySelector('.cw-preopen-panel')?.getAttribute('dir')).toBe('rtl');
  });

  it('card images load eager (max 3, in open chat) and a broken image collapses instead of blank 92px', async () => {
    const wrap = await mountWithCards([
      { title: 'XL Pet Cooling Mat', price: 'A$64.95', url: 'https://shop.example/products/mat', imageUrl: 'https://cdn.example/mat.jpg' },
      { title: 'Bandana 2-Pack', price: 'A$24.95', url: 'https://shop.example/products/bandana', imageUrl: 'https://cdn.example/bandana.jpg' },
      { title: 'Dog Cooling Vest', price: 'A$59.95', url: 'https://shop.example/products/vest', imageUrl: 'https://cdn.example/vest.jpg' },
    ]);
    const imgs = [...wrap.querySelectorAll('img')] as HTMLImageElement[];
    expect(imgs.length).toBe(3);
    for (const img of imgs) expect(img.loading).not.toBe('lazy');
    imgs[1].dispatchEvent(new Event('error'));
    expect(wrap.querySelectorAll('img').length).toBe(2);
  });

  it('card without imageUrl still gets a uniform media placeholder, not a blank top', async () => {
    const wrap = await mountWithCards([
      { title: 'XL Pet Cooling Mat', price: 'A$64.95', url: 'https://shop.example/products/mat', imageUrl: 'https://cdn.example/mat.jpg' },
      { title: 'Bandana 2-Pack', price: 'A$24.95', url: 'https://shop.example/products/bandana' },
    ]);
    const cards = [...wrap.children] as HTMLElement[];
    expect(cards[1].querySelector('.cw-card-media-placeholder')).not.toBeNull();
  });

  it('card row has a visible thin scrollbar affordance for the right-cut peek', async () => {
    await mountWithCards([
      { title: 'XL Pet Cooling Mat', price: 'A$64.95', url: 'https://shop.example/products/mat' },
    ]);
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toMatch(/\.cw-product-cards::?-webkit-scrollbar/);
    expect(css).toMatch(/\.cw-product-cards[^{]*\{[^}]*scrollbar-width:\s*thin/);
  });
});
