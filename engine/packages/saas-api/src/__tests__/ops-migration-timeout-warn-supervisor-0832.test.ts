/**
 * Team 7 ops (2026-12-23 08:32): named in the 06:32 hunt.
 *
 * 1. BURFLOW_MIGRATION_TIMEOUT_MS invalid silently fell back to the
 *    240s default — an extra-zero typo (2400000) or seconds-thinking
 *    (240) left no trace in boot logs, same silently-ignored class
 *    as the heap overrides fixed at 06:32. Also Number() parsing
 *    accepted shapes nobody typed ("1e5" = 100s, "0xEA60",
 *    "60000.0", "+60000"). Mirror heapCapOptions: decimal digits
 *    only, bounded 1000..900000, preflight warns (name + rule only,
 *    never the value), warning not error — boot continues bounded.
 *
 * 2. Supervisor process itself was uncapped: children get bounded
 *    heap caps, but `node scripts/start-prod.js` ran with Node's
 *    default heap limit (far above the 512 MB container), so the
 *    kernel OOM-killer could take the supervisor first and orphan
 *    both children holding port/DB. Cap it at 64 MB in both start
 *    commands (Render blueprint + Dockerfile); spawn() does not
 *    inherit execArgv, and heapCapOptions strips any NODE_OPTIONS
 *    cap for children, so this caps the supervisor only. CLI flag
 *    also wins over a NODE_OPTIONS cap for the supervisor itself.
 *
 * 3. NODE_OPTIONS flags other than the heap cap reached all three
 *    children verbatim. --inspect-brk there hangs every child
 *    waiting for a debugger (migration times out, services never
 *    listen, no startup bound); --inspect makes all three fight
 *    for one inspector port. Strip inspector/debug flags from the
 *    NODE_OPTIONS children receive (other flags preserved), and
 *    preflight-warn in production: the supervisor itself still
 *    honours them, and --inspect=0.0.0.0 is remote code execution
 *    for anyone who can reach the port.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const startProd = require('../../../../scripts/start-prod.js');

const KEY = 'BURFLOW_MIGRATION_TIMEOUT_MS';

function timeoutWarnings(env: Record<string, string>): string[] {
  return validateEnv(env).warnings.filter((w: string) => w.startsWith(`${KEY}:`));
}

describe('validateEnv migration-timeout warnings', () => {
  it('warns on invalid values, value never printed, warning not error', () => {
    for (const bad of ['2400000', '240', 'abc', '0', '-5', '900001', '999']) {
      const { errors } = validateEnv({ [KEY]: bad });
      expect(timeoutWarnings({ [KEY]: bad })).toHaveLength(1);
      expect(errors.some((e: string) => e.startsWith(`${KEY}:`))).toBe(false);
    }
    const joined = timeoutWarnings({ [KEY]: '2400000' }).join('\n');
    expect(joined).not.toContain('2400000');
    expect(joined).toMatch(/1000-900000|1000\.\.900000/);
  });

  it('warns on non-decimal shapes resolveMigrationTimeoutMs rejects', () => {
    for (const bad of ['1e5', '0xEA60', '60000.0', '+60000', '60s', '60_000']) {
      expect(timeoutWarnings({ [KEY]: bad })).toHaveLength(1);
    }
  });

  it('no warning for unset, blank, or valid in-bound values', () => {
    expect(timeoutWarnings({})).toHaveLength(0);
    expect(timeoutWarnings({ [KEY]: '   ' })).toHaveLength(0);
    expect(timeoutWarnings({ [KEY]: '60000' })).toHaveLength(0);
    expect(timeoutWarnings({ [KEY]: ' 240000 ' })).toHaveLength(0);
    expect(timeoutWarnings({ [KEY]: '1000' })).toHaveLength(0);
    expect(timeoutWarnings({ [KEY]: '900000' })).toHaveLength(0);
  });
});

describe('resolveMigrationTimeoutMs decimal-only', () => {
  it('honours plain decimal in-bound values', () => {
    expect(startProd.resolveMigrationTimeoutMs('60000')).toBe(60_000);
    expect(startProd.resolveMigrationTimeoutMs(' 60000 ')).toBe(60_000);
    expect(startProd.resolveMigrationTimeoutMs('1000')).toBe(1_000);
    expect(startProd.resolveMigrationTimeoutMs('900000')).toBe(900_000);
  });

  it('non-decimal / out-of-bound shapes fall back to bounded default', () => {
    for (const bad of ['1e5', '0xEA60', '60000.0', '+60000', '2400000', '240', '', undefined]) {
      expect(startProd.resolveMigrationTimeoutMs(bad)).toBe(startProd.MIGRATION_TIMEOUT_MS);
    }
  });
});

describe('supervisor heap cap in start commands', () => {
  const repoRoot = path.join(__dirname, '..', '..', '..', '..', '..');

  it('Render blueprint caps the supervisor at 64 MB', () => {
    const renderYaml = fs.readFileSync(path.join(repoRoot, 'render.yaml'), 'utf8');
    expect(renderYaml).toMatch(
      /startCommand:\s*node --max-old-space-size=64 scripts\/start-prod\.js/,
    );
  });

  it('Dockerfile caps the supervisor at 64 MB', () => {
    const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(
      /CMD \["node", "--max-old-space-size=64", "scripts\/start-prod\.js"\]/,
    );
  });
});

describe('NODE_OPTIONS inspector flags stripped for children', () => {
  const saved = process.env.NODE_OPTIONS;
  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = saved;
  });

  it('strips --inspect / --inspect-brk / --inspect-port, keeps other flags + one cap', () => {
    process.env.NODE_OPTIONS =
      '--inspect-brk=9229 --trace-warnings --inspect=0.0.0.0:9230 --inspect-port=9231';
    const opts = startProd.heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
    expect(opts).not.toMatch(/--inspect/);
    expect(opts).toContain('--trace-warnings');
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
  });

  it('strips bare and space-separated inspector flags', () => {
    process.env.NODE_OPTIONS = '--inspect --inspect-brk 9229 --trace-warnings';
    const opts = startProd.heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
    expect(opts).not.toMatch(/--inspect/);
    expect(opts).not.toContain('9229');
    expect(opts).toContain('--trace-warnings');
  });

  it('preflight warns on inspector flags in production NODE_OPTIONS', () => {
    const warnings = validateEnv({
      NODE_ENV: 'production',
      NODE_OPTIONS: '--inspect=0.0.0.0:9229',
    }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
    expect(warnings).toHaveLength(1);
    // Rule only — the value (host/port) is never echoed.
    expect(warnings[0]).not.toContain('0.0.0.0');
    expect(warnings[0]).not.toContain('9229');
  });

  it('no NODE_OPTIONS warning for benign flags or outside production', () => {
    const benign = validateEnv({
      NODE_ENV: 'production',
      NODE_OPTIONS: '--trace-warnings --max-old-space-size=256',
    }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
    expect(benign).toHaveLength(0);
    const dev = validateEnv({ NODE_ENV: 'development', NODE_OPTIONS: '--inspect' }).warnings.filter(
      (w: string) => w.startsWith('NODE_OPTIONS:'),
    );
    expect(dev).toHaveLength(0);
  });
});
