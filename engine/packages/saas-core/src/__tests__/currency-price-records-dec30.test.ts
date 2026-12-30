import { describe, expect, it } from 'vitest';
import {
  parseProductPriceRecords, detectPriceConflicts, dedupeProductPriceRecords,
} from '../services/kb-data-integrity';

// Team Currency (dec30): price-record parsing outside Slice A's scope.
// PRICE_LINE_RE captured only a 3-letter code, so a EUR/GBP tenant's
// symbol-form records ("Price: €59.95", "Price: £59.95", even
// "Price: A$59.95") parsed to NOTHING — invisible to conflict
// detection and duplicate collapse. Code-form records (AUD 59.95)
// and bare-number AUD default are unchanged (price binding intact).

const rec = (price: string, source = 'shopify') => parseProductPriceRecords(
  `Product: Cooling Vest\nPrice: ${price}\nVariant: Single | Price: ${price}`, source);

describe('currency price records dec30', () => {
  it('AUD code form unchanged', () => {
    expect(rec('AUD 59.95')[0]).toMatchObject({ price: 59.95, currency: 'AUD' });
  });

  it('A$ symbol form parses as AUD', () => {
    expect(rec('A$59.95')[0]).toMatchObject({ price: 59.95, currency: 'AUD' });
  });

  it('EUR symbol and code forms parse as EUR, no AUD leak', () => {
    expect(rec('€59.95')[0]).toMatchObject({ price: 59.95, currency: 'EUR' });
    expect(rec('EUR 59.95')[0]).toMatchObject({ price: 59.95, currency: 'EUR' });
  });

  it('GBP symbol form parses as GBP', () => {
    expect(rec('£59.95')[0]).toMatchObject({ price: 59.95, currency: 'GBP' });
  });

  it('USD symbol/code forms parse as USD', () => {
    expect(rec('US$59.95')[0]).toMatchObject({ price: 59.95, currency: 'USD' });
    expect(rec('USD 59.95')[0]).toMatchObject({ price: 59.95, currency: 'USD' });
  });

  it('European decimal comma: €59,95 is 59.95, not 5995', () => {
    expect(rec('€59,95')[0]).toMatchObject({ price: 59.95, currency: 'EUR' });
  });

  it('EUR conflict across sources is detected (fountain shape, EUR tenant)', () => {
    const a = rec('€79.95', 'shopify');
    const b = rec('€94.95', 'whop');
    const conflicts = detectPriceConflicts([...a, ...b]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].currency).toBe('EUR');
    const rows = dedupeProductPriceRecords([...a, ...b]);
    expect(rows).toHaveLength(1);
    expect(rows[0].conflict).toBe(true);
    expect(rows[0].price).toBeNull();
  });

  it('same price in different currencies is not a conflict and does not collapse', () => {
    const rows = dedupeProductPriceRecords([...rec('€59.95'), ...rec('£59.95', 'whop')]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.conflict)).toBe(true);
    expect(rows.map((r) => r.currency).sort()).toEqual(['EUR', 'GBP']);
  });

  it('bare number keeps legacy AUD default (tenant-field threading is Slice A wiring)', () => {
    expect(rec('59.95')[0]).toMatchObject({ price: 59.95, currency: 'AUD' });
  });
});
