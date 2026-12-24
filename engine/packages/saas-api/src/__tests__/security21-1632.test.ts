/**
 * Team 6 security21 (2026-12-22 16:32 PKT): production boot hardening
 * must fail CLOSED when NODE_ENV is unset or typo'd.
 *
 * security18 closed the dev-unlock guards (debug endpoints, demo seed,
 * dev widget secrets), but the production-hardening side still keyed
 * off `NODE_ENV === 'production'`: on a deployed box with NODE_ENV
 * unset/'prodution'/'staging' the boot checks were silently skipped —
 * weak/placeholder JWT+WIDGET secrets accepted, DATABASE_URL not
 * required (silent SQLite fallback for the primary DB), RESEND_API_KEY
 * not required (ConsoleEmailProvider logs auth/reset links), SSRF
 * escape-hatch flags not refused, CORS_ORIGIN="*" reflected with
 * credentials, Google OAuth state cookie without Secure, and the
 * validate-env preflight validated as a dev env and passed.
 *
 * Deploy configs pin NODE_ENV=production (render.yaml, Dockerfile,
 * docker-compose.prod.yml) and local dev/test pin development/test,
 * so treating anything else as production-like breaks neither.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  assertNoDangerousProductionFlags,
  parseCorsOrigin,
  parseTrustProxy,
} from '../utils/env-config';
import { createPrimaryDatabase } from '@conversation-engine/saas-core';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const TYPO_ENVS = [undefined, '', 'prodution', 'Production ', 'prod', 'staging'];

describe('security21: production hardening fails closed on unset/typo NODE_ENV', () => {
  it('SSRF escape hatches are refused unless NODE_ENV is explicit development/test', () => {
    for (const value of TYPO_ENVS) {
      const env: Record<string, string> = { ALLOW_LOCALHOST_CRAWL: 'true' };
      if (value !== undefined) env.NODE_ENV = value;
      expect(
        () => assertNoDangerousProductionFlags(env as NodeJS.ProcessEnv),
        `NODE_ENV=${value}`,
      ).toThrow(/ALLOW_LOCALHOST_CRAWL/);
    }
    for (const value of ['development', 'test', ' Development ']) {
      expect(() => assertNoDangerousProductionFlags({
        NODE_ENV: value, ALLOW_LOCALHOST_CRAWL: 'true',
      } as NodeJS.ProcessEnv), `NODE_ENV=${value}`).not.toThrow();
    }
    // Unset/false flags stay fine in every env.
    expect(() => assertNoDangerousProductionFlags({
      NODE_ENV: 'staging', ALLOW_LOCALHOST_CRAWL: 'false',
    } as NodeJS.ProcessEnv)).not.toThrow();
  });

  it('CORS_ORIGIN="*" is refused and trust-proxy defaults to 1 outside explicit dev/test', () => {
    for (const value of ['prodution', 'staging', '']) {
      expect(() => parseCorsOrigin('*', value), `NODE_ENV=${value}`)
        .toThrow(/not allowed in production/);
      expect(parseTrustProxy(undefined, value), `NODE_ENV=${value}`).toBe(1);
    }
    expect(parseCorsOrigin('*', 'development')).toBe(true);
    expect(parseCorsOrigin('*', 'test')).toBe(true);
    expect(parseTrustProxy(undefined, 'development')).toBe(false);
    expect(parseTrustProxy(undefined, 'test')).toBe(false);
    // Explicit operator values still win in every env.
    expect(parseTrustProxy('2', 'staging')).toBe(2);
    expect(parseTrustProxy('false', 'production')).toBe(false);
  });

  it('primary DB refuses the SQLite fallback unless NODE_ENV is explicit development/test', () => {
    for (const value of TYPO_ENVS) {
      expect(
        () => createPrimaryDatabase({
          databaseUrl: undefined,
          sqlitePath: join(__dirname, 'security21-should-not-exist.db'),
          nodeEnv: value,
        }),
        `NODE_ENV=${value}`,
      ).toThrow(/DATABASE_URL is required/);
    }
  });

  it('validate-env preflight applies production rules on unset/typo NODE_ENV', () => {
    const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
    const base = {
      JWT_SECRET: strong,
      WIDGET_SECRET: strong,
      OWNER_EMAIL: 'owner@example.com',
      OWNER_PASSWORD: '$2b$12$abcdefghijklmnopqrstuvwxzyABCDEFGHIJKLMNOPQRSTUVzzzzz',
      // DATABASE_URL / APP_URL / PIPELINE_URL / INTERNAL_SYNC_KEY /
      // embedding key / RESEND key all missing: production errors.
    };
    for (const value of TYPO_ENVS) {
      const env: Record<string, string> = { ...base };
      if (value !== undefined) env.NODE_ENV = value;
      const { errors } = validateEnv(env);
      expect(errors.join('\n'), `NODE_ENV=${value}`).toMatch(/DATABASE_URL/);
      expect(errors.join('\n'), `NODE_ENV=${value}`).toMatch(/RESEND_API_KEY/);
    }
    const dev = validateEnv({ ...base, NODE_ENV: 'development' });
    expect(dev.errors.join('\n')).not.toMatch(/DATABASE_URL/);
  });

  it('completeness: no fail-open NODE_ENV production check remains on boot surfaces', () => {
    const files = [
      '../index.ts',
      '../routes/auth.ts',
      '../utils/env-config.ts',
      '../../../saas-core/src/db/select.ts',
      '../../../pipeline-orchestrator/src/server.ts',
    ];
    for (const file of files) {
      const src = readFileSync(join(__dirname, file), 'utf8');
      expect(src, file).not.toMatch(/NODE_ENV\s*[!=]==\s*'production'/);
      expect(src, file).not.toMatch(/nodeEnv\s*[!=]==\s*'production'/);
    }
    const validate = readFileSync(
      join(__dirname, '../../../../scripts/validate-env.js'), 'utf8');
    expect(validate).not.toMatch(/NODE_ENV\s*[!=]==\s*'production'/);
  });
});
