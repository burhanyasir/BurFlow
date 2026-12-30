// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe1453 hunt (2026-12-30): CommonMark angle-bracket autolinks —
// <https://example.com/pricing> and <support@example.com>, the forms
// LLM-first answers use for booking/contact links (residual named in
// fe1353) — rendered with literal angle brackets in the bubble, the
// announcer read the brackets aloud, and the email form was not a
// link at all. Same on every tenant/vertical/locale, chip and typed
// alike. Unsafe schemes / credential-bearing URLs must stay inert
// (security127/129), and code spans stay literal.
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

describe('fe1453 markdown angle-bracket autolinks', () => {
  it('<https://…> renders as one anchor with no literal brackets', () => {
    const el = render('Book at <https://example.com/book> today.');
    const a = el.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://example.com/book');
    expect(a?.getAttribute('target')).toBe('_blank');
    expect(el.querySelectorAll('a')).toHaveLength(1);
    expect(el.textContent).not.toContain('<');
    expect(el.textContent).not.toContain('>');
    expect(el.textContent).toContain('Book at https://example.com/book');
  });

  it('<email> renders as a mailto anchor, in-tab, no brackets', () => {
    const el = render('Email <support@example.com> for help.');
    const a = el.querySelector('a');
    expect(a?.getAttribute('href')).toBe('mailto:support@example.com');
    expect(a?.getAttribute('target')).toBeNull();
    expect(a?.textContent).toBe('support@example.com');
    expect(el.textContent).toBe('Email support@example.com for help.');
  });

  it('query strings, underscores and lists/headings survive', () => {
    const el = render('## Contact\n- <https://example.com/my_store?a=1&b=2>\n- <hello_world@example.co.uk>');
    const hrefs = [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      'https://example.com/my_store?a=1&b=2',
      'mailto:hello_world@example.co.uk',
    ]);
    expect(el.querySelector('em')).toBeNull();
    expect(el.textContent).not.toContain('<');
  });

  it('<mailto:…> and <tel:…> render with the bare address/number as label', () => {
    const el = render('Mail <mailto:support@example.com> or call <tel:+61412345678>.');
    const anchors = [...el.querySelectorAll('a')];
    expect(anchors.map((a) => a.getAttribute('href')))
      .toEqual(['mailto:support@example.com', 'tel:+61412345678']);
    expect(anchors.map((a) => a.textContent))
      .toEqual(['support@example.com', '+61412345678']);
    expect(el.textContent).not.toContain('<');
  });

  it('announcer speaks the address without angle brackets', () => {
    const w = makeWidget();
    expect(w.announcementText('Email <support@example.com> or see <https://example.com/book>'))
      .toBe('Email support@example.com or see https://example.com/book');
  });

  it('guards: unsafe scheme and credential-bearing autolinks stay inert text', () => {
    const js = render('Try <javascript:alert(1)> now');
    expect(js.querySelector('a')).toBeNull();
    expect(js.textContent).toContain('<javascript:alert(1)>');

    const cred = render('Go <https://trusted.example@evil.example/> now');
    expect(cred.querySelector('a')).toBeNull();
    expect(cred.textContent).toContain('<https://trusted.example@evil.example/>');
  });

  it('guards: autolink syntax inside code, and non-autolink angle text, stay literal', () => {
    const code = render('Type `<https://example.com>` exactly');
    expect(code.querySelector('a')).toBeNull();
    expect(code.querySelector('code')?.textContent).toBe('<https://example.com>');

    const prose = render('Sizes <small> and <not an email> here');
    expect(prose.querySelector('a')).toBeNull();
    expect(prose.textContent).toContain('<small>');
    expect(prose.textContent).toContain('<not an email>');
  });

  it('guard: markdown links, bare URLs and emphasis are unchanged', () => {
    const el = render('**[Store](https://example.com)** or https://example.com/plain and _note_');
    const hrefs = [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['https://example.com/', 'https://example.com/plain']);
    expect(el.querySelector('strong a')?.textContent).toContain('Store');
    expect(el.querySelector('em')?.textContent).toBe('note');
  });
});
