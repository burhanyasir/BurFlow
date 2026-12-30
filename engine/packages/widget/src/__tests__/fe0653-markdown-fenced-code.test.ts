// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0653 hunt: renderMarkdown handled inline code (fe0453) but not
// fenced code blocks. LLM-first answers hand visitors copy-paste
// snippets (the BurFlow embed tag on the homepage tenant, a coupon
// block, an API example) inside ``` fences; those rendered with
// literal backtick fences in the bubble, and the snippet's own lines
// were markdown-processed (a "- " line became a bullet, ** became
// bold, a bare URL linkified) so what the visitor saw was not the
// literal snippet. Same on every tenant/vertical/locale.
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

const EMBED = [
  'Add this before the closing body tag:',
  '```html',
  '<script src="https://example.com/widget.js" data-tenant="acme"></script>',
  '```',
  'Then refresh your page.',
].join('\n');

describe('fe0653 markdown fenced code blocks', () => {
  it('a fenced snippet renders as a pre/code block with no literal fences', () => {
    const el = render(EMBED);
    const pre = el.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre?.querySelector('code')?.textContent)
      .toBe('<script src="https://example.com/widget.js" data-tenant="acme"></script>');
    expect(el.textContent).not.toContain('```');
    expect(el.textContent).toContain('Add this before the closing body tag:');
    expect(el.textContent).toContain('Then refresh your page.');
    // The snippet is text, never live markup or a link.
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('a')).toBeNull();
  });

  it('snippet lines stay literal: no bullet, bold or link processing inside the fence', () => {
    const el = render('```\n- not a bullet\n**not bold**\nhttps://example.com/x\n```');
    expect(el.querySelector('ul')).toBeNull();
    expect(el.querySelector('strong')).toBeNull();
    expect(el.querySelector('a')).toBeNull();
    expect(el.querySelector('pre code')?.textContent)
      .toBe('- not a bullet\n**not bold**\nhttps://example.com/x');
  });

  it('the block scrolls inside the bubble instead of overflowing it on mobile, LTR', () => {
    const el = render(EMBED);
    const style = el.querySelector('pre')?.getAttribute('style') || '';
    expect(style).toContain('overflow-x:auto');
    expect(style).toContain('max-width:100%');
    // Code is LTR even inside an Arabic/Urdu RTL bubble.
    expect(el.querySelector('pre')?.getAttribute('dir')).toBe('ltr');
  });

  it('an unterminated fence (streaming partial) still renders as code, no literal fence', () => {
    const el = render('Use this code:\n```\nSAVE10');
    expect(el.querySelector('pre code')?.textContent).toBe('SAVE10');
    expect(el.textContent).not.toContain('```');
  });

  it('tilde fences work and prose around the block keeps its line breaks', () => {
    const el = render('First line\n~~~\ncode here\n~~~\nLast line');
    expect(el.querySelector('pre code')?.textContent).toBe('code here');
    expect(el.textContent).not.toContain('~~~');
    expect(el.textContent).toContain('First line');
    expect(el.textContent).toContain('Last line');
  });

  it('announcer text separates the snippet from surrounding prose', () => {
    const w = makeWidget();
    expect(w.announcementText(EMBED)).toBe(
      'Add this before the closing body tag: '
      + '<script src="https://example.com/widget.js" data-tenant="acme"></script> '
      + 'Then refresh your page.');
  });

  it('guards: inline code, a lone backtick run in prose and prices stay as before', () => {
    const el = render('Use `SAVE10` today, it is $49/month.');
    expect(el.querySelector('pre')).toBeNull();
    expect(el.querySelector('code')?.textContent).toBe('SAVE10');
    const prose = render('Type ``` to start a code block in markdown.');
    expect(prose.querySelector('pre')).toBeNull();
    expect(prose.textContent).toContain('```');
  });
});
