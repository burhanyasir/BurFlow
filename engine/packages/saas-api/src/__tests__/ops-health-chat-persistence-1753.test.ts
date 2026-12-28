import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import {
  recordChatTurn,
  recordChatPersistenceDegraded,
  chatTurnStats,
  resetChatTurnStats,
} from '../utils/chat-turn-stats';

// Team OPS hunt 1753 (2026-12-28): a persistence-degraded turn
// (routes/chat.ts persistenceDegraded — conversation/message store
// unavailable, spend-usage read failed, or the deferred assistant
// store failed) still answers the visitor and was recorded as a
// plain 'answered' turn. The owner never sees that conversation:
// no stored messages, lead/booking side effects skipped. Yet
// checks.chat read healthy — the exact owner-blind failure the
// dashboard/bought gate cares about, invisible to any monitor.
// Persistence-degraded turns now count in the same recent window;
// one in-window event degrades (no retry ladder absorbs a lost
// conversation, unlike CHAT_BUSY). Counts only — no tenant/session
// on this unauthenticated endpoint. Still NOT part of
// allHealthy/readiness (ops-0232 precedent).

const MIN = 60_000;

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

describe('chat persistence-degraded observability (ops 1753)', () => {
  beforeEach(() => resetChatTurnStats());

  it('empty process: zero persistence-degraded, healthy', () => {
    const s = chatTurnStats();
    expect(s.status).toBe('healthy');
    expect(s.recent.persistenceDegraded).toBe(0);
    expect(s.recent.lastPersistenceDegradedAt).toBeNull();
    expect(s.sinceBoot.persistenceDegraded).toBe(0);
  });

  it('one persistence-degraded turn degrades even when every turn answered', () => {
    const now = Date.now();
    for (let i = 0; i < 10; i++) recordChatTurn('answered', 400, now - i * 1000);
    recordChatPersistenceDegraded(now - 500);
    const s = chatTurnStats(now);
    expect(s.recent.persistenceDegraded).toBe(1);
    expect(s.sinceBoot.persistenceDegraded).toBe(1);
    expect(s.recent.lastPersistenceDegradedAt).toBe(new Date(now - 500).toISOString());
    expect(s.recent.errorFallback).toBe(0);
    expect(s.recent.busyRejected).toBe(0);
    expect(s.status).toBe('degraded');
  });

  it('events older than the window do not degrade; since-boot keeps them', () => {
    const now = Date.now();
    recordChatPersistenceDegraded(now - 20 * MIN);
    recordChatPersistenceDegraded(now - 25 * MIN);
    recordChatTurn('answered', 400, now);
    const s = chatTurnStats(now);
    expect(s.recent.persistenceDegraded).toBe(0);
    expect(s.recent.lastPersistenceDegradedAt).toBeNull();
    expect(s.sinceBoot.persistenceDegraded).toBe(2);
    expect(s.status).toBe('healthy');
  });

  it('ring stays bounded under a persistence outage flood', () => {
    const now = Date.now();
    for (let i = 0; i < 2000; i++) recordChatPersistenceDegraded(now - i);
    const s = chatTurnStats(now);
    expect(s.sinceBoot.persistenceDegraded).toBe(2000);
    expect(s.recent.persistenceDegraded).toBeLessThanOrEqual(500);
    expect(s.status).toBe('degraded');
  });

  it('/health/detailed carries the count, stays 200 while chat degraded, counts only', async () => {
    recordChatTurn('answered', 400);
    recordChatPersistenceDegraded();
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const { status, body } = await request(app, '/health/detailed');
    expect(status).toBe(200);
    expect(body.checks.chat.status).toBe('degraded');
    expect(body.checks.chat.recent.persistenceDegraded).toBe(1);
    expect(body.checks.chat.sinceBoot.persistenceDegraded).toBe(1);
    expect(JSON.stringify(body.checks.chat)).not.toMatch(/tenant|session|message|conversation|ip/i);
  });

  it('chat route wires both persistence-degraded paths (not a test-only counter)', () => {
    const src = readFileSync(join(__dirname, '..', 'routes', 'chat.ts'), 'utf8');
    expect(src).toContain('recordChatPersistenceDegraded');
    // Counted at the moment persistence is lost (once per turn), so
    // crisis/booking/takeover/spend-cap early returns after the flag
    // are counted too — not only the pipeline outcome path.
    expect(src).toMatch(/const markPersistenceDegraded = \(\) => \{[\s\S]{0,400}recordChatPersistenceDegraded\(\)/);
    expect(src.match(/markPersistenceDegraded\(\)/g)?.length).toBeGreaterThanOrEqual(3);
    // Deferred assistant-store failure: answer already returned,
    // owner-blind unless counted where it is caught.
    expect(src).toMatch(/Assistant message persistence failed[\s\S]{0,400}recordChatPersistenceDegraded\(\)|recordChatPersistenceDegraded\(\)[\s\S]{0,400}Assistant message persistence failed/);
  });
});
