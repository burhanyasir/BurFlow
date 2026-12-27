/**
 * Ops 2353 (2026-12-26): dead/near-miss env var hunt, same pattern as
 * LEGACY_ADMIN_ALLOW_INSECURE (2232), not repeated. AGENCY_SEED is
 * documented in the repo-root .env.example ("Seed demo agency data
 * when the store is empty... set to true only to deliberately seed
 * demo data") and read only by the legacy root server.js, where the
 * exact value "true" runs demoSeed.seedIfEmpty() at boot. The engine
 * deploy (saas-api + pipeline-orchestrator, what validate-env
 * preflights) never reads it — engine demo seeding is ALLOW_DEMO_SEED
 * (saas-api demo-seed endpoint gate) and SEED_DEMO
 * (pipeline-orchestrator, development/test only), both already warned
 * on in production by validate-env. An operator who copies the root
 * example onto the engine service gets a silent no-op either way:
 * "true" seeds no engine demo data, and "false"/unset does not prove
 * engine demo seeding is off — while the same "true" in a shared env
 * would seed demo data into the legacy server. Preflight stayed
 * silent. Fix: warn by name in every env when the var is set
 * non-blank, point at ALLOW_DEMO_SEED / SEED_DEMO, never echo the
 * value, warning not error so boot is not blocked. This does NOT
 * re-enable any demo seed anywhere.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: strong,
  DATABASE_URL: 'postgres://user:pass@host:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: strong,
  RESEND_API_KEY: strong,
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: strong,
};

const deadWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) =>
    w.includes('AGENCY_SEED'));

describe('validate-env AGENCY_SEED dead-var warning', () => {
  it('warns by name when set, pointing at ALLOW_DEMO_SEED/SEED_DEMO, without echoing the value', () => {
    const env = { ...cleanProd, AGENCY_SEED: 'seed-marker-value' };
    const warnings = deadWarnings(env);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/ALLOW_DEMO_SEED/);
    expect(warnings[0]).toMatch(/SEED_DEMO/);
    expect(warnings[0]).toMatch(/legacy/i);
    expect(warnings[0]).not.toContain('seed-marker-value');
    // Warning, not error: boot must not be blocked by a dead var.
    expect(validateEnv(env).errors.join('\n'))
      .not.toMatch(/AGENCY_SEED/);
  });

  it('warns on true (it seeds nothing in the engine)', () => {
    const env = { ...cleanProd, AGENCY_SEED: 'true' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns on false too (it proves nothing about engine demo seeding)', () => {
    const env = { ...cleanProd, AGENCY_SEED: 'false' };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('warns outside production too', () => {
    const env = {
      ...cleanProd,
      NODE_ENV: 'development',
      AGENCY_SEED: 'true',
    };
    expect(deadWarnings(env)).toHaveLength(1);
  });

  it('stays silent when unset or blank', () => {
    expect(deadWarnings(cleanProd)).toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, AGENCY_SEED: '' }))
      .toHaveLength(0);
    expect(deadWarnings({ ...cleanProd, AGENCY_SEED: '   ' }))
      .toHaveLength(0);
  });
});
