/**
 * Team 7 ops (2026-12-25 12:32): numeric tuning-env false-PASS, the
 * next surface after MAILER_SMTP_* (10:32). validate-env never
 * mentioned RATE_LIMIT_*, PORT, MAX_BODY_SIZE, CHAT_MAX_IN_FLIGHT or
 * KB_WORKER_* at all, while the runtime parseInt/Number-parsed them:
 * '60s'/'1e9'/'0' rate-limit values and PORT=99999 preflighted green
 * then threw at boot (crash-loop the preflight exists to prevent),
 * '60000abc'/'3457abc' silently truncated, a huge window/max
 * silently locked visitors out / disabled the limiter,
 * MAX_BODY_SIZE=banana threw inside express.json setup, '10' meant
 * 10 BYTES (every JSON body 413), '1gb' removed the memory bound,
 * CHAT_MAX_IN_FLIGHT=1e3/999999 silently uncapped chat concurrency
 * ('20abc' silently fell back to 20), and KB_WORKER_* junk/clamps
 * (100 -> 16, '180s' -> 180 clamped to 10000) said nothing.
 * Fix: digits-only strict parse at runtime (boot-throw vars keep
 * throwing, fallback vars fall back/clamp as before), MAX_BODY_SIZE
 * shape+range checked with 10mb fallback, preflight mirrors exactly
 * (error where boot throws, warning where a value is ignored,
 * clamped or effectively disables a bound). Names/rules only.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { resolveChatMaxInFlight } from '../middleware/chat-load';
import { parseWorkerEnvInt } from '../workers/kb-index-worker';
import { parseStrictEnvInt, resolveMaxBodySize } from '../utils/env-config';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$' + 'A'.repeat(53),
  DATABASE_URL: 'postgres://u:p@db.example.com/app',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-' + strong,
  RESEND_API_KEY: 're_' + strong,
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'sk-' + strong,
};
const rel = (env: any) => {
  const r = validateEnv(env);
  return {
    errors: r.errors.filter((e: string) => /RATE_LIMIT|PORT:|MAX_BODY|CHAT_MAX|KB_WORKER/.test(e)),
    warnings: r.warnings.filter((w: string) => /RATE_LIMIT|PORT:|MAX_BODY|CHAT_MAX|KB_WORKER/.test(w)),
  };
};

afterEach(() => { delete process.env.CHAT_MAX_IN_FLIGHT; });

describe('validate-env numeric tuning vars', () => {
  it('all unset and clean values stay silent', () => {
    expect(rel({ ...cleanProd })).toEqual({ errors: [], warnings: [] });
    expect(rel({
      ...cleanProd, RATE_LIMIT_WINDOW_MS: '60000', RATE_LIMIT_MAX: '300',
      PORT: '3457', MAX_BODY_SIZE: '10mb', CHAT_MAX_IN_FLIGHT: '20',
      KB_WORKER_POLL_INTERVAL_MS: '15000', KB_WORKER_MAX_CONCURRENCY: '2',
      KB_WORKER_JOB_TIMEOUT_MS: '180000',
    })).toEqual({ errors: [], warnings: [] });
  });

  it('boot-throw values are preflight errors, never green', () => {
    for (const extra of [
      { RATE_LIMIT_WINDOW_MS: '60s' }, { RATE_LIMIT_WINDOW_MS: '1e9' },
      { RATE_LIMIT_WINDOW_MS: '60000abc' }, { RATE_LIMIT_WINDOW_MS: '999' },
      { RATE_LIMIT_MAX: '100abc' }, { RATE_LIMIT_MAX: '0' },
      { RATE_LIMIT_MAX: '10.9' }, { PORT: '99999' }, { PORT: '3457abc' },
      { PORT: '0' },
    ]) {
      const r = rel({ ...cleanProd, ...extra });
      expect(r.errors.length, JSON.stringify(extra)).toBe(1);
      expect(r.errors[0]).toMatch(/refuses to boot|digits only/);
    }
  });

  it('effectively-disabling magnitudes warn', () => {
    expect(rel({ ...cleanProd, RATE_LIMIT_WINDOW_MS: '999999999999' }).warnings.join('\n'))
      .toMatch(/RATE_LIMIT_WINDOW_MS.*lock/);
    expect(rel({ ...cleanProd, RATE_LIMIT_MAX: '100000000' }).warnings.join('\n'))
      .toMatch(/RATE_LIMIT_MAX.*effectively disabled/);
  });

  it('MAX_BODY_SIZE junk/tiny/huge warns as ignored 10mb fallback', () => {
    for (const v of ['banana', '10', '1gb', '-5mb', '0', '10xb']) {
      const r = rel({ ...cleanProd, MAX_BODY_SIZE: v });
      expect(r.errors, v).toEqual([]);
      expect(r.warnings.length, v).toBe(1);
      expect(r.warnings[0]).toMatch(/MAX_BODY_SIZE.*ignored.*10mb/s);
    }
    expect(rel({ ...cleanProd, MAX_BODY_SIZE: '512kb' }).warnings).toEqual([]);
    expect(rel({ ...cleanProd, MAX_BODY_SIZE: '50mb' }).warnings).toEqual([]);
  });

  it('CHAT_MAX_IN_FLIGHT junk/uncapping warns as ignored fallback 20', () => {
    for (const v of ['20abc', '1e3', '999999', '0', '-5', '20.9']) {
      const r = rel({ ...cleanProd, CHAT_MAX_IN_FLIGHT: v });
      expect(r.warnings.length, v).toBe(1);
      expect(r.warnings[0]).toMatch(/CHAT_MAX_IN_FLIGHT.*ignored.*20/s);
    }
    expect(rel({ ...cleanProd, CHAT_MAX_IN_FLIGHT: '200' }).warnings).toEqual([]);
  });

  it('KB_WORKER junk warns ignored, out-of-range warns clamped', () => {
    expect(rel({ ...cleanProd, KB_WORKER_JOB_TIMEOUT_MS: 'abc' }).warnings.join('\n'))
      .toMatch(/KB_WORKER_JOB_TIMEOUT_MS.*ignored.*180000/s);
    expect(rel({ ...cleanProd, KB_WORKER_JOB_TIMEOUT_MS: '180s' }).warnings.join('\n'))
      .toMatch(/KB_WORKER_JOB_TIMEOUT_MS.*ignored/s);
    expect(rel({ ...cleanProd, KB_WORKER_MAX_CONCURRENCY: '100' }).warnings.join('\n'))
      .toMatch(/KB_WORKER_MAX_CONCURRENCY.*clamped.*16/s);
    expect(rel({ ...cleanProd, KB_WORKER_POLL_INTERVAL_MS: '5' }).warnings.join('\n'))
      .toMatch(/KB_WORKER_POLL_INTERVAL_MS.*clamped.*1000/s);
  });
});

describe('runtime strict numeric parse', () => {
  it('parseStrictEnvInt is digits-only (trimmed), undefined on junk/unset', () => {
    expect(parseStrictEnvInt('60000')).toBe(60000);
    expect(parseStrictEnvInt(' 300 ')).toBe(300);
    for (const v of [undefined, '', '60s', '1e9', '10.9', '+100', '-5', '0x10']) {
      expect(parseStrictEnvInt(v as any), String(v)).toBeUndefined();
    }
  });

  it('resolveMaxBodySize falls back to 10mb on junk/tiny/huge', () => {
    expect(resolveMaxBodySize(undefined)).toEqual({ value: '10mb', honoured: true });
    expect(resolveMaxBodySize('512kb')).toEqual({ value: '512kb', honoured: true });
    expect(resolveMaxBodySize(' 10 MB ')).toEqual({ value: '10 MB', honoured: true });
    for (const v of ['banana', '10', '1gb', '-5mb', '0', '51mb']) {
      expect(resolveMaxBodySize(v), v).toEqual({ value: '10mb', honoured: false });
    }
  });

  it('chat cap: junk/uncapping env falls back to 20, clean honoured', () => {
    process.env.CHAT_MAX_IN_FLIGHT = '7';
    expect(resolveChatMaxInFlight()).toBe(7);
    for (const v of ['20abc', '1e3', '999999', '0', '20.9']) {
      process.env.CHAT_MAX_IN_FLIGHT = v;
      expect(resolveChatMaxInFlight(), v).toBe(20);
    }
    expect(resolveChatMaxInFlight(3)).toBe(3);
  });

  it('kb worker: junk falls back (no parseInt truncation), clamp kept', () => {
    expect(parseWorkerEnvInt('180s', 180_000, 10_000, 1_800_000)).toBe(180_000);
    expect(parseWorkerEnvInt('2abc', 2, 1, 16)).toBe(2);
    expect(parseWorkerEnvInt('999', 2, 1, 16)).toBe(16);
    expect(parseWorkerEnvInt('-5', 2, 1, 16)).toBe(1);
    expect(parseWorkerEnvInt('4', 2, 1, 16)).toBe(4);
  });
});
