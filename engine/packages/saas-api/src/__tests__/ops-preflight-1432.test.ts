/**
 * Team 7 ops (2026-12-21 14:32): validate-env.js existed but was
 * never invoked anywhere — its lockout-trap / undeliverable-sender /
 * invalid-key guards ran only if a human remembered the script.
 * start-prod.js now runs it on every boot (warn-only by default,
 * VALIDATE_ENV_STRICT=true aborts). Also pins the new TRUST_PROXY
 * preflight mirror of parseTrustProxy.
 */
import { describe, it, expect } from 'vitest';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');
const { runEnvPreflight } = require('../../../../scripts/start-prod.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$12$abcdefghijklmnopqrstuuVzvzvzvzvzvzvzvzvzvzvzvzvzvzvzz',
  DATABASE_URL: 'postgres://u:p@host/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'test-key',
  RESEND_API_KEY: 'test-key',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
};

describe('validate-env TRUST_PROXY mirror', () => {
  it('errors on a value parseTrustProxy would throw on at boot', () => {
    expect(validateEnv({ ...cleanProd, TRUST_PROXY: 'banana' }).errors.join('\n'))
      .toMatch(/TRUST_PROXY: set but invalid/);
    expect(validateEnv({ ...cleanProd, TRUST_PROXY: '11' }).errors.join('\n'))
      .toMatch(/TRUST_PROXY: set but invalid/);
  });

  it('warns in production when unset (defaults to 1, chain needs 2)', () => {
    const { TRUST_PROXY, ...env } = cleanProd;
    expect(validateEnv(env).warnings.join('\n')).toMatch(/TRUST_PROXY: not set/);
  });

  it('warns on wrong hop count and on spoofable "true", silent on "2"', () => {
    expect(validateEnv({ ...cleanProd, TRUST_PROXY: '1' }).warnings.join('\n'))
      .toMatch(/TRUST_PROXY: production chain/);
    expect(validateEnv({ ...cleanProd, TRUST_PROXY: 'true' }).warnings.join('\n'))
      .toMatch(/spoofable/);
    expect(validateEnv(cleanProd).warnings.join('\n')).not.toMatch(/TRUST_PROXY/);
    expect(validateEnv(cleanProd).errors).toEqual([]);
  });
});

describe('start-prod runEnvPreflight wiring', () => {
  it('logs findings and continues by default (warn-only, no crash-loop)', () => {
    const lines: string[] = [];
    const ok = runEnvPreflight(
      { ...cleanProd, EMAIL_FROM: 'BurFlow <onboarding@resend.dev>', REQUIRE_EMAIL_VERIFICATION: 'true' },
      (level: string, msg: string) => lines.push(`${level} ${msg}`),
    );
    expect(ok).toBe(true);
    expect(lines.join('\n')).toMatch(/error Env preflight: REQUIRE_EMAIL_VERIFICATION/);
  });

  it('aborts only when VALIDATE_ENV_STRICT=true and errors exist', () => {
    const bad = { ...cleanProd, TRUST_PROXY: 'banana', VALIDATE_ENV_STRICT: 'true' };
    expect(runEnvPreflight(bad, () => {})).toBe(false);
    expect(runEnvPreflight({ ...cleanProd, VALIDATE_ENV_STRICT: 'true' }, () => {})).toBe(true);
  });

  it('never logs secret values', () => {
    const lines: string[] = [];
    runEnvPreflight(
      { ...cleanProd, DATA_SOURCE_ENCRYPTION_KEY: 'wrapped-secret-value!!' },
      (level: string, msg: string) => lines.push(msg),
    );
    expect(lines.join('\n')).not.toContain('wrapped-secret-value');
    expect(lines.join('\n')).toMatch(/DATA_SOURCE_ENCRYPTION_KEY: set but invalid/);
  });
});
