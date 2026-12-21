// @vitest-environment jsdom
// Team 4 2026-12-21 14:32 PKT — A1 residual: tenant/scanner/embed
// primaryColor had format sanitising only, no contrast guard. A light
// brand colour (e.g. #FFFF00, white-on = 1.07:1) painted the launcher,
// header, send button and user bubble with white text — WCAG AA fail
// for every visitor of that tenant. Guard must darken (hue preserved)
// until white text passes 4.5:1, and leave passing colours untouched.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

let widget: ChatWidget | null = null;
beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

function contrastVsWhite(hex: string): number {
  const h = hex.replace('#', '');
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const L = 0.2126 * lin(parseInt(h.slice(0, 2), 16))
    + 0.7152 * lin(parseInt(h.slice(2, 4), 16))
    + 0.0722 * lin(parseInt(h.slice(4, 6), 16));
  return 1.05 / (L + 0.05);
}

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  return widget;
}

describe('A1 tenant colour contrast guard (1432)', () => {
  it('light embed colour is darkened until white text passes AA 4.5:1', () => {
    const w = mount({ primaryColor: '#FFFF00' });
    const effective = (w as any).config.primaryColor as string;
    expect(effective.toLowerCase()).not.toBe('#ffff00');
    expect(contrastVsWhite(effective)).toBeGreaterThanOrEqual(4.5);
    // Hue preserved: still a yellow/olive family (r≈g, b low), not grey/black.
    const h = effective.replace('#', '');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    expect(Math.abs(r - g)).toBeLessThanOrEqual(2);
    expect(b).toBeLessThan(r / 2);
  });

  it('previously failing preset #5DCAA5 (2.01:1) is guarded too', () => {
    const w = mount({ primaryColor: '#5DCAA5' });
    expect(contrastVsWhite((w as any).config.primaryColor)).toBeGreaterThanOrEqual(4.5);
  });

  it('passing brand colour is left exactly as chosen', () => {
    const w = mount({ primaryColor: '#0B7A5C' });
    expect((w as any).config.primaryColor).toBe('#0B7A5C');
  });

  it('invalid colour falls back to the AA-passing default, never raw CSS', () => {
    const w = mount({ primaryColor: 'red; background:url(x)' });
    expect((w as any).config.primaryColor).toBe('#006248');
    expect(contrastVsWhite((w as any).config.primaryColor)).toBeGreaterThanOrEqual(4.5);
  });

  it('remote owner/scanner colour arriving via config poll is guarded', () => {
    const w = mount();
    (w as any).applyRemoteConfig({ ownerPrimaryColor: '#FFD54F' });
    expect(contrastVsWhite((w as any).config.primaryColor)).toBeGreaterThanOrEqual(4.5);
    expect(contrastVsWhite((w as any).config.effectiveHeaderBg)).toBeGreaterThanOrEqual(4.5);
  });
});
