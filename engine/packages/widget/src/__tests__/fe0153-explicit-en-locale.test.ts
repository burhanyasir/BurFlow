// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

// fe0153: an explicit English locale override was silently ignored.
// The constructor merged DEFAULT_CONFIG (locale:'en') BEFORE deciding
// whether the host had chosen a locale, then treated the merged 'en'
// as "unset" and auto-detected from document.lang / navigator. So the
// documented override — data-lang="en" (WidgetPage docs: 'Optional
// locale override, e.g. "en"') — on an Arabic/Urdu host page mounted
// an RTL Arabic/Urdu widget instead of the English one the owner
// asked for, and stayed wrong whenever the remote-config fetch failed
// or had not landed yet. Documented precedence is
// data-lang > document.lang > browser > 'en'; only a truly absent
// locale may auto-detect.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: false, status: 400, headers: { get: () => 'application/json' },
    json: async () => ({ error: 'bad request' }),
  })));
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets',
    sessionId: 'sess-fe0153', ...config,
  } as any);
  widget.mount();
  return widget as any;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  document.documentElement.className = '';
  document.documentElement.lang = '';
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  document.documentElement.lang = '';
  vi.unstubAllGlobals();
});

describe('explicit locale override beats host-page auto-detect (fe0153)', () => {
  it('explicit locale "en" on an Arabic host page stays English LTR', () => {
    document.documentElement.lang = 'ar';
    const w = mount({ locale: 'en' });
    expect(w.config.locale).toBe('en');
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble.getAttribute('lang')).toBe('en');
    expect(bubble.getAttribute('dir')).toBe('ltr');
    const panel = document.querySelector('.cw-preopen-panel') as HTMLElement;
    expect(panel.getAttribute('lang')).toBe('en');
    expect(panel.getAttribute('dir')).toBe('ltr');
  });

  it('guard: no locale configured still auto-detects document.lang', () => {
    document.documentElement.lang = 'ar';
    const w = mount({});
    expect(w.config.locale).toBe('ar');
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble.getAttribute('lang')).toBe('ar');
    expect(bubble.getAttribute('dir')).toBe('rtl');
  });

  it('guard: explicit non-English locale still wins over document.lang', () => {
    document.documentElement.lang = 'en';
    const w = mount({ locale: 'ur' });
    expect(w.config.locale).toBe('ur');
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble.getAttribute('dir')).toBe('rtl');
  });
});
