// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0753 hunt: renderMarkdown handled flat bullets (fe0353/fe0453)
// but not indented sub-items. LLM-first answers nest constantly
// (plan -> price/features, service -> options): a "  - " sub-bullet
// rendered as literal "- text" prose with the hierarchy lost, and an
// indented "  1." sub-step closed the parent list and became a
// top-level ordered list. Same on every tenant/vertical/locale.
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

const PLANS = [
  'Our plans:',
  '- Starter',
  '  - $29/month',
  '  - 1 website',
  '- Pro',
  '  - $49/month',
  'Ask me anything.',
].join('\n');

describe('fe0753 markdown nested lists', () => {
  it('indented sub-bullets nest inside the parent item, no literal markers', () => {
    const el = render(PLANS);
    const top = el.querySelector(':scope > ul');
    expect(top).not.toBeNull();
    const topItems = top!.querySelectorAll(':scope > li');
    expect(topItems).toHaveLength(2);
    const starterSubs = topItems[0].querySelectorAll(':scope > ul > li');
    expect([...starterSubs].map((li) => li.textContent)).toEqual(['$29/month', '1 website']);
    const proSubs = topItems[1].querySelectorAll(':scope > ul > li');
    expect([...proSubs].map((li) => li.textContent)).toEqual(['$49/month']);
    expect(el.textContent).not.toContain('- $29');
    expect(el.textContent).toContain('Our plans:');
    expect(el.textContent).toContain('Ask me anything.');
  });

  it('four-space and tab sub-bullets nest too, and dedent returns to the parent list', () => {
    const el = render('- Vest\n    - Size M\n\t- Size L\n- Hammock');
    const topItems = el.querySelectorAll(':scope > ul > li');
    expect(topItems).toHaveLength(2);
    const subs = topItems[0].querySelectorAll(':scope > ul > li');
    expect([...subs].map((li) => li.textContent)).toEqual(['Size M', 'Size L']);
    expect(topItems[1].textContent).toBe('Hammock');
  });

  it('indented ordered sub-steps nest as an ol inside the parent bullet', () => {
    const el = render('- To book:\n  1. Pick a time\n  2. Confirm\n- To cancel: reply here');
    const topItems = el.querySelectorAll(':scope > ul > li');
    expect(topItems).toHaveLength(2);
    const steps = topItems[0].querySelectorAll(':scope > ol > li');
    expect([...steps].map((li) => li.textContent)).toEqual(['Pick a time', 'Confirm']);
    // No stray top-level ordered list beside the bullets.
    expect(el.querySelector(':scope > ol')).toBeNull();
  });

  it('three levels nest, and prose after the list is not swallowed', () => {
    const el = render('- A\n  - B\n    - C\n- D\nDone.');
    const a = el.querySelector(':scope > ul > li');
    const b = a?.querySelector(':scope > ul > li');
    const c = b?.querySelector(':scope > ul > li');
    expect(c?.textContent).toBe('C');
    expect(el.querySelectorAll(':scope > ul > li')).toHaveLength(2);
    expect(el.textContent).toContain('Done.');
    expect(el.querySelector('ul')?.textContent).not.toContain('Done.');
  });

  it('announcer text keeps parent and sub-items as separate words', () => {
    const w = makeWidget();
    expect(w.announcementText(PLANS)).toBe(
      'Our plans: Starter $29/month 1 website Pro $49/month Ask me anything.');
  });

  it('guards: flat lists, a lone indented first item and non-list dashes stay as before', () => {
    const flat = render('- One\n- Two');
    expect(flat.querySelectorAll(':scope > ul > li')).toHaveLength(2);
    expect(flat.querySelector('ul ul')).toBeNull();
    // A list the model indented wholesale is still one top-level list.
    const indented = render('  - One\n  - Two');
    expect(indented.querySelectorAll(':scope > ul > li')).toHaveLength(2);
    expect(indented.querySelector('ul ul')).toBeNull();
    const prose = render('It is -5 degrees today.\nPrice is $59.95 total.');
    expect(prose.querySelector('ul')).toBeNull();
    expect(prose.querySelector('ol')).toBeNull();
    expect(prose.textContent).toContain('-5 degrees');
  });
});
