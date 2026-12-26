/**
 * Team 7 ops (2026-12-26 00:32): SQLite path env family false-PASS
 * (next unchecked env/ops surface after ops2232 shipped in PR #230).
 * DATABASE_PATH / DB_PATH / KNOWLEDGE_DB_PATH / DATA_DIR /
 * DB_BACKUP_DIR went raw into filesystem paths: a whitespace-only
 * DATABASE_PATH shadowed a valid DB_PATH (app opened a file literally
 * named spaces — a fresh empty DB that health reports "connected"),
 * padded/quoted values created sibling files/dirs, and — worst —
 * backup.ts / migrate.ts / restore.ts ignored DATABASE_PATH entirely
 * while saas-api honours it first, so an operator who set only
 * DATABASE_PATH got green backups of the WRONG (default) database.
 * ":memory:" in production is the same false-green: health connected,
 * every restart wipes the data. validate-env said nothing about any
 * of the five (reproduce: 10 broken cases, 0 relevant warnings).
 * Fix: one canonical resolver (trim, blank = unset so fall-through
 * works, one pair of surrounding quotes stripped, control-char junk
 * ignored for the fallback; internal spaces in real paths kept),
 * every consumer wired to the same DATABASE_PATH-first chain,
 * preflight mirrors exactly. Names/rules only, never values.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { resolveEnvPath, resolveDatabasePath } from '../../../core-types/src/env-values';
import {
  resolveEnvPath as resolveEnvPathApi,
  resolveDatabasePath as resolveDatabasePathApi,
} from '../utils/env-config';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const ENGINE = join(__dirname, '..', '..', '..', '..');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /DATABASE_PATH|DB_PATH|KNOWLEDGE_DB_PATH|DATA_DIR|DB_BACKUP_DIR/.test(w));

describe('resolveEnvPath runtime (core-types + saas-api mirror agree)', () => {
  const cases: Array<[any, string]> = [
    [undefined, 'fallback.db'],
    ['', 'fallback.db'],
    ['   ', 'fallback.db'],
    ['/data/saas.db', '/data/saas.db'],
    [' /data/saas.db ', '/data/saas.db'],
    ['"/data/saas.db"', '/data/saas.db'],
    ["'/data/saas.db'", '/data/saas.db'],
    ['""', 'fallback.db'],
    ['/my data/saas.db', '/my data/saas.db'],
    ['/data/sa\nas.db', 'fallback.db'],
    ['relative/saas.db', 'relative/saas.db'],
  ];
  it('blank/junk fall back, padded/quoted canonicalise, real spaces kept', () => {
    for (const [raw, want] of cases) {
      expect(resolveEnvPath(raw, 'fallback.db'), String(raw)).toBe(want);
      expect(resolveEnvPathApi(raw, 'fallback.db'), String(raw)).toBe(want);
    }
  });
});

describe('resolveDatabasePath chain (DATABASE_PATH first, blank falls through)', () => {
  it('whitespace DATABASE_PATH no longer shadows a valid DB_PATH', () => {
    expect(resolveDatabasePath('   ', '/data/real.db', 'd.db')).toBe('/data/real.db');
    expect(resolveDatabasePathApi('   ', '/data/real.db', 'd.db')).toBe('/data/real.db');
  });
  it('DATABASE_PATH wins when set, DB_PATH is the alias, else fallback', () => {
    expect(resolveDatabasePath('/data/prod.db', '/data/other.db', 'd.db')).toBe('/data/prod.db');
    expect(resolveDatabasePath(undefined, ' /data/alias.db ', 'd.db')).toBe('/data/alias.db');
    expect(resolveDatabasePath('', '  ', 'd.db')).toBe('d.db');
  });
});

describe('consumer wiring (same chain everywhere)', () => {
  const read = (p: string) => readFileSync(join(ENGINE, p), 'utf8');
  it('backup/migrate/restore honour DATABASE_PATH first like the app', () => {
    for (const f of ['scripts/backup.ts', 'scripts/migrate.ts', 'scripts/restore.ts']) {
      const src = read(f);
      expect(src, f).toContain('resolveDatabasePath(process.env.DATABASE_PATH, process.env.DB_PATH');
      expect(src, f).toContain('resolveEnvPath(process.env.DB_BACKUP_DIR');
      expect(src, f).not.toContain('process.env.DB_PATH ||');
    }
  });
  it('saas-api + pipeline resolve their paths', () => {
    const index = read('packages/saas-api/src/index.ts');
    expect(index).toContain('resolveDatabasePath(process.env.DATABASE_PATH, process.env.DB_PATH');
    expect(index).toContain('resolveEnvPath(process.env.KNOWLEDGE_DB_PATH');
    for (const f of ['packages/pipeline-orchestrator/src/server.ts',
      'packages/pipeline-orchestrator/src/seed.ts']) {
      expect(read(f), f).toContain('resolveEnvPath(process.env.DATA_DIR');
    }
  });
});

describe('validate-env preflight mirror', () => {
  it('padded/quoted values warn as normalized, exactly once each', () => {
    expect(rel({ DATABASE_PATH: ' /data/saas.db ' })).toHaveLength(1);
    expect(rel({ KNOWLEDGE_DB_PATH: '"/data/k.db"' })).toHaveLength(1);
    expect(rel({ DATA_DIR: ' /data ' })).toHaveLength(1);
    expect(rel({ DB_BACKUP_DIR: '"/backups"' })).toHaveLength(1);
  });
  it(':memory: in production warns (health green, data wiped per restart)', () => {
    expect(rel({ DATABASE_PATH: ':memory:' })).toHaveLength(1);
    expect(rel({ KNOWLEDGE_DB_PATH: ':memory:' })).toHaveLength(1);
  });
  it('both DATABASE_PATH and DB_PATH set differently warns DB_PATH is ignored', () => {
    const w = rel({ DATABASE_PATH: '/data/prod.db', DB_PATH: '/data/other.db' });
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('DB_PATH');
    expect(rel({ DATABASE_PATH: '/data/prod.db', DB_PATH: '/data/prod.db' })).toHaveLength(0);
  });
  it('knowledge DB sharing the app DB file warns', () => {
    expect(rel({ DATABASE_PATH: '/data/saas.db', KNOWLEDGE_DB_PATH: '/data/saas.db' }))
      .toHaveLength(1);
  });
  it('control-char junk warns as ignored; blank/valid stay silent', () => {
    expect(rel({ DATABASE_PATH: '/data/sa\nas.db' })).toHaveLength(1);
    expect(rel({})).toHaveLength(0);
    expect(rel({ DATABASE_PATH: '/data/saas.db' })).toHaveLength(0);
    // Blank = unset semantics: fall-through is correct, no warning.
    expect(rel({ DATABASE_PATH: '   ', DB_PATH: '/data/real.db' })).toHaveLength(0);
    expect(rel({ KNOWLEDGE_DB_PATH: '  ' })).toHaveLength(0);
    expect(rel({ DB_BACKUP_DIR: '   ' })).toHaveLength(0);
  });
});
