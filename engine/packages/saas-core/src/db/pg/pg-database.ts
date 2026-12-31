import { Worker } from 'worker_threads';
import type { SqlDatabase, SqlStatement, SqlRunResult } from '../types';
import { rewritePlaceholders } from './placeholder';
import type { WorkerOp, WorkerReply } from './protocol';
import {
  deserializeError,
  encodePayload,
  decodePayload,
  writeFramed,
  readFramed,
  REQ_CAP,
  HEADER_BYTES,
  DEAD_MSG_BYTES,
  REQ_START,
  REPLY_START,
  CHANNEL_BYTES,
} from './protocol';
import { PG_WORKER_SOURCE } from './worker-source';

export interface PgDatabaseOptions {
  /** Per-op watchdog: how long the main thread waits before declaring the bridge dead. */
  opTimeoutMs?: number;
  /** How long to wait for the worker's connection handshake. */
  initTimeoutMs?: number;
  /** pg.Client connectionTimeoutMillis (real pg backend). */
  connectionTimeoutMillis?: number;
  /**
   * Max main-thread wait for a reconnect handshake inside one sync
   * call (freeze 0232). Beyond this the replacement worker keeps
   * warming in the background and the call fails fast instead of
   * freezing every visitor for a cold managed-Postgres wake.
   */
  respawnWaitMs?: number;
}

interface PgStatementCached {
  sql: string;
  count: number;
}

const FLAG_REQ = 0;
const FLAG_DONE = 1;
const FLAG_DEAD = 2;

/**
 * A synchronous PostgreSQL `SqlDatabase` implementation.
 *
 * A worker thread owns the pg connection and serializes every operation; the
 * main thread blocks on Atomics.wait until the worker signals completion, so
 * callers keep the exact better-sqlite3-style synchronous API. All traffic
 * travels over a SHARED MEMORY channel (see protocol.ts) — no MessagePorts —
 * so delivery works identically on the process main thread and inside any
 * worker thread (e.g. test runners) without event-loop participation.
 *
 * A watchdog timeout plus a shared dead-flag guarantee the main thread can
 * never wait forever, even if the worker crashes or the connection drops.
 * The connection string lives only in workerData and is never logged.
 */
export class PgDatabase implements SqlDatabase {
  readonly dialect = 'postgres' as const;

  private worker!: Worker;
  private flag!: Int32Array;
  private deadMsg!: Uint8Array;
  private reqView!: Uint8Array;
  private replyView!: Uint8Array;
  // Init handshake occupies seq 1; the first real op must be 2+ so it can
  // never read the stale init reply.
  private seq = 1;
  private closed = false;
  private dead = false;
  private deadMessage: string | null = null;
  private opTimeoutMs: number;
  private initTimeoutMs: number;
  private respawnWaitMs: number;
  /**
   * Replacement worker spawned but its connect handshake not yet
   * consumed (freeze 0232): the main thread no longer waits out a
   * cold reconnect inside a visitor's call. The next sync call
   * adopts the worker once FLAG_DONE shows the init reply, waiting
   * at most respawnWaitMs; until then calls fail fast.
   */
  private warmingSince: number | null = null;
  // Circuit breaker: repeated stalls open it for a cooldown during
  // which ops fail FAST instead of each freezing the event loop for
  // the op watchdog. Cached tenant/knowledge keeps chat answering.
  private circuitOpenUntil = 0;
  private lastStallAt = 0;
  private consecutiveStalls = 0;
  private halfOpenProbe = false;
  private readonly backend: { url: string } | { pglite: true };
  private readonly connectionTimeoutMillis: number;
  private readonly statements = new Map<string, PgStatementCached>();

