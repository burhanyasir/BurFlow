// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0553 hunt: renderMarkdown handled bold/italic/links/bullets and
// (fe0453) headings/ordered lists/inline code, but not GFM tables.
// LLM-first answers compare plans/products/hours in markdown tables
// ("| Plan | Price |" + "|---|---|" + rows); those rendered as
// literal pipes and a dashed separator line in the bubble, with no
// table semantics for screen readers, on every tenant/vertical/locale.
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

const PRICING = [
  'Here is the pricing:',
  '| Plan | Price |',
  '|---|---|',
  '| Starter | $29/month |',
  '| Pro | $49/month |',
  'Tell me which fits.',
].join('\n');

describe('fe0553 markdown tables', () => {
  it('a pricing table renders as a real table, no literal pipes or separator', () => {
    const el = render(PRICING);
    const table = el.querySelector('table');
    expect(table).not.toBeNull();
    const headers = [...el.querySelectorAll('th')].map((th) => th.textContent);
    expect(headers).toEqual(['Plan', 'Price']);
    expect([...el.querySelectorAll('th')].every((th) => th.getAttribute('scope') === 'col')).toBe(true);
    const cells = [...el.querySelectorAll('td')].map((td) => td.textContent);
    expect(cells).toEqual(['Starter', '$29/month', 'Pro', '$49/month']);
    expect(el.textContent).not.toContain('|');
    expect(el.textContent).not.toContain('---');
    expect(el.textContent).toContain('Here is the pricing:');
    expect(el.textContent).toContain('Tell me which fits.');
  });

  it('the table scrolls inside the bubble instead of overflowing it on mobile', () => {
    const el = render(PRICING);
    const wrapper = el.querySelector('table')?.parentElement;
    expect(wrapper?.getAttribute('style') || '').toContain('overflow-x:auto');
    expect(wrapper?.getAttribute('style') || '').toContain('max-width:100%');
  });

  it('separator alignment maps to logical start/center/end so RTL mirrors', () => {
    const el = render('| Item | Qty | Total |\n|:--|:-:|--:|\n| Vest | 2 | A$119.90 |');
    const styles = [...el.querySelectorAll('th')].map((th) => th.getAttribute('style') || '');
    expect(styles[0]).toContain('text-align:start');
    expect(styles[1]).toContain('text-align:center');
    expect(styles[2]).toContain('text-align:end');
  });

  it('bold, links and code inside cells still render; a pipe in code does not split the cell', () => {
    const el = render('| Option | Detail |\n|---|---|\n| **Pro** | [See plans](https://example.com/plans) |\n| Code | `A|B` |');
    expect(el.querySelector('strong')?.textContent).toBe('Pro');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('https://example.com/plans');
    expect(el.querySelector('code')?.textContent).toBe('A|B');
    expect(el.querySelectorAll('td')).toHaveLength(4);
  });

  it('short rows pad and long rows truncate to the header width; table ends at prose', () => {
    const el = render('| A | B |\n|---|---|\n| only |\n| x | y | z |\nDone.');
    const cells = [...el.querySelectorAll('td')].map((td) => td.textContent);
    expect(cells).toEqual(['only', '', 'x', 'y']);
    expect(el.textContent).toContain('Done.');
    expect(el.querySelectorAll('tr')).toHaveLength(3);
  });

  it('announcer text separates header and cells instead of merging words', () => {
    const w = makeWidget();
    expect(w.announcementText(PRICING))
      .toBe('Here is the pricing: Plan Price Starter $29/month Pro $49/month Tell me which fits.');
  });

  it('guards: pipe prose without a separator, mismatched separator and a lone --- stay plain', () => {
    const el = render('Open Mon | Tue, closed Sun.\nPrice | $49 | extra\n--- | ---\nA note\n---');
    expect(el.querySelector('table')).toBeNull();
    expect(el.textContent).toContain('Open Mon | Tue, closed Sun.');
    const mismatch = render('| A | B | C |\n|---|---|\n| 1 | 2 | 3 |');
    expect(mismatch.querySelector('table')).toBeNull();
  });
});
