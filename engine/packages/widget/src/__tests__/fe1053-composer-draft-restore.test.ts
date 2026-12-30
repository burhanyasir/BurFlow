// @vitest-environment jsdom
// fe1053: an unsent typed draft died on reload. The transcript and
// even the handoff lead fields survive a refresh (localStorage /
// sessionStorage drafts, P1-6), but the composer — the one field a
// visitor is actively typing a question into — was never persisted,
// so a refresh, an accidental navigation back, or a mobile browser
// discarding/reloading the tab silently ate a half-written question
// for every business type. The draft now persists in sessionStorage
// scoped to tenant + session (tab-scoped like the handoff draft, so
// it never leaks into another tenant/session or a later visit),
// restores into the composer on mount, and clears on send and on
// restart (a fresh conversation must not inherit the old draft).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('composer draft survives reload, clears on send/restart (fe1053)', () => {
  let widget: ChatWidget | null = null;
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    sessionStorage.clear();
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  });
  afterEach(() => {
    widget?.destroy();
    widget = null;
    vi.unstubAllGlobals();
  });

  function mount() {
    widget = new ChatWidget({
      apiUrl: 'http://test', companyName: 'Acme',
      tenantId: 'tenant-a', sessionId: 'session-1',
    } as any);
    widget.mount();
    (widget as any).toggle();
    return document.querySelector('.cw-input') as HTMLTextAreaElement;
  }
  function type(composer: HTMLTextAreaElement, text: string) {
    composer.value = text;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function reload() {
    widget?.destroy();
    widget = null;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    return mount();
  }

  it('typed draft is restored after a reload (same tenant + session)', () => {
    const composer = mount();
    type(composer, 'Do you deliver to my area on weekends?');
    const restored = reload();
    expect(restored.value).toBe('Do you deliver to my area on weekends?');
  });

  it('draft does not leak into another session or tenant', () => {
    const composer = mount();
    type(composer, 'private half-written question');
    widget?.destroy(); widget = null;
    document.body.innerHTML = ''; document.head.innerHTML = '';
    widget = new ChatWidget({
      apiUrl: 'http://test', companyName: 'Other',
      tenantId: 'tenant-b', sessionId: 'session-2',
    } as any);
    widget.mount();
    (widget as any).toggle();
    expect((document.querySelector('.cw-input') as HTMLTextAreaElement).value).toBe('');
  });

  it('clearing the composer clears the stored draft', () => {
    const composer = mount();
    type(composer, 'scratch that');
    type(composer, '');
    expect(reload().value).toBe('');
  });

  it('sending clears the stored draft (no resurrection on reload)', () => {
    const composer = mount();
    type(composer, 'What are your opening hours?');
    (widget as any).send();
    expect(composer.value).toBe('');
    expect(reload().value).toBe('');
  });

  it('restart clears the draft instead of carrying it into the fresh conversation', () => {
    const composer = mount();
    type(composer, 'question for the old conversation');
    (widget as any).resetConversation();
    expect(composer.value).toBe('');
    // And it must not resurrect on the next reload either.
    expect(reload().value).toBe('');
  });
});
