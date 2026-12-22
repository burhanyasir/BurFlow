/**
 * Team 6 security22 (2026-12-22 18:32 PKT): demo-seed / dev-token
 * entrypoint scripts must fail CLOSED outside explicit development/test.
 *
 * security18 closed the in-server demo seed (SEED_DEMO) and
 * saas-api/create-demo.js already refuses outside explicit dev/test, but
 * the standalone entrypoints were left inconsistent:
 *   - engine/scripts/seed-test-data.js  refused only NODE_ENV=production
 *     (unset/'staging'/'prodution' seeded a demo tenant + printed an
 *     API key — reproduced 2026-12-22 with NODE_ENV=staging)
 *   - engine/scripts/migrate.ts seed()  refused only NODE_ENV=production
 *   - pipeline-orchestrator/src/seed.ts no guard at all (demo/premium
 *     tenants + API keys even in production)
 *   - saas-api/scripts/seed-demo-kb.cjs no guard at all (demo tenants/KB)
 *   - saas-api/scripts/generate-dev-widget-token.js no guard at all
 *     (mints a signed demo-tenant token from whatever WIDGET_SECRET is
 *     in the environment, including a production one)
 *
 * Same rule as security18/21: anything that is not explicit
 * development/test is production-like. Local use sets
 * NODE_ENV=development explicitly; the refusal message says so.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const ENGINE_ROOT = join(__dirname, '..', '..', '..', '..');
const SEED_TEST_DATA = join(ENGINE_ROOT, 'scripts', 'seed-test-data.js');
const SEED_DEMO_KB = join(__dirname, '..', '..', 'scripts', 'seed-demo-kb.cjs');
const DEV_TOKEN = join(__dirname, '..', '..', 'scripts', 'generate-dev-widget-token.js');
const MIGRATE_TS = join(ENGINE_ROOT, 'scripts', 'migrate.ts');
const PIPELINE_SEED = join(
  __dirname, '..', '..', '..', 'pipeline-orchestrator', 'src', 'seed.ts');

const REFUSED_ENVS: Array<string | undefined> = [
  undefined, '', 'production', 'prodution', 'staging', 'prod',
];

function runScript(script: string, env: Record<string, string>) {
  return spawnSync(process.execPath, [script], {
    cwd: ENGINE_ROOT,
    env: { PATH: process.env.PATH || '', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('security22: demo seed / dev-token scripts fail closed', () => {
  it('seed-test-data.js refuses (and creates no DB) outside explicit dev/test', () => {
    for (const value of REFUSED_ENVS) {
      const dir = mkdtempSync(join(tmpdir(), 'sec22-seed-'));
      const dbPath = join(dir, 'saas.db');
      try {
        const env: Record<string, string> = {
          DATABASE_PATH: dbPath, SEED_PASSWORD: 'dummy-test-password',
        };
        if (value !== undefined) env.NODE_ENV = value;
        const res = runScript(SEED_TEST_DATA, env);
        expect(res.status, `NODE_ENV=${value}`).not.toBe(0);
        expect(`${res.stdout}${res.stderr}`, `NODE_ENV=${value}`)
          .toMatch(/refusing to seed/i);
        expect(existsSync(dbPath), `NODE_ENV=${value}`).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('seed-test-data.js still seeds in explicit development', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sec22-seed-dev-'));
    const dbPath = join(dir, 'saas.db');
    try {
      const res = runScript(SEED_TEST_DATA, {
        NODE_ENV: 'development',
        DATABASE_PATH: dbPath,
        SEED_PASSWORD: 'dummy-test-password',
        SEED_EMAIL: 'dev@example.com',
      });
      expect(res.status).toBe(0);
      expect(existsSync(dbPath)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('seed-demo-kb.cjs refuses (and creates no DB) outside explicit dev/test', () => {
    for (const value of REFUSED_ENVS) {
      const dir = mkdtempSync(join(tmpdir(), 'sec22-kb-'));
      const dbPath = join(dir, 'saas.db');
      try {
        const env: Record<string, string> = { DATABASE_PATH: dbPath };
        if (value !== undefined) env.NODE_ENV = value;
        const res = runScript(SEED_DEMO_KB, env);
        expect(res.status, `NODE_ENV=${value}`).not.toBe(0);
        expect(`${res.stdout}${res.stderr}`, `NODE_ENV=${value}`)
          .toMatch(/refusing to seed/i);
        expect(existsSync(dbPath), `NODE_ENV=${value}`).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('generate-dev-widget-token.js refuses outside explicit dev/test', () => {
    for (const value of REFUSED_ENVS) {
      const env: Record<string, string> = {};
      if (value !== undefined) env.NODE_ENV = value;
      const res = runScript(DEV_TOKEN, env);
      expect(res.status, `NODE_ENV=${value}`).not.toBe(0);
      expect(res.stdout, `NODE_ENV=${value}`)
        .not.toContain('LOCAL DEV WIDGET TOKEN');
    }
    const ok = runScript(DEV_TOKEN, { NODE_ENV: 'development' });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('LOCAL DEV WIDGET TOKEN');
  });

  it('migrate.ts seed() and pipeline seed.ts use the same fail-closed rule', () => {
    const migrate = readFileSync(MIGRATE_TS, 'utf8');
    expect(migrate).toContain('seedRefusalReason');
    expect(migrate).not.toContain("process.env.NODE_ENV === 'production'");

    const pipelineSeed = readFileSync(PIPELINE_SEED, 'utf8');
    const guardAt = pipelineSeed.indexOf("!== 'development'");
    const registryAt = pipelineSeed.indexOf('new SqliteTenantRegistry');
    expect(guardAt).toBeGreaterThan(-1);
    expect(pipelineSeed).toContain("!== 'test'");
    expect(guardAt).toBeLessThan(registryAt);
  });
});
