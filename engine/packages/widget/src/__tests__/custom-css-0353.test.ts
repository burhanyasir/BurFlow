import { describe, it, expect } from 'vitest';
import { isSafeCustomCss } from '../custom-css';

/** Widget-side mirror of saas-api branding-validation CSS checks. */
describe('isSafeCustomCss', () => {
  it('accepts widget-scoped CSS', () => {
    expect(isSafeCustomCss('.cw-bubble{border-radius:4px}')).toBe(true);
    expect(isSafeCustomCss('@media (max-width:600px){.cw-container{bottom:8px}}')).toBe(true);
  });

  it('rejects escaped external vectors and unscoped selectors', () => {
    expect(isSafeCustomCss('.cw-bubble{background:\\75 rl(https://evil.example/x)}')).toBe(false);
    expect(isSafeCustomCss('body{display:none}')).toBe(false);
    expect(isSafeCustomCss('.cw-bubble ~ *{display:none}')).toBe(false);
    expect(isSafeCustomCss('@import "https://evil.example/x.css";')).toBe(false);
    expect(isSafeCustomCss('')).toBe(false);
    expect(isSafeCustomCss(undefined)).toBe(false);
  });
});
