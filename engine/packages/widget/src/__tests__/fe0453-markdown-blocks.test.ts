// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0453 hunt: renderMarkdown handled bold/italic/links/bullets only.
// LLM-first answers routinely use markdown headings, numbered steps
// and inline code (coupon/plan names); all three rendered with their
// literal markers in the bubble ("## Pricing", "`SAVE10`") and the
// numbered steps had no list semantics for screen readers.
let widget: ChatWidget | null = null;
function makeWidget(): any {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1' } as any);
  return widget as any;
}
function render(text: string): HTMLDivElement {
  const w = makeWidget();
  const el = document.createElement('div');
  el.innerHTML = w.renderMarkdown(text);
  return el;
}
beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

describe('fe0453 markdown block constructs', () => {
  it('heading lines render as a styled block, no literal hashes', () => {
    const el = render('## Pricing\nThe vest is A$59.95.');
    expect(el.textContent).not.toContain('##');
    expect(el.textContent).toContain('Pricing');
    expect(el.textContent).toContain('The vest is A$59.95.');
    const heading = el.querySelector('div');
    expect(heading?.textContent).toBe('Pricing');
    expect(heading?.getAttribute('style') || '').toContain('font-weight:700');
  });

  it('numbered steps render as an ordered list with real numbering', () => {
    const el = render('To book:\n1. Pick a time\n2. Leave your email\n3. We confirm');
    const ol = el.querySelector('ol');
    expect(ol).not.toBeNull();
    const items = [...el.querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toEqual(['Pick a time', 'Leave your email', 'We confirm']);
    expect(el.textContent).not.toContain('1. Pick');
  });

  it('a list continuing at 3 keeps its start number', () => {
    const el = render('3. Third step\n4. Fourth step');
    expect(el.querySelector('ol')?.getAttribute('start')).toBe('3');
  });

  it('inline code renders as code and its contents stay literal', () => {
    const el = render('Use code `SAVE10` at checkout, not `**bold**` or `https://shop.example/x`.');
    const codes = [...el.querySelectorAll('code')].map((c) => c.textContent);
    expect(codes).toEqual(['SAVE10', '**bold**', 'https://shop.example/x']);
    expect(el.querySelector('strong')).toBeNull();
    expect(el.querySelector('a')).toBeNull();
    expect(el.textContent).not.toContain('`');
  });

  it('mixed bullet then numbered lines form two separate lists', () => {
    const el = render('- Small\n- Large\n1. First\n2. Second');
    expect(el.querySelectorAll('ul')).toHaveLength(1);
    expect(el.querySelectorAll('ol')).toHaveLength(1);
    expect(el.querySelectorAll('li')).toHaveLength(4);
  });

  it('announcer text separates heading and steps instead of merging words', () => {
    const w = makeWidget();
    expect(w.announcementText('## Pricing\n1. Pick a time\n2. We confirm'))
      .toBe('Pricing Pick a time We confirm');
  });

  it('guards: #1 claims, decimals, years and unmatched backticks stay plain text', () => {
    const el = render('#1 best-selling vest, rated 4.9 stars.\n59.95 is the price in AUD.\n2026. We launched the store.\nA lone ` backtick stays.');
    expect(el.querySelector('ol')).toBeNull();
    expect(el.querySelector('code')).toBeNull();
    expect(el.textContent).toContain('#1 best-selling vest');
    expect(el.textContent).toContain('59.95 is the price');
    expect(el.textContent).toContain('2026. We launched');
  });
});
