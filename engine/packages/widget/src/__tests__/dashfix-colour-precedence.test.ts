// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// P2-2 (sell-gate hunt 2026-12-20): a legacy snippet data-primary-color
// used to beat the owner's dashboard colour forever, so colour changes
// never reached installed sites. Owner colour must win; the embed colour
// is fallback only (before remote config loads, or when the owner never
// set a colour).
let widget: ChatWidget | undefined;

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId: `s-${Math.random()}`, greeting: 'Hi!', ...extra } as any);
  widget.mount();
  return widget;
}

beforeEach(() => {
  document.body.innerHTML = '';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});

afterEach(() => {
  widget?.destroy();
  widget = undefined;
  vi.unstubAllGlobals();
});

describe('embed colour vs owner dashboard colour', () => {
  it('owner colour from remote config beats the embed colour', () => {
    const w = mount({ primaryColor: '#111111' });
    (w as any).applyRemoteConfig({
      ownerPrimaryColor: '#a8244b',
      effectivePrimary: '#a8244b',
      effectiveHeaderBg: '#a8244b',
    });
    expect((w as any).config.primaryColor).toBe('#a8244b');
    expect((w as any).config.effectiveHeaderBg).toBe('#a8244b');
  });

  it('custom/primary remote fields beat the embed colour on older payloads', () => {
    const w = mount({ primaryColor: '#111111' });
    (w as any).applyRemoteConfig({ customPrimaryColor: '#222222', effectivePrimary: '#222222' });
    expect((w as any).config.primaryColor).toBe('#222222');
    (w as any).applyRemoteConfig({ primaryColor: '#333333', effectivePrimary: '#333333' });
    expect((w as any).config.primaryColor).toBe('#333333');
  });

  it('embed colour stays as fallback when the owner set nothing', () => {
    const w = mount({ primaryColor: '#111111' });
    // effectivePrimary here is only the scanner-detected colour; an
    // explicit embed choice outranks a detected guess.
    (w as any).applyRemoteConfig({ effectivePrimary: '#1d4ed8', effectiveHeaderBg: '#7c2d12' });
    expect((w as any).config.primaryColor).toBe('#111111');
    expect((w as any).config.effectiveHeaderBg).toBe('#111111');
  });

  it('without an embed colour the remote effective colour applies', () => {
    const w = mount();
    // AA-passing stand-ins: light dummies (#abcdef) are now darkened
    // by the A1 contrast guard — see a11y-contrast-guard-1432.test.ts.
    (w as any).applyRemoteConfig({ effectivePrimary: '#1d4ed8', effectiveHeaderBg: '#7c2d12' });
    expect((w as any).config.primaryColor).toBe('#1d4ed8');
    expect((w as any).config.effectiveHeaderBg).toBe('#7c2d12');
  });

  it('custom header background wins over embed and owner primary', () => {
    const w = mount({ primaryColor: '#111111' });
    (w as any).applyRemoteConfig({
      ownerPrimaryColor: '#a8244b',
      customHeaderBg: '#0f172a',
      effectivePrimary: '#a8244b',
      effectiveHeaderBg: '#0f172a',
    });
    expect((w as any).config.primaryColor).toBe('#a8244b');
    expect((w as any).config.effectiveHeaderBg).toBe('#0f172a');
  });
});
