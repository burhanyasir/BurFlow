/**
 * Team 7 ops (2026-12-23 04:32): preflight/heap failure modes named
 * in the 02:32 hunt.
 *
 * 1. runEnvPreflight caught a require()/validateEnv() throw and
 *    returned true (continue) unconditionally — even with
 *    VALIDATE_ENV_STRICT=true, where the operator explicitly asked
 *    for abort-on-bad-env. A broken preflight (missing file, syntax
 *    error in a future edit, validator crash on an odd env shape)
 *    silently disabled the strict gate and booted anyway. Strict
 *    must fail closed; warn-only mode keeps warn-continue so a
 *    broken preflight cannot crash-loop the live service. A
 *    malformed validator result (undefined / non-array findings)
 *    must take the same path instead of throwing out of main().
 *
 * 2. heapCapOptions accepted any integer >= 64 with no upper bound
 *    and Number() parsing: a typo like BURFLOW_SAAS_HEAP_MB=32000
 *    (extra zero) or 999999 defeated the cap entirely and restored
 *    kernel-OOM-killer behaviour on the 512 MB instance; hex
 *    ("0x200") parsed as a valid cap nobody typed. Invalid values
 *    must fall back to the safe default, decimal digits only.
 *    Also, an existing --max-old-space-size in NODE_OPTIONS was
 *    kept and silently overridden by the appended cap (Node: last
 *    flag wins, verified) — exactly one cap must reach the child,
 *    the BURFLOW_*_HEAP_MB one.
 */
import { describe, it, expect, afterEach } from 'vitest';

const { runEnvPreflight, heapCapOptions } = require('../../../../scripts/start-prod.js');

const throwing = () => {
  throw new Error('validate-env exploded');
};

// runEnvPreflight requires ./validate-env at call time, so poisoning
// that module's cache entry simulates a broken preflight on disk.
const validateEnvPath = require.resolve('../../../../scripts/validate-env.js');
const originalValidateEnvModule = require.cache[validateEnvPath];
function withValidator(validateEnv: any, fn: () => void) {
  require.cache[validateEnvPath] = { exports: { validateEnv } } as any;
  try {
    fn();
  } finally {
    if (originalValidateEnvModule) require.cache[validateEnvPath] = originalValidateEnvModule;
    else delete require.cache[validateEnvPath];
  }
}

describe('runEnvPreflight failure modes', () => {
  it('validator throw + VALIDATE_ENV_STRICT=true aborts startup (fail closed)', () => {
    const lines: string[] = [];
    let ok: boolean;
    withValidator(throwing, () => {
      ok = runEnvPreflight({ VALIDATE_ENV_STRICT: 'true' }, (level: string, msg: string) =>
        lines.push(`${level} ${msg}`),
      );
    });
    expect(ok).toBe(false);
    expect(lines.join('\n')).toMatch(/VALIDATE_ENV_STRICT/);
  });

  it('validator throw without strict still warn-continues (no crash-loop)', () => {
    let ok: boolean;
    withValidator(throwing, () => { ok = runEnvPreflight({}, () => {}); });
    expect(ok).toBe(true);
  });

  it('malformed validator result takes the same path, never throws', () => {
    for (const bad of [undefined, null, {}, { errors: 'x', warnings: [] }, { errors: [], warnings: null }]) {
      withValidator(() => bad, () => {
        expect(runEnvPreflight({ VALIDATE_ENV_STRICT: 'true' }, () => {})).toBe(false);
        expect(runEnvPreflight({}, () => {})).toBe(true);
      });
    }
  });

  it('non-exact strict value (" true ") does not fail closed, matching validate-env', () => {
    withValidator(throwing, () => {
      expect(runEnvPreflight({ VALIDATE_ENV_STRICT: ' true ' }, () => {})).toBe(true);
    });
  });
});

describe('heapCapOptions wrong-value behaviour', () => {
  afterEach(() => {
    delete process.env.BURFLOW_TEST_HEAP_MB;
    delete process.env.NODE_OPTIONS;
  });

  it('absurd override (extra-zero typo) falls back to the safe default', () => {
    for (const bad of ['32000', '999999', '4097']) {
      process.env.BURFLOW_TEST_HEAP_MB = bad;
      expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 320)).toContain('--max-old-space-size=320');
    }
  });

  it('sane overrides still honoured, bounds inclusive', () => {
    process.env.BURFLOW_TEST_HEAP_MB = '64';
    expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 320)).toContain('--max-old-space-size=64');
    process.env.BURFLOW_TEST_HEAP_MB = '4096';
    expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 320)).toContain('--max-old-space-size=4096');
    process.env.BURFLOW_TEST_HEAP_MB = ' 256 ';
    expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 320)).toContain('--max-old-space-size=256');
  });

  it('non-decimal / junk values fall back to default', () => {
    for (const bad of ['0x200', '256MB', '320.5', '-128', '63', 'abc', '']) {
      process.env.BURFLOW_TEST_HEAP_MB = bad;
      expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 128)).toContain('--max-old-space-size=128');
    }
  });

  it('existing NODE_OPTIONS heap cap is replaced, not silently overridden', () => {
    process.env.NODE_OPTIONS = '--max-old-space-size=64 --trace-warnings';
    const opts = heapCapOptions('BURFLOW_TEST_HEAP_MB', 320);
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
    expect(opts).toContain('--trace-warnings');
    process.env.NODE_OPTIONS = '--max-old-space-size 64';
    const opts2 = heapCapOptions('BURFLOW_TEST_HEAP_MB', 320);
    expect(opts2.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts2).toContain('--max-old-space-size=320');
  });
});
