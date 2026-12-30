'use strict';

/**
 * Production supervisor for Render deployment.
 *
 * Runs:
 *  1. Database migration (node scripts/db-migrate.js) — exits non-zero on failure.
 *  2. Pipeline orchestrator (PORT=3456) and SaaS API (Render-injected PORT) as
 *     child processes, each reusing their own startup + shutdown mechanisms.
 *
 * Forwards SIGTERM/SIGINT to children. If the SaaS API dies, terminates
 * the orchestrator and exits non-zero so Render restarts the container.
 * If only the orchestrator dies, restarts just that child (bounded):
 * it is an internal worker, and killing the API for its crash turned
 * a background failure into visitor-facing proxy 502s.
 */

const { spawn } = require('child_process');
const path = require('path');

// ---------------------------------------------------------------------------
// Paths (relative to engine/)
// ---------------------------------------------------------------------------

const ORCHESTRATOR_SCRIPT = path.join(__dirname, '..', 'packages', 'pipeline-orchestrator', 'dist', 'server.js');
const SAAS_API_SCRIPT = path.join(__dirname, '..', 'packages', 'saas-api', 'dist', 'index.js');
const MIGRATE_SCRIPT = path.join(__dirname, 'db-migrate.js');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const ORCHESTRATOR_PORT = '3456';

/**
 * PIPELINE_URL is read by exactly one child (saas-api sync-config /
 * sync-key / revoke-key) and every sync failure is swallowed there,
 * so a dashboard near-miss (wrong port, https, path suffix,
 * whitespace) silently stopped config/key sync — including revocation
 * of a deleted key's pipeline copy. The orchestrator port is pinned
 * above, so pin its origin for the saas-api child the same way both
 * PORTs are pinned; validate-env warns when the dashboard value
 * differs so it gets fixed instead of silently ignored.
 */
const PIPELINE_URL = `http://localhost:${ORCHESTRATOR_PORT}`;

/**
 * The SaaS API takes Render's $PORT; the orchestrator is pinned to 3456.
 * If $PORT is 3456 (or invalid) both children race for one socket and the
 * loser crash-loops while the supervisor reports a generic child death —
 * fail fast with the actual cause instead.
 */
function resolveSaasApiPort(rawPort) {
  // Digits-only, trimmed — the same rule validate-env and saas-api
  // index.ts (parseStrictEnvInt) apply. Number() also honoured
  // 0x1F90/8e3/+8080/8080.0, so preflight errored on values boot
  // accepted and a hex spelling of the orchestrator port reached
  // the collision throw below (ops 0832). Never echo the raw value.
  const port = (rawPort || '').trim() || '3000';
  const parsed = /^\d+$/.test(port) ? Number(port) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error('PORT must be a valid port number (1-65535)');
  }
  if (String(parsed) === ORCHESTRATOR_PORT) {
    throw new Error(
      `PORT=${ORCHESTRATOR_PORT} collides with the pipeline-orchestrator port; ` +
      'set PORT to a different value for the SaaS API',
    );
  }
  return String(parsed);
}

