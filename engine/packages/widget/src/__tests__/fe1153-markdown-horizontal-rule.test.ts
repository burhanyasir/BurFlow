// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe1153 hunt (2026-12-30): renderMarkdown handled headings, lists,
// tables, blockquotes, fenced/inline code, links, emphasis and
// strikethrough, but a thematic break — the "---" separator LLM-first
// answers put between plan/policy sections — rendered as literal
// dashes prose (and the spaced forms "- - -" / "* * *" became a
// one-item bullet list holding "* *"), with no separator semantics
// for a screen reader and the announcer reading the markers aloud.
// Named as a residual candidate in the fe1053 report. Same on every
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

describe('fe1153 markdown horizontal rule', () => {
  it('--- between sections renders as one <hr>, no literal dashes', () => {
    const el = render('Starter is $29/month.\n\n---\n\nPro is $49/month.');
    expect(el.querySelectorAll('hr')).toHaveLength(1);
    expect(el.textContent).not.toContain('---');
    expect(el.textContent).toContain('Starter is $29/month.');
    expect(el.textContent).toContain('Pro is $49/month.');
  });

  it('***, ___ , longer and spaced forms are rules, not bullets', () => {
    for (const marker of ['***', '___', '-----', '- - -', '* * *', '_ _ _ _']) {
      const el = render(`Above\n\n${marker}\n\nBelow`);
      expect(el.querySelectorAll('hr'), marker).toHaveLength(1);
      expect(el.querySelector('ul'), marker).toBeNull();
      expect(el.textContent, marker).not.toContain(marker.trim());
    }
  });

  it('a rule after a list closes the list; a following list still opens', () => {
    const el = render('- Starter\n- Pro\n\n---\n\n- Advanced');
    expect(el.querySelectorAll('hr')).toHaveLength(1);
    expect(el.querySelectorAll('ul')).toHaveLength(2);
    expect([...el.querySelectorAll('li')].map((li) => li.textContent))
      .toEqual(['Starter', 'Pro', 'Advanced']);
  });

  it('announcer speaks both sides without markers or merged words', () => {
    const w = makeWidget();
    const spoken = w.announcementText('Starter is $29/month.\n\n---\n\nPro is $49/month.');
    expect(spoken).toBe('Starter is $29/month. Pro is $49/month.');
  });

  it('guards: table separator row still builds a table, not a rule', () => {
    const el = render('| Plan | Price |\n|---|---|\n| Pro | $49 |');
    expect(el.querySelector('table')).not.toBeNull();
    expect(el.querySelector('hr')).toBeNull();
  });

  it('guards: short, mixed and in-prose markers stay literal text', () => {
    const el = render('Wait -- really?\n\n-*- not a rule\n\nOpen 9---5 daily');
    expect(el.querySelector('hr')).toBeNull();
    expect(el.textContent).toContain('--');
    expect(el.textContent).toContain('9---5');
  });

  it('guards: --- inside inline/fenced code stays literal', () => {
    const inline = render('Type `---` on its own line.');
    expect(inline.querySelector('hr')).toBeNull();
    expect(inline.querySelector('code')?.textContent).toBe('---');

    const fenced = render('```\n---\n```');
    expect(fenced.querySelector('hr')).toBeNull();
    expect(fenced.querySelector('pre')?.textContent).toContain('---');
  });

  it('guard: indented --- under a list item stays its continuation', () => {
    const el = render('- Starter\n  ---\n- Pro');
    expect(el.querySelector('hr')).toBeNull();
    expect(el.querySelectorAll('ul')).toHaveLength(1);
    expect(el.querySelectorAll('li')).toHaveLength(2);
  });
});
