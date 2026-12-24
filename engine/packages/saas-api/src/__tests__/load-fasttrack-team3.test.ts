import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase, ConversationRepository } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';

const TEST_DB = join(__dirname, '__test_load_fasttrack__.db');

describe('load fast-track (team3)', () => {
  const db: any = (() => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    return createDatabase(TEST_DB);
  })();
  afterAll(() => {
    try { db.close(); } catch {}
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('health exposes recent-window event-loop lag beside cumulative', async () => {
    const app = express();
    app.use(createHealthRoutes(db));
    const body: any = await new Promise((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/health' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve(JSON.parse(data)); });
        }).on('error', reject);
      });
    });
    expect(typeof body.eventLoopLagRecentP95Ms).toBe('number');
    expect(typeof body.eventLoopLagRecentMaxMs).toBe('number');
    expect(body.eventLoopLagRecentMaxMs).toBeGreaterThanOrEqual(0);
  });

  it('incrementMessageCount amount=2 is one update worth two messages', () => {
    db.prepare('PRAGMA foreign_keys = OFF').run();
    const repo = new ConversationRepository(db);
    const conv = repo.create('tenant-load', 'session-load');
    repo.incrementMessageCount(conv.id, 2);
    expect(repo.findById(conv.id)?.messageCount).toBe(2);
    repo.incrementMessageCount(conv.id);
    expect(repo.findById(conv.id)?.messageCount).toBe(3);
    // Invalid amounts clamp to 1, never zero/negative.
    repo.incrementMessageCount(conv.id, 0);
    expect(repo.findById(conv.id)?.messageCount).toBe(4);
  });
});
