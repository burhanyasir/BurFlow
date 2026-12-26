// @vitest-environment jsdom
// Team4 2026-12-26 14:32 PKT: config-update logo alt duplicates header.
// Initial render treats the header logo as decorative (alt='') because
// the adjacent header title already names the business (and the panel
// aria-label repeats it). But when the logo only arrives with remote
// config (the normal embed path: bubble first, branding after fetch),
// updateHeaderText created it with alt=companyName (or hardcoded
// English 'Logo'), so screen readers announce the business name twice
// in a row — and 'Logo' is unlocalized chrome. Same path also inserted
// the img into the title's text column instead of the header info flex
// row, so a config-arrived logo stacks above the title instead of
// sitting beside it like an initially-rendered one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('header logo is decorative on every render path', () => {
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
    vi.useRealTimers();
  });

  function mount(config: Record<string, unknown>) {
    widget = new ChatWidget({ apiUrl: 'http://test', locale: 'en', ...config } as any);
    widget.mount();
    const w = widget as any;
    w.toggle();
    return w;
  }

  it('initial render: logo alt is empty (title beside it names the business)', () => {
    mount({ companyName: 'WagBreeze', logoUrl: 'https://example.com/logo.png' });
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.alt).toBe('');
  });

  it('config-arrived logo: alt stays empty, not the company name again', () => {
    const w = mount({ companyName: 'WagBreeze' });
    expect(document.querySelector('.cw-logo')).toBeNull();
    w.config.logoUrl = 'https://example.com/logo.png';
    w.updateHeaderText();
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.alt).toBe('');
  });

  it('config-arrived logo without company name: no hardcoded English Logo alt', () => {
    const w = mount({});
    w.config.logoUrl = 'https://example.com/logo.png';
    w.updateHeaderText();
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo).toBeTruthy();
    expect(logo.alt).toBe('');
  });

  it('config-arrived logo sits in the header info row, not the title column', () => {
    const w = mount({ companyName: 'WagBreeze' });
    w.config.logoUrl = 'https://example.com/logo.png';
    w.updateHeaderText();
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    const title = w.headerTitleEl as HTMLElement;
    // Same placement as initial render: logo is a flex item of the info
    // row that also holds the title's text column, before that column.
    expect(logo.parentElement).toBe(title.parentElement?.parentElement);
    expect(logo.parentElement?.firstElementChild).toBe(logo);
  });

  it('config src update on an existing logo keeps decorative alt', () => {
    const w = mount({ companyName: 'WagBreeze', logoUrl: 'https://example.com/a.png' });
    w.config.logoUrl = 'https://example.com/b.png';
    w.updateHeaderText();
    const logo = document.querySelector('.cw-logo') as HTMLImageElement;
    expect(logo.src).toContain('b.png');
    expect(logo.alt).toBe('');
  });
});
