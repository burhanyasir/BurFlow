/**
 * Batch S (dbdeploy-1453): DB migration / env / deploy-config honesty.
 *  - CORS_ORIGIN parsing ("false" literal, "*" refused in production)
 *  - dangerous local-dev flags refused in production
 *  - validate-env.js aligned with startup requirements, never echoes values
 *  - start-prod port collision guard
 *  - migration drift name-mismatch + advisory-lock serialization
 *  - SQLite schema parity: widget locale/accent/suggested_actions, kb_jobs
 */
import { describe, it, expect } from 'vitest';
import {
  parseCorsOrigin,
  assertNoDangerousProductionFlags,
} from '../utils/env-config';
import {
  createDatabase,
  UserRepository,
  TenantRepository,
  WidgetConfigRepository,
} from '@conversation-engine/saas-core';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');
const { resolveSaasApiPort } = require('../../../../scripts/start-prod.js');
const { detectDrift, withMigrationLock } = require('../../../../scripts/migrate-core.js');

describe('parseCorsOrigin', () => {
  it('treats unset and the documented literal "false" as block-all', () => {
    expect(parseCorsOrigin(undefined, 'production')).toBe(false);
    expect(parseCorsOrigin('', 'production')).toBe(false);
    expect(parseCorsOrigin('false', 'production')).toBe(false);
  });

  it('refuses "*" in production (credentialed reflection) but allows it in dev', () => {
    expect(() => parseCorsOrigin('*', 'production')).toThrow(/not allowed in production/);
    expect(parseCorsOrigin('*', 'development')).toBe(true);
  });

  it('parses an exact origin list and rejects non-origins', () => {
    expect(parseCorsOrigin('https://app.example.com, https://www.example.com', 'production'))
      .toEqual(['https://app.example.com', 'https://www.example.com']);
    expect(() => parseCorsOrigin('app.example.com', 'production')).toThrow(/not a valid origin/);
    expect(() => parseCorsOrigin('https://app.example.com/path', 'production')).toThrow(/not a valid origin/);
  });
});

describe('assertNoDangerousProductionFlags', () => {
  it('refuses SSRF escape hatches in production, naming the variable', () => {
    expect(() => assertNoDangerousProductionFlags({
      NODE_ENV: 'production', ALLOW_PRIVATE_WEBHOOK_URLS: 'true',
    } as NodeJS.ProcessEnv)).toThrow(/ALLOW_PRIVATE_WEBHOOK_URLS/);
  });

  it('allows them outside production and when unset/false in production', () => {
    expect(() => assertNoDangerousProductionFlags({
      NODE_ENV: 'development', ALLOW_LOCALHOST_CRAWL: 'true',
    } as NodeJS.ProcessEnv)).not.toThrow();
    expect(() => assertNoDangerousProductionFlags({
      NODE_ENV: 'production', ALLOW_LOCALHOST_CRAWL: 'false',
    } as NodeJS.ProcessEnv)).not.toThrow();
  });
});

describe('validate-env', () => {
  const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
  const prodEnv = {
    NODE_ENV: 'production',
    JWT_SECRET: strong,
    WIDGET_SECRET: strong,
    INTERNAL_SYNC_KEY: strong,
    OWNER_EMAIL: 'owner@example.com',
    OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
    DATABASE_URL: 'postgresql://u:p@host/db',
    APP_URL: 'https://bur-flow.vercel.app',
    PIPELINE_URL: 'http://localhost:3456',
    OPENROUTER_API_KEY: 'sk-or-test',
    RESEND_API_KEY: 're_test',
  };

  it('accepts a complete production env', () => {
    expect(validateEnv(prodEnv).errors).toEqual([]);
  });

  it('reports missing/invalid by name only, never echoing values', () => {
    const secretValue = 'super-secret-value-that-must-not-appear';
    const { errors, warnings } = validateEnv({
      ...prodEnv,
      JWT_SECRET: secretValue.slice(0, 10), // too short
      OWNER_PASSWORD: secretValue, // plaintext, not a bcrypt hash
      DATABASE_URL: '',
      ALLOW_PRIVATE_DB_HOSTS: 'true',
      CORS_ORIGIN: '*',
    });
    const joined = [...errors, ...warnings].join('\n');
    expect(joined).not.toContain(secretValue);
    expect(joined).not.toContain(secretValue.slice(0, 8));
    expect(errors.join('\n')).toMatch(/JWT_SECRET/);
    expect(errors.join('\n')).toMatch(/OWNER_PASSWORD/);
    expect(errors.join('\n')).toMatch(/DATABASE_URL/);
    expect(errors.join('\n')).toMatch(/ALLOW_PRIVATE_DB_HOSTS/);
    expect(errors.join('\n')).toMatch(/CORS_ORIGIN/);
  });

  it('warns (not errors) on degraded optional features', () => {
    const { errors, warnings } = validateEnv(prodEnv);
    expect(errors).toEqual([]);
    expect(warnings.join('\n')).toMatch(/DATA_SOURCE_ENCRYPTION_KEY/);
    expect(warnings.join('\n')).toMatch(/HOMEPAGE_WIDGET_TENANT_ID/);
  });
});

