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
    this.backend = backend;
    this.connectionTimeoutMillis = opts.connectionTimeoutMillis ?? 4_000;
    this.spawnWorker();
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
  private spawnWorker(): void {
    const sab = new SharedArrayBuffer(CHANNEL_BYTES);
    this.flag = new Int32Array(sab, 0, 3);
    this.deadMsg = new Uint8Array(sab, HEADER_BYTES, DEAD_MSG_BYTES);
    this.reqView = new Uint8Array(sab, REQ_START, REQ_CAP);
    this.replyView = new Uint8Array(sab, REPLY_START);
    this.seq = 1;
    this.dead = false;
    this.deadMessage = null;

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

    try {
      this.waitForDone(1, this.initTimeoutMs, 'database initialization timed out');
      const init = this.readReply();
      if (!init.ok) {
        throw deserializeError(init.error!);
      }
    } catch (err) {
      this.destroyWorker();
      this.markDead(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /** Replace a dead bridge with a fresh worker/connection. */
  private respawn(reason: string): void {
    console.error(`[db] PostgreSQL bridge respawning (${reason})`);
    this.destroyWorker();
    try {
      this.spawnWorker();
    } catch (err) {
      this.noteStall();
      throw err;
    }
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
    this.closed = true;
    try {
      if (!wasDead) this.executeOp({ type: 'close' });
    } catch {
      // Even if the worker is unresponsive, tear it down below.
    }
    this.destroyWorker();
  }

  /** Non-blocking bridge state for health checks (never runs a query). */
  get bridgeDead(): boolean {
    return this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1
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
    // Bridge died between ops (idle connection dropped by the pooler):
    // reconnect first, then run the op on the fresh connection.
    if (this.dead || Atomics.load(this.flag, FLAG_DEAD) === 1) {
      this.respawn(this.deadMessage || this.readDeadMessage() || 'connection lost');
    }
    try {
      const result = this.executeOp(op);
      this.consecutiveStalls = 0;
      this.halfOpenProbe = false;
      return result;
    } catch (err) {
      const bridgeLost = this.dead
        || Atomics.load(this.flag, FLAG_DEAD) === 1
        || (err instanceof Error && /timed out/.test(err.message));
      if (!bridgeLost) throw err;
      this.noteStall();
      // One retry on a fresh connection for plain reads only — a write
      // whose reply was lost may already have committed, so it must
      // surface its error instead of silently duplicating.
      const sql = (op as { sql?: string }).sql || '';
      const isRead = op.type === 'query' && /^\s*select\b/i.test(sql);
      if (!isRead) throw err; // stays dead; the next op respawns first
      if (Date.now() < this.circuitOpenUntil) throw err;
      this.respawn(err instanceof Error ? err.message : String(err));
      const retried = this.executeOp(op);
      this.consecutiveStalls = 0;
      this.halfOpenProbe = false;
      return retried;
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

  private executeOp(op: Omit<WorkerOp, 'id'>): unknown {
    const id = ++this.seq;
    this.sendRequest({ id, ...op } as WorkerOp);
    try {
      this.waitForDone(id, this.opTimeoutMs, `database operation timed out after ${this.opTimeoutMs}ms`);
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
