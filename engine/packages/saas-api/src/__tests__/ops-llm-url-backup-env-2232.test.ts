/**
 * Team 7 ops (2026-12-25 22:32): LLM base-URL family +
 * DB_BACKUP_RETENTION_DAYS false-PASS (20:32 Future plan item 1,
 * remaining unchecked env surfaces). LLM_BASE_URL / OPENAI_BASE_URL /
 * LOCAL_LLM_URL / AZURE_OPENAI_ENDPOINT went raw into
 * `${baseUrl}/chat/completions` fetches: a trailing slash produced
 * `//chat/completions`, a padded/no-scheme value threw inside fetch,
 * userinfo/query junk rode along (and pipeline-orchestrator logged
 * the raw LLM base URL, userinfo included), and a whitespace-only
 * LLM_BASE_URL shadowed a valid OPENAI_BASE_URL. DB_BACKUP_RETENTION_DAYS
 * was parseInt: "-5"/"0" deleted every backup including the one just
 * created, "banana" (NaN cutoff) never cleaned anything, "3abc" read
 * as 3. validate-env said nothing about any of the five. Fix: runtime
 * canonicalises base URLs (http/https, no userinfo/query/hash,
 * trailing slashes stripped, junk ignored for the fallback) and
 * retention (strict digits 1-3650, junk ignored for 30), preflight
 * mirrors exactly. Names/rules only, never values.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { resolveLlmBaseUrl, resolveBackupRetentionDays } from '../../../core-types/src/env-values';
import { ResponseGenerator } from '../../../response-generator/src/generator';
import { OpenAIAdapter } from '../../../response-generator/src/providers/openai';
import { LocalModelAdapter } from '../../../response-generator/src/providers/local';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /LLM_BASE_URL|OPENAI_BASE_URL|LOCAL_LLM_URL|AZURE_OPENAI_ENDPOINT|DB_BACKUP_RETENTION_DAYS/.test(w));

afterEach(() => {
  delete process.env.LLM_BASE_URL;
  delete process.env.OPENAI_BASE_URL;
});

describe('resolveLlmBaseUrl runtime', () => {
  it('junk/blank fall back instead of reaching fetch', () => {
    for (const v of [undefined, '', '   ', 'api.openai.com/v1', 'banana',
      'ftp://example.com/v1', 'https://user:pass@x.example.com/v1',
      'https://x.example.com/v1?api-version=1', 'https://x.example.com/v1#frag',
      'https://exa mple.com/v1']) {
      expect(resolveLlmBaseUrl(v, 'https://api.openai.com/v1'), String(v))
        .toBe('https://api.openai.com/v1');
    }
    expect(resolveLlmBaseUrl('banana', undefined)).toBeUndefined();
  });
  it('valid values canonicalise (trim, trailing slash, host case)', () => {
    expect(resolveLlmBaseUrl('https://api.openai.com/v1', undefined))
      .toBe('https://api.openai.com/v1');
    expect(resolveLlmBaseUrl(' https://API.OpenAI.com/v1/ ', undefined))
      .toBe('https://api.openai.com/v1');
    expect(resolveLlmBaseUrl('http://localhost:11434/', undefined))
      .toBe('http://localhost:11434');
  });
});

describe('resolveBackupRetentionDays runtime', () => {
  it('junk/zero/negative fall back to 30, never delete-everything', () => {
    for (const v of [undefined, '', '  ', 'banana', '-5', '0', '3abc', '1e9', '7.5']) {
      expect(resolveBackupRetentionDays(v), String(v)).toBe(30);
    }
  });
  it('valid digits honoured, huge values clamped', () => {
    expect(resolveBackupRetentionDays('7')).toBe(7);
    expect(resolveBackupRetentionDays(' 14 ')).toBe(14);
    expect(resolveBackupRetentionDays('99999')).toBe(3650);
  });
});

describe('generator/adapter wiring', () => {
  it('junk LLM_BASE_URL no longer shadows a valid OPENAI_BASE_URL', () => {
    process.env.LLM_BASE_URL = '   ';
    process.env.OPENAI_BASE_URL = 'https://proxy.example.com/v1/';
    const gen: any = new ResponseGenerator({});
    expect(gen.llmBaseUrl).toBe('https://proxy.example.com/v1');
  });
  it('adapters canonicalise constructor values', () => {
    expect((new OpenAIAdapter('https://x.example.com/v1/') as any).baseUrl)
      .toBe('https://x.example.com/v1');
    expect((new OpenAIAdapter('banana') as any).baseUrl)
      .toBe('https://api.openai.com/v1');
    expect((new LocalModelAdapter('localhost:11434') as any).baseUrl)
      .toBe('http://localhost:11434');
  });
});

describe('validate-env LLM base-URL near-misses', () => {
  it('unset and exact valid stay silent', () => {
    expect(rel({})).toEqual([]);
    expect(rel({ LLM_BASE_URL: 'https://api.openai.com/v1' })).toEqual([]);
    expect(rel({ LOCAL_LLM_URL: 'http://localhost:11434' })).toEqual([]);
    expect(rel({ LLM_BASE_URL: '' })).toEqual([]);
  });
  it('junk warns it is ignored, per name', () => {
    for (const [key, v] of [['LLM_BASE_URL', 'api.openai.com/v1'],
      ['OPENAI_BASE_URL', 'https://user:pass@x.example.com/v1'],
      ['LOCAL_LLM_URL', 'localhost:11434'],
      ['AZURE_OPENAI_ENDPOINT', 'https://x.openai.azure.com/?api-version=1']]) {
      const w = rel({ [key]: v });
      expect(w.length, key).toBe(1);
      expect(w[0]).toMatch(new RegExp(`${key}:.*ignored`));
    }
  });
  it('normalized values warn to fix the dashboard value', () => {
    const w = rel({ LLM_BASE_URL: ' https://api.openai.com/v1/ ' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/LLM_BASE_URL: normalized/);
  });
  it('plain http to a non-local host warns in production (key in clear)', () => {
    const w = rel({ OPENAI_BASE_URL: 'http://proxy.example.com/v1' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/OPENAI_BASE_URL: plain http/);
  });
});

describe('validate-env DB_BACKUP_RETENTION_DAYS near-misses', () => {
  it('unset and exact valid stay silent', () => {
    expect(rel({ DB_BACKUP_RETENTION_DAYS: '30' })).toEqual([]);
    expect(rel({ DB_BACKUP_RETENTION_DAYS: '' })).toEqual([]);
  });
  it('junk/zero/negative warn ignored-for-30', () => {
    for (const v of ['banana', '-5', '0', '3abc']) {
      const w = rel({ DB_BACKUP_RETENTION_DAYS: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/DB_BACKUP_RETENTION_DAYS:.*ignored/);
    }
  });
  it('padded warns normalized, huge warns clamped', () => {
    expect(rel({ DB_BACKUP_RETENTION_DAYS: ' 14 ' })[0])
      .toMatch(/DB_BACKUP_RETENTION_DAYS: normalized/);
    expect(rel({ DB_BACKUP_RETENTION_DAYS: '99999' })[0])
      .toMatch(/DB_BACKUP_RETENTION_DAYS:.*clamped/);
  });
});
