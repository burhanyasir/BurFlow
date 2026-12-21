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

function runMigration() {
  log('info', 'Running database migration', { script: MIGRATE_SCRIPT });

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MIGRATE_SCRIPT], {
      env: process.env,
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: false,
    });

    child.on('error', (err) => {
      log('error', 'Migration process failed to start', { error: err.message });
      reject(err);
    });

    child.on('exit', (code, signal) => {
      if (code === 0) {
        log('info', 'Migration succeeded');
        resolve();
      } else {
        const detail = signal ? `signal ${signal}` : `code ${code}`;
        log('error', `Migration failed (${detail})`, { code, signal });
        reject(new Error(`Migration failed: ${detail}`));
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

function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  log('info', `Received ${signal} — shutting down`, {
    orchestratorPid: orchestrator?.pid,
    saasApiPid: saasApi?.pid,
  });

  // Attach exit listeners BEFORE signalling: a child that exits
  // between counting and listening would otherwise hang shutdown
  // until the force-kill timer.
  const children = [
    [orchestrator, 'pipeline-orchestrator'],
    [saasApi, 'saas-api'],
  ].filter(([child]) => isChildRunning(child));

  if (children.length === 0) {
    log('info', 'All services already stopped');
    process.exit(0);
    return;
  }

  let remaining = children.length;
  const timer = setTimeout(() => {
    escalateToKill(orchestrator, 'pipeline-orchestrator');
    escalateToKill(saasApi, 'saas-api');
    process.exit(0);
  }, SHUTDOWN_TIMEOUT_MS);

  for (const [child] of children) {
    child.on('exit', () => {
      remaining--;
      if (remaining <= 0) {
        clearTimeout(timer);
        log('info', 'All services stopped');
        process.exit(0);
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
    log('error', 'Migration failed — aborting startup', { error: err.message });
    process.exit(1);
  }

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
};
