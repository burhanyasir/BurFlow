/**
 * Team 7 ops gates round 2 (2026-12-21 10:32 PKT), verified on
 * ship-stack3 HEAD 819d62e. Two real gaps found beyond ops7 (b66b0dc):
 *
 *  1. Verification lockout UX: backend login/refresh return
 *     403 { code: 'EMAIL_NOT_VERIFIED' } and an unauthenticated
 *     resend-by-email endpoint exists, but the frontend dropped the
 *     code and had no resend path — flipping
 *     REQUIRE_EMAIL_VERIFICATION would strand unverified users at a
 *     dead-end toast. Frontend has no test runner, so these are
 *     source pins (same pattern as deployment-check.test.ts).
 *  2. validate-env preflight ran nowhere in the deploy path (no
 *     start/build script invoked it), so its lockout/sender/key traps
 *     never surfaced on Render. start-prod now runs it log-only at
 *     boot: never exits (required vars already throw in index.ts;
 *     a degraded optional gate must not outage verified users).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// engine/scripts (CommonJS, outside the TS project)
const { runEnvPreflight } = require('../../../../scripts/start-prod.js');

const repoRoot = join(__dirname, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf-8');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const prodEnv = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuuVzvzvzvzvzvzvzvzvzvzvzvzvzzzzzz',
  DATABASE_URL: 'postgres://user:pass@host/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-test',
  RESEND_API_KEY: 're_test',
};

describe('start-prod env preflight wiring', () => {
  it('logs the verification lockout trap as an error and does not throw', () => {
    const lines: Array<[string, string]> = [];
    const env = {
      ...prodEnv,
      EMAIL_FROM: 'BurFlow <onboarding@resend.dev>',
      REQUIRE_EMAIL_VERIFICATION: 'true',
    };
    let result: any;
    expect(() => {
      result = runEnvPreflight(env, (level: string, msg: string) => lines.push([level, msg]));
    }).not.toThrow();
    // Integration 1432: runEnvPreflight now returns boolean continue/abort
    // (Team7 VALIDATE_ENV_STRICT); findings are asserted via log lines.
    expect(result).toBe(true); // warn-only default: never blocks boot
    expect(lines.some(([level, msg]) => level === 'error' && /REQUIRE_EMAIL_VERIFICATION/.test(msg))).toBe(true);
  });

  it('never logs env values, only variable names', () => {
    const lines: string[] = [];
    runEnvPreflight(
      { ...prodEnv, EMAIL_FROM: 'BurFlow <onboarding@resend.dev>' },
      (_level: string, msg: string) => lines.push(msg),
    );
    const joined = lines.join('\n');
    expect(joined).not.toContain(strong);
    expect(joined).not.toContain('re_test');
    expect(joined).not.toContain('postgres://');
  });

  it('clean verified-domain env logs no error', () => {
    const lines: Array<[string, string]> = [];
    const result = runEnvPreflight(
      {
        ...prodEnv,
        EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
        REQUIRE_EMAIL_VERIFICATION: 'true',
        DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
        HOMEPAGE_WIDGET_TENANT_ID: 'tenant-1',
        WHOP_WEBHOOK_SECRET: 'ws_test',
        WHOP_API_KEY: 'k',
        WHOP_ACCOUNT_ID: 'a',
        GOOGLE_CLIENT_ID: 'g',
        GOOGLE_CLIENT_SECRET: 'gs',
      },
      (level: string, msg: string) => lines.push([level, msg]),
    );
    expect(result).toBe(true);
    expect(lines.filter(([level]) => level === 'error')).toEqual([]);
  });

  it('main() actually invokes the preflight before migration', () => {
    const src = read('engine/scripts/start-prod.js');
    const mainIdx = src.indexOf('async function main()');
    const preflightIdx = src.indexOf('runEnvPreflight()', mainIdx);
    const migrateIdx = src.indexOf('await runMigration()', mainIdx);
    expect(preflightIdx).toBeGreaterThan(mainIdx);
    expect(preflightIdx).toBeLessThan(migrateIdx);
  });
});

describe('verification lockout frontend path (source pins)', () => {
  it('auth-client propagates the machine-readable error code', () => {
    const src = read('frontend/src/lib/auth-client.ts');
    expect(src).toMatch(/\(err as any\)\.code = data\.code/);
  });

  it('auth-client exposes the unauthenticated resend-by-email call', () => {
    const src = read('frontend/src/lib/auth-client.ts');
    expect(src).toContain("'/auth/resend-verification-by-email'");
    expect(src).toContain('resendVerificationByEmail');
  });

  it('login page offers resend on EMAIL_NOT_VERIFIED instead of a dead-end toast', () => {
    const src = read('frontend/src/pages/auth/LoginPage.tsx');
    expect(src).toContain("err?.code === 'EMAIL_NOT_VERIFIED'");
    expect(src).toContain('authClient.resendVerificationByEmail');
    expect(src).toContain('Resend verification email');
    // Generic backend reply must not be presented as proof of registration.
    expect(src).toContain('If that email is registered and unverified');
  });
});
