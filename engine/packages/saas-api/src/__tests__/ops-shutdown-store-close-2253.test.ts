/**
 * Ops hunt 2253 (2026-12-29): saas-api shutdown store-close asymmetry.
 *
 * Ops 1953 closed the knowledge SQLite on the drained path and ops
 * 2053 closed all five orchestrator stores on BOTH its drained and
 * force-exit paths, but saas-api kept three holes in the same class:
 *
 * - Force-exit (drain > 10s) exited 1 without closing db/knowledgeDb,
 *   leaving both WALs un-checkpointed exactly when in-flight work was
 *   cut — the orchestrator twin closes its stores there.
 * - Worker stop() calls ran bare before the drain: a throwing stop
 *   escaped the signal handler, shuttingDown was already true, so the
 *   uncaughtException re-entry no-opped and the process never drained
 *   or exited until the supervisor SIGKILLed it. The orchestrator
 *   wraps its stops best-effort (ops 1053) for this reason.
 * - The async pool close was fire-and-forget (`void asyncDb.close()`)
 *   immediately before process.exit, so pool.end() never completed
 *   and PG connections were cut instead of closed.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  bestEffortShutdownSteps,
  closeAsyncStoreBounded,
} from '../utils/shutdown-cleanup';

const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
const shutdownSrc = indexSrc.slice(
  indexSrc.indexOf('function shutdown(signal: string)'),
  indexSrc.indexOf("process.on('SIGTERM'"),
);

describe('ops2253 saas-api shutdown closes stores on every exit path', () => {
  it('force-exit closes the stores before exiting 1 (orchestrator twin)', () => {
    const force = /const forceExit = setTimeout\(\(\) => \{([\s\S]*?)\}, 10000\)/.exec(shutdownSrc);
    expect(force).not.toBeNull();
    expect(force![1]).toContain('closeSyncStores()');
    expect(force![1]).toContain('process.exit(1)');
  });

  it('worker stops are best-effort: a throwing stop cannot block the drain', () => {
    expect(shutdownSrc).toContain('bestEffortShutdownSteps');
    // No bare stop at statement start inside shutdown().
    expect(shutdownSrc).not.toMatch(/^\s+(kbIndexWorker|webhookDeliveryWorker)\.stop\(\);/m);
    expect(shutdownSrc).not.toMatch(/^\s+(refreshTokenCleanup|bootKnowledgeCheck|knowledgeWalCheckpoint)\?\./m);
  });

  it('async pool close is awaited (bounded), never fire-and-forget before exit', () => {
    expect(shutdownSrc).not.toContain('void asyncDb?.close()');
    expect(shutdownSrc).toContain('closeAsyncStoreBounded');
  });

  it('bestEffortShutdownSteps runs every step and reports failures by name', () => {
    const ran: string[] = [];
    const errors: string[] = [];
    bestEffortShutdownSteps(
      [
        { name: 'a', run: () => { ran.push('a'); } },
        { name: 'b', run: () => { throw new Error('boom'); } },
        { name: 'c', run: () => { ran.push('c'); } },
      ],
      (name) => errors.push(name),
    );
    expect(ran).toEqual(['a', 'c']);
    expect(errors).toEqual(['b']);
  });

  it('closeAsyncStoreBounded waits for a slow close within the bound', async () => {
    let closed = false;
    const outcome = await closeAsyncStoreBounded(
      async () => { await new Promise((r) => setTimeout(r, 30)); closed = true; },
      1_000,
    );
    expect(outcome).toBe('closed');
    expect(closed).toBe(true);
  });

  it('closeAsyncStoreBounded gives up at the bound instead of hanging shutdown', async () => {
    const outcome = await closeAsyncStoreBounded(
      () => new Promise<void>(() => { /* never settles */ }),
      30,
    );
    expect(outcome).toBe('timed-out');
  });

  it('closeAsyncStoreBounded reports a rejecting close, never throws', async () => {
    const errors: unknown[] = [];
    const outcome = await closeAsyncStoreBounded(
      async () => { throw new Error('pool end failed'); },
      1_000,
      (err) => errors.push(err),
    );
    expect(outcome).toBe('failed');
    expect(errors).toHaveLength(1);
  });

  it('closeAsyncStoreBounded with no store is a no-op success', async () => {
    expect(await closeAsyncStoreBounded(null, 1_000)).toBe('closed');
    expect(await closeAsyncStoreBounded(undefined, 1_000)).toBe('closed');
  });
});