  constructor(
    backend: { url: string } | { pglite: true },
    opts: PgDatabaseOptions = {},
  ) {
    // Short, not 60s: every op blocks the main event loop (Atomics.wait),
    // timers included, so a stalled connection freezes health checks,
    // chat deadlines and every visitor. Chat-path queries are
    // milliseconds; 5s is already generous for a cold managed Postgres.
    this.opTimeoutMs = opts.opTimeoutMs ?? 3_500;
    this.initTimeoutMs = opts.initTimeoutMs ?? 6_000;
    this.respawnWaitMs = opts.respawnWaitMs ?? 2_000;
    this.backend = backend;
    this.connectionTimeoutMillis = opts.connectionTimeoutMillis ?? 4_000;
    // Boot keeps the blocking handshake: construction must prove the
    // database is reachable, unlike a mid-traffic respawn.
    if (this.spawnWorker(this.initTimeoutMs) !== 'ready') {
      this.destroyWorker();
      this.warmingSince = null;
      this.markDead('database initialization timed out');
      throw new Error('database initialization timed out');
    }
  }

  /**
   * (Re)create the worker + connection and run the init handshake.
   *
   * Self-healing is load-bearing in production: managed Postgres (Neon
   * pooler) drops idle connections and suspends compute, and one dropped
   * connection previously marked this bridge dead FOREVER — every tenant
   * lookup then 503'd and every visitor got the unavailable fallback
   * until the process restarted, while /api/health stayed green.
   */
  private spawnWorker(waitMs: number): 'ready' | 'warming' {
    const sab = new SharedArrayBuffer(CHANNEL_BYTES);
    this.flag = new Int32Array(sab, 0, 3);
    this.deadMsg = new Uint8Array(sab, HEADER_BYTES, DEAD_MSG_BYTES);
    this.reqView = new Uint8Array(sab, REQ_START, REQ_CAP);
    this.replyView = new Uint8Array(sab, REPLY_START);
    this.seq = 1;
    this.dead = false;
    this.deadMessage = null;
    this.warmingSince = null;

    const workerData: Record<string, unknown> = {
      flag: this.flag,
      deadMsg: this.deadMsg,
      reqView: this.reqView,
      replyView: this.replyView,
    };
    if ('url' in this.backend) {
      workerData.url = this.backend.url;
      workerData.connectionTimeoutMillis = this.connectionTimeoutMillis;
    } else {
      workerData.pglite = true;
    }

    const worker = new Worker(PG_WORKER_SOURCE, { eval: true, workerData });
    this.worker = worker;
    worker.unref();

    worker.on('error', (err: Error) => {
      if (this.worker === worker) this.markDead('worker error: ' + (err?.message || String(err)));
    });
    worker.on('exit', () => {
      if (!this.closed && this.worker === worker) this.markDead('worker exited unexpectedly');
    });

    if (waitMs <= 0) {
      // Background respawn: connect proceeds off the event loop; a
      // later sync call adopts the worker via ensureReady.
      this.warmingSince = Date.now();
      return 'warming';
    }
    try {
      this.waitForDone(1, waitMs, 'database initialization timed out');
    } catch (err) {
      // Handshake still in flight (cold compute wake): keep the
      // worker warming instead of destroying it and re-paying the
      // connect on the next call — but never keep the main thread
      // parked past the caller's wait budget.
      if (err instanceof Error && /timed out/.test(err.message)
        && Atomics.load(this.flag, FLAG_DEAD) !== 1) {
        this.warmingSince = Date.now();
        return 'warming';
      }
      this.destroyWorker();
      this.markDead(err instanceof Error ? err.message : String(err));
      throw err;
    }
    const init = this.readReply();
    if (!init.ok) {
      const err = deserializeError(init.error!);
      this.destroyWorker();
      this.markDead(err.message);
      throw err;
    }
    return 'ready';
  }

  /** Replace a dead bridge with a fresh worker/connection. */
  private respawn(reason: string, waitMs: number): 'ready' | 'warming' {
    console.error(`[db] PostgreSQL bridge respawning (${reason})`);
    this.destroyWorker();
    this.warmingSince = null;
    try {
      return this.spawnWorker(waitMs);
    } catch (err) {
      this.noteStall();
      throw err;
    }
  }

