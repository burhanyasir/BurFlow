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
 * The SaaS API takes Render's $PORT; the orchestrator is pinned to 3456.
 * If $PORT is 3456 (or invalid) both children race for one socket and the
 * loser crash-loops while the supervisor reports a generic child death —
 * fail fast with the actual cause instead.
 */
function resolveSaasApiPort(rawPort) {
  const port = rawPort || '3000';
  const parsed = Number(port);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`PORT must be a valid port number (1-65535), got "${port}"`);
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
  const raw = Number(process.env[envName]);
  const mb = Number.isInteger(raw) && raw >= 64 ? raw : defaultMb;
  const existing = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : '';
  return `${existing}--max-old-space-size=${mb}`;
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
  return !!child && child.exitCode === null && child.signalCode === null;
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
// to the bounded default, never to "no timeout".
const MIGRATION_TIMEOUT_MS = 240_000;
const MIGRATION_KILL_GRACE_MS = 10_000;

function resolveMigrationTimeoutMs(raw) {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 900_000) {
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
      env: process.env,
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
  orchestrator = spawnChild(
    'pipeline-orchestrator',
    process.execPath,
    [ORCHESTRATOR_SCRIPT],
    { PORT: ORCHESTRATOR_PORT, NODE_OPTIONS: ORCHESTRATOR_NODE_OPTIONS },
  );
  orchestrator.on('exit', (code, signal) => {
    if (shuttingDown) return;
    const delay = orchestratorRestartDelayMs();
    if (delay === null) {
      log('error', 'Orchestrator died repeatedly — terminating saas-api and exiting', {
        code, signal, pid: orchestrator.pid,
        restartsInWindow: orchestratorRestartTimes.length,
      });
      killChild(saasApi, 'saas-api');
      setTimeout(() => process.exit(1), 2000);
      return;
    }
    // API stays up: chat keeps answering from its own knowledge path
    // while the internal worker restarts behind it.
    log('error', 'Orchestrator died — restarting it, saas-api stays up', {
      code, signal, pid: orchestrator.pid, restartInMs: delay,
    });
    setTimeout(() => { if (!shuttingDown) spawnOrchestrator(); }, delay);
  });
  return orchestrator;
}

function startServices() {
  // Pipeline orchestrator — always on port 3456
  spawnOrchestrator();

  // SaaS API — port from Render (injected as $PORT)
  saasApi = spawnChild(
    'saas-api',
    process.execPath,
    [SAAS_API_SCRIPT],
    { PORT: SAAS_API_PORT, NODE_OPTIONS: SAAS_API_NODE_OPTIONS },
  );

  // --- SaaS API exit handler (primary service) ---
  saasApi.on('exit', (code, signal) => {
    if (shuttingDown) return;
    log('error', 'SaaS API died — terminating orchestrator and exiting', { code, signal, pid: saasApi.pid });
    killChild(orchestrator, 'pipeline-orchestrator');
    setTimeout(() => process.exit(code || 1), 2000);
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
  const timer = setTimeout(() => {
    for (const [child, label] of children) escalateToKill(child, label);
    exit(0);
  }, timeoutMs);

  for (const [child] of children) {
    child.on('exit', () => {
      remaining--;
      if (remaining <= 0) {
        clearTimeout(timer);
        log('info', 'All services stopped');
        exit(0);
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
  } catch (err) {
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
  resolveSaasApiPort,
  ORCHESTRATOR_PORT,
  heapCapOptions,
  orchestratorRestartDelayMs,
  ORCHESTRATOR_MAX_RESTARTS,
  runEnvPreflight,
  runMigration,
  resolveMigrationTimeoutMs,
  MIGRATION_TIMEOUT_MS,
  gracefulShutdown,
};
