import { describe, it, expect } from 'vitest';
import { customCssError, sanitizePublicCss } from '../utils/branding-validation';

/**
 * security122: the widget stamps data-cw-theme on the HOST page's
 * <html> element (chat-ui applyTheme), so [data-cw-theme] is a root
 * selector, not a widget-scoped one. The CSS checker treated any
 * [data-cw-...] compound as widget scope, so tenant custom CSS like
 * `[data-cw-theme] body{display:none}` passed write-time validation
 * and public-read sanitization and redressed the whole host page —
 * the exact unscoped-selector class the checker exists to stop
 * (agency admins can set custom CSS for client workspaces).
 * The legitimate dark-theme shape `[data-cw-theme="dark"]
 * .cw-container{...}` (the widget's own pattern) must keep working.
 */
describe('security122 custom CSS root-attribute selector escape', () => {
  it('rejects [data-cw-theme] as a host-page ancestor', () => {
    const payloads = [
      '[data-cw-theme] body{display:none!important}',
      '[data-cw-theme] *{display:none}',
      '[data-cw-theme]{display:none}',
      '[data-cw-theme]{--host-brand:red}',
      'html[data-cw-theme] body{display:none}',
      "html[data-cw-theme='dark'] input[type=password]{opacity:0}",
      '[data-cw-theme] > body{display:none}',
      '[data-cw-theme] div{display:none}',
      '[data-cw-theme] *:not(.cw-bubble){display:none}',
      '[data-cw-theme] [data-cw-theme] body{display:none}',
      '@media (max-width:600px){[data-cw-theme] body{display:none}}',
      '.cw-container{ [data-cw-theme] body{display:none} }',
      '[ data-cw-theme = "dark" ] body{display:none}',
    ];
    for (const p of payloads) expect(customCssError('customCss', p), p).toBeTruthy();
  });

  it('keeps the legitimate theme-ancestor widget shapes', () => {
    const ok = [
      '[data-cw-theme="dark"] .cw-container{background:#111}',
      "html[data-cw-theme='dark'] .cw-container{background:#111}",
      '[data-cw-theme] .cw-bubble:hover{transform:scale(1.05)}',
      '[data-cw-theme]{--cw-primary-color:#123456}',
      '.cw-bubble{border-radius:4px}',
      ':root{--cw-primary-color:#123456}',
    ];
    for (const p of ok) expect(customCssError('customCss', p), p).toBeNull();
  });

  it('sanitizePublicCss drops legacy root-attr host redress, keeps theme widget CSS', () => {
    expect(sanitizePublicCss('[data-cw-theme] body{display:none}', 5000)).not.toContain('display:none');
    expect(sanitizePublicCss('[data-cw-theme="dark"] .cw-container{background:#111}', 5000))
      .toContain('.cw-container');
  });
});
