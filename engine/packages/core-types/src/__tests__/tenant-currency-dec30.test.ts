import { describe, expect, it } from 'vitest';
import {
  normalizeTenantCurrency,
  currencySymbolFor,
  currencySymbolForToken,
  detectCurrencyFromKnowledge,
  resolveTenantCurrency,
  tenantCurrencySymbol,
  formatTenantMoney,
} from '../tenant-currency';

describe('tenant currency dec30 — core helpers', () => {
  it('normalises ISO codes and symbols, rejects invented values', () => {
    expect(normalizeTenantCurrency('EUR')).toBe('EUR');
    expect(normalizeTenantCurrency(' gbp ')).toBe('GBP');
    expect(normalizeTenantCurrency('A$')).toBe('AUD');
    expect(normalizeTenantCurrency('€')).toBe('EUR');
    expect(normalizeTenantCurrency('£')).toBe('GBP');
    expect(normalizeTenantCurrency('US$')).toBe('USD');
    expect(normalizeTenantCurrency('XXX')).toBeNull();
    expect(normalizeTenantCurrency('')).toBeNull();
    expect(normalizeTenantCurrency(null)).toBeNull();
    expect(normalizeTenantCurrency(undefined)).toBeNull();
    expect(normalizeTenantCurrency(42)).toBeNull();
    expect(normalizeTenantCurrency('euros please')).toBeNull();
  });

  it('symbols per code, bare $ when unresolved', () => {
    expect(currencySymbolFor('AUD')).toBe('A$');
    expect(currencySymbolFor('EUR')).toBe('€');
    expect(currencySymbolFor('GBP')).toBe('£');
    expect(currencySymbolFor('USD')).toBe('US$');
    expect(currencySymbolFor(null)).toBe('$');
    expect(currencySymbolForToken('AUD')).toBe('A$');
    expect(currencySymbolForToken('EUR')).toBe('€');
    expect(currencySymbolForToken('$')).toBe('$');
    expect(currencySymbolForToken(undefined)).toBe('$');
  });

  it('detects sole and dominant KB currency; mixed catalogue is null', () => {
    expect(detectCurrencyFromKnowledge('Vest A$59.95, hammock A$79.95')).toBe('AUD');
    expect(detectCurrencyFromKnowledge('Jacket €80, gloves €20, hat €15, gift card US$10')).toBe('EUR');
    expect(detectCurrencyFromKnowledge('Jacket £80, gloves £20')).toBe('GBP');
    expect(detectCurrencyFromKnowledge('Plan USD 49, addon USD 10')).toBe('USD');
    // Genuinely mixed, no clear majority: never guess a neighbour's.
    expect(detectCurrencyFromKnowledge('A$10 and €10')).toBeNull();
    expect(detectCurrencyFromKnowledge('Price $40 per day')).toBeNull();
    expect(detectCurrencyFromKnowledge('')).toBeNull();
  });

  it('explicit tenant currency wins; detection is the fallback', () => {
    expect(resolveTenantCurrency('GBP', 'Vest A$59.95 A$79.95')).toBe('GBP');
    expect(resolveTenantCurrency(null, 'Vest A$59.95')).toBe('AUD');
    expect(resolveTenantCurrency('bogus', 'Jacket €80')).toBe('EUR');
    expect(resolveTenantCurrency(null, 'Price $40')).toBeNull();
    expect(tenantCurrencySymbol('EUR', 'A$59.95')).toBe('€');
    expect(tenantCurrencySymbol(null, 'Price $40')).toBe('$');
    expect(formatTenantMoney('GBP', '120.00')).toBe('£120.00');
    expect(formatTenantMoney(null, '120.00', 'A$40 A$80')).toBe('A$120.00');
  });

  it('detection cache never leaks across tenants', () => {
    const eurKb = `Jacket €80. ${'Warm waterproof shell. '.repeat(80)}`;
    const audKb = `Vest A$59.95. ${'Cooling mesh harness. '.repeat(80)}`;
    expect(detectCurrencyFromKnowledge(eurKb)).toBe('EUR');
    expect(detectCurrencyFromKnowledge(audKb)).toBe('AUD');
    expect(detectCurrencyFromKnowledge(eurKb)).toBe('EUR');
    expect(detectCurrencyFromKnowledge(audKb)).toBe('AUD');
  });
});