  /**
   * Adopt a background-warming worker. Returns true once its init
   * reply is consumed, false while it is still connecting past the
   * caller's wait budget (caller fails fast; warming continues).
   */
  private ensureReady(waitMs: number): boolean {
    if (this.warmingSince === null) return true;
    const consumeInit = (): boolean => {
      const init = this.readReply();
      this.warmingSince = null;
      if (!init.ok) {
        const err = deserializeError(init.error!);
        this.destroyWorker();
        this.markDead(err.message);
        throw err;
      }
      this.dead = false;
      this.deadMessage = null;
      return true;
    };
    if (Atomics.load(this.flag, FLAG_DONE) === 1) return consumeInit();
    if (this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1) {
      this.warmingSince = null;
      throw new Error(this.deadMessage || this.readDeadMessage() || 'PostgreSQL connection lost');
    }
    if (Date.now() - this.warmingSince > this.initTimeoutMs) {
      // Connect wedged past the init bound: drop it so the caller
      // respawns fresh instead of adopting a corpse.
      this.destroyWorker();
      this.warmingSince = null;
      this.markDead('database initialization timed out');
      return false;
    }
    if (waitMs <= 0) return false;
    try {
      this.waitForDone(1, waitMs, 'database initialization timed out');
    } catch (err) {
      if (err instanceof Error && /timed out/.test(err.message)
        && Atomics.load(this.flag, FLAG_DEAD) !== 1) {
        return false;
      }
      this.warmingSince = null;
      throw err;
    }
    return consumeInit();
  }

  prepare(sql: string): SqlStatement {
    let cached = this.statements.get(sql);
    if (!cached) {
      const rewritten = rewritePlaceholders(sql);
      cached = { sql: rewritten.sql, count: rewritten.count };
      this.statements.set(sql, cached);
    }
    const db = this;
    return {
      get(...params: unknown[]): any {
        const reply = db.syncCall({ type: 'query', sql: cached!.sql, params });
        const rows = (reply as { rows: any[] }).rows;
        return rows.length > 0 ? rows[0] : undefined;
      },
      all(...params: unknown[]): any[] {
        const reply = db.syncCall({ type: 'query', sql: cached!.sql, params });
        return (reply as { rows: any[] }).rows;
      },
      run(...params: unknown[]): SqlRunResult {
        const reply = db.syncCall({ type: 'query', sql: cached!.sql, params });
        return { changes: (reply as { rowCount: number }).rowCount, lastInsertRowid: undefined };
      },
    };
  }

  exec(sql: string): void {
    this.syncCall({ type: 'exec', sql });
  }

  transaction<T = any>(fn: (...args: any[]) => T): (...args: any[]) => T {
    const db = this;
    return function (...args: any[]): T {
      db.syncCall({ type: 'begin' });
      try {
        const result = fn(...args);
        db.syncCall({ type: 'commit' });
        return result;
      } catch (err) {
        try { db.syncCall({ type: 'rollback' }); } catch { /* connection may be gone */ }
        throw err;
      }
    };
  }

  close(): void {
    if (this.closed) return;
    const wasDead = this.dead;
    const wasWarming = this.warmingSince !== null;
    this.closed = true;
    try {
      // A warming worker has no live connection to close politely
      // and is not pumping requests yet — terminate it directly.
      if (!wasDead && !wasWarming) this.executeOp({ type: 'close' });
    } catch {
      // Even if the worker is unresponsive, tear it down below.
    }
    this.warmingSince = null;
    this.destroyWorker();
  }

  /** Non-blocking bridge state for health checks (never runs a query). */
  get bridgeDead(): boolean {
    return this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1
      || this.warmingSince !== null
      || Date.now() < this.circuitOpenUntil;
  }

