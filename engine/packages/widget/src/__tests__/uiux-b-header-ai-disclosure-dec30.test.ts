// @vitest-environment jsdom
// UI/UX Team B 2026-12-30: header AI disclosure must not append the
// English "· AI assistant" suffix to locales whose own subtitle
// already discloses AI in their language (ar/es/fr/de/it/pt), and a
// custom subtitle missing disclosure gets a localized suffix.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('header AI disclosure is localized, never duplicated English', () => {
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

  function subtitle(locale: string, custom?: string): string {
    widget = new ChatWidget({
      apiUrl: 'http://test',
      companyName: 'Acme',
      locale,
      ...(custom ? { subtitle: custom } : {}),
    } as any);
    widget.mount();
    return (widget as any).headerSubtitleText() as string;
  }

  it.each(['ar', 'es', 'fr', 'de', 'it', 'pt'])(
    'default %s subtitle discloses AI once, with no English suffix',
    (locale) => {
      const text = subtitle(locale);
      expect(text).not.toContain('AI assistant');
      expect(text.length).toBeGreaterThan(3);
    },
  );

  it('custom Arabic subtitle without disclosure gets Arabic suffix', () => {
    const text = subtitle('ar', 'متصل الآن');
    expect(text).toContain('الذكاء الاصطناعي');
    expect(text).not.toContain('AI assistant');
  });

  it('custom English subtitle without disclosure still gets AI suffix', () => {
    expect(subtitle('en', 'Online now')).toContain('AI assistant');
  });

  it('custom subtitle already disclosing AI is left untouched', () => {
    expect(subtitle('en', 'AI sales agent · Online')).toBe('AI sales agent · Online');
  });
});
