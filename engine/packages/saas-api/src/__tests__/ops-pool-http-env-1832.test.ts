/**
 * Team 7 ops (2026-12-25 18:32): BURFLOW_ASYNC_DB_POOL(_MAX) +
 * BURFLOW_HTTP_*_TIMEOUT_MS false-PASS (16:32 Future plan item 1;
 * LLM_PROVIDER/CRAWL/EMBEDDING_DIMENSION already covered).
 * The async pool is default-ON when DATABASE_URL is present, but any
 * unrecognised explicit value ('enabled', 'ture', '2') silently
 * turns it OFF — the sync-bridge latency bottleneck returns while
 * the operator believes they enabled the pool. POOL_MAX was
 * parseInt'd ('3abc' -> 3, '1e9' -> 1, '-5' -> clamped 1, '99' ->
 * clamped 10) and the HTTP timeouts Number()'d ('65s' -> default,
 * '1e9' -> clamped max, '5000' -> clamped min) — validate-env said
 * nothing about any of the four, and .env.example still claimed the
 * pool defaults OFF. Fix: strict digits-only parsing (junk ignored
 * for the documented default, clamps kept), preflight mirrors
 * exactly, docs corrected. Names/rules only, never values.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { isAsyncDbPoolEnabled, asyncDbPoolMax } from '../../../saas-core/src/db/select';
import {
  resolveHttpKeepAliveTimeoutMs, resolveHttpRequestTimeoutMs,
} from '../http-server';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /BURFLOW_ASYNC_DB_POOL|BURFLOW_HTTP_/.test(w));

describe('validate-env pool/http near-misses', () => {
  it('unset and exact valid values stay silent', () => {
    expect(rel({})).toEqual([]);
    expect(rel({
      BURFLOW_ASYNC_DB_POOL: '1', BURFLOW_ASYNC_DB_POOL_MAX: '5',
      BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: '65000',
      BURFLOW_HTTP_REQUEST_TIMEOUT_MS: '120000',
    })).toEqual([]);
    expect(rel({ BURFLOW_ASYNC_DB_POOL: 'off', BURFLOW_ASYNC_DB_POOL_MAX: '' })).toEqual([]);
    expect(rel({ BURFLOW_ASYNC_DB_POOL: 'true', BURFLOW_ASYNC_DB_POOL_MAX: '10' })).toEqual([]);
  });

  it('junk pool flag warns the pool stays OFF despite the DATABASE_URL default-on', () => {
    for (const v of ['enabled', 'ture', '2', 'enable', 'yes-please']) {
      const w = rel({ BURFLOW_ASYNC_DB_POOL: v, DATABASE_URL: 'postgresql://unused' });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_ASYNC_DB_POOL:.*stays OFF/s);
    }
  });

  it('padded/upper pool flag warns it is normalized, fix the dashboard value', () => {
    for (const v of [' TRUE ', 'On', ' OFF ']) {
      const w = rel({ BURFLOW_ASYNC_DB_POOL: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_ASYNC_DB_POOL:.*normalized/s);
    }
  });

  it('junk pool max warns it is ignored for the default 5', () => {
    for (const v of ['3abc', '1e9', '-5', 'banana', '3.5']) {
      const w = rel({ BURFLOW_ASYNC_DB_POOL_MAX: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_ASYNC_DB_POOL_MAX:.*ignored.*5/s);
    }
  });

  it('out-of-range pool max warns it is clamped 1-10, padded warns normalized', () => {
    for (const v of ['0', '99', '11']) {
      const w = rel({ BURFLOW_ASYNC_DB_POOL_MAX: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_ASYNC_DB_POOL_MAX:.*clamped/s);
    }
    const w = rel({ BURFLOW_ASYNC_DB_POOL_MAX: ' 3 ' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/BURFLOW_ASYNC_DB_POOL_MAX:.*normalized/s);
  });

  it('junk HTTP timeouts warn they are ignored for the defaults', () => {
    for (const v of ['65s', '1e9', '-5', 'banana', '65000.9']) {
      const w = rel({ BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS:.*ignored.*65000/s);
    }
    const w = rel({ BURFLOW_HTTP_REQUEST_TIMEOUT_MS: '120s' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/BURFLOW_HTTP_REQUEST_TIMEOUT_MS:.*ignored.*120000/s);
  });

  it('out-of-range HTTP timeouts warn clamped, padded warns normalized', () => {
    for (const [key, v] of [
      ['BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS', '5000'],
      ['BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS', '99999999'],
      ['BURFLOW_HTTP_REQUEST_TIMEOUT_MS', '1000'],
      ['BURFLOW_HTTP_REQUEST_TIMEOUT_MS', '99999999'],
    ]) {
      const w = rel({ [key]: v });
      expect(w.length, `${key}=${v}`).toBe(1);
      expect(w[0]).toMatch(new RegExp(`${key}:.*clamped`));
    }
    const w = rel({ BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: ' 90000 ' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS:.*normalized/s);
  });
});

describe('runtime strict parsing', () => {
  it('pool flag: junk stays OFF even with DATABASE_URL, spellings honoured', () => {
    expect(isAsyncDbPoolEnabled({ DATABASE_URL: 'postgresql://unused' })).toBe(true);
    for (const v of ['enabled', 'ture', '2']) {
      expect(isAsyncDbPoolEnabled({ BURFLOW_ASYNC_DB_POOL: v, DATABASE_URL: 'postgresql://unused' }), v).toBe(false);
    }
    expect(isAsyncDbPoolEnabled({ BURFLOW_ASYNC_DB_POOL: ' TRUE ' })).toBe(true);
    expect(isAsyncDbPoolEnabled({ BURFLOW_ASYNC_DB_POOL: 'off', DATABASE_URL: 'postgresql://unused' })).toBe(false);
  });

  it('pool max: strict digits else 5, clamp 1-10 kept', () => {
    expect(asyncDbPoolMax({})).toBe(5);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: '3' })).toBe(3);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: ' 3 ' })).toBe(3);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: '99' })).toBe(10);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: '0' })).toBe(1);
    for (const v of ['3abc', '1e9', '-5', 'banana', '3.5', '']) {
      expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: v }), v).toBe(5);
    }
  });

  it('http timeouts: strict digits else default, clamps kept, explicit number unchanged', () => {
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: '90000' })).toBe(90_000);
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: ' 90000 ' })).toBe(90_000);
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: '5000' })).toBe(10_000);
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: '99999999' })).toBe(300_000);
    for (const v of ['65s', '1e9', '-5', 'banana', '65000.9', '0', '']) {
      expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: v }), v).toBe(65_000);
    }
    expect(resolveHttpRequestTimeoutMs(undefined, { BURFLOW_HTTP_REQUEST_TIMEOUT_MS: '60000' })).toBe(60_000);
    for (const v of ['120s', '1e9', 'banana']) {
      expect(resolveHttpRequestTimeoutMs(undefined, { BURFLOW_HTTP_REQUEST_TIMEOUT_MS: v }), v).toBe(120_000);
    }
    expect(resolveHttpKeepAliveTimeoutMs(5_000)).toBe(10_000);
    expect(resolveHttpRequestTimeoutMs(10_000_000)).toBe(600_000);
  });
});
