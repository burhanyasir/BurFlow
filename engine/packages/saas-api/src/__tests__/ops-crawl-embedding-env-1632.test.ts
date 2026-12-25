/**
 * Team 7 ops (2026-12-25 16:32): CRAWL_LOCALE / CRAWL_CURRENCY /
 * EMBEDDING_DIMENSION false-PASS (14:32 Future plan item 1;
 * LLM_PROVIDER near-miss already covered by ops-provider-lag-0032).
 * CRAWL_CURRENCY went raw into the cart_currency cookie and into
 * Shopify product records ("Price: banana 59.95" indexed into the
 * KB, lowercase/padded variants mislabelled), CRAWL_LOCALE went raw
 * into Accept-Language (CRLF junk throws inside fetch Headers and
 * kills the crawl), and EMBEDDING_DIMENSION was parseInt'd
 * ('-5' -> -5 and '1e9' -> 1 silently under-estimated storage quota,
 * '99999999' 402'd every upload, junk silently fell back) — while
 * validate-env said nothing about any of them. Fix: runtime
 * normalizes (ISO-4217-shaped currency uppercased, BCP-47-shaped
 * locale, strict dimension 16-8192 else 1536), junk is ignored
 * (currency-unconfirmed label / en-US / 1536), preflight mirrors
 * exactly. Names/rules only, never values.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { resolveEmbeddingDimension } from '../utils/env-config';
import {
  normalizeCrawlCurrency, normalizeCrawlLocale, formatShopifyProducts,
} from '../../../saas-core/src/services/structured-data';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /CRAWL_|EMBEDDING_DIMENSION/.test(w));

describe('validate-env crawl/embedding near-misses', () => {
  it('unset and exact valid values stay silent', () => {
    expect(rel({})).toEqual([]);
    expect(rel({ CRAWL_CURRENCY: 'AUD', CRAWL_LOCALE: 'en-AU', EMBEDDING_DIMENSION: '1536' })).toEqual([]);
    expect(rel({ CRAWL_CURRENCY: 'EUR', CRAWL_LOCALE: 'de', EMBEDDING_DIMENSION: '' })).toEqual([]);
  });

  it('junk currency warns it is ignored (unconfirmed label, no cookie)', () => {
    for (const v of ['banana', 'AU$', 'AU', 'AUDD', 'A1D']) {
      const w = rel({ CRAWL_CURRENCY: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/CRAWL_CURRENCY:.*ignored.*currency unconfirmed/s);
    }
  });

  it('lowercase/padded currency warns it is normalized, fix the dashboard value', () => {
    for (const v of ['aud', ' AUD ', 'Aud']) {
      const w = rel({ CRAWL_CURRENCY: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/CRAWL_CURRENCY:.*normalized/s);
    }
  });

  it('junk locale warns it is ignored, padded valid locale warns normalized', () => {
    for (const v of ['banana!!', 'en-AU\r\nX-Inject: 1', 'en_AU', 'e', 'en-']) {
      const w = rel({ CRAWL_LOCALE: v });
      expect(w.length, JSON.stringify(v)).toBe(1);
      expect(w[0]).toMatch(/CRAWL_LOCALE:.*ignored/s);
    }
    const w = rel({ CRAWL_LOCALE: ' en-AU ' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/CRAWL_LOCALE:.*normalized/s);
  });

  it('junk/out-of-range dimension warns it is ignored for 1536', () => {
    for (const v of ['banana', '-5', '1e9', '99999999', '1536abc', '0', '15', '8193']) {
      const w = rel({ EMBEDDING_DIMENSION: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/EMBEDDING_DIMENSION:.*ignored.*1536/s);
    }
  });

  it('production dimension mismatching the default small model warns (dev 128 leak)', () => {
    const w = rel({ EMBEDDING_DIMENSION: '128' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/EMBEDDING_DIMENSION:.*text-embedding-3-small.*1536/s);
    // Operator pinned a different model: their dimension choice is silent.
    expect(rel({ EMBEDDING_DIMENSION: '3072', EMBEDDING_MODEL: 'openai/text-embedding-3-large' })).toEqual([]);
    // Dev/test: 128 mock dimension is legitimate, no warning.
    const dev = validateEnv({ NODE_ENV: 'development', EMBEDDING_DIMENSION: '128' })
      .warnings.filter((x: string) => /EMBEDDING_DIMENSION/.test(x));
    expect(dev).toEqual([]);
  });
});

describe('runtime normalization', () => {
  it('currency: trim/upper ISO shape only', () => {
    expect(normalizeCrawlCurrency('AUD')).toBe('AUD');
    expect(normalizeCrawlCurrency(' aud ')).toBe('AUD');
    for (const v of ['banana', 'AU$', 'AU', '', undefined, null]) {
      expect(normalizeCrawlCurrency(v as any), String(v)).toBeUndefined();
    }
  });

  it('locale: BCP-47 shape only, CRLF junk rejected', () => {
    expect(normalizeCrawlLocale('en-AU')).toBe('en-AU');
    expect(normalizeCrawlLocale(' de ')).toBe('de');
    expect(normalizeCrawlLocale('zh-Hant-TW')).toBe('zh-Hant-TW');
    for (const v of ['banana!!', 'en-AU\r\nX: 1', 'en_AU', 'e', '', undefined]) {
      expect(normalizeCrawlLocale(v as any), String(v)).toBeUndefined();
    }
  });

  it('dimension: strict 16-8192 else 1536', () => {
    expect(resolveEmbeddingDimension('1536')).toBe(1536);
    expect(resolveEmbeddingDimension('128')).toBe(128);
    expect(resolveEmbeddingDimension(' 3072 ')).toBe(3072);
    for (const v of ['banana', '-5', '1e9', '99999999', '1536abc', '0', '', undefined]) {
      expect(resolveEmbeddingDimension(v), String(v)).toBe(1536);
    }
  });

  it('Shopify records never carry a junk currency label', () => {
    const payload = { products: [{ title: 'Vest', handle: 'vest', variants: [
      { title: 'Default Title', price: '59.95', available: true }] }] };
    const junk = formatShopifyProducts(payload, 'https://shop.example', 'banana');
    expect(junk[0].content).toContain('Price: 59.95 (currency unconfirmed)');
    expect(junk[0].content).not.toContain('banana');
    const lower = formatShopifyProducts(payload, 'https://shop.example', ' aud ');
    expect(lower[0].content).toContain('Price: AUD 59.95');
  });
});
