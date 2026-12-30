// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0353 hunt: message bubbles never preserved line breaks. The
// assistant renderer joined processed lines with '\n' and the bubble
// has no white-space:pre-wrap anywhere (inline style or injected
// stylesheet), so the browser collapsed every newline to a space:
// multi-paragraph LLM answers, opening-hours lines and numbered
// steps rendered as one run-on block. The visitor's own Shift+Enter
// multi-line message collapsed the same way (textContent, no
// pre-wrap). Bullet lists were the only structure that survived.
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

describe('fe0353 message line breaks', () => {
  it('keeps paragraph breaks in a multi-paragraph answer', () => {
    const el = render('The vest is A$59.95.\n\nShipping is free Australia-wide.\n\nReturns are accepted within 30 days.');
    expect(el.innerHTML).toContain('A$59.95.<br><br>Shipping');
    expect(el.innerHTML).toContain('Australia-wide.<br><br>Returns');
  });

  it('keeps single line breaks (opening hours / steps) as one break', () => {
    const el = render('Mon-Fri 9am-5pm\nSat 10am-2pm\nSun closed');
    expect(el.innerHTML).toContain('9am-5pm<br>Sat');
    expect(el.innerHTML).toContain('10am-2pm<br>Sun');
    expect(el.innerHTML).not.toContain('<br><br>');
  });

  it('normalizes CRLF and collapses excess blank lines, no leading/trailing break', () => {
    const el = render('\r\n\r\nFirst line\r\n\r\n\r\n\r\nSecond para\r\n');
    expect(el.innerHTML).toBe('First line<br><br>Second para');
  });

  it('bullet lists keep their structure with no stray breaks around them', () => {
    const el = render('Sizes:\n- Small\n- Large\nAsk me for fit help.');
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.innerHTML).not.toContain('<br>');
    expect(el.textContent).toContain('Sizes:');
    expect(el.textContent).toContain('Ask me for fit help.');
  });

  it('single-line answers and inline markup are unchanged', () => {
    const el = render('**Total:** A$59.95 with free shipping.');
    expect(el.innerHTML).toBe('<strong>Total:</strong> A$59.95 with free shipping.');
  });

  it('announcer plain text separates lines instead of merging words', () => {
    const w = makeWidget();
    expect(w.announcementText('Mon-Fri 9am-5pm\nSat 10am-2pm')).toBe('Mon-Fri 9am-5pm Sat 10am-2pm');
  });

  it("visitor's own multi-line message keeps its breaks", () => {
    const w = makeWidget();
    w.mount();
    w.toggle();
    w.addMessage({ role: 'user', content: 'Hi, two questions:\n1. Sizing?\n2. Shipping?' });
    const content = document.querySelector('.cw-message-user .cw-message-content') as HTMLElement;
    expect(content).not.toBeNull();
    expect(content.style.whiteSpace).toBe('pre-wrap');
    expect(content.textContent).toContain('1. Sizing?\n2. Shipping?');
  });
});
