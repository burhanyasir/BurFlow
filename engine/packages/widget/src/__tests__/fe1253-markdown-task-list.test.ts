// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe1253 hunt (2026-12-30): renderMarkdown handled headings, lists,
// tables, blockquotes, fenced/inline code, links, emphasis,
// strikethrough and thematic breaks, but a GFM task list — the
// checklist shape LLM-first answers use for onboarding steps,
// booking prep and policy requirements ("- [x] Create your account"
// / "- [ ] Add your products") — rendered the "[ ]" / "[x]" markers
// as literal bracket prose inside the bullet, with no checked state
// for a screen reader and the announcer reading the brackets aloud.
// Same on every tenant/vertical/locale, chip and typed alike.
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

describe('fe1253 markdown task list', () => {
  it('unchecked and checked items render disabled checkboxes, no literal markers', () => {
    const el = render('- [x] Create your account\n- [ ] Add your products\n- [X] Verify email');
    const boxes = [...el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes).toHaveLength(3);
    expect(boxes.map((b) => b.checked)).toEqual([true, false, true]);
    expect(boxes.every((b) => b.disabled)).toBe(true);
    expect(el.textContent).not.toContain('[ ]');
    expect(el.textContent).not.toContain('[x]');
    expect([...el.querySelectorAll('li')].map((li) => li.textContent?.trim()))
      .toEqual(['Create your account', 'Add your products', 'Verify email']);
  });

  it('ordered and nested task items keep their list structure', () => {
    const el = render('1. [x] Book the slot\n2. [ ] Bring the form\n- Prep\n  - [ ] Photo ID');
    const boxes = [...el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false]);
    expect(el.querySelector('ol')).not.toBeNull();
    expect(el.querySelectorAll('ul')).toHaveLength(2);
  });

  it('task text keeps inline markdown and links; a parenthetical after the marker survives', () => {
    const el = render('- [ ] **Add** products at [your store](https://example.com/store)\n- [ ] (Optional) Add a logo');
    expect(el.querySelector('strong')?.textContent).toBe('Add');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('https://example.com/store');
    expect(el.textContent).toContain('(Optional) Add a logo');
    expect(el.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
  });

  it('announcer speaks the items without bracket markers', () => {
    const w = makeWidget();
    const spoken = w.announcementText('Next steps:\n- [x] Create your account\n- [ ] Add your products');
    expect(spoken).toBe('Next steps: Create your account Add your products');
  });

  it('guards: invalid markers and prose brackets stay literal', () => {
    const el = render('- [y] Maybe later\n- [] Empty marker\n- [ ]No space\nPick [ ] one in prose');
    expect(el.querySelector('input[type="checkbox"]')).toBeNull();
    expect(el.textContent).toContain('[y] Maybe later');
    expect(el.textContent).toContain('[] Empty marker');
    expect(el.textContent).toContain('[ ]No space');
    expect(el.textContent).toContain('Pick [ ] one in prose');
  });

  it('guards: markers inside inline/fenced code stay literal', () => {
    const inline = render('- `[ ]` is the marker');
    expect(inline.querySelector('input[type="checkbox"]')).toBeNull();
    expect(inline.querySelector('code')?.textContent).toBe('[ ]');

    const fenced = render('```\n- [ ] not a task\n```');
    expect(fenced.querySelector('input[type="checkbox"]')).toBeNull();
    expect(fenced.querySelector('pre')?.textContent).toContain('- [ ] not a task');
  });

  it('guard: a plain bullet and a real [x] link are unchanged', () => {
    const el = render('- Plain item\n- [x](https://example.com) is a link');
    expect(el.querySelector('input[type="checkbox"]')).toBeNull();
    expect(el.querySelector('a')?.textContent).toContain('x');
    expect(el.textContent).toContain('Plain item');
  });
});
