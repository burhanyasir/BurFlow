// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0853 hunt (2026-12-30): renderMarkdown nested sub-items
// (fe0753) but a continuation line under a list item — the indented
// detail line LLM answers put under a plan/step ("- Starter" then
// "  Best for small shops.") — closed the whole list, rendered the
// detail as detached margin prose, and restarted the next item as a
// brand-new list (two one-item lists for a screen reader, hierarchy
// lost). Named as the residual candidate in the fe0753 report. Same
// on every tenant/vertical/locale, chip and typed alike.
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

describe('fe0853 markdown list continuation lines', () => {
  it('indented detail stays inside its bullet and the list does not restart', () => {
    const el = render([
      'Our plans:',
      '- Starter',
      '  Best for small shops.',
      '- Pro',
      '  Best for growing teams.',
    ].join('\n'));
    expect(el.querySelectorAll(':scope > ul')).toHaveLength(1);
    const items = el.querySelectorAll(':scope > ul > li');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Starter');
    expect(items[0].textContent).toContain('Best for small shops.');
    expect(items[1].textContent).toContain('Pro');
    expect(items[1].textContent).toContain('Best for growing teams.');
    // Detail is on its own line inside the item, not glued to it.
    expect(items[0].querySelector('br')).not.toBeNull();
  });

  it('ordered steps with indented details stay one ol (no fragmented lists)', () => {
    const el = render([
      '1. Pick a time',
      '   We are open 9am-5pm.',
      '2. Confirm',
      '   We reply within an hour.',
    ].join('\n'));
    expect(el.querySelectorAll(':scope > ol')).toHaveLength(1);
    const items = el.querySelectorAll(':scope > ol > li');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('We are open 9am-5pm.');
    expect(items[1].textContent).toContain('We reply within an hour.');
  });

  it('continuation dedents to the level its indent belongs to', () => {
    const el = render([
      '- Starter',
      '  - $29/month',
      '    billed yearly',
      '  - 1 website',
      '  Best for small shops.',
      '- Pro',
    ].join('\n'));
    const top = el.querySelectorAll(':scope > ul > li');
    expect(top).toHaveLength(2);
    const subs = top[0].querySelectorAll(':scope > ul > li');
    expect(subs).toHaveLength(2);
    // 4-space detail belongs to the $29 sub-item.
    expect(subs[0].textContent).toContain('billed yearly');
    expect(subs[1].textContent).not.toContain('billed yearly');
    // 2-space detail after the sub-list belongs to Starter itself,
    // not to the last sub-item.
    expect(top[0].textContent).toContain('Best for small shops.');
    expect(subs[0].textContent).not.toContain('Best for small shops.');
    expect(subs[1].textContent).not.toContain('Best for small shops.');
    expect(top[1].textContent).toBe('Pro');
  });

  it('blank lines inside a list do not fragment it (loose list)', () => {
    const el = render('- One\n\n  detail for one\n\n- Two');
    expect(el.querySelectorAll(':scope > ul')).toHaveLength(1);
    const items = el.querySelectorAll(':scope > ul > li');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('detail for one');
    expect(items[1].textContent).toBe('Two');
  });

  it('Arabic continuation stays in the item and the price stays bidi-isolated', () => {
    const el = render('- الخطة الأساسية\n  السعر $29 شهرياً\n- الخطة الاحترافية');
    const items = el.querySelectorAll(':scope > ul > li');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('السعر');
    expect(items[0].querySelector('bdi')?.textContent).toBe('$29');
  });

  it('announcer text keeps item and detail as separate words', () => {
    const w = makeWidget();
    expect(w.announcementText('- Starter\n  Best for small shops.\n- Pro'))
      .toBe('Starter Best for small shops. Pro');
  });

  it('guards: closing prose and non-list indented prose stay outside any list', () => {
    const closing = render('- One\n- Two\nWant me to check sizes?');
    expect(closing.querySelectorAll(':scope > ul > li')).toHaveLength(2);
    expect(closing.querySelector('ul')?.textContent).not.toContain('Want me');
    expect(closing.textContent).toContain('Want me to check sizes?');
    const afterBlank = render('- One\n- Two\n\nWant me to check sizes?');
    expect(afterBlank.querySelector('ul')?.textContent).not.toContain('Want me');
    expect(afterBlank.textContent).toContain('Want me to check sizes?');
    const noList = render('  Just a note.');
    expect(noList.querySelector('ul')).toBeNull();
    expect(noList.textContent).toContain('Just a note.');
  });
});
