import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { spawn } from 'child_process';
import {
  configureHttpServer,
  closeHttpServerGracefully,
  resolveHttpRequestTimeoutMs,
  DEFAULT_HTTP_REQUEST_TIMEOUT_MS,
} from '../http-server';
import { createHealthRoutes } from '../routes/health';
import { createHardeningRoutes } from '../routes/hardening';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const startProd = require('../../../../scripts/start-prod.js');

/**
 * Load/observability hunt 2026-12-21 03:53 PKT (local only).
 *
 * 1. Supervisor shutdown: start-prod counted "remaining" children with
 *    `!child.killed` AFTER killChild() sent SIGTERM. Node sets
 *    child.killed=true the moment kill() is called, not when the child
 *    exits, so remaining was always 0 and the supervisor process.exit(0)
 *    immediately — children never drained, SIGKILL escalation could
 *    never fire (`!child.killed` guard), in-flight visitor requests
 *    were cut on every deploy/restart (proxy 502 class).
 * 2. Health shadowing: hardening routes mounted at /api BEFORE the
 *    health routes, so /api/health/detailed and /api/health/ready ran
 *    the hardening sync-bridge `SELECT 1` (blocks the event loop,
 *    queues behind a stalled bridge op) instead of the async-pool
 *    probe health.ts was built for. A probe must never freeze the
 *    process it is probing.
 * 3. No requestTimeout (Node default 300s) and no clientError logging:
 *    slow/aborted/malformed connections were invisible and unbounded.
 * 4. Graceful shutdown never closed idle keep-alive sockets: with the
 *    65s proxy-safe keep-alive, server.close() waited on idle pooled
 *    sockets until the 10s force-exit killed in-flight work anyway.
 */

describe('start-prod child liveness (supervisor drain)', () => {
  it('a child that was sent SIGTERM but has not exited is still running', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    try {
      expect(startProd.isChildRunning(child)).toBe(true);
      child.kill('SIGTERM');
      // Node semantics: killed flips immediately, exitCode stays null
      // until the exit event. The old `!child.killed` check read this
      // state as "already dead" and exited the supervisor at once.
      expect(child.killed).toBe(true);
      expect(startProd.isChildRunning(child)).toBe(true);
      await new Promise<void>((r) => child.on('exit', () => r()));
      expect(startProd.isChildRunning(child)).toBe(false);
    } finally {
      if (startProd.isChildRunning?.(child)) child.kill('SIGKILL');
    }
  });

  it('null / exited children are not running', () => {
    expect(startProd.isChildRunning(null)).toBe(false);
    expect(startProd.isChildRunning(undefined)).toBe(false);
    expect(startProd.isChildRunning({ killed: true, exitCode: 0, signalCode: null })).toBe(false);
    expect(startProd.isChildRunning({ killed: true, exitCode: null, signalCode: 'SIGTERM' })).toBe(false);
    expect(startProd.isChildRunning({ killed: false, exitCode: null, signalCode: null })).toBe(true);
  });
});

describe('health routes are not shadowed by sync hardening probes', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function get(port: number, path: string): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(data) }));
      }).on('error', reject);
    });
  }

  it('/api/health/ready and /api/health/detailed use the async probe, not the sync bridge', async () => {
    let syncProbes = 0;
    const syncDb: any = {
      bridgeDead: false,
      prepare: () => ({ get: () => { syncProbes++; return { 1: 1 }; } }),
    };
    const asyncDb: any = {
      query: async () => ({ rows: [{ 1: 1 }] }),
      poolStats: () => ({ total: 2, idle: 2, waiting: 0 }),
    };
    const app = express();
    // Production mount order after the fix: health first, hardening
    // (debug routes) second. Before the fix this order was reversed
    // in index.ts and the hardening sync check answered both paths.
    app.use(createHealthRoutes(syncDb, { asyncDb }));
    app.use('/api', createHealthRoutes(syncDb, { asyncDb }));
    app.use('/api', createHardeningRoutes(() => [
      { name: 'database', check: () => { syncProbes++; return { status: 'healthy', latencyMs: 1 }; } },
    ]));
    server = app.listen(0);
    const port = (server.address() as any).port;

    const ready = await get(port, '/api/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');

    const detailed = await get(port, '/api/health/detailed');
    expect(detailed.status).toBe(200);
    // asyncPool only exists on the health.ts payload — proof the
    // async probe answered, not the hardening sync check.
    expect(detailed.body.checks.database.asyncPool).toEqual({ total: 2, idle: 2, waiting: 0 });

    const live = await get(port, '/api/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('alive');

    expect(syncProbes).toBe(0);
  });
});

