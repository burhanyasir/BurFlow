import { describe, it, expect } from 'vitest';
import { isSafeCustomCss } from '../custom-css';

/**
 * security122 (widget mirror): data-cw-theme is stamped on the host
 * page's <html>, so [data-cw-theme] body{...} redresses the host page
 * and must be dropped whole; the dark-theme widget shape stays.
 */
describe('isSafeCustomCss root-attribute escape', () => {
  it('rejects [data-cw-theme] host redress', () => {
    expect(isSafeCustomCss('[data-cw-theme] body{display:none!important}')).toBe(false);
    expect(isSafeCustomCss('[data-cw-theme] *{display:none}')).toBe(false);
    expect(isSafeCustomCss('[data-cw-theme]{display:none}')).toBe(false);
    expect(isSafeCustomCss("html[data-cw-theme='dark'] body{display:none}")).toBe(false);
  });

  it('keeps legitimate theme-ancestor widget CSS', () => {
    expect(isSafeCustomCss('[data-cw-theme="dark"] .cw-container{background:#111}')).toBe(true);
    expect(isSafeCustomCss('[data-cw-theme]{--cw-primary-color:#123456}')).toBe(true);
    expect(isSafeCustomCss('.cw-bubble{border-radius:4px}')).toBe(true);
  });
});
