/**
 * Team 7 ops (2026-12-23 10:32): named in the 08:32 hunt.
 *
 * NODE_OPTIONS memory flags other than --max-old-space-size reached
 * all three children verbatim and defeat the bounded heap cap:
 * measured locally (Node 24) --max-old-space-size=64 alone gives a
 * 256 MB heap limit, but adding --max-heap-size=8192 gives 12352 MB
 * and --max-semi-space-size=512 gives 1600 MB — on the 512 MB
 * container the kernel OOM-killer is back in charge (SIGKILL, no
 * cleanup, proxy 502), exactly what the caps exist to prevent.
 * --stack-size similarly lets recursion consume real memory far
 * past the default before a catchable RangeError. Strip all three
 * from the NODE_OPTIONS children receive (other flags preserved,
 * exactly one bounded cap), and preflight-warn in production: the
 * supervisor itself still honours them (its CLI cap does not
 * neutralise --max-heap-size/--max-semi-space-size either).
 */
import { describe, it, expect, afterEach } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const startProd = require('../../../../scripts/start-prod.js');

describe('NODE_OPTIONS memory flags stripped for children', () => {
  const saved = process.env.NODE_OPTIONS;
  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = saved;
  });

  it('strips --max-heap-size / --max-semi-space-size / --stack-size (= form)', () => {
    process.env.NODE_OPTIONS =
      '--max-heap-size=8192 --trace-warnings --max-semi-space-size=512 --stack-size=1048576';
    const opts = startProd.heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
    expect(opts).not.toMatch(/--max-heap-size/);
    expect(opts).not.toMatch(/--max-semi-space-size/);
    expect(opts).not.toMatch(/--stack-size/);
    expect(opts).not.toContain('8192');
    expect(opts).toContain('--trace-warnings');
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
  });

  it('strips space-separated forms without eating the next flag', () => {
    process.env.NODE_OPTIONS =
      '--max-heap-size 8192 --max-semi-space-size 512 --stack-size 1048576 --trace-warnings';
    const opts = startProd.heapCapOptions('BURFLOW_ORCHESTRATOR_HEAP_MB', 128);
    expect(opts).not.toMatch(/--max-heap-size|--max-semi-space-size|--stack-size/);
    expect(opts).not.toContain('8192');
    expect(opts).not.toContain('1048576');
    expect(opts).toContain('--trace-warnings');
    expect(opts).toContain('--max-old-space-size=128');
  });

  it('preflight warns on memory flags in production NODE_OPTIONS, value never echoed', () => {
    for (const flag of ['--max-heap-size=8192', '--max-semi-space-size=512', '--stack-size=1048576']) {
      const warnings = validateEnv({
        NODE_ENV: 'production',
        NODE_OPTIONS: flag,
      }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).not.toContain('8192');
      expect(warnings[0]).not.toContain('1048576');
    }
  });

  it('no NODE_OPTIONS warning for benign flags or outside production', () => {
    const benign = validateEnv({
      NODE_ENV: 'production',
      NODE_OPTIONS: '--trace-warnings --max-old-space-size=256',
    }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
    expect(benign).toHaveLength(0);
    const dev = validateEnv({ NODE_ENV: 'development', NODE_OPTIONS: '--max-heap-size=8192' }).warnings.filter(
      (w: string) => w.startsWith('NODE_OPTIONS:'),
    );
    expect(dev).toHaveLength(0);
  });
});