const SAAS_API_PORT = resolveSaasApiPort(process.env.PORT);
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Heap caps sized to the small instance (512 MB total): without them
// Node's default heap limit sits far above the container limit, so the
// kernel OOM-killer (SIGKILL, no cleanup, proxy 502) fires before GC
// pressure can save the process. Caps force GC first. Override per
// child when the instance size changes (e.g. a larger paid tier).
function heapCapOptions(envName, defaultMb) {
  // Decimal digits only, bounded both ways: Number() parsing let
  // "0x200" through as a cap nobody typed, and an unbounded override
  // (extra-zero typo, e.g. 32000) silently defeated the cap and
  // restored kernel-OOM-killer behaviour. Anything outside
  // 64..4096 MB falls back to the safe default, same as junk.
  const raw = (process.env[envName] || '').trim();
  const parsed = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  const mb = parsed >= 64 && parsed <= 4096 ? parsed : defaultMb;
  // Strip any --max-old-space-size already in NODE_OPTIONS: Node
  // honours the LAST occurrence, so keeping it would silently
  // override the operator's value with ours. Exactly one cap —
  // the BURFLOW_*_HEAP_MB one — must reach the child.
  const existing = (process.env.NODE_OPTIONS || '')
    .replace(/--max-old-space-size(?:=[^\s]*|\s+[^\s]+)?/g, ' ')
    // Strip inspector/debug flags too: verbatim inheritance meant
    // --inspect-brk hung every child waiting for a debugger
    // (migration times out, services never listen, no startup
    // bound) and --inspect made all three children fight for one
    // inspector port. The supervisor keeps its own (preflight
    // warns in production); children must never inherit them.
    // A following non-flag token is the flag's value; a following
    // --flag is not.
    .replace(/(?:^|\s)--(?:inspect(?:-brk|-port)?|debug(?:-brk)?)(?:=[^\s]*|\s+(?!--)\S+)?/g, ' ')
    // Strip the other memory flags too: they defeat the bounded
    // cap above. Measured (Node 24): --max-old-space-size=64 alone
    // is a 256 MB heap limit, but --max-heap-size=8192 alongside it
    // gives 12352 MB and --max-semi-space-size=512 gives 1600 MB —
    // kernel OOM-killer back in charge on the 512 MB container.
    // --stack-size lets recursion eat real memory far past the
    // default before a catchable RangeError. The supervisor keeps
    // its own (preflight warns in production).
    .replace(/(?:^|\s)--(?:max-heap-size|max-semi-space-size|stack-size)(?:=[^\s]*|\s+(?!--)\S+)?/g, ' ')
    // Strip diagnostic/profiling flags too: measured (Node 24,
    // dummy env value) a --report-uncaught-exception report JSON
    // contains environment variable values verbatim — every secret
    // in the container env plaintext on disk on any uncaught
    // exception (likewise --report-on-signal/-on-fatalerror), heap
    // snapshots dump heap strings, and --abort-on-uncaught-
    // exception can core-dump memory. --cpu-prof/--heap-prof write
    // a profile file on every exit (all three children, every
    // restart — unbounded disk growth + sampling overhead), and
    // --trace-env/--trace-tls flood production logs. The
    // supervisor keeps its own (preflight warns in production);
    // --trace-warnings and other benign flags are preserved.
    .replace(/(?:^|\s)--(?:abort-on-uncaught-exception|cpu-prof(?:-dir|-interval|-name)?|heap-prof(?:-dir|-interval|-name)?|heapsnapshot-(?:near-heap-limit|signal)|report-(?:uncaught-exception|on-fatalerror|on-signal|signal|directory|dir|filename|compact|exclude-network|exclude-env)|diagnostic-dir|trace-env(?:-js-stack|-native-stack)?|trace-tls)(?:=[^\s]*|\s+(?!--)\S+)?/g, ' ')
    // Strip runtime/security flags too (measured, Node 24):
    // --tls-keylog writes TLS session key material to disk on
    // every outbound connection (file + packet capture decrypts
    // DB/LLM/Resend traffic); --tls-min-*/--tls-max-*/
    // --tls-cipher-list/--openssl-config silently downgrade or
    // reconfigure outbound TLS; --insecure-http-parser and
    // --http-parser=legacy weaken public HTTP parsing;
    // --unhandled-rejections=none silently swallows rejections
    // that should crash the child (requests hang, supervisor
    // never restarts because nothing died); --watch makes the
    // child a watcher whose own child inherits NODE_OPTIONS and
    // watches again (recursive spawn, port never answers);
    // --permission denies children fs writes/spawn
    // (ERR_ACCESS_DENIED); --max-http-header-size=<huge> removes
    // the 16 KB header bound (per-connection memory DoS);
    // --trace-events-enabled/--perf-*/--trace-promises/
    // --redirect-warnings write trace/perf files or flood logs.
    // The supervisor keeps its own (preflight warns in
    // production); --trace-warnings, --use-system-ca and preload
    // flags (--require/--import, e.g. APM) are preserved.
    .replace(/(?:^|\s)--(?:tls-keylog|tls-cipher-list|tls-(?:min|max)-v1\.[0-3]|openssl-config|enable-fips|force-fips|insecure-http-parser|http-parser|unhandled-rejections|watch(?:-path|-preserve-output)?|permission(?:-audit)?|allow-(?:fs-read|fs-write|child-process|worker|wasi)|max-http-header-size|trace-(?:events-enabled|event-file-pattern|promises|uncaught|sigint|exit)|perf-(?:basic-prof|prof(?:-unwinding-info)?)|redirect-warnings|secure-heap(?:-min)?)(?:=[^\s]*|\s+(?!--)\S+)?/g, ' ')
    // Strip breakage flags too (measured, Node 24):
    // --throw-deprecation turns a warn-and-continue deprecated API
    // call in any dependency into a thrown crash (restart loop);
    // --disable-proto=throw throws on plain __proto__ assignment
    // and =delete silently drops it (merge/extend code breaks or
    // misbehaves); --frozen-intrinsics freezes Object/Array
    // prototypes so polyfill/prototype-extension code throws at
    // load; --conditions=development makes package "exports"
    // resolution load development builds instead of production.
    // The supervisor keeps its own (preflight warns in
    // production); benign flags are preserved.
    .replace(/(?:^|\s)--(?:throw-deprecation|disable-proto|frozen-intrinsics|conditions)(?:=[^\s]*|\s+(?!--)\S+)?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${existing ? `${existing} ` : ''}--max-old-space-size=${mb}`;
}
const SAAS_API_NODE_OPTIONS = heapCapOptions('BURFLOW_SAAS_HEAP_MB', 320);
const ORCHESTRATOR_NODE_OPTIONS = heapCapOptions('BURFLOW_ORCHESTRATOR_HEAP_MB', 128);

// Orchestrator child-restart budget: at most 5 restarts in any rolling
// 10-minute window, exponential backoff 1s..16s. Beyond that the
// failure is not transient — exit so Render restarts the container.
const ORCHESTRATOR_MAX_RESTARTS = 5;
const ORCHESTRATOR_RESTART_WINDOW_MS = 10 * 60 * 1000;
const orchestratorRestartTimes = [];

function orchestratorRestartDelayMs(now = Date.now()) {
  while (
    orchestratorRestartTimes.length > 0 &&
    now - orchestratorRestartTimes[0] > ORCHESTRATOR_RESTART_WINDOW_MS
  ) {
    orchestratorRestartTimes.shift();
  }
  if (orchestratorRestartTimes.length >= ORCHESTRATOR_MAX_RESTARTS) return null;
  const delay = Math.min(1000 * 2 ** orchestratorRestartTimes.length, 16_000);
  orchestratorRestartTimes.push(now);
  return delay;
}

// ---------------------------------------------------------------------------
// Logging (pino-compatible JSON to stderr)
// ---------------------------------------------------------------------------

function log(level, msg, extra) {
  const entry = { time: new Date().toISOString(), level, msg, ...extra };
  process.stderr.write(JSON.stringify(entry) + '\n');
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let shuttingDown = false;
let orchestrator = null;
let saasApi = null;
// Tracked so gracefulShutdown can terminate it: until migration
// finishes both services are null, and a SIGTERM in that window
// used to count zero children, exit 0 instantly, and orphan the
// migration child (still holding its DB connection / advisory
// lock into the next instance's boot).
let migrationChild = null;

// ---------------------------------------------------------------------------
// Child-process helpers
// ---------------------------------------------------------------------------

function spawnChild(label, command, args, env) {
  log('info', `Starting ${label}`, { command, args, env });

  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: false,
  });

  child.on('error', (err) => {
    log('error', `${label} failed to start`, { error: err.message, pid: child.pid });
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    if (signal) {
      log('error', `${label} exited by signal`, { signal, pid: child.pid });
    } else {
      log('error', `${label} exited unexpectedly`, { code, pid: child.pid });
    }
  });

  return child;
}

/**
 * True while the child process is actually alive. `child.killed` is
 * NOT this: Node sets it the moment kill() is called, while exitCode/
 * signalCode stay null until the exit event. The shutdown path used
 * `!child.killed` after sending SIGTERM, so it counted zero remaining
 * children and exited the supervisor immediately — children never
 * drained and the SIGKILL escalation guard could never fire.
 */
function isChildRunning(child) {
  // pid == null means spawn itself failed (or has not assigned a
  // pid): there is no process to signal or wait for, even though
  // exitCode/signalCode are still null in that window.
  return (
    !!child &&
    child.pid != null &&
    child.exitCode === null &&
    child.signalCode === null
  );
}

/**
 * Call handler(code, signal) exactly once when the child is dead
 * for good. 'exit' alone is not enough: when a child cannot be
 * spawned at all (execPath missing, EMFILE/ENOMEM/EAGAIN under
 * load) Node emits 'error' with child.pid === undefined and
 * 'close' — 'exit' may never fire. Both death paths listened
 * only to 'exit', so an orchestrator spawn failure never
 * restarted and a saas-api spawn failure never exited the
 * supervisor for Render to restart: supervisor alive, service
 * dead forever. An 'error' on a running child (pid present,
 * e.g. a failed kill) is NOT death and must not trigger a
 * duplicate restart beside the still-living child.
 */
function watchChildDeath(child, handler) {
  let fired = false;
  const fire = (code, signal) => {
    if (fired) return;
    fired = true;
    handler(code, signal);
  };
  child.on('exit', (code, signal) => fire(code, signal));
  child.on('error', () => {
    if (child.pid == null) fire(1, null);
  });
}

function killChild(child, label) {
  if (!isChildRunning(child)) return;
  try {
    child.kill('SIGTERM');
    log('info', `Sent SIGTERM to ${label}`, { pid: child.pid });
  } catch (err) {
    log('warn', `Failed to SIGTERM ${label}`, { error: err.message, pid: child.pid });
  }
}

function escalateToKill(child, label) {
  if (!isChildRunning(child)) return;
  try {
    child.kill('SIGKILL');
    log('warn', `Sent SIGKILL to ${label} after timeout`, { pid: child.pid });
  } catch (err) {
    log('error', `Failed to SIGKILL ${label}`, { error: err.message, pid: child.pid });
  }
}

/**
 * Child-death path: one service died for good, terminate the
 * sibling and exit so Render restarts the container. This used
 * to SIGTERM only and exit on a fixed 2s timer — a sibling that
 * ignores SIGTERM was never SIGKILL-escalated and its death was
 * never confirmed, so supervisor exit orphaned it holding its
 * port / DB connections into the next instance's boot (same
 * orphan class as the migration-timeout and shutdown fixes).
 * Now: SIGTERM, escalate to SIGKILL after a bounded grace, exit
 * only once death is confirmed (bounded confirm window, then
 * exit anyway so a missing exit event cannot hang the restart).
 * A sibling that obeys SIGTERM exits promptly on its exit event
 * instead of burning the old fixed 2s.
 */
function terminateSiblingAndExit(child, label, exitCode, options = {}) {
  // Own the exit: stops the sibling's own exit handler and the
  // orchestrator restart loop racing this path. A SIGTERM landing
  // meanwhile no-ops in gracefulShutdown — this path is already
  // terminating the sibling and exits bounded either way.
  shuttingDown = true;
  const rawExit = options.exit || ((code) => process.exit(code));
  let exited = false;
  const exit = (code) => {
    if (exited) return;
    exited = true;
    rawExit(code);
  };
  const graceMs = options.graceMs ?? 5_000;
  const confirmMs = options.confirmMs ?? 2_000;

  if (!isChildRunning(child)) {
    exit(exitCode);
    return;
  }

  let confirmTimer = null;
  const graceTimer = setTimeout(() => {
    escalateToKill(child, label);
    if (!isChildRunning(child)) {
      exit(exitCode);
      return;
    }
    confirmTimer = setTimeout(() => {
      log('warn', `${label} death unconfirmed after SIGKILL — exiting anyway`, {
        pid: child.pid,
      });
      exit(exitCode);
    }, confirmMs);
  }, graceMs);

  // Attach before signalling so a fast exit cannot be missed.
  child.on('exit', () => {
    clearTimeout(graceTimer);
    if (confirmTimer) clearTimeout(confirmTimer);
    exit(exitCode);
  });

  killChild(child, label);
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

// Overall bound on the migration child. Connect (15s) and the
// advisory-lock wait (120s, migrate-core) are bounded, but a hung
// query / dead DB socket mid-migration had NO bound: the API never
// listens, the supervisor never exits, Render never restarts —
// cold wake becomes infinite. 240s leaves room for the full lock
// wait plus the migration queries themselves. Override with
// BURFLOW_MIGRATION_TIMEOUT_MS; garbage/disabling values fall back
// to the bounded default, never to "no timeout". Decimal digits
// only, same as heapCapOptions: Number() parsing accepted shapes
// nobody typed ("1e5" = 100s, "0xEA60", "60000.0", "+60000").
// validate-env.js mirrors this and warns on invalid values, so an
// extra-zero typo no longer falls back silently.
const MIGRATION_TIMEOUT_MS = 240_000;
const MIGRATION_KILL_GRACE_MS = 10_000;

function resolveMigrationTimeoutMs(raw) {
  const value = String(raw ?? '').trim();
  const parsed = /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!(parsed >= 1000 && parsed <= 900_000)) {
    return MIGRATION_TIMEOUT_MS;
  }
  return parsed;
}

function runMigration(options = {}) {
  const command = options.command || process.execPath;
  const args = options.args || [MIGRATE_SCRIPT];
  const timeoutMs = options.timeoutMs ?? resolveMigrationTimeoutMs(process.env.BURFLOW_MIGRATION_TIMEOUT_MS);
  const killGraceMs = options.killGraceMs ?? MIGRATION_KILL_GRACE_MS;
  log('info', 'Running database migration', { script: MIGRATE_SCRIPT, timeoutMs });

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      // Same heap treatment as both services, not raw process.env:
      // verbatim NODE_OPTIONS meant a small cap set for experiments
      // was ignored by the services (stripped/replaced) but could
      // OOM-abort migration before anything listened, and a huge
      // one defeated OOM protection while holding the advisory
      // lock. Exactly one bounded cap reaches the child;
      // BURFLOW_MIGRATION_HEAP_MB overrides the 320 default
      // (migration runs alone, before the services start).
      env: { ...process.env, NODE_OPTIONS: heapCapOptions('BURFLOW_MIGRATION_HEAP_MB', 320) },
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: false,
    });
    migrationChild = child;

    let settled = false;
    let timedOut = false;
    let killTimer = null;
    let confirmTimer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (confirmTimer) clearTimeout(confirmTimer);
      fn(value);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      log('error', `Migration timed out after ${timeoutMs}ms — terminating migration child`, {
        pid: child.pid, timeoutMs,
      });
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      killTimer = setTimeout(() => {
        if (isChildRunning(child)) {
          log('error', 'Migration child ignored SIGTERM — sending SIGKILL', { pid: child.pid });
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }
      }, killGraceMs);
      // Do NOT reject yet: main() exits(1) the moment this rejects,
      // which would kill the SIGKILL escalation timer above and
      // orphan a SIGTERM-ignoring child still holding its DB
      // connection / advisory lock into the next instance's boot.
      // The exit handler rejects once the child is actually dead;
      // this confirm timer bounds that wait (grace + 2s) so a child
      // whose exit event never arrives still cannot hang boot.
      confirmTimer = setTimeout(() => {
        log('error', 'Migration child death unconfirmed after SIGKILL — rejecting anyway', {
          pid: child.pid,
        });
        finish(reject, new Error(`Migration timed out after ${timeoutMs}ms`));
      }, killGraceMs + 2_000);
    }, timeoutMs);

    child.on('error', (err) => {
      if (migrationChild === child) migrationChild = null;
      log('error', 'Migration process failed to start', { error: err.message });
      finish(reject, err);
    });

    child.on('exit', (code, signal) => {
      if (migrationChild === child) migrationChild = null;
      if (timedOut) {
        // Child confirmed dead — now main() may exit safely.
        finish(reject, new Error(`Migration timed out after ${timeoutMs}ms`));
        return;
      }
      if (code === 0) {
        log('info', 'Migration succeeded');
        finish(resolve, undefined);
      } else {
        const detail = signal ? `signal ${signal}` : `code ${code}`;
        log('error', `Migration failed (${detail})`, { code, signal });
        finish(reject, new Error(`Migration failed: ${detail}`));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Start both services
// ---------------------------------------------------------------------------

function spawnOrchestrator() {
  const child = spawnChild(
    'pipeline-orchestrator',
    process.execPath,
    [ORCHESTRATOR_SCRIPT],
    { PORT: ORCHESTRATOR_PORT, NODE_OPTIONS: ORCHESTRATOR_NODE_OPTIONS },
  );
  orchestrator = child;
  // watchChildDeath, not 'exit': a spawn failure emits no 'exit',
  // and must still consume restart budget / restart / give up.
  watchChildDeath(child, (code, signal) => {
    if (shuttingDown) return;
    const delay = orchestratorRestartDelayMs();
    if (delay === null) {
      log('error', 'Orchestrator died repeatedly — terminating saas-api and exiting', {
        code, signal, pid: child.pid,
        restartsInWindow: orchestratorRestartTimes.length,
      });
      terminateSiblingAndExit(saasApi, 'saas-api', 1);
      return;
    }
    // API stays up: chat keeps answering from its own knowledge path
    // while the internal worker restarts behind it.
    log('error', 'Orchestrator died — restarting it, saas-api stays up', {
      code, signal, pid: child.pid, restartInMs: delay,
    });
    setTimeout(() => { if (!shuttingDown) spawnOrchestrator(); }, delay);
  });
  return orchestrator;
}

function startServices() {
  // Pipeline orchestrator — always on port 3456
  spawnOrchestrator();

  // SaaS API — port from Render (injected as $PORT)
  const apiChild = spawnChild(
    'saas-api',
    process.execPath,
    [SAAS_API_SCRIPT],
    { PORT: SAAS_API_PORT, PIPELINE_URL, NODE_OPTIONS: SAAS_API_NODE_OPTIONS },
  );
  saasApi = apiChild;

  // --- SaaS API death handler (primary service) ---
  // watchChildDeath, not 'exit': a spawn failure emits no 'exit',
  // and must still terminate the sibling and exit for Render.
  watchChildDeath(apiChild, (code, signal) => {
    if (shuttingDown) return;
    log('error', 'SaaS API died — terminating orchestrator and exiting', { code, signal, pid: apiChild.pid });
    terminateSiblingAndExit(orchestrator, 'pipeline-orchestrator', code || 1);
  });

  log('info', 'Both services launched', {
    orchestratorPid: orchestrator.pid,
    saasApiPid: saasApi.pid,
    orchestratorPort: ORCHESTRATOR_PORT,
    saasApiPort: SAAS_API_PORT,
  });
}

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

function gracefulShutdown(signal, options = {}) {
  if (shuttingDown) return;
  shuttingDown = true;
  const rawExit = options.exit || ((code) => process.exit(code));
  // Escalation timer and last-child-exit can both fire; exit once.
  let exited = false;
  const exit = (code) => {
    if (exited) return;
    exited = true;
    rawExit(code);
  };
  const timeoutMs = options.timeoutMs ?? SHUTDOWN_TIMEOUT_MS;
  const confirmMs = options.confirmMs ?? 2_000;

  log('info', `Received ${signal} — shutting down`, {
    orchestratorPid: orchestrator?.pid,
    saasApiPid: saasApi?.pid,
    migrationPid: migrationChild?.pid,
  });

  // Attach exit listeners BEFORE signalling: a child that exits
  // between counting and listening would otherwise hang shutdown
  // until the force-kill timer. The migration child counts too:
  // SIGTERM mid-migration must terminate it, not orphan it.
  const children = [
    [migrationChild, 'db-migration'],
    [orchestrator, 'pipeline-orchestrator'],
    [saasApi, 'saas-api'],
  ].filter(([child]) => isChildRunning(child));

  if (children.length === 0) {
    log('info', 'All services already stopped');
    exit(0);
    return;
  }

  let remaining = children.length;
  let confirmTimer = null;
  // Exit-code honesty (ops 0453): the supervisor's exit is the
  // container's exit, so a shutdown that did not drain must not
  // report the clean-stop 0 — that masked saas-api's crash-during-
  // drain exit 1 (ops 0353) and every SIGKILL escalation. Failure:
  // non-zero child exit, death by a signal other than the SIGTERM
  // we sent (migration child has no handler; dying by it is the
  // platform stop, not a crash), escalation needed, or death
  // unconfirmed. Clean drain stays 0.
  let drainFailed = false;
  const timer = setTimeout(() => {
    drainFailed = true;
    for (const [child, label] of children) escalateToKill(child, label);
    if (remaining <= 0) {
      exit(1);
      return;
    }
    // Do NOT exit yet: SIGKILL sent is not child dead. Exiting in
    // the same tick orphans a still-dying child, which can hold
    // its port / DB connections into the next instance's boot.
    // The exit handlers below exit once every death is confirmed;
    // this timer bounds that wait so a child whose exit event
    // never arrives cannot hang shutdown past the platform's own
    // kill window.
    confirmTimer = setTimeout(() => {
      log('error', 'Shutdown child death unconfirmed after SIGKILL — exiting anyway', {
        remaining,
      });
      exit(1);
    }, confirmMs);
  }, timeoutMs);

  for (const [child, label] of children) {
    child.on('exit', (code, childSignal) => {
      if ((code !== null && code !== 0)
        || (childSignal && childSignal !== 'SIGTERM')) {
        drainFailed = true;
        log('error', `${label} did not drain cleanly during shutdown`, {
          code, signal: childSignal, pid: child.pid,
        });
      }
      remaining--;
      if (remaining <= 0) {
        clearTimeout(timer);
        if (confirmTimer) clearTimeout(confirmTimer);
        log(drainFailed ? 'error' : 'info',
          drainFailed ? 'Services stopped with drain failure' : 'All services stopped');
        exit(drainFailed ? 1 : 0);
      }
    });
  }

  for (const [child, label] of children) killChild(child, label);
}

if (require.main === module) {
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Ops-gate preflight (validate-env.js). Until now that script was
 * never invoked anywhere — the lockout-trap / undeliverable-sender /
 * invalid-encryption-key guards existed only on paper. Run it on
 * every boot and log each finding (names + rules only, never
 * values) so Render logs show the pending ops gates. Default is
 * warn-only: the live env may still carry known gaps (e.g.
 * EMAIL_FROM on resend.dev until the domain is verified) and
 * hard-failing would crash-loop the whole service. Once the ops
 * steps are done, set VALIDATE_ENV_STRICT=true to make any error
 * abort startup before migration.
 * Returns true when startup may continue.
 */
function runEnvPreflight(env = process.env, logFn = log) {
  let result;
  try {
    result = require('./validate-env').validateEnv(env);
    if (!result || !Array.isArray(result.errors) || !Array.isArray(result.warnings)) {
      throw new Error('validate-env returned a malformed result');
    }
  } catch (err) {
    // A broken preflight must not silently disable the strict gate:
    // VALIDATE_ENV_STRICT=true means the operator asked for
    // abort-on-bad-env, so fail closed. Warn-only mode keeps
    // warn-continue — a broken preflight must not crash-loop the
    // live service either.
    if (env.VALIDATE_ENV_STRICT === 'true') {
      logFn('error', 'Env preflight failed to run and VALIDATE_ENV_STRICT=true — aborting startup', {
        error: err.message,
      });
      return false;
    }
    logFn('error', 'Env preflight failed to run — continuing without it', { error: err.message });
    return true;
  }
  for (const warning of result.warnings) logFn('warn', `Env preflight: ${warning}`);
  for (const error of result.errors) logFn('error', `Env preflight: ${error}`);
  if (result.errors.length === 0 && result.warnings.length === 0) {
    logFn('info', 'Env preflight: all ops gates satisfied');
  }
  if (result.errors.length > 0 && env.VALIDATE_ENV_STRICT === 'true') {
    logFn('error', 'Env preflight: VALIDATE_ENV_STRICT=true and errors present — aborting startup', {
      errorCount: result.errors.length,
    });
    return false;
  }
  return true;
}

async function main() {
  log('info', 'start-prod.js supervisor starting', { pid: process.pid });

  // 0. Ops-gate preflight (warn-only unless VALIDATE_ENV_STRICT=true)
  if (!runEnvPreflight()) process.exit(1);

  // 1. Run migration — fail fast if schema is not ready
  try {
    await runMigration();
  } catch (err) {
    // SIGTERM mid-migration: gracefulShutdown terminated the
    // child and owns the exit — not a crash, don't exit 1.
    if (shuttingDown) return;
    log('error', 'Migration failed — aborting startup', { error: err.message });
    process.exit(1);
  }

  // SIGTERM landed as migration finished: shutdown owns the exit,
  // never launch services into a container that is going away.
  if (shuttingDown) return;

  // 2. Launch both services
  startServices();
}

if (require.main === module) {
  main();
}

module.exports = {
  isChildRunning,
  watchChildDeath,
  resolveSaasApiPort,
  ORCHESTRATOR_PORT,
  PIPELINE_URL,
  heapCapOptions,
  orchestratorRestartDelayMs,
  ORCHESTRATOR_MAX_RESTARTS,
  runEnvPreflight,
  runMigration,
  resolveMigrationTimeoutMs,
  MIGRATION_TIMEOUT_MS,
  gracefulShutdown,
  terminateSiblingAndExit,
};