describe('start-prod resolveSaasApiPort', () => {
  it('defaults and passes through valid ports', () => {
    expect(resolveSaasApiPort(undefined)).toBe('3000');
    expect(resolveSaasApiPort('8080')).toBe('8080');
  });

  it('refuses the orchestrator port and invalid values', () => {
    expect(() => resolveSaasApiPort('3456')).toThrow(/collides/);
    expect(() => resolveSaasApiPort('banana')).toThrow(/valid port/);
    expect(() => resolveSaasApiPort('70000')).toThrow(/valid port/);
  });
});

describe('migration drift + lock', () => {
  it('flags an applied migration whose file was renamed/replaced', () => {
    const drift = detectDrift(
      [{ versionText: '019', name: 'new_name' }],
      [{ version: '019', name: 'old_name' }],
    );
    expect(drift.join('\n')).toMatch(/recorded as "old_name"/);
  });

  it('serializes pg migration runs with an advisory lock, released on error', async () => {
    const queries: string[] = [];
    const adapter = {
      kind: 'pg',
      query: async (sql: string) => { queries.push(sql); return { rows: [] }; },
      exec: async () => {},
    };
    await expect(withMigrationLock(adapter, async () => { throw new Error('boom'); }))
      .rejects.toThrow('boom');
    // Bounded wait first (ops 2026-12-22 14:32), then lock; unlock
    // before the lock_timeout reset, both even on error.
    expect(queries[0]).toMatch(/SET lock_timeout = \d+/);
    expect(queries[1]).toMatch(/pg_advisory_lock/);
    expect(queries[queries.length - 2]).toMatch(/pg_advisory_unlock/);
    expect(queries[queries.length - 1]).toMatch(/SET lock_timeout = 0/);
  });

  it('does not lock non-pg adapters (bridge/test seams)', async () => {
    const adapter = { kind: 'bridge', query: async () => ({ rows: [] }), exec: async () => {} };
    await expect(withMigrationLock(adapter, async () => 'ran')).resolves.toBe('ran');
  });
});

describe('SQLite schema parity (migration 014/023 mirrors)', () => {
  it('widget config round-trips locale, accentColor and suggestedActions', () => {
    const db = createDatabase(':memory:');
    try {
      const user = new UserRepository(db).create({
        email: 'parity@example.com', password: 's3cret!', name: 'Parity',
      });
      const tenant = new TenantRepository(db).create({ name: 'Parity Co', ownerId: user.id });
      const repo = new WidgetConfigRepository(db);
      const created = repo.upsert(tenant.id, {
        companyName: 'Parity Co',
        locale: 'en-AU',
        accentColor: '#38f',
        suggestedActions: [{ label: 'Pricing' }],
      } as any);
      expect(created.locale).toBe('en-AU');
      expect((created as any).accentColor).toBe('#38f');
      expect(created.suggestedActions).toEqual([{ label: 'Pricing' }]);
    } finally {
      db.close();
    }
  });

  it('kb_jobs table exists on SQLite with tenant hot-path indexes', () => {
    const db = createDatabase(':memory:');
    try {
      const user = new UserRepository(db).create({
        email: 'kb@example.com', password: 's3cret!', name: 'KB',
      });
      const tenant = new TenantRepository(db).create({ name: 'KB Co', ownerId: user.id });
      db.prepare(
        `INSERT INTO kb_jobs (id, tenant_id, website_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run('job-1', tenant.id, 'https://example.com', new Date().toISOString(), new Date().toISOString());
      const row = db.prepare('SELECT status FROM kb_jobs WHERE tenant_id = ?').get(tenant.id) as any;
      expect(row.status).toBe('pending');
      const indexes = (db.prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'kb_jobs'`,
      ).all() as any[]).map((r) => r.name);
      expect(indexes).toContain('idx_kb_jobs_tenant_status_created');
      expect(indexes).toContain('idx_kb_jobs_tenant_url_status');
    } finally {
      db.close();
    }
  });
});
