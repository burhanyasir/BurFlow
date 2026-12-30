// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe1353 hunt (2026-12-30): renderMarkdown handled asterisk emphasis
// (**bold** / *italic*) but the other CommonMark emphasis spelling —
// __bold__ / _italic_, which LLM-first answers use interchangeably —
// rendered with literal underscores in the bubble, and the announcer
// read the underscores aloud. Same on every tenant/vertical/locale,
// chip and typed alike. The fix must not italicize snake_case
// identifiers (tenant slugs, field names, file names, URL paths),
// which is exactly why CommonMark forbids intraword underscore
// emphasis while allowing intraword asterisk emphasis.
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

describe('fe1353 markdown underscore emphasis', () => {
  it('__bold__ and _italic_ render as strong/em with no literal underscores', () => {
    const el = render('The __Starter plan__ is _free for 14 days_ to try.');
    expect(el.querySelector('strong')?.textContent).toBe('Starter plan');
    expect(el.querySelector('em')?.textContent).toBe('free for 14 days');
    expect(el.textContent).toBe('The Starter plan is free for 14 days to try.');
  });

  it('works at line start/end, inside lists/headings, and nested both ways', () => {
    const el = render('__Book now__\n- _Bring_ your **photo ID**\n## _Opening_ hours\n**_Both_** and _**both**_ and __*mixed*__');
    expect([...el.querySelectorAll('strong')].map((s) => s.textContent))
      .toEqual(['Book now', 'photo ID', 'Both', 'both', 'mixed']);
    expect([...el.querySelectorAll('em')].map((s) => s.textContent))
      .toEqual(['Bring', 'Opening', 'Both', 'both', 'mixed']);
    expect(el.textContent).not.toContain('_');
  });

  it('underscore emphasis inside a link label renders; the href is untouched', () => {
    const el = render('See [_your store_](https://example.com/my_store) today');
    const a = el.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://example.com/my_store');
    expect(a?.querySelector('em')?.textContent).toBe('your store');
  });

  it('announcer speaks the words without underscores', () => {
    const w = makeWidget();
    expect(w.announcementText('The __Starter plan__ is _free_ today'))
      .toBe('The Starter plan is free today');
  });

  it('guards: snake_case identifiers, file names and slugs stay literal', () => {
    const el = render('Set tenant_slug and plan_name in my_file_name.txt for burhan_s_organization');
    expect(el.querySelector('em')).toBeNull();
    expect(el.querySelector('strong')).toBeNull();
    expect(el.textContent)
      .toBe('Set tenant_slug and plan_name in my_file_name.txt for burhan_s_organization');
  });

  it('guards: underscores in bare and markdown URLs never break the link', () => {
    const bare = render('Go to https://example.com/cooling_vest_large or https://example.com/_private/page now');
    const hrefs = [...bare.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      'https://example.com/cooling_vest_large',
      'https://example.com/_private/page',
    ]);
    expect(bare.querySelector('em')).toBeNull();

    const md = render('[store](https://example.com/_a_/b_c) link');
    expect(md.querySelector('a')?.getAttribute('href')).toBe('https://example.com/_a_/b_c');
    expect(md.querySelector('em')).toBeNull();
  });

  it('guards: whitespace-hugging, unmatched and code underscores stay literal', () => {
    const el = render('a _ b _ c and one _unclosed marker');
    expect(el.querySelector('em')).toBeNull();
    expect(el.textContent).toContain('a _ b _ c');

    const code = render('Use `_not_emphasis_` and __also_code__ here');
    expect(code.querySelector('code')?.textContent).toBe('_not_emphasis_');
    expect(code.querySelector('strong')?.textContent).toBe('also_code');

    const fenced = render('```\n_not emphasis_\n```');
    expect(fenced.querySelector('em')).toBeNull();
    expect(fenced.querySelector('pre')?.textContent).toContain('_not emphasis_');
  });

  it('guard: asterisk emphasis and strikethrough are unchanged', () => {
    const el = render('**bold** and *italic* and ~~old~~ and _new_');
    expect(el.querySelector('strong')?.textContent).toBe('bold');
    expect([...el.querySelectorAll('em')].map((s) => s.textContent)).toEqual(['italic', 'new']);
    expect(el.querySelector('del')?.textContent).toBe('old');
  });
});
