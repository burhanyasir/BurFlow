/**
 * Team 7 ops (2026-12-23 06:32): heap-override visibility +
 * migration-child NODE_OPTIONS, named in the 04:32 hunt.
 *
 * 1. heapCapOptions (04:32) falls back to the safe default on an
 *    invalid BURFLOW_*_HEAP_MB, but silently: an extra-zero typo
 *    (32000) or junk value left no trace in boot logs, so the
 *    operator believes their cap is live when the default is.
 *    Preflight must warn (name + rule only, never the value),
 *    same silently-ignored class as EMAIL_REPLY_TO. Warning, not
 *    error: boot continues on the safe default.
 *
 * 2. runMigration spawned the migration child with raw
 *    process.env, so it inherited NODE_OPTIONS verbatim while
 *    both services get exactly one bounded cap (existing cap
 *    stripped, BURFLOW_*_HEAP_MB applied). A small NODE_OPTIONS
 *    cap set for experiments was ignored by the services but
 *    could OOM-abort migration before anything listened
 *    (boot abort loop); a huge one defeated OOM protection
 *    during migration (kernel kill while holding the advisory
 *    lock). Migration must get the same treatment: exactly one
 *    bounded cap, BURFLOW_MIGRATION_HEAP_MB override, other
 *    NODE_OPTIONS flags preserved.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const { runMigration } = require('../../../../scripts/start-prod.js');

const HEAP_KEYS = [
  'BURFLOW_SAAS_HEAP_MB',
  'BURFLOW_ORCHESTRATOR_HEAP_MB',
  'BURFLOW_MIGRATION_HEAP_MB',
];

function heapWarnings(env: Record<string, string>): string[] {
  return validateEnv(env).warnings.filter((w: string) =>
    HEAP_KEYS.some((k) => w.startsWith(`${k}:`)),
  );
}

describe('validateEnv heap-override warnings', () => {
  it('warns on invalid values for all three heap overrides, value never printed', () => {
    const warnings = heapWarnings({
      BURFLOW_SAAS_HEAP_MB: '32000',
      BURFLOW_ORCHESTRATOR_HEAP_MB: 'abc',
      BURFLOW_MIGRATION_HEAP_MB: '32',
    });
    expect(warnings).toHaveLength(3);
    for (const key of HEAP_KEYS) {
      expect(warnings.some((w) => w.startsWith(`${key}:`))).toBe(true);
    }
    const joined = warnings.join('\n');
    expect(joined).not.toContain('32000');
    expect(joined).not.toContain('abc');
    expect(joined).toMatch(/64-4096|64\.\.4096/);
  });

  it('warns on non-decimal / out-of-bound shapes heapCapOptions rejects', () => {
    for (const bad of ['0x200', '256MB', '320.5', '-128', '63', '4097', '+320']) {
      expect(heapWarnings({ BURFLOW_SAAS_HEAP_MB: bad })).toHaveLength(1);
    }
  });

  it('no warning for unset, blank, or valid in-bound values', () => {
    expect(heapWarnings({})).toHaveLength(0);
    expect(heapWarnings({ BURFLOW_SAAS_HEAP_MB: '   ' })).toHaveLength(0);
    expect(heapWarnings({
      BURFLOW_SAAS_HEAP_MB: '320',
      BURFLOW_ORCHESTRATOR_HEAP_MB: ' 128 ',
      BURFLOW_MIGRATION_HEAP_MB: '4096',
    })).toHaveLength(0);
    expect(heapWarnings({ BURFLOW_SAAS_HEAP_MB: '64' })).toHaveLength(0);
  });

  it('invalid heap value is a warning, not an error (safe default boots)', () => {
    const { errors } = validateEnv({ BURFLOW_SAAS_HEAP_MB: '32000' });
    expect(errors.some((e: string) => e.startsWith('BURFLOW_SAAS_HEAP_MB:'))).toBe(false);
  });
});

describe('migration child NODE_OPTIONS', () => {
  const saved: Record<string, string | undefined> = {};
  afterEach(() => {
    for (const key of ['NODE_OPTIONS', 'BURFLOW_MIGRATION_HEAP_MB', 'MIG_TEST_OUT']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  async function migrationNodeOptions(): Promise<string> {
    for (const key of ['NODE_OPTIONS', 'BURFLOW_MIGRATION_HEAP_MB', 'MIG_TEST_OUT']) {
      saved[key] = process.env[key];
    }
    const out = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'mig-heap-')),
      'node-options.txt',
    );
    process.env.MIG_TEST_OUT = out;
    await runMigration({
      command: process.execPath,
      args: [
        '-e',
        "require('fs').writeFileSync(process.env.MIG_TEST_OUT, process.env.NODE_OPTIONS || '')",
      ],
      timeoutMs: 15_000,
    });
    return fs.readFileSync(out, 'utf8');
  }

  it('raw NODE_OPTIONS cap is replaced by exactly one bounded default cap', async () => {
    process.env.NODE_OPTIONS = '--max-old-space-size=64 --trace-warnings';
    delete process.env.BURFLOW_MIGRATION_HEAP_MB;
    const opts = await migrationNodeOptions();
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
    expect(opts).toContain('--trace-warnings');
  });

  it('BURFLOW_MIGRATION_HEAP_MB override honoured, invalid falls back to default', async () => {
    delete process.env.NODE_OPTIONS;
    process.env.BURFLOW_MIGRATION_HEAP_MB = '192';
    expect(await migrationNodeOptions()).toContain('--max-old-space-size=192');
    process.env.BURFLOW_MIGRATION_HEAP_MB = '99999';
    expect(await migrationNodeOptions()).toContain('--max-old-space-size=320');
  });
});
