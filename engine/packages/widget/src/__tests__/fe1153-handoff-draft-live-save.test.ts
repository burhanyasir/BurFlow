// @vitest-environment jsdom
// fe1153: the handoff lead fields only persisted on dismiss/submit,
// so a reload (or mobile tab discard) while the form was open ate a
// typed email/phone/message — despite P1-6's promise that closing /
// reopening never loses the lead details, and fe1053 giving the
// composer exactly this live-save treatment. Worse, saveHandoffDraft
// never deleted: a visitor who cleared every field and dismissed got
// the cleared personal details resurrected on the next open, and
// Restart left the old session's draft sitting in sessionStorage.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('handoff draft live-saves, clears, and dies on restart (fe1153)', () => {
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

  function mount(tenantId = 'tenant-a', sessionId = 'session-1') {
    widget = new ChatWidget({
      apiUrl: 'http://test', companyName: 'Acme', tenantId, sessionId,
    } as any);
    widget.mount();
    (widget as any).toggle();
    (widget as any).maybeShowHandoffForm({ explicit: true });
    return {
      email: document.querySelector('.cw-handoff-email') as HTMLInputElement,
      phone: document.querySelector('.cw-handoff-phone') as HTMLInputElement,
      message: document.querySelector('.cw-handoff-message') as HTMLTextAreaElement,
    };
  }
  function type(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function reload() {
    widget?.destroy();
    widget = null;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    return mount();
  }

  it('typed lead details survive a reload while the form is open', () => {
    const f = mount();
    type(f.email, 'visitor@example.com');
    type(f.phone, '+61 400 000 000');
    type(f.message, 'Please call after 5pm');
    const restored = reload();
    expect(restored.email.value).toBe('visitor@example.com');
    expect(restored.phone.value).toBe('+61 400 000 000');
    expect(restored.message.value).toBe('Please call after 5pm');
  });

  it('clearing every field deletes the draft instead of resurrecting it', () => {
    const f = mount();
    type(f.email, 'visitor@example.com');
    type(f.phone, '+61 400 000 000');
    (widget as any).dismissHandoffForm();
    (widget as any).maybeShowHandoffForm({ explicit: true });
    const reopened = {
      email: document.querySelector('.cw-handoff-email') as HTMLInputElement,
      phone: document.querySelector('.cw-handoff-phone') as HTMLInputElement,
      message: document.querySelector('.cw-handoff-message') as HTMLTextAreaElement,
    };
    expect(reopened.email.value).toBe('visitor@example.com');
    type(reopened.email, '');
    type(reopened.phone, '');
    type(reopened.message, '');
    (widget as any).dismissHandoffForm();
    const restored = reload();
    expect(restored.email.value).toBe('');
    expect(restored.phone.value).toBe('');
    expect(restored.message.value).toBe('');
  });

  it('clearing one field keeps the others (live save is per-field truth)', () => {
    const f = mount();
    type(f.email, 'visitor@example.com');
    type(f.phone, '+61 400 000 000');
    type(f.email, '');
    const restored = reload();
    expect(restored.email.value).toBe('');
    expect(restored.phone.value).toBe('+61 400 000 000');
  });

  it('draft does not leak into another session or tenant', () => {
    const f = mount();
    type(f.email, 'visitor@example.com');
    widget?.destroy(); widget = null;
    document.body.innerHTML = ''; document.head.innerHTML = '';
    const other = mount('tenant-b', 'session-2');
    expect(other.email.value).toBe('');
  });

  it('restart removes the old session draft from storage', () => {
    const f = mount();
    type(f.email, 'visitor@example.com');
    (widget as any).dismissHandoffForm();
    expect(sessionStorage.getItem('cw-handoff-draft:tenant-a:session-1')).toBeTruthy();
    (widget as any).resetConversation();
    expect(sessionStorage.getItem('cw-handoff-draft:tenant-a:session-1')).toBeNull();
  });
});
