import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { createChatConcurrencyCap, CHAT_BUSY_CODE } from '../middleware/chat-load';
import {
  recordChatTurn,
  recordChatBusyRejection,
  chatTurnStats,
  resetChatTurnStats,
  CHAT_BUSY_DEGRADED_THRESHOLD,
} from '../utils/chat-turn-stats';

// Team OPS hunt 1653 (2026-12-28): checks.chat (1553) counts only
// ADMITTED pipeline turns. A visitor rejected by the in-flight cap
// (503 CHAT_BUSY, middleware/chat-load.ts, before the chat route)
// never becomes a turn, so under saturation — slow LLM turns holding
// all 20 slots — every excess visitor got the busy bubble while
// checks.chat read healthy on the admitted turns alone, and health
// exposed no in-flight gauge to separate saturation from cold-wake
// (firstTurn) or provider fallback. Busy rejections now count in the
// same recent window and the cap registers its in-flight gauge.
// Counts only — no tenant/IP/session on this unauthenticated
// endpoint. Still NOT part of allHealthy/readiness (ops-0232).

const MIN = 60_000;

function mockRes(): any {
  const res: any = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => { res.body = body; return res; };
  return res;
}

async function request(app: express.Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

describe('chat busy-rejection observability (ops 1653)', () => {
  beforeEach(() => resetChatTurnStats());

  it('empty process: zero busy, gauge unavailable (null), never a fake zero gauge', () => {
    const s = chatTurnStats();
    expect(s.status).toBe('healthy');
    expect(s.recent.busyRejected).toBe(0);
    expect(s.recent.lastBusyAt).toBeNull();
    expect(s.sinceBoot.busyRejected).toBe(0);
    expect(s.concurrency).toBeNull();
  });

  it('one or two busy rejections stay healthy (widget retry ladder recovers), counts visible', () => {
    const now = Date.now();
    recordChatTurn('answered', 400, now);
    recordChatBusyRejection(now - 2000);
    recordChatBusyRejection(now - 1000);
    const s = chatTurnStats(now);
    expect(s.recent.busyRejected).toBe(2);
    expect(s.sinceBoot.busyRejected).toBe(2);
    expect(s.recent.lastBusyAt).toBe(new Date(now - 1000).toISOString());
    expect(s.status).toBe('healthy');
  });

  it('sustained busy rejections degrade even when every admitted turn answered', () => {
    const now = Date.now();
    for (let i = 0; i < 10; i++) recordChatTurn('answered', 400, now - i * 1000);
    for (let i = 0; i < CHAT_BUSY_DEGRADED_THRESHOLD; i++) recordChatBusyRejection(now - i * 500);
    const s = chatTurnStats(now);
    expect(s.recent.busyRejected).toBe(CHAT_BUSY_DEGRADED_THRESHOLD);
    expect(s.recent.errorFallback).toBe(0);
    expect(s.status).toBe('degraded');
  });

  it('busy rejections older than the window do not degrade; since-boot keeps them', () => {
    const now = Date.now();
    for (let i = 0; i < CHAT_BUSY_DEGRADED_THRESHOLD + 2; i++) {
      recordChatBusyRejection(now - 20 * MIN - i * 1000);
    }
    recordChatTurn('answered', 400, now);
    const s = chatTurnStats(now);
    expect(s.recent.busyRejected).toBe(0);
    expect(s.recent.lastBusyAt).toBeNull();
    expect(s.sinceBoot.busyRejected).toBe(CHAT_BUSY_DEGRADED_THRESHOLD + 2);
    expect(s.status).toBe('healthy');
  });

  it('concurrency cap records the rejection and registers a live in-flight gauge', () => {
    const cap = createChatConcurrencyCap({ maxInFlight: 1 });
    const next = vi.fn();
    const r1 = mockRes();
    cap({ method: 'POST' } as any, r1, next);
    let s = chatTurnStats();
    expect(s.concurrency).toEqual({ inFlight: 1, maxInFlight: 1 });
    expect(s.recent.busyRejected).toBe(0);

    const blocked = mockRes();
    cap({ method: 'POST' } as any, blocked, next);
    expect(blocked.statusCode).toBe(503);
    expect(blocked.body.code).toBe(CHAT_BUSY_CODE);
    s = chatTurnStats();
    expect(s.recent.busyRejected).toBe(1);
    expect(s.sinceBoot.busyRejected).toBe(1);
    expect(s.concurrency).toEqual({ inFlight: 1, maxInFlight: 1 });

    r1.emit('finish');
    s = chatTurnStats();
    expect(s.concurrency).toEqual({ inFlight: 0, maxInFlight: 1 });
    // GET polls neither consume a slot nor count as busy
    cap({ method: 'GET' } as any, mockRes(), next);
    expect(chatTurnStats().recent.busyRejected).toBe(1);
  });

  it('/health/detailed carries busy counts + gauge, stays 200 while chat degraded', async () => {
    const cap = createChatConcurrencyCap({ maxInFlight: 2 });
    const next = vi.fn();
    cap({ method: 'POST' } as any, mockRes(), next);
    cap({ method: 'POST' } as any, mockRes(), next);
    for (let i = 0; i < CHAT_BUSY_DEGRADED_THRESHOLD; i++) {
      cap({ method: 'POST' } as any, mockRes(), next);
    }
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const { status, body } = await request(app, '/health/detailed');
    expect(status).toBe(200);
    expect(body.checks.chat.status).toBe('degraded');
    expect(body.checks.chat.recent.busyRejected).toBe(CHAT_BUSY_DEGRADED_THRESHOLD);
    expect(body.checks.chat.concurrency).toEqual({ inFlight: 2, maxInFlight: 2 });
    expect(JSON.stringify(body.checks.chat)).not.toMatch(/tenant|session|message|conversation|ip/i);
  });

  it('chat-load middleware wires the recording (not a test-only counter)', () => {
    const src = readFileSync(join(__dirname, '..', 'middleware', 'chat-load.ts'), 'utf8');
    expect(src).toContain("from '../utils/chat-turn-stats'");
    expect(src).toMatch(/recordChatBusyRejection\(\)/);
    expect(src).toMatch(/registerChatConcurrencyGauge\(/);
  });
});