describe('http request timeout + clientError observability', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    delete process.env.BURFLOW_HTTP_REQUEST_TIMEOUT_MS;
  });

  it('requestTimeout defaults bounded and env override is clamped', () => {
    expect(DEFAULT_HTTP_REQUEST_TIMEOUT_MS).toBe(120_000);
    expect(resolveHttpRequestTimeoutMs(undefined, {})).toBe(120_000);
    expect(resolveHttpRequestTimeoutMs(undefined, { BURFLOW_HTTP_REQUEST_TIMEOUT_MS: '60000' })).toBe(60_000);
    expect(resolveHttpRequestTimeoutMs(undefined, { BURFLOW_HTTP_REQUEST_TIMEOUT_MS: 'junk' })).toBe(120_000);
    expect(resolveHttpRequestTimeoutMs(1_000)).toBe(30_000);
    expect(resolveHttpRequestTimeoutMs(10_000_000)).toBe(600_000);

    server = http.createServer((_req, res) => res.end('ok'));
    const applied = configureHttpServer(server);
    expect(server.requestTimeout).toBe(120_000);
    expect(applied.requestTimeoutMs).toBe(120_000);
    // headersTimeout must stay below requestTimeout or Node warns/cuts
    // header receipt at the wrong bound.
    expect(server.headersTimeout).toBeLessThan(server.requestTimeout);
  });

  it('clientError is reported to the observer and the socket is answered 400', async () => {
    const seen: string[] = [];
    server = http.createServer((_req, res) => res.end('ok'));
    configureHttpServer(server, { onClientError: (err) => seen.push((err as any).code || err.message) });
    await new Promise<void>((r) => server!.listen(0, r));
    const port = (server.address() as any).port;
    const net = require('net');
    const reply: string = await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write('THIS IS NOT HTTP\r\n\r\n');
      });
      let data = '';
      sock.on('data', (c: Buffer) => { data += c.toString(); });
      sock.on('close', () => resolve(data));
      sock.on('error', () => resolve(data));
      setTimeout(() => { sock.destroy(); resolve(data); }, 3000);
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(reply).toContain('400');
  });
});

describe('graceful close drains in-flight, drops idle keep-alive', () => {
  it('close completes without waiting out the 65s keep-alive on an idle pooled socket', async () => {
    const app = express();
    let slowEntered!: () => void;
    const slowStarted = new Promise<void>((r) => { slowEntered = r; });
    app.get('/slow', (_req, res) => { slowEntered(); setTimeout(() => res.json({ ok: true }), 300); });
    app.get('/fast', (_req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    configureHttpServer(server);
    const port = (server.address() as any).port;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
    const get = (path: string) => new Promise<number>((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path, agent }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      }).on('error', reject);
    });
    try {
      expect(await get('/fast')).toBe(200); // leaves an idle pooled socket
      const slow = get('/slow'); // in-flight during shutdown
      await slowStarted; // handler entered: socket is busy, not idle
      const started = Date.now();
      const closed = new Promise<void>((r) => closeHttpServerGracefully(server, () => r()));
      expect(await slow).toBe(200); // in-flight completes, not cut
      await closed;
      // Old server.close()-only path held on the idle socket until the
      // 10s force-exit; graceful close must finish near the slow req.
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      agent.destroy();
    }
  }, 15_000);
});
