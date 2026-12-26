/**
 * Team 7 ops (2026-12-26 02:32): health/readiness build-proof
 * canonicalisation — the commit/version fields an operator compares
 * against the expected deploy SHA after a ship/rollback.
 *
 * Defects reproduced on base 709ea4c (dry-run 10/10, preflight 0/10):
 *  1. Whitespace-only RENDER_GIT_COMMIT shadowed a valid GIT_COMMIT
 *     (truthy raw read) — health commit was "   ", deploy proof lost.
 *  2. Padded/quoted commit sliced raw: " 709ea4" / "\"709ea4" never
 *     equals the expected short SHA, so a good deploy reads as wrong.
 *  3. Non-SHA junk ("main", "unknown") was exposed AS the commit —
 *     a branch name/placeholder reads as build proof it is not.
 *  4. APP_VERSION raw in three places (health module const,
 *     hardening, owner-admin): whitespace-only showed "   ", padded/
 *     quoted/internal-space values disagreed with any clean compare.
 *  5. validate-env preflight said nothing about any of it.
 *
 * Canonical rule: trim + strip one quote pair, blank = unset
 * (fall through), commit must be 7-40 hex (lowercased, short 7) or
 * it is honestly null, version with internal whitespace/control
 * chars falls back to the default. Preflight mirrors exactly.
 *
 * Local only; synthetic env, in-memory DB, no network.
 */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { resolveAppVersion, resolveBuildCommit } from '../utils/env-config';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const SHA = '709ea4c625316574c4ec27d355eddfa472c0c9ec';
const KEYS = ['APP_VERSION', 'RENDER_GIT_COMMIT', 'GIT_COMMIT'] as const;
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function getHealth(env: Record<string, string | undefined>): Promise<any> {
  for (const k of KEYS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  const db = createDatabase(':memory:');
  const app = express();
  app.use('/api', createHealthRoutes(db as any));
  try {
    return await new Promise((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/api/health' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve(JSON.parse(data)); });
        }).on('error', reject);
      });
    });
  } finally {
    db.close();
  }
}

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: strong,
  DATABASE_URL: 'postgres://u:p@host:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
};
function relevant(env: Record<string, string>): string[] {
  const r = validateEnv({ ...cleanProd, ...env });
  return [...(r.warnings || []), ...(r.errors || [])]
    .filter((w: string) => /APP_VERSION|GIT_COMMIT/.test(w));
}

describe('ops 0232 build-proof canonicalisation', () => {
  it('commit: blank RENDER value falls through to valid GIT_COMMIT', () => {
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: '   ', GIT_COMMIT: SHA })).toBe('709ea4c');
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: '', GIT_COMMIT: SHA })).toBe('709ea4c');
  });

  it('commit: padded/quoted/uppercase normalise to the short SHA', () => {
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: ` ${SHA} ` })).toBe('709ea4c');
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: `"${SHA}"` })).toBe('709ea4c');
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: SHA.toUpperCase() })).toBe('709ea4c');
    expect(resolveBuildCommit({ GIT_COMMIT: '709ea4c' })).toBe('709ea4c');
  });

  it('commit: non-SHA junk is honestly null, junk RENDER falls through', () => {
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: 'main' })).toBeNull();
    expect(resolveBuildCommit({ GIT_COMMIT: 'unknown' })).toBeNull();
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: 'main', GIT_COMMIT: SHA })).toBe('709ea4c');
    expect(resolveBuildCommit({})).toBeNull();
    expect(resolveBuildCommit({ RENDER_GIT_COMMIT: '709ea' })).toBeNull(); // too short
  });

  it('version: blank/padded/quoted/internal-space canonicalise', () => {
    expect(resolveAppVersion({})).toBe('1.0.0');
    expect(resolveAppVersion({ APP_VERSION: '   ' })).toBe('1.0.0');
    expect(resolveAppVersion({ APP_VERSION: ' 2.4.1 ' })).toBe('2.4.1');
    expect(resolveAppVersion({ APP_VERSION: '"2.4.1"' })).toBe('2.4.1');
    expect(resolveAppVersion({ APP_VERSION: '2.4.1-beta.1' })).toBe('2.4.1-beta.1');
    expect(resolveAppVersion({ APP_VERSION: '2.4.1 beta' })).toBe('1.0.0');
  });

  it('health endpoint serves canonical commit + version', async () => {
    const body = await getHealth({
      RENDER_GIT_COMMIT: '   ', GIT_COMMIT: SHA, APP_VERSION: ' 2.4.1 ',
    });
    expect(body.commit).toBe('709ea4c');
    expect(body.version).toBe('2.4.1');
    const junk = await getHealth({ RENDER_GIT_COMMIT: 'main', APP_VERSION: '   ' });
    expect(junk.commit).toBeNull();
    expect(junk.version).toBe('1.0.0');
  });

  it('preflight warns on junk/padded build-proof values, silent when clean', () => {
    expect(relevant({ RENDER_GIT_COMMIT: SHA, APP_VERSION: '2.4.1' })).toHaveLength(0);
    expect(relevant({})).toHaveLength(0);
    expect(relevant({ RENDER_GIT_COMMIT: 'main' })).toHaveLength(1);
    expect(relevant({ GIT_COMMIT: 'unknown' })).toHaveLength(1);
    expect(relevant({ RENDER_GIT_COMMIT: ` ${SHA} ` })).toHaveLength(1);
    expect(relevant({ APP_VERSION: ' 2.4.1 ' })).toHaveLength(1);
    expect(relevant({ APP_VERSION: '2.4.1 beta' })).toHaveLength(1);
    // blank = unset semantics: silent, runtime falls through/defaults
    expect(relevant({ RENDER_GIT_COMMIT: '   ', APP_VERSION: '   ' })).toHaveLength(0);
  });
});
