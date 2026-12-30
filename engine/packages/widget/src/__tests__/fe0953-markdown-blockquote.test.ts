// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0953 hunt (2026-12-30): renderMarkdown handled headings, lists
// (nested + continuation), tables, fenced/inline code, links and
// emphasis, but a markdown blockquote — the shape LLM-first answers
// use for a quoted policy, testimonial or highlighted note
// ("> **Note:** ...") — rendered with the literal ">" marker as
// plain prose, no quote semantics for a screen reader. Named as a
// residual candidate in the fe0853 report. Same on every
// tenant/vertical/locale, chip and typed alike.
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

describe('fe0953 markdown blockquote', () => {
  it('multi-line quote is one blockquote, no literal markers, inline markup intact', () => {
    const el = render([
      'Our returns policy says:',
      '> **Wrong size?** Exchange within 30 days.',
      '> See [returns](https://example.com/returns) for details.',
      'Anything else?',
    ].join('\n'));
    const quotes = el.querySelectorAll(':scope > blockquote');
    expect(quotes).toHaveLength(1);
    expect(quotes[0].textContent).toContain('Wrong size?');
    expect(quotes[0].textContent).toContain('Exchange within 30 days.');
    expect(quotes[0].textContent).not.toContain('>');
    expect(quotes[0].querySelector('strong')?.textContent).toBe('Wrong size?');
    expect(quotes[0].querySelector('a')?.getAttribute('href')).toBe('https://example.com/returns');
    // The two quoted lines stay on separate lines inside the quote.
    expect(quotes[0].querySelector('br')).not.toBeNull();
    expect(el.textContent).toContain('Our returns policy says:');
    expect(el.textContent).toContain('Anything else?');
  });

  it('no-space marker and empty separator line stay one quote', () => {
    const el = render('>First quoted line\n>\n>Second paragraph');
    const quotes = el.querySelectorAll(':scope > blockquote');
    expect(quotes).toHaveLength(1);
    expect(quotes[0].textContent).toContain('First quoted line');
    expect(quotes[0].textContent).toContain('Second paragraph');
    expect(quotes[0].textContent).not.toContain('>');
  });

  it('quote after a list closes the list instead of nesting in the last item', () => {
    const el = render('- Starter\n- Pro\n> Prices include GST.');
    expect(el.querySelectorAll(':scope > ul > li')).toHaveLength(2);
    const quote = el.querySelector(':scope > blockquote');
    expect(quote?.textContent).toContain('Prices include GST.');
    expect(el.querySelector('li blockquote')).toBeNull();
  });

  it('Arabic quote keeps the price bidi-isolated and mirrors via logical border', () => {
    const el = render('> السعر $49/month فقط');
    const quote = el.querySelector(':scope > blockquote') as HTMLElement | null;
    expect(quote).not.toBeNull();
    expect(quote!.querySelector('bdi')?.textContent).toBe('$49/month');
    expect(quote!.getAttribute('style')).toContain('border-inline-start');
    expect(quote!.textContent).not.toContain('>');
  });

  it('announcer speaks the quote without the marker or merged words', () => {
    const w = makeWidget();
    const spoken = w.announcementText('Before the quote\n> quoted words here\nAfter it');
    expect(spoken).toBe('Before the quote quoted words here After it');
  });

  it('guards: mid-line comparison, fenced code and inline code stay literal', () => {
    const cmp = render('Sizes over 5 > 3 kg ship free.');
    expect(cmp.querySelector('blockquote')).toBeNull();
    expect(cmp.textContent).toContain('5 > 3 kg');

    const fenced = render('```\n> not a quote\n```');
    expect(fenced.querySelector('blockquote')).toBeNull();
    expect(fenced.querySelector('pre')?.textContent).toContain('> not a quote');

    const inline = render('Type `> help` to begin.');
    expect(inline.querySelector('blockquote')).toBeNull();
    expect(inline.querySelector('code')?.textContent).toBe('> help');
  });

  it('guard: quoted markup stays escaped text, never live HTML', () => {
    const el = render('> <img src=x onerror=alert(1)>');
    const quote = el.querySelector(':scope > blockquote');
    expect(quote).not.toBeNull();
    expect(quote!.querySelector('img')).toBeNull();
    expect(quote!.textContent).toContain('<img');
  });

  it('guard: indented quote line under a list item stays item continuation', () => {
    const el = render('- Starter\n  > best for small shops\n- Pro');
    expect(el.querySelector('blockquote')).toBeNull();
    const items = el.querySelectorAll(':scope > ul > li');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('> best for small shops');
  });
});
