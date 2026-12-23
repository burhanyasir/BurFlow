/**
 * Team 7 ops (2026-12-23 14:32): named in the 12:32 hunt
 * (remaining NODE_OPTIONS flags reaching every child verbatim).
 *
 * Measured locally (Node 24, dummy values only):
 * - --tls-keylog=<file> writes TLS session key material to disk on
 *   every outbound TLS connection (DB / LLM / Resend) — anyone with
 *   the file + a packet capture decrypts that traffic. Same
 *   secret-on-disk class as the 12:32 diagnostic-report fix.
 *   --tls-min-v1.0 / --tls-max-v1.2 / --tls-cipher-list / --openssl-config
 *   likewise silently downgrade/reconfigure outbound TLS.
 * - --insecure-http-parser / --http-parser=legacy weaken HTTP
 *   request parsing on the public API child (smuggling class).
 * - --unhandled-rejections=none: measured — a rejected promise
 *   that crashes the process by default (exit 1) is silently
 *   swallowed (exit 0, "survived"). In a child that means async
 *   failures vanish, requests hang, and the supervisor never
 *   restarts anything because nothing died.
 * - --watch in NODE_OPTIONS: measured — the watcher spawns the
 *   script, the script inherits NODE_OPTIONS and becomes a watcher
 *   itself (4 srv.js processes in 2s, port never answered).
 *   Recursive watcher spawn instead of a listening service.
 * - --permission: measured ERR_ACCESS_DENIED for child_process
 *   and fs writes — children could not write data/logs or spawn.
 * - --max-http-header-size=<huge> removes the 16 KB default header
 *   bound: per-connection header memory DoS on a 512 MB instance.
 * - --trace-events-enabled / --perf-basic-prof / --trace-promises /
 *   --redirect-warnings write trace/perf files or flood logs
 *   (measured node_trace.*.log + /tmp/perf-<pid>.map created).
 * Strip all of these from the NODE_OPTIONS children receive
 * (--trace-warnings / --use-system-ca / preload flags preserved,
 * exactly one bounded cap), and preflight-warn in production:
 * the supervisor itself still honours them.
 */
import { describe, it, expect, afterEach } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const startProd = require('../../../../scripts/start-prod.js');

const RUNTIME =
  /--(?:tls-keylog|tls-cipher-list|tls-(?:min|max)-|openssl-config|enable-fips|force-fips|insecure-http-parser|http-parser|unhandled-rejections|watch|permission|allow-|max-http-header-size|trace-(?:events|event-|promises|uncaught|sigint|exit)|perf-|redirect-warnings|secure-heap)/;

describe('NODE_OPTIONS runtime/security flags stripped for children', () => {
  const saved = process.env.NODE_OPTIONS;
  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = saved;
  });

  it('strips TLS keylog/downgrade and HTTP-parser flags, keeps benign flags', () => {
    process.env.NODE_OPTIONS =
      '--tls-keylog=/tmp/keys.log --tls-min-v1.0 --tls-max-v1.2 ' +
      '--tls-cipher-list=HIGH --openssl-config=/tmp/o.cnf ' +
      '--insecure-http-parser --http-parser=legacy --trace-warnings --use-system-ca';
    const opts = startProd.heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
    expect(opts).not.toMatch(RUNTIME);
    expect(opts).not.toContain('/tmp/keys.log');
    expect(opts).not.toContain('/tmp/o.cnf');
    expect(opts).toContain('--trace-warnings');
    expect(opts).toContain('--use-system-ca');
    expect(opts.match(/--max-old-space-size/g)).toHaveLength(1);
    expect(opts).toContain('--max-old-space-size=320');
  });

  it('strips watch/permission/unhandled-rejections/header-size/trace-file flags, space forms without eating the next flag', () => {
    process.env.NODE_OPTIONS =
      '--watch --watch-path /tmp/x --permission --allow-fs-read=/tmp/x ' +
      '--unhandled-rejections=none --max-http-header-size=999999999 ' +
      '--trace-events-enabled --perf-basic-prof --trace-promises ' +
      '--redirect-warnings /tmp/w.log --secure-heap=1024 --trace-warnings';
    const opts = startProd.heapCapOptions('BURFLOW_ORCHESTRATOR_HEAP_MB', 128);
    expect(opts).not.toMatch(RUNTIME);
    expect(opts).not.toContain('/tmp/x');
    expect(opts).not.toContain('/tmp/w.log');
    expect(opts).toContain('--trace-warnings');
    expect(opts).toContain('--max-old-space-size=128');
  });

  it('preflight warns on runtime flags in production NODE_OPTIONS, value never echoed', () => {
    for (const flag of [
      '--tls-keylog=/tmp/secretpath',
      '--unhandled-rejections=none',
      '--watch',
      '--insecure-http-parser',
    ]) {
      const warnings = validateEnv({
        NODE_ENV: 'production',
        NODE_OPTIONS: flag,
      }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).not.toContain('secretpath');
    }
  });

  it('preflight warns when LLM_API_KEY missing in production (orchestrator split-brain), not when set', () => {
    const missing = validateEnv({ NODE_ENV: 'production' }).warnings.filter((w: string) =>
      w.startsWith('LLM_API_KEY:'),
    );
    expect(missing).toHaveLength(1);
    const present = validateEnv({
      NODE_ENV: 'production',
      LLM_API_KEY: 'dummy-not-a-real-key',
    }).warnings.filter((w: string) => w.startsWith('LLM_API_KEY:'));
    expect(present).toHaveLength(0);
    const dev = validateEnv({ NODE_ENV: 'development' }).warnings.filter((w: string) => w.startsWith('LLM_API_KEY:'));
    expect(dev).toHaveLength(0);
  });

  it('no NODE_OPTIONS warning for benign flags or outside production', () => {
    const benign = validateEnv({
      NODE_ENV: 'production',
      NODE_OPTIONS: '--trace-warnings --use-system-ca --max-old-space-size=256',
    }).warnings.filter((w: string) => w.startsWith('NODE_OPTIONS:'));
    expect(benign).toHaveLength(0);
    const dev = validateEnv({ NODE_ENV: 'development', NODE_OPTIONS: '--tls-keylog=/tmp/k.log' }).warnings.filter(
      (w: string) => w.startsWith('NODE_OPTIONS:'),
    );
    expect(dev).toHaveLength(0);
  });
});
