import { describe, it, expect } from 'vitest';
import { customCssError, sanitizePublicCss } from '../utils/branding-validation';

/**
 * security123: top-level sibling combinators are rejected because
 * `.cw-bubble ~ *` targets host elements beside the widget (bubble /
 * panel / container are appended to the host <body>, and host chrome
 * such as cookie banners/modals appended later becomes a following
 * sibling). The nested form bypassed that check: nestedRulesError
 * accepted any selector starting with `&` after only a :has() check,
 * so `.cw-bubble{ & ~ *{display:none} }` — the exact same host
 * redress — passed write-time validation and public-read sanitization.
 * Deeper nesting was never recursed into either, so
 * `.cw-bubble{ .cw-bubble-label{ & ~ *{...} } }` and
 * `.cw-bubble{ &{ & ~ *{...} } }` also passed unchecked.
 */
describe('security123 custom CSS nested sibling-combinator escape', () => {
  it('rejects nested & sibling host redress', () => {
    const payloads = [
      '.cw-bubble{ & ~ *{display:none!important} }',
      '.cw-bubble{ & + *{display:none} }',
      '.cw-bubble{ &:hover ~ *{display:none} }',
      '.cw-container{ & ~ div{opacity:0} }',
      '@media (max-width:600px){.cw-bubble{ & ~ *{display:none} }}',
      '.cw-bubble{ .cw-bubble-label{ & ~ *{display:none} } }',
      '.cw-bubble{ &{ & ~ *{display:none} } }',
      '.cw-bubble{ & ~ *{display:none} color:red }',
    ];
    for (const p of payloads) expect(customCssError('customCss', p), p).toBeTruthy();
  });

  it('keeps legitimate nested widget CSS', () => {
    const ok = [
      '.cw-bubble{ &:hover{transform:scale(1.05)} }',
      '.cw-bubble{ & .cw-bubble-label{color:#fff} }',
      '.cw-bubble{ .cw-bubble-label{color:#fff} }',
      '.cw-bubble{ &:nth-child(2n+1){color:red} }',
      '.cw-bubble{border-radius:4px}',
      '[data-cw-theme="dark"] .cw-container{background:#111}',
    ];
    for (const p of ok) expect(customCssError('customCss', p), p).toBeNull();
  });

  it('sanitizePublicCss drops legacy nested-sibling host redress, keeps nested widget CSS', () => {
    expect(sanitizePublicCss('.cw-bubble{ & ~ *{display:none} }', 5000)).not.toContain('display:none');
    expect(sanitizePublicCss('.cw-bubble{ &:hover{transform:scale(1.05)} }', 5000))
      .toContain('scale(1.05)');
  });
});
