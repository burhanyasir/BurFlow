// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker, classifyBehaviorPath } from '../behavior';

/**
 * dash1553 — visitor funnel commerce detection was English-only.
 * BurFlow targets European stores first and ships Arabic/RTL, but a
 * German/Dutch/French/Spanish/Italian/Portuguese/Polish/Arabic store
 * whose cart/checkout/product slugs and add-to-cart button are in
 * its own language emitted no product_view/cart_view/checkout_view
 * and no add_to_cart — the owner's dashboard funnel read zero for
 * exactly the signals Burhan calls the main product, while the
 * English twin store counted. View-cart labels must stay negative:
 * "Warenkorb ansehen" is not an add.
 */

function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}
function sentEvents(fetchMock: any): any[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events);
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
  // Consent-granted-only: these suites exercise collection, so grant.
  (window as any).BurFlowConsent = 'granted';
  window.history.replaceState({}, '', '/produkt/kuehlweste');
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('dash1553 localized commerce path classification', () => {
  it('classifies EU/RTL cart, checkout, product and pricing slugs', () => {
    // cart
    for (const p of ['/warenkorb', '/panier', '/winkelwagen', '/winkelmand',
      '/carrito', '/carrello', '/carrinho', '/koszyk', '/السلة']) {
      expect(classifyBehaviorPath(p), p).toBe('cart');
    }
    // checkout (percent-encoded Arabic slug as location.pathname gives it)
    for (const p of ['/kasse', '/commande', '/afrekenen', '/finalizar-compra',
      '/cassa', '/zamowienie', '/إتمام-الشراء', encodeURI('/إتمام-الشراء')]) {
      expect(classifyBehaviorPath(p), p).toBe('checkout');
    }
    // product
    for (const p of ['/produkt/weste', '/produkte/weste', '/produit/gilet',
      '/producto/chaleco', '/prodotto/gilet', '/produto/colete', '/منتج/سترة']) {
      expect(classifyBehaviorPath(p), p).toBe('product');
    }
    // pricing
    for (const p of ['/preise', '/tarifs', '/prijzen', '/precios', '/prezzi',
      '/precos', '/cennik']) {
      expect(classifyBehaviorPath(p), p).toBe('pricing');
    }
  });

  it('keeps English classification and segment boundaries', () => {
    expect(classifyBehaviorPath('/')).toBe('home');
    expect(classifyBehaviorPath('/products/vest')).toBe('product');
    expect(classifyBehaviorPath('/cart')).toBe('cart');
    expect(classifyBehaviorPath('/checkout')).toBe('checkout');
    expect(classifyBehaviorPath('/pricing')).toBe('pricing');
    // A longer slug merely containing a commerce word is not that page.
    expect(classifyBehaviorPath('/warenkorb-tipps')).toBe('other');
    expect(classifyBehaviorPath('/kassenbon')).toBe('other');
    expect(classifyBehaviorPath('/about')).toBe('other');
  });

  it('emits product_view on a localized product page', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    await tracker.flush();
    expect(sentEvents(fetchMock).map((e: any) => e.type)).toEqual(['page_view', 'product_view']);
    tracker.stop();
  });
});

describe('dash1553 localized add-to-cart / buy-now labels', () => {
  it('detects EU/RTL add-to-cart buttons, never view-cart labels', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const adds = [
      'In den Warenkorb', 'Zum Warenkorb hinzufügen', 'Jetzt kaufen',
      'In winkelwagen', 'Nu kopen',
      'Ajouter au panier', 'Acheter maintenant',
      'Añadir al carrito', 'Comprar ahora',
      'Aggiungi al carrello', 'Acquista ora',
      'Adicionar ao carrinho', 'Comprar agora',
      'Dodaj do koszyka', 'Kup teraz',
      'أضف إلى السلة', 'اشترِ الآن',
      'کارٹ میں شامل کریں',
    ];
    const views = [
      'Warenkorb ansehen', 'Bekijk winkelwagen', 'Voir le panier',
      'Ver carrito', 'عرض السلة', 'Read reviews',
    ];
    document.body.innerHTML = [
      ...adds.map((label, i) => `<button id="add-${i}">${label}</button>`),
      ...views.map((label, i) => `<button id="view-${i}">${label}</button>`),
    ].join('');
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    adds.forEach((_, i) => document.getElementById(`add-${i}`)!.click());
    views.forEach((_, i) => document.getElementById(`view-${i}`)!.click());
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.filter((e: any) => e.type === 'add_to_cart')).toHaveLength(adds.length);
    // Labels are read locally only, never sent.
    expect(JSON.stringify(events)).not.toContain('Warenkorb');
    tracker.stop();
  });
});
