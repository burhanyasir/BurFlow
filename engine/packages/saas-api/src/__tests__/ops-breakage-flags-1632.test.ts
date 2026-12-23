/**
 * Team 7 ops (2026-12-23 16:32): named in the 14:32 hunt
 * (NODE_OPTIONS breakage flags reaching every child verbatim).
 *
 * Measured locally (Node 24, dummy values only):
 * - --throw-deprecation: a deprecated API call that normally warns
 *   and continues (new Buffer(3), DEP0005) throws instead — any
 *   dependency still touching a deprecated API crashes the child
 *   on that code path, supervisor restart loop.
 * - --disable-proto=throw: plain `o.__proto__ = {...}` throws
 *   "Accessing Object.prototype.__proto__ has been disallowed";
 *   =delete silently drops the assignment (x undefined, prototype
 *   unchanged) — merge/extend code in dependencies breaks or
 *   silently misbehaves either way.
 * - --frozen-intrinsics: Object.prototype/Array.prototype frozen;
 *   strict-mode `Array.prototype.helper = ...` throws TypeError
 *   "object is not extensible" — polyfill/prototype-extension code
 *   in dependencies crashes at load.
 * - --conditions=development (and space form): package "exports"
 *   condition resolution picks the development build of a dummy
 *   package instead of production/default — children would load
 *   dev builds (larger, slower, dev-only code paths) in prod.
 * Strip all of these from the NODE_OPTIONS children receive
 * (--trace-warnings / --use-system-ca / preload flags preserved,
 * exactly one bounded cap), and preflight-warn in production:
 * the supervisor itself still honours them.
 */
import { describe, it, expect, afterEach } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const startProd = require('../../../../scripts/start-prod.js');

const BREAKAGE =
  /--(?:throw-deprecation|disable-proto|frozen-intrinsics|conditions)/;

describe('NODE_OPTIONS breakage flags stripped for children', () => {
  const saved = process.env.NODE_OPTIONS;
  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = saved;
  });

  it('strips throw-deprecation/disable-proto/frozen-intrinsics/conditions, keeps benign flags', () => {
    process.env.NODE_OPTIONS =
      '--throw-deprecation --disable-proto=throw --frozen-intrinsics ' +
      '--conditions=development --trace-warnings --use-system-ca';
    const opts = startProd.heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
    expect(opts).not.toMatch(BREAKAGE);
    expect(opts).not.toContain('development');
    expect(opts).toContain('--trace-warnings');
    expect(opts).toContain('--use-system-ca');
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
  });

  it('strips space forms without eating the next flag', () => {
    process.env.NODE_OPTIONS =
      '--disable-proto delete --conditions development --trace-warnings';
    const opts = startProd.heapCapOptions('BURFLOW_ORCHESTRATOR_HEAP_MB', 128);
    expect(opts).not.toMatch(BREAKAGE);
    expect(opts).not.toContain('delete');
    expect(opts).not.toContain('development');
    expect(opts).toContain('--trace-warnings');
    expect(opts).toContain('--max-old-space-size=128');
  });

  it('preflight warns on breakage flags in production NODE_OPTIONS, value never echoed', () => {
    for (const flag of [
      '--throw-deprecation',
      '--disable-proto=throw',
      '--frozen-intrinsics',
      '--conditions=secretcondition',
    ]) {
      const warnings = validateEnv({
        NODE_ENV: 'production',
        NODE_OPTIONS: flag,
      }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).not.toContain('secretcondition');
    }
  });

  it('no NODE_OPTIONS warning for benign flags or outside production', () => {
    const benign = validateEnv({
      NODE_ENV: 'production',
      NODE_OPTIONS: '--trace-warnings --use-system-ca --max-old-space-size=256',
    }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
    expect(benign).toHaveLength(0);
    const dev = validateEnv({ NODE_ENV: 'development', NODE_OPTIONS: '--throw-deprecation' }).warnings.filter(
      (w: string) => w.startsWith('NODE_OPTIONS:'),
    );
    expect(dev).toHaveLength(0);
  });
});
