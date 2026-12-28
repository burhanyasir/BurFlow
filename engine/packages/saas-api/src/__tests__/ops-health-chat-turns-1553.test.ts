import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import {
  recordChatTurn,
  chatTurnStats,
  resetChatTurnStats,
  CHAT_SLOW_TURN_THRESHOLD_MS,
} from '../utils/chat-turn-stats';

// Team OPS hunt 1553 (2026-12-28): intermittent visitor-facing
// "temporarily unavailable" was diagnosed as cold-wake + LLM latency,
// yet /health/detailed exposed NO chat-turn outcome at all — lag,
// uptime, DB and job backlogs could all read healthy while every
// visitor turn fell back (deadline/error fallback) or crawled near
// the 12s chat deadline. Chat latency lived only in log lines.
// checks.chat now carries recent-window turn counts by outcome,
// slow-turn count, p95/max latency, last-fallback time and the
// first-turn-after-boot latency+uptime (the cold-wake separator:
// huge first latency at low uptime = wake; slow later turns = LLM).
// Counts/latencies only — no tenant, session or message content on
// this unauthenticated endpoint. NOT part of allHealthy/readiness:
// restarting does not fix a slow provider and a 503 here would
// restart-loop (eventLoop ops-0232 precedent); monitors keyword-
// check '"chat":{"status":"degraded"'.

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

const MIN = 60_000;

describe('chat turn stats (ops 1553)', () => {
  beforeEach(() => resetChatTurnStats());

  it('empty process reads healthy with zeroed counts, never invented turns', () => {
    const s = chatTurnStats();
    expect(s.status).toBe('healthy');
    expect(s.recent.turns).toBe(0);
    expect(s.recent.latencyP95Ms).toBeNull();
    expect(s.recent.lastFallbackAt).toBeNull();
    expect(s.firstTurn).toBeNull();
  });

  it('answered turns stay healthy and report p95/max/slow honestly', () => {
    const now = Date.now();
    for (let i = 0; i < 19; i++) recordChatTurn('answered', 500, now - i * 1000);
    recordChatTurn('answered', CHAT_SLOW_TURN_THRESHOLD_MS + 1000, now);
    const s = chatTurnStats(now);
    expect(s.status).toBe('healthy');
    expect(s.recent.turns).toBe(20);
    expect(s.recent.answered).toBe(20);
    expect(s.recent.slowTurns).toBe(1);
    expect(s.recent.latencyMaxMs).toBe(CHAT_SLOW_TURN_THRESHOLD_MS + 1000);
    expect(s.recent.latencyP95Ms).toBe(500);
  });

  it('one deadline/error fallback in the window degrades the check', () => {
    const now = Date.now();
    recordChatTurn('answered', 400, now - 2000);
    recordChatTurn('error_fallback', 12_000, now - 1000);
    const s = chatTurnStats(now);
    expect(s.status).toBe('degraded');
    expect(s.recent.errorFallback).toBe(1);
    expect(s.recent.lastFallbackAt).toBe(new Date(now - 1000).toISOString());
  });

  it('majority heuristic-fallback turns degrade; a lone one does not', () => {
    const now = Date.now();
    recordChatTurn('fallback', 900, now - 3000);
    expect(chatTurnStats(now).status).toBe('healthy');
    recordChatTurn('fallback', 900, now - 2000);
    recordChatTurn('fallback', 900, now - 1000);
    recordChatTurn('answered', 400, now);
    const s = chatTurnStats(now);
    expect(s.recent.fallback).toBe(3);
    expect(s.status).toBe('degraded');
  });

  it('stale fallbacks age out of the recent window but stay in since-boot totals', () => {
    const now = Date.now();
    recordChatTurn('error_fallback', 12_000, now - 20 * MIN);
    recordChatTurn('answered', 400, now);
    const s = chatTurnStats(now);
    expect(s.status).toBe('healthy');
    expect(s.recent.turns).toBe(1);
    expect(s.sinceBoot.turns).toBe(2);
    expect(s.sinceBoot.errorFallback).toBe(1);
  });

  it('first turn after boot is kept as the cold-wake separator', () => {
    const now = Date.now();
    recordChatTurn('answered', 29_000, now - 5000, 31);
    recordChatTurn('answered', 400, now);
    const s = chatTurnStats(now);
    expect(s.firstTurn).toEqual({ latencyMs: 29_000, outcome: 'answered', uptimeSeconds: 31 });
  });

  it('garbage latency never poisons the snapshot', () => {
    const now = Date.now();
    recordChatTurn('answered', Number.NaN, now);
    recordChatTurn('answered', -50, now);
    const s = chatTurnStats(now);
    expect(s.recent.latencyMaxMs).toBe(0);
    expect(s.status).toBe('healthy');
  });

  it('/health/detailed exposes checks.chat and stays 200 while chat is degraded', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    recordChatTurn('error_fallback', 12_000);
    const { status, body } = await request(app, '/health/detailed');
    expect(status).toBe(200);
    expect(body.checks.chat.status).toBe('degraded');
    expect(body.checks.chat.recent.errorFallback).toBe(1);
    // counts only: no tenant/session/message fields anywhere in the check
    expect(JSON.stringify(body.checks.chat)).not.toMatch(/tenant|session|message|conversation/i);
  });

  it('chat route records both the pipeline outcome and the fallback path', () => {
    const src = readFileSync(join(__dirname, '..', 'routes', 'chat.ts'), 'utf8');
    expect(src).toContain("from '../utils/chat-turn-stats'");
    expect(src).toMatch(/recordChatTurn\(pipelineResult\.isFallback \? 'fallback' : 'answered'/);
    expect(src).toMatch(/recordChatTurn\('error_fallback'/);
  });
});
