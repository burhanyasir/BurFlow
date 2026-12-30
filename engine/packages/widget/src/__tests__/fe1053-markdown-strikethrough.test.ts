// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe1053 hunt (2026-12-30): renderMarkdown handled headings, lists,
// tables, blockquotes, fenced/inline code, links and emphasis, but
// GFM strikethrough — the shape LLM-first answers use for a replaced
// price or superseded term ("Was ~~A$79.95~~, now A$59.95") —
// rendered with the literal "~~" markers as prose: no <del>
// semantics for a screen reader, tildes read aloud by the announcer.
// Named as a residual candidate in the fe0953 report. Same on every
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

describe('fe1053 markdown strikethrough', () => {
  it('replaced price renders as <del>, no literal tildes', () => {
    const el = render('Was ~~A$79.95~~, now A$59.95 with free shipping.');
    const del = el.querySelector('del');
    expect(del?.textContent).toBe('A$79.95');
    expect(el.textContent).not.toContain('~');
    expect(el.textContent).toContain('now A$59.95');
  });

  it('nesting with bold and links stays intact both ways', () => {
    const el = render('~~**Old plan**~~ is gone; **~~legacy~~** too. See ~~[old terms](https://example.com/old)~~ for history.');
    expect(el.querySelector('del strong')?.textContent).toBe('Old plan');
    expect(el.querySelector('strong del')?.textContent).toBe('legacy');
    const link = el.querySelector('del a');
    expect(link?.textContent).toContain('old terms');
    expect(link?.getAttribute('href')).toBe('https://example.com/old');
    expect(el.textContent).not.toContain('~');
  });

  it('works inside list items, blockquotes and table cells', () => {
    const el = render([
      '- Starter ~~$39~~ $29/month',
      '> ~~No exchanges~~ — exchanges within 30 days.',
      '| Plan | Price |',
      '|---|---|',
      '| Pro | ~~$69~~ $49 |',
    ].join('\n'));
    const dels = [...el.querySelectorAll('del')].map((d) => d.textContent);
    expect(dels).toEqual(['$39', 'No exchanges', '$69']);
    expect(el.querySelector('li del')).not.toBeNull();
    expect(el.querySelector('blockquote del')).not.toBeNull();
    expect(el.querySelector('td del')).not.toBeNull();
    expect(el.textContent).not.toContain('~');
  });

  it('Arabic struck price keeps the amount bidi-isolated inside <del>', () => {
    const el = render('السعر كان ~~$49/month~~ والآن $29/month فقط');
    const del = el.querySelector('del');
    expect(del).not.toBeNull();
    expect(del!.querySelector('bdi')?.textContent).toBe('$49/month');
    expect(el.textContent).not.toContain('~');
  });

  it('announcer speaks the struck text without tildes', () => {
    const w = makeWidget();
    const spoken = w.announcementText('Was ~~A$79.95~~, now A$59.95.');
    expect(spoken).toBe('Was A$79.95, now A$59.95.');
  });

  it('guards: single tilde, spaced markers and unmatched markers stay literal', () => {
    const approx = render('Delivery in ~3-5 business days.');
    expect(approx.querySelector('del')).toBeNull();
    expect(approx.textContent).toContain('~3-5');

    const spaced = render('a ~~ b ~~ c');
    expect(spaced.querySelector('del')).toBeNull();
    expect(spaced.textContent).toContain('~~ b ~~');

    const unmatched = render('This ~~never closes');
    expect(unmatched.querySelector('del')).toBeNull();
    expect(unmatched.textContent).toContain('~~never closes');
  });

  it('guards: strikethrough inside inline/fenced code stays literal', () => {
    const inline = render('Type `~~old~~` to strike text.');
    expect(inline.querySelector('del')).toBeNull();
    expect(inline.querySelector('code')?.textContent).toBe('~~old~~');

    const fenced = render('~~~\n~~not struck~~\n~~~');
    expect(fenced.querySelector('del')).toBeNull();
    expect(fenced.querySelector('pre')?.textContent).toContain('~~not struck~~');
  });

  it('guard: struck markup stays escaped text, never live HTML', () => {
    const el = render('~~<img src=x onerror=alert(1)>~~');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('del')?.textContent).toContain('<img');
  });
});
