import { describe, it, expect } from 'vitest';
import { sanitizeBehaviorPath, classifyBehaviorPath } from '../behavior';

// Team4 sup0432 — widget twin of the ingest RTL slug stored form.
// location.pathname percent-encodes Arabic/accented slugs and the
// widget used to emit that encoded form while ingest stored a
// dash-collapsed form, so the two twins never agreed on one page
// identity and equal-length Arabic pages collided server-side.
// The widget now emits the same canonical form ingest stores:
// the decoded Unicode slug (NFC), unsafe characters dashed,
// credential shapes still redacted before anything leaves the page.

const HEX = '9f2ac41bd807e6a35c19f04d72be881a';

describe('fe0432 widget RTL slug emitted form', () => {
  it('percent-encoded and raw Arabic slugs emit as one readable form', () => {
    expect(sanitizeBehaviorPath(encodeURI('/السلة'))).toBe('/السلة');
    expect(sanitizeBehaviorPath('/السلة')).toBe('/السلة');
    expect(sanitizeBehaviorPath(encodeURI('/إتمام-الشراء'))).toBe('/إتمام-الشراء');
    expect(sanitizeBehaviorPath(encodeURI('/منتج/سترة-التبريد')))
      .toBe('/منتج/سترة-التبريد');
  });

  it('equal-length distinct Arabic pages stay distinct', () => {
    expect(sanitizeBehaviorPath(encodeURI('/منتجات')))
      .not.toBe(sanitizeBehaviorPath(encodeURI('/الكلاب')));
    expect(sanitizeBehaviorPath(encodeURI('/السلة')))
      .not.toBe(sanitizeBehaviorPath(encodeURI('/القطط')));
  });

  it('accented EU slugs keep their letters, NFC and NFD converge', () => {
    expect(sanitizeBehaviorPath(encodeURI('/zamówienie'))).toBe('/zamówienie');
    expect(sanitizeBehaviorPath(encodeURI('/preços'))).toBe('/preços');
    expect(sanitizeBehaviorPath(encodeURI('/zamówienie'.normalize('NFD'))))
      .toBe('/zamówienie');
  });

  it('classify matches the server twin on Arabic and NFD slugs', () => {
    expect(classifyBehaviorPath(encodeURI('/السلة'))).toBe('cart');
    expect(classifyBehaviorPath(encodeURI('/إتمام-الشراء'))).toBe('checkout');
    expect(classifyBehaviorPath('/zamówienie'.normalize('NFD'))).toBe('checkout');
  });

  it('credential and identity shapes still redact before emit', () => {
    expect(sanitizeBehaviorPath(encodeURI(`/السلة/${HEX}`)))
      .toBe('/السلة/:redacted');
    expect(sanitizeBehaviorPath(`/reset/token:${HEX}`)).toBe('/reset/:redacted');
    expect(sanitizeBehaviorPath(encodeURI('/اتصل/٠١٢٣٤٥٦٧٨٩')))
      .toBe('/اتصل/:redacted');
    expect(sanitizeBehaviorPath('/account/jane.doe@example.com/orders'))
      .toBe('/account/:redacted/orders');
  });

  it('bidi override controls never leave the page', () => {
    const emitted = sanitizeBehaviorPath(encodeURI('/السلة\u202Ecart'));
    expect(emitted).not.toContain('\u202E');
    expect(emitted).toBe('/السلة-cart');
  });

  it('ordinary English slugs pass untouched', () => {
    expect(sanitizeBehaviorPath('/products/dog-cooling-vest-australia'))
      .toBe('/products/dog-cooling-vest-australia');
    expect(sanitizeBehaviorPath('/products/vest-2-pack'))
      .toBe('/products/vest-2-pack');
    expect(sanitizeBehaviorPath('/')).toBe('/');
  });
});