  private lastRecoveryAt = 0;
  /**
   * Health-driven recovery: if the bridge is dead / circuit open and
   * the cooldown has elapsed, run one probe op (respawn + SELECT 1)
   * so /health recovers on its own instead of staying degraded until
   * a visitor's chat turn happens to respawn it. Throttled to 30s.
   */
  recoverIfDead(): boolean {
    if (this.closed || !this.bridgeDead) return !this.bridgeDead;
    const now = Date.now();
    if (now < this.circuitOpenUntil) return false;
    if (now - this.lastRecoveryAt < 30_000) return false;
    this.lastRecoveryAt = now;
    try {
      this.prepare('SELECT 1').get();
      console.error('[db] bridge recovered via health probe');
      return true;
    } catch {
      return false;
    }
  }

  /** Test hook: simulate an unexpected async connection loss (no reply). */
  killConnection(): void {
    this.syncCall({ type: 'kill' });
  }

  /** Test hook: make the worker sleep for `ms` without replying. */
  sleep(ms: number): void {
    this.syncCall({ type: 'sleep', ms });
  }

  private syncCall(op: Omit<WorkerOp, 'id'>): unknown {
    if (this.closed) throw new Error('Database is closed');
    if (Date.now() < this.circuitOpenUntil) {
      throw new Error('database unavailable (circuit open after repeated stalls)');
    }
    // Cooldown elapsed: this op is the half-open probe. Success closes
    // the circuit; a fresh stall re-opens it (see noteStall).
    const probing = this.consecutiveStalls >= 2;
    if (probing) this.halfOpenProbe = true;
    // Freeze 0232: ONE sync call may block the event loop for at
    // most opTimeout + respawnWait in total. The old shape stacked
    // op watchdog (3.5s) + blocking reconnect handshake (up to 6s)
    // + a full retry watchdog (3.5s) into a single ~7.9s freeze
    // (live lag max 7923ms, 2026-12-31 01:53 probe) whenever a
    // read stalled on a dropped/cold Neon connection.
    const deadline = Date.now() + this.opTimeoutMs + this.respawnWaitMs;
    const remainingMs = (): number => Math.max(0, deadline - Date.now());
    const opBudgetMs = (): number => Math.min(this.opTimeoutMs, remainingMs());
    const warmingError = (): Error => new Error(
      'database unavailable (bridge reconnecting after a stall)',
    );
    // Bridge died between ops (idle connection dropped by the
    // pooler), or a replacement is already warming in the
    // background: adopt/reconnect within the wait budget, else
    // fail fast while the connect finishes off-loop.
    if (this.warmingSince !== null) {
      if (!this.ensureReady(Math.min(this.respawnWaitMs, remainingMs()))) {
        if (this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1) {
          // Warming worker wedged past the init bound and was
          // dropped: one fresh respawn inside this call's budget.
          if (this.respawn('reconnect timed out', Math.min(this.respawnWaitMs, remainingMs())) !== 'ready') {
            throw warmingError();
          }
        } else {
          throw warmingError();
        }
      }
    } else if (this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1) {
      const state = this.respawn(
        this.deadMessage || this.readDeadMessage() || 'connection lost',
        Math.min(this.respawnWaitMs, remainingMs()),
      );
      if (state !== 'ready') throw warmingError();
    }
    try {
      const result = this.executeOp(op, opBudgetMs());
      this.consecutiveStalls = 0;
      this.halfOpenProbe = false;
      return result;
    } catch (err) {
      const timedOut = err instanceof Error && /timed out/.test(err.message);
      const bridgeLost = this.dead
        || Atomics.load(this.flag, FLAG_DEAD) === 1
        || timedOut;
      if (!bridgeLost) throw err;
      this.noteStall();
      // One retry on a fresh connection for plain reads only — a write
      // whose reply was lost may already have committed, so it must
      // surface its error instead of silently duplicating. A read
      // that already burned the full op watchdog is NOT retried
      // synchronously (that retry was the freeze amplifier); the
      // replacement warms in the background instead. Fast failures
      // (dead flag, refused connect) still self-heal in-call while
      // budget remains.
      const sql = (op as { sql?: string }).sql || '';
      const isRead = op.type === 'query' && /^\s*select\b/i.test(sql);
      if (!timedOut && isRead && Date.now() >= this.circuitOpenUntil && remainingMs() > 300) {
        const state = this.respawn(
          err instanceof Error ? err.message : String(err),
          Math.min(this.respawnWaitMs, Math.max(0, remainingMs() - 250)),
        );
        if (state === 'ready') {
          const retried = this.executeOp(op, opBudgetMs());
          this.consecutiveStalls = 0;
          this.halfOpenProbe = false;
          return retried;
        }
        throw err; // still warming; next call adopts it
      }
      // Start the replacement now, off-loop, so the next op does
      // not pay the reconnect handshake on the event loop.
      if (this.warmingSince === null
        && (this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1)) {
        try {
          this.respawn(err instanceof Error ? err.message : String(err), 0);
        } catch { /* next call respawns */ }
      }
      throw err;
    }
  }

