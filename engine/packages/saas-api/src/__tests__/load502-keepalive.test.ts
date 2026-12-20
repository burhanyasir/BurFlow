import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import {
  configureHttpServer,
  resolveHttpKeepAliveTimeoutMs,
  DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS,
  MIN_HTTP_KEEP_ALIVE_TIMEOUT_MS,
  MAX_HTTP_KEEP_ALIVE_TIMEOUT_MS,
} from '../http-server';
import { createChatConcurrencyCap, CHAT_BUSY_CODE } from '../middleware/chat-load';

/**
 * Regression (staged load test 2026-12-20 23:12 PKT): stage 5 saw
 * 2 fast HTTP 502s on the homepage-tenant pricing question at
 * ~1-2 truly in-flight turns (18/min pacing), no restart, same
 * question 200 twice immediately after. No chat-mount code path can
 * emit 502 (route failures are 200 fallbacks, the in-flight cap is
 * an honest 503, cap 20 was never approached), so the 502s came
 * from the proxy layer (Vercel rewrite -> Render edge -> Node):
 * Node's default 5s keepAliveTimeout closes idle pooled sockets
 * while a proxy still reuses them, and the reset surfaces as a
 * proxy 502 that never reaches Express.
 *
 * These tests pin: (1) proxy-safe keep-alive/headers timeouts,
 * (2) a pooled socket surviving an idle gap and being reused,
 * (3) 10 concurrent chat turns through the cap all succeeding,
 * (4) over-cap turns getting honest 503 CHAT_BUSY — never 502.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('http keep-alive timeouts (proxy 502 fix)', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    delete process.env.BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS;
  });

  it('defaults to 65s keep-alive with headersTimeout strictly above it', () => {
    server = http.createServer((_req, res) => res.end('ok'));
    const applied = configureHttpServer(server);
    expect(DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS).toBe(65_000);
    expect(server.keepAliveTimeout).toBe(65_000);
    expect(server.headersTimeout).toBe(66_000);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
    expect(applied).toEqual({ keepAliveTimeoutMs: 65_000, headersTimeoutMs: 66_000, requestTimeoutMs: 120_000 });
  });

  it('env override is honoured but clamped — a typo never reintroduces the 5s race', () => {
    expect(resolveHttpKeepAliveTimeoutMs(undefined, {})).toBe(65_000);
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: '90000' })).toBe(90_000);
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: 'not-a-number' })).toBe(65_000);
    expect(resolveHttpKeepAliveTimeoutMs(undefined, { BURFLOW_HTTP_KEEPALIVE_TIMEOUT_MS: '0' })).toBe(65_000);
    // Below the floor (incl. Node's 5s default) clamps up; huge values clamp down.
    expect(resolveHttpKeepAliveTimeoutMs(5_000)).toBe(MIN_HTTP_KEEP_ALIVE_TIMEOUT_MS);
    expect(resolveHttpKeepAliveTimeoutMs(10_000_000)).toBe(MAX_HTTP_KEEP_ALIVE_TIMEOUT_MS);
  });

  it('a pooled socket survives an idle gap past the old 5s default shape and is reused', async () => {
    const remotePorts: number[] = [];
    server = http.createServer((req, res) => {
      remotePorts.push(req.socket.remotePort || 0);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    configureHttpServer(server);
    await new Promise<void>((r) => server!.listen(0, r));
    const port = (server.address() as any).port;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const get = () => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/api/chat', method: 'POST', agent }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body }));
      });
      req.on('error', reject);
      req.end();
    });
    try {
      const first = await get();
      expect(first.status).toBe(200);
      // Idle gap past Node's 5s default keepAliveTimeout: unconfigured,
      // the server would have closed this pooled socket by now (the
      // production race); configured, it must still be reusable.
      await sleep(5_500);
      const second = await get();
      expect(second.status).toBe(200);
      expect(JSON.parse(second.body)).toEqual({ ok: true });
      // Same pooled connection reused — no reset, no new socket.
      expect(remotePorts).toHaveLength(2);
      expect(remotePorts[1]).toBe(remotePorts[0]);
    } finally {
      agent.destroy();
    }
  }, 15_000);
});

describe('chat concurrency path never 502s', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function start(maxInFlight: number, holdMs: number) {
    const app = express();
    app.use(express.json());
    app.use('/api/chat', createChatConcurrencyCap({ maxInFlight }), (_req, res) => {
      setTimeout(() => res.json({ response: 'grounded answer' }), holdMs);
    });
    server = app.listen(0);
    configureHttpServer(server);
    return (server.address() as any).port as number;
  }

  function post(port: number, agent?: http.Agent) {
    return new Promise<{ status: number; json: any; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/chat', method: 'POST', agent, headers: { 'content-type': 'application/json' } },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let json: any = null;
            try { json = JSON.parse(raw || '{}'); } catch { /* non-JSON */ }
            resolve({ status: res.statusCode || 0, json, headers: res.headers });
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ message: 'how much does it cost per month?', sessionId: 'load502' }));
    });
  }

  it('10 concurrent turns under the cap all succeed — zero 502/503/unavailable', async () => {
    const port = start(20, 150);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 10 });
    try {
      const results = await Promise.all(Array.from({ length: 10 }, () => post(port, agent)));
      expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
      for (const r of results) expect(r.json.response).toBe('grounded answer');
    } finally {
      agent.destroy();
    }
  });

  it('over-cap turns get honest 503 CHAT_BUSY + Retry-After, never 502', async () => {
    const port = start(2, 300);
    const results = await Promise.all(Array.from({ length: 5 }, () => post(port)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 503, 503, 503]);
    expect(statuses).not.toContain(502);
    for (const busy of results.filter((r) => r.status === 503)) {
      expect(busy.json.code).toBe(CHAT_BUSY_CODE);
      expect(busy.headers['retry-after']).toBeTruthy();
    }
  });
});
