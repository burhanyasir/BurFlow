// @vitest-environment jsdom
// fe1253: the handoff lead state never followed the late
// tenant/session switch. An apiKey embed mounts with no tenantId
// (ephemeral session, direct sends), so a visitor can open the lead
// form and type email/phone/message — live-saved by fe1153 under
// `cw-handoff-draft:default:<ephemeral>` — before
// fetchTokenInBackground learns the tenant and upgrades to the
// persisted tenant-keyed session. fe1053 migrated the composer draft
// across that switch; the handoff draft, dismissed flag and
// submitted flag stayed orphaned under the ephemeral key, so a
// reload after the switch lost the typed lead details P1-6 promises
// to keep, re-asked a dismissed form, and could re-ask a submitted
// lead. The old keys also lingered in sessionStorage with the
// visitor's personal details.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('handoff state migrates on late tenant/session switch (fe1253)', () => {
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

  function fields() {
    return {
      email: document.querySelector('.cw-handoff-email') as HTMLInputElement | null,
      phone: document.querySelector('.cw-handoff-phone') as HTMLInputElement | null,
      message: document.querySelector('.cw-handoff-message') as HTMLTextAreaElement | null,
    };
  }
  function type(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  /** apiKey embed: no tenantId yet, ephemeral session. */
  function mountEphemeral() {
    widget = new ChatWidget({
      apiUrl: 'http://test', companyName: 'Acme', apiKey: 'key-1',
    } as any);
    widget.mount();
    (widget as any).toggle();
    return (widget as any).config.sessionId as string;
  }
  function reloadAsTenant(sessionId: string) {
    widget?.destroy();
    widget = null;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    widget = new ChatWidget({
      apiUrl: 'http://test', companyName: 'Acme',
      tenantId: 'tenant-a', sessionId,
    } as any);
    widget.mount();
    (widget as any).toggle();
  }

  it('typed lead details survive the switch + a reload, old key removed', () => {
    const ephemeral = mountEphemeral();
    (widget as any).maybeShowHandoffForm({ explicit: true });
    const f = fields();
    type(f.email!, 'visitor@example.com');
    type(f.phone!, '+61 400 000 000');
    type(f.message!, 'Please call after 5pm');
    expect(sessionStorage.getItem(`cw-handoff-draft:default:${ephemeral}`)).toBeTruthy();

    (widget as any).fetchTokenInBackground('tok-1', 'tenant-a');
    const persisted = (widget as any).config.sessionId as string;
    expect(persisted).not.toBe(ephemeral);
    expect(sessionStorage.getItem(`cw-handoff-draft:default:${ephemeral}`)).toBeNull();
    expect(sessionStorage.getItem(`cw-handoff-draft:tenant-a:${persisted}`)).toBeTruthy();

    reloadAsTenant(persisted);
    (widget as any).maybeShowHandoffForm({ explicit: true });
    const restored = fields();
    expect(restored.email?.value).toBe('visitor@example.com');
    expect(restored.phone?.value).toBe('+61 400 000 000');
    expect(restored.message?.value).toBe('Please call after 5pm');
  });

  it('a pre-switch dismissal stays dismissed after the switch + reload', () => {
    const ephemeral = mountEphemeral();
    (widget as any).maybeShowHandoffForm({ explicit: true });
    type(fields().email!, 'visitor@example.com');
    (widget as any).dismissHandoffForm();
    expect(sessionStorage.getItem(`cw-handoff-dismissed:default:${ephemeral}`)).toBe('1');

    (widget as any).fetchTokenInBackground('tok-1', 'tenant-a');
    const persisted = (widget as any).config.sessionId as string;
    expect(sessionStorage.getItem(`cw-handoff-dismissed:default:${ephemeral}`)).toBeNull();

    reloadAsTenant(persisted);
    // Auto trigger must stay suppressed; explicit ask reopens with draft.
    (widget as any).maybeShowHandoffForm();
    expect(fields().email).toBeNull();
    (widget as any).maybeShowHandoffForm({ explicit: true });
    expect(fields().email?.value).toBe('visitor@example.com');
  });

  it('a pre-switch submitted lead is not re-asked after the switch + reload', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
      text: async () => '{"success":true}',
    }));
    const ephemeral = mountEphemeral();
    (widget as any).maybeShowHandoffForm({ explicit: true });
    type(fields().email!, 'visitor@example.com');
    await (widget as any).submitHandoff();
    expect(sessionStorage.getItem(`cw-handoff-submitted:default:${ephemeral}`)).toBe('1');

    (widget as any).fetchTokenInBackground('tok-1', 'tenant-a');
    const persisted = (widget as any).config.sessionId as string;
    expect(sessionStorage.getItem(`cw-handoff-submitted:default:${ephemeral}`)).toBeNull();

    reloadAsTenant(persisted);
    (widget as any).maybeShowHandoffForm({ explicit: true });
    expect(fields().email).toBeNull();
  });

  it('guard: no handoff state, switch still works and form opens clean', () => {
    mountEphemeral();
    (widget as any).fetchTokenInBackground('tok-1', 'tenant-a');
    const persisted = (widget as any).config.sessionId as string;
    reloadAsTenant(persisted);
    (widget as any).maybeShowHandoffForm({ explicit: true });
    expect(fields().email?.value).toBe('');
  });
});
