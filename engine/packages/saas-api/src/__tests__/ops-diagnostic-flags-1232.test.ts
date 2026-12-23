/**
 * Team 7 ops (2026-12-23 12:32): named in the 10:32 hunt
 * (--abort-on-uncaught-exception / --cpu-prof / --heap-prof /
 * --trace-* in NODE_OPTIONS reaching every child verbatim).
 *
 * Measured locally (Node 24, dummy env value only):
 * - --report-uncaught-exception writes a diagnostic report JSON to
 *   disk that CONTAINS environment variable values verbatim — every
 *   secret in the container env, plaintext at rest, on any uncaught
 *   exception (and --report-on-signal/-on-fatalerror on signal /
 *   fatal error). Heap snapshots (--heapsnapshot-*) likewise dump
 *   heap strings, and --abort-on-uncaught-exception can core-dump
 *   process memory (and aborts the supervisor past its graceful
 *   child shutdown, orphaning children holding port/DB).
 * - --cpu-prof / --heap-prof write a profile file on EVERY exit,
 *   even a trivial one — supervisor + 3 children, every restart,
 *   unbounded accumulation on the container disk, plus sampling
 *   overhead on a 512 MB instance.
 * - --trace-env prints one log line per env access (names only,
 *   measured — no values) and --trace-tls prints TLS packet trace:
 *   log flood in production.
 * Strip all of these from the NODE_OPTIONS children receive (other
 * flags such as --trace-warnings preserved, exactly one bounded
 * cap), and preflight-warn in production: the supervisor itself
 * still honours them.
 */
import { describe, it, expect, afterEach } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const startProd = require('../../../../scripts/start-prod.js');

const DIAGNOSTIC =
  /--(?:abort-on-uncaught-exception|cpu-prof|heap-prof|heapsnapshot-|report-|diagnostic-dir|trace-env|trace-tls)/;

describe('NODE_OPTIONS diagnostic/profiling flags stripped for children', () => {
  const saved = process.env.NODE_OPTIONS;
  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = saved;
  });

  it('strips report/heapsnapshot/abort flags that dump env values or memory to disk', () => {
    process.env.NODE_OPTIONS =
      '--report-uncaught-exception --report-on-signal --report-signal=SIGUSR2 ' +
      '--report-directory=/tmp/x --heapsnapshot-near-heap-limit=2 ' +
      '--heapsnapshot-signal=SIGUSR2 --abort-on-uncaught-exception --trace-warnings';
    const opts = startProd.heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
    expect(opts).not.toMatch(DIAGNOSTIC);
    expect(opts).not.toContain('SIGUSR2');
    expect(opts).not.toContain('/tmp/x');
    expect(opts).toContain('--trace-warnings');
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
  });

  it('strips profiler and trace-env/trace-tls flags, space forms without eating the next flag', () => {
    process.env.NODE_OPTIONS =
      '--cpu-prof --cpu-prof-dir /tmp/x --cpu-prof-interval=100 --heap-prof ' +
      '--heap-prof-dir=/tmp/x --diagnostic-dir=/tmp/x --trace-env ' +
      '--trace-env-js-stack --trace-tls --trace-warnings';
    const opts = startProd.heapCapOptions('BURFLOW_ORCHESTRATOR_HEAP_MB', 128);
    expect(opts).not.toMatch(DIAGNOSTIC);
    expect(opts).not.toContain('/tmp/x');
    expect(opts).toContain('--trace-warnings');
    expect(opts).toContain('--max-old-space-size=128');
  });

  it('preflight warns on diagnostic flags in production NODE_OPTIONS, value never echoed', () => {
    for (const flag of [
      '--report-uncaught-exception',
      '--cpu-prof-dir=/tmp/secretpath',
      '--abort-on-uncaught-exception',
      '--trace-env',
    ]) {
      const warnings = validateEnv({
        NODE_ENV: 'production',
        NODE_OPTIONS: flag,
      }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).not.toContain('secretpath');
    }
  });

  it('no NODE_OPTIONS warning for benign flags or outside production', () => {
    const benign = validateEnv({
      NODE_ENV: 'production',
      NODE_OPTIONS: '--trace-warnings --max-old-space-size=256',
    }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
    expect(benign).toHaveLength(0);
    const dev = validateEnv({ NODE_ENV: 'development', NODE_OPTIONS: '--report-uncaught-exception' }).warnings.filter(
      (w: string) => w.startsWith('NODE_OPTIONS:'),
    );
    expect(dev).toHaveLength(0);
  });
});
