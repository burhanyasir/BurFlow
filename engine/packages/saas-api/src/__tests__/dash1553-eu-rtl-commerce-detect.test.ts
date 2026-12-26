import { describe, it, expect } from 'vitest';
import { classifyPageType } from '../services/visitor-behavior';

/**
 * dash1553 — server twin of the widget's classifyBehaviorPath.
 * The server fallback classification (legacy/tampered pageType)
 * and the per-kind commerce gate read this page type, so a
 * localized EU/RTL commerce slug must classify the same here as
 * in the widget or a stray /warenkorb page view on a booking/SaaS
 * tenant counts as an own-page visit instead of a gated store
 * signal.
 */
describe('dash1553 server localized commerce classification', () => {
  it('matches the widget on EU/RTL slugs', () => {
    for (const p of ['/warenkorb', '/panier', '/winkelwagen', '/carrito',
      '/carrello', '/carrinho', '/koszyk', '/السلة']) {
      expect(classifyPageType(p), p).toBe('cart');
    }
    for (const p of ['/kasse', '/commande', '/afrekenen', '/finalizar-compra',
      '/cassa', '/zamowienie', encodeURI('/إتمام-الشراء')]) {
      expect(classifyPageType(p), p).toBe('checkout');
    }
    for (const p of ['/produkt/weste', '/produit/gilet', '/producto/chaleco',
      '/prodotto/gilet', '/produto/colete']) {
      expect(classifyPageType(p), p).toBe('product');
    }
    for (const p of ['/preise', '/tarifs', '/prijzen', '/precios', '/cennik']) {
      expect(classifyPageType(p), p).toBe('pricing');
    }
  });

  it('keeps English + segment boundaries', () => {
    expect(classifyPageType('/')).toBe('home');
    expect(classifyPageType('/products/vest')).toBe('product');
    expect(classifyPageType('/cart')).toBe('cart');
    expect(classifyPageType('/checkout')).toBe('checkout');
    expect(classifyPageType('/pricing')).toBe('pricing');
    expect(classifyPageType('/warenkorb-tipps')).toBe('other');
    expect(classifyPageType('/about')).toBe('other');
  });
});
