import { describe, it, expect } from 'vitest';
import { isSafeCustomCss } from '../custom-css';

/**
 * security123 (widget mirror): nested `& ~ *` / `& + *` redresses host
 * elements beside the widget exactly like the rejected top-level
 * `.cw-bubble ~ *`, and deeper nesting was never recursed into.
 */
describe('isSafeCustomCss nested sibling-combinator escape', () => {
  it('rejects nested & sibling host redress', () => {
    expect(isSafeCustomCss('.cw-bubble{ & ~ *{display:none!important} }')).toBe(false);
    expect(isSafeCustomCss('.cw-bubble{ & + *{display:none} }')).toBe(false);
    expect(isSafeCustomCss('.cw-bubble{ .cw-bubble-label{ & ~ *{display:none} } }')).toBe(false);
    expect(isSafeCustomCss('.cw-bubble{ &{ & ~ *{display:none} } }')).toBe(false);
  });

  it('keeps legitimate nested widget CSS', () => {
    expect(isSafeCustomCss('.cw-bubble{ &:hover{transform:scale(1.05)} }')).toBe(true);
    expect(isSafeCustomCss('.cw-bubble{ & .cw-bubble-label{color:#fff} }')).toBe(true);
    expect(isSafeCustomCss('.cw-bubble{border-radius:4px}')).toBe(true);
  });
});
