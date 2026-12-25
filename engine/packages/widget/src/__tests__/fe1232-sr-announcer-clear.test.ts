// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Team4 2026-12-25 12:32 PKT — duplicate toast DOM / SR announcer text
// (visual-0953: reply text duplicated in the Notifications region,
// visible nahi). The body-level announcer set its text and never
// cleared it, so the last reply/status persisted in the DOM and the
// accessibility tree indefinitely — a second copy next to the bubble
// in the messages log, stale for virtual-cursor browsing and
// find-in-page. Fix: clear the announcer shortly after the SR has had
// time to pick the announcement up; a newer announcement is never
// wiped by an older clear timer. jsdom evidence only.

let widget: ChatWidget | null = null;

function mount(): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets' } as any);
  widget.mount();
  return widget;
}

const announcer = () => document.querySelector('.cw-sr-announcer') as HTMLElement | null;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.useFakeTimers();
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sr announcer text does not persist as a duplicate (fe1232)', () => {
  it('status announcement is spoken then cleared from the DOM', () => {
    const w = mount();
    (w as any).announceStatus('Human agent joined');
    vi.advanceTimersByTime(100);
    expect(announcer()?.textContent).toBe('Human agent joined');
    // Long after pickup the text must not still sit in the a11y tree.
    vi.advanceTimersByTime(60_000);
    expect(announcer()).toBeTruthy();
    expect(announcer()?.textContent).toBe('');
  });

  it('completed reply leaves only the bubble copy, not an announcer duplicate', () => {
    const w = mount();
    w.toggle();
    const msg = (w as any).addMessage({
      role: 'assistant',
      content: 'Free $0, Starter $29, Pro $49, Advanced $99.',
    });
    (w as any).announceCompletedMessage(msg);
    vi.advanceTimersByTime(100);
    expect(announcer()?.textContent).toContain('Starter $29');
    vi.advanceTimersByTime(60_000);
    expect(announcer()?.textContent).toBe('');
    // The real bubble is untouched.
    expect(document.querySelector('.cw-messages')?.textContent).toContain('Starter $29');
  });

  it('a newer announcement is not wiped by the previous clear timer', () => {
    const w = mount();
    (w as any).announceStatus('First status');
    vi.advanceTimersByTime(100);
    expect(announcer()?.textContent).toBe('First status');
    // Second announcement lands before the first one's clear fires.
    vi.advanceTimersByTime(2_000);
    (w as any).announceStatus('Second status');
    vi.advanceTimersByTime(100);
    expect(announcer()?.textContent).toBe('Second status');
    // Past the first announcement's clear deadline: still present.
    vi.advanceTimersByTime(4_000);
    expect(announcer()?.textContent).toBe('Second status');
    // Its own clear eventually removes it too.
    vi.advanceTimersByTime(60_000);
    expect(announcer()?.textContent).toBe('');
  });

  it('same text announced again after clearing is a fresh change', () => {
    const w = mount();
    (w as any).announceStatus('Message too long');
    vi.advanceTimersByTime(100);
    vi.advanceTimersByTime(60_000);
    expect(announcer()?.textContent).toBe('');
    (w as any).announceStatus('Message too long');
    vi.advanceTimersByTime(100);
    expect(announcer()?.textContent).toBe('Message too long');
  });

  it('destroy removes the announcer and cancels pending timers', () => {
    const w = mount();
    (w as any).announceStatus('Soon gone');
    vi.advanceTimersByTime(100);
    expect(announcer()?.textContent).toBe('Soon gone');
    w.destroy();
    widget = null;
    expect(announcer()).toBeNull();
    // No timer resurrects it.
    vi.advanceTimersByTime(60_000);
    expect(announcer()).toBeNull();
  });
});
