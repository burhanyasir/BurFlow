import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Ops hunt 1953 (2026-12-28): the monthly spend cap is the second
 * month-terminal chat refusal beside the conversation quota
 * (quota1153), but its 429 carried no `code`. The widget therefore
 * read it as a transient rate limit: full retry ladder (1.5s/4s/8s,
 * three more doomed POSTs burning the per-IP chat budget and a
 * concurrency slot each) ending in generic "temporarily
 * unavailable" — the exact class quota1153 fixed for the quota
 * guard, left open on the spend-cap twin. The refusal must carry a
 * stable terminal code + honest visitor copy (no plan/cost/cap
 * leak: the reader is on the business's site, not the owner).
 */
describe('ops1953 spend-cap refusal is coded terminal', () => {
  const executePipelineMock = vi.mocked(executePipeline);
  let server: http.Server | undefined;
  let port = 0;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
      port = 0;
    }
  });

  function startServer(tenantId: string, costUsd: number) {
    const conversationRepo = {
      findBySession: () => null,
      create: () => ({ id: 'conv-1', messageCount: 0 }),
      incrementMessageCount: () => {},
    };
    const messageRepo = {
      findBySession: () => null,
      create: () => ({ id: 'msg-1', messageCount: 0 }),
      incrementMessageCount: () => {},
    };
    const usageRepo = {
      incrementMessages: vi.fn(),
      getOrCreate: vi.fn(() => ({ messagesUsed: 0, costUsd })),
      getCostUsd: vi.fn(() => costUsd),
      incrementTokens: vi.fn(), incrementCost: vi.fn(),
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = tenantId;
      next();
    });
    app.use('/api/chat', createChatRoutes(conversationRepo as any, messageRepo as any, usageRepo as any));
    server = app.listen(0);
    port = (server.address() as any).port;
  }

  function requestJson(path: string, body?: any, headers?: Record<string, string>) {
    return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...(headers || {}) } },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw }));
        },
      );
      req.on('error', reject);
      req.write(body ? JSON.stringify(body) : '');
      req.end();
    });
  }

  it('JSON path: 429 with terminal code + honest copy, no plan/cost leak, pipeline never runs', async () => {
    // Unique tenant: planCostCache is module-level with a 60s TTL.
    startServer('tenant-spend-1953-json', 9999);
    const res = await requestJson('/api/chat', { message: 'price?', sessionId: 's-1953-json' });
    expect(res.statusCode).toBe(429);
    const body = JSON.parse(res.body);
    expect(body.code).toBe('MONTHLY_SPEND_LIMIT_REACHED');
    expect(body.message).toMatch(/monthly response limit/i);
    expect(body.response).toBe(body.message);
    expect(body.response).toMatch(/contact the business directly/i);
    expect(body.response).toMatch(/next month/i);
    expect(body.response).not.toMatch(/temporarily unavailable|support team/i);
    // Visitor-facing: no billing internals.
    expect(body.plan).toBeUndefined();
    expect(body.limit).toBeUndefined();
    expect(body.used).toBeUndefined();
    expect(body.upgradeUrl).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/9999|\$\d/);
    expect(executePipelineMock).not.toHaveBeenCalled();
  });

  it('stream path: same coded 429 (widget reads code before ladder)', async () => {
    startServer('tenant-spend-1953-stream', 9999);
    const res = await requestJson(
      '/api/chat/stream',
      { message: 'price?', sessionId: 's-1953-stream' },
      { accept: 'text/event-stream' },
    );
    expect(res.statusCode).toBe(429);
    const body = JSON.parse(res.body);
    expect(body.code).toBe('MONTHLY_SPEND_LIMIT_REACHED');
    expect(body.response).toMatch(/monthly response limit/i);
    expect(executePipelineMock).not.toHaveBeenCalled();
  });
});
