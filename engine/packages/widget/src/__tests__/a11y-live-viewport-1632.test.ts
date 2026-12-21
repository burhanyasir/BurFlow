// @vitest-environment jsdom
// Team 4 2026-12-21 16:32 PKT — A4 + A2 residuals from the 1432 report.
//
// A4: the messages area is role="log" aria-relevant="additions", but a
// streamed reply mutates text inside an existing node
// (updateMessageContent innerHTML), so a screen reader never reliably
// hears the finished answer. Fix: a separate visually-hidden polite
// announcer that speaks the final plain text ONCE at completion —
// never token-by-token, never for the visitor's own/welcome messages,
// and not double-announcing operator bubbles the log already adds.
//
// A2: visualViewport had 0 hits; 70dvh/100dvh does not shrink on iOS
// Safari when the keyboard overlays the layout viewport, so the input
// can sit hidden behind the keyboard. Fix: on visualViewport resize,
// when the visible height drops far below innerHeight (keyboard),
// shrink + lift the open container into the visible area; restore the
// exact original inline box when the keyboard closes. Small chrome
// shrink and closed-widget resizes must not touch layout.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

let widget: ChatWidget | null = null;

class FakeVisualViewport {
  height = 800;
  width = 390;
  offsetTop = 0;
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string) {
    this.listeners.get(type)?.forEach((fn) => fn());
  }
  listenerCount() {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }
}

let vv: FakeVisualViewport;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vv = new FakeVisualViewport();
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
});
afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.unstubAllGlobals();
});

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  return widget;
}

const tick = () => new Promise((r) => setTimeout(r, 80));
const announcer = () => document.querySelector('.cw-sr-announcer') as HTMLElement | null;
const container = () => document.querySelector('.cw-container') as HTMLElement | null;

describe('A4 streaming completion announcement (1632)', () => {
  it('mounts one visually-hidden polite announcer on body, removed on destroy', () => {
    const w = mount();
    const el = announcer();
    expect(el).not.toBeNull();
    expect(el!.getAttribute('role')).toBe('status');
    expect(el!.getAttribute('aria-live')).toBe('polite');
    expect(el!.getAttribute('aria-atomic')).toBe('true');
    expect(el!.textContent).toBe('');
    // Visually hidden, not display:none (display:none kills live regions).
    expect(el!.style.display).not.toBe('none');
    expect(el!.style.width).toBe('1px');
    expect(el!.style.position).toBe('absolute');
    w.destroy();
    widget = null;
    expect(announcer()).toBeNull();
  });

  it('tokens do not announce; completion announces final plain text once', async () => {
    const w = mount() as any;
    w.toggle();
    const msg = w.addMessage({ role: 'assistant', content: '', streaming: true });
    msg.content = '**Price** is A$59';
    w.updateMessageContent(msg);
    await tick();
    expect(announcer()!.textContent).toBe('');

    msg.content = '**Price** is A$59.95 — [order here](https://example.com/x)';
    msg.streaming = false;
    w.updateMessageContent(msg);
    await tick();
    expect(announcer()!.textContent).toBe('Price is A$59.95 — order here');

    // A second update of the same finished message must not re-announce.
    announcer()!.textContent = 'sentinel';
    w.updateMessageContent(msg);
    await tick();
    expect(announcer()!.textContent).toBe('sentinel');
  });

  it('identical consecutive replies announce again (clear then set)', async () => {
    const w = mount() as any;
    w.toggle();
    const a = w.addMessage({ role: 'assistant', content: '', streaming: true });
    a.content = 'Free shipping Australia-wide.';
    a.streaming = false;
    w.updateMessageContent(a);
    await tick();
    expect(announcer()!.textContent).toBe('Free shipping Australia-wide.');

    const b = w.addMessage({ role: 'assistant', content: '', streaming: true });
    b.content = 'Free shipping Australia-wide.';
    b.streaming = false;
    w.updateMessageContent(b);
    // Cleared synchronously so the identical text is a real change.
    expect(announcer()!.textContent).toBe('');
    await tick();
    expect(announcer()!.textContent).toBe('Free shipping Australia-wide.');
  });

  it('welcome and visitor messages are not announced', async () => {
    const w = mount() as any;
    w.toggle(); // welcome bubble
    w.addMessage({ role: 'user', content: 'vest price?' });
    await tick();
    expect(announcer()!.textContent).toBe('');
  });

  it('operator message announces only while closed (open = log addition, no double)', async () => {
    const w = mount() as any;
    // Closed: container is detached, the log cannot announce.
    expect(w.addOperatorMessage('Hi, agent here while closed.', 1, 'op-1')).toBe(true);
    await tick();
    expect(announcer()!.textContent).toBe('Hi, agent here while closed.');

    w.toggle();
    announcer()!.textContent = '';
    expect(w.addOperatorMessage('Agent reply while open.', 2, 'op-2')).toBe(true);
    await tick();
    expect(announcer()!.textContent).toBe('');
  });
});

describe('A2 visualViewport keyboard handling (1632)', () => {
  it('keyboard shrink lifts + shrinks the open container into the visible area', () => {
    const w = mount() as any;
    w.toggle();
    const el = container()!;
    vv.height = 420; // keyboard overlays ~380px of the 800px layout viewport
    vv.dispatch('resize');
    expect(el.style.getPropertyValue('height')).toBe('400px'); // 420 - 20 margin
    expect(el.style.getPropertyPriority('height')).toBe('important');
    expect(el.style.getPropertyValue('bottom')).toBe('390px'); // 380 obscured + 10
    expect(el.style.getPropertyPriority('bottom')).toBe('important');
  });

  it('keyboard close restores the exact original inline box', () => {
    const w = mount() as any;
    w.toggle();
    const el = container()!;
    const before = {
      height: el.style.getPropertyValue('height'),
      heightP: el.style.getPropertyPriority('height'),
      bottom: el.style.getPropertyValue('bottom'),
      bottomP: el.style.getPropertyPriority('bottom'),
      maxHeight: el.style.getPropertyValue('max-height'),
    };
    vv.height = 420;
    vv.dispatch('resize');
    expect(el.style.getPropertyValue('height')).toBe('400px');
    vv.height = 800;
    vv.dispatch('resize');
    expect(el.style.getPropertyValue('height')).toBe(before.height);
    expect(el.style.getPropertyPriority('height')).toBe(before.heightP);
    expect(el.style.getPropertyValue('bottom')).toBe(before.bottom);
    expect(el.style.getPropertyPriority('bottom')).toBe(before.bottomP);
    expect(el.style.getPropertyValue('max-height')).toBe(before.maxHeight);
    expect(el.style.getPropertyValue('display')).toBe('flex');
  });

  it('small browser-chrome shrink does not touch layout', () => {
    const w = mount() as any;
    w.toggle();
    const el = container()!;
    const beforeHeight = el.style.getPropertyValue('height');
    vv.height = 760; // 40px chrome, not a keyboard
    vv.dispatch('resize');
    expect(el.style.getPropertyValue('height')).toBe(beforeHeight);
    expect(el.style.getPropertyPriority('height')).not.toBe('important');
  });

  it('closed widget ignores viewport shrink; destroy detaches listeners', () => {
    const w = mount() as any;
    expect(vv.listenerCount()).toBeGreaterThan(0);
    vv.height = 420;
    vv.dispatch('resize'); // closed: container detached, no layout change
    w.toggle();
    // Opening with the keyboard already up applies the adjustment.
    expect(container()!.style.getPropertyValue('height')).toBe('400px');
    w.destroy();
    widget = null;
    expect(vv.listenerCount()).toBe(0);
  });
});