  /**
   * Second consecutive stall (no successful op between) opens the
   * circuit for 10s; then one half-open probe decides. Success resets
   * the count, so isolated stalls minutes apart never open it, and a
   * recovered connection is never held closed by stale history.
   */
  private noteStall(): void {
    const now = Date.now();
    this.consecutiveStalls = now - this.lastStallAt < 120_000 ? this.consecutiveStalls + 1 : 1;
    this.lastStallAt = now;
    if (this.consecutiveStalls >= 2) {
      this.circuitOpenUntil = now + 10_000;
      console.error('[db] circuit open 10s after repeated PostgreSQL stalls (half-open probe next)');
    }
  }

  private executeOp(op: Omit<WorkerOp, 'id'>, timeoutMs: number = this.opTimeoutMs): unknown {
    const id = ++this.seq;
    this.sendRequest({ id, ...op } as WorkerOp);
    try {
      this.waitForDone(id, timeoutMs, `database operation timed out after ${timeoutMs}ms`);
      const reply = this.readReply();
      if (!reply.ok) throw deserializeError(reply.error!);
      return reply.result;
    } catch (err) {
      // A timeout means the worker is wedged — mark dead so syncCall
      // respawns it instead of leaking a stuck connection.
      if (err instanceof Error && /timed out/.test(err.message)) {
        this.markDead(err.message);
      }
      throw err;
    }
  }

  private sendRequest(op: WorkerOp): void {
    const json = encodePayload(op);
    if (!writeFramed(this.reqView, json)) {
      throw new Error('bridge request exceeds shared buffer');
    }
    Atomics.store(this.flag, FLAG_REQ, op.id);
    Atomics.notify(this.flag, FLAG_REQ);
  }

  private readReply(): WorkerReply {
    return decodePayload<WorkerReply>(readFramed(this.replyView));
  }

  private waitForDone(seq: number, timeoutMs: number, timeoutMessage: string): void {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.dead) throw new Error(this.deadMessage || 'PostgreSQL connection lost');
      if (Atomics.load(this.flag, FLAG_DEAD) === 1) {
        throw new Error(this.readDeadMessage() || 'PostgreSQL connection lost');
      }
      if (Atomics.load(this.flag, FLAG_DONE) === seq) return;
      const now = Date.now();
      if (now >= deadline) throw new Error(timeoutMessage);
      const current = Atomics.load(this.flag, FLAG_DONE);
      Atomics.wait(this.flag, FLAG_DONE, current, Math.min(100, deadline - now));
    }
  }

  private readDeadMessage(): string {
    let end = 0;
    for (let i = 0; i < this.deadMsg.length; i++) {
      if (this.deadMsg[i] === 0) break;
      end = i + 1;
    }
    return Buffer.from(this.deadMsg.subarray(0, end)).toString('utf8');
  }

  private markDead(message: string): void {
    if (this.dead) return;
    this.dead = true;
    this.deadMessage = message;
    // Never silent: a dead bridge previously took chat down with no log
    // line at all while health stayed green.
    console.error(`[db] PostgreSQL bridge dead: ${message}`);
  }

  private destroyWorker(): void {
    try { void this.worker.terminate(); } catch { /* already gone */ }
  }
}
