import { describe, expect, it } from 'vitest';
import { proveBundle, onFactChange, classifyUnavailable, goldenSeverity, criticalUpperBound, PILOT } from '../pilot-policy';
import { quoteCheapest } from '../answer-core';

const base = { productId: 'vest', priceCents: 15990, currency: '£', vatIncluded: true, saleEndsAt: '31 Dec', condition: null, proven: { price: true, vat: true, saleDate: true, condition: true } };

describe('pilot policy dec30', () => {
  it('pack row: 3 vests = 159.90 not 179.85', () => {
    const q = quoteCheapest([
      { size: 1, priceCents: 5995, currency: 'A$', label: 'single' },
      { size: 2, priceCents: 9995, currency: 'A$', label: '2-pack' },
    ], 3)!;
    expect(q.totalCents).toBe(15990);
  });
  it('bundle proven renders tenant currency total incl VAT', () => {
    const v = proveBundle(base);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.totalText).toContain('£159.90 including VAT');
  });
  it('bundle unproven VAT suppresses whole quote', () => {
    const v = proveBundle({ ...base, proven: { ...base.proven, vat: false } });
    expect(v.ok).toBe(false);
    if (!v.ok) { expect(v.missing).toContain('vat'); expect(v.message).not.toContain('159'); }
  });
  it('bundle missing currency suppresses, never hardcodes A$', () => {
    const v = proveBundle({ ...base, currency: null });
    expect(v.ok).toBe(false);
  });
  it('store-api publishes, scan suppresses+queues', () => {
    expect(onFactChange('store-api')).toBe('publish');
    expect(onFactChange('owner')).toBe('publish');
    expect(onFactChange('scan')).toBe('suppress-and-queue');
    expect(onFactChange('upload')).toBe('suppress-and-queue');
  });
  it('unavailable reason codes classify', () => {
    expect(classifyUnavailable({ status: 429, message: 'rate limit' })).toBe('provider-429');
    expect(classifyUnavailable(new Error('request timeout'))).toBe('provider-timeout');
    expect(classifyUnavailable(new Error('fetch failed 502'))).toBe('provider-down');
    expect(classifyUnavailable(new Error('???'))).toBe('unknown');
  });
  it('wrong-product price is critical; rule of three', () => {
    expect(goldenSeverity('wrong-product-price')).toBe('critical');
    expect(goldenSeverity('invented-number')).toBe('critical');
    expect(criticalUpperBound(100)).toBeCloseTo(0.03);
    expect(criticalUpperBound(300)).toBeCloseTo(0.01);
  });
  it('pilot decision locked', () => {
    expect(PILOT.markets).toEqual(['UK', 'Ireland']);
    expect(PILOT.languagesClaim).toBe(26);
  });
});
