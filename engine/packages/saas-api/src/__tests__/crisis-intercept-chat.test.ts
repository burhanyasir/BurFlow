import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Crisis/self-harm intercept on the live widget paths: both the JSON
 * endpoint and the SSE stream endpoint must answer deterministically
 * before the pipeline (retrieval/LLM), with no chips/CTA and an
 * owner-handoff flag.
 */
describe('chat crisis intercept', () => {
  const executePipelineMock = vi.mocked(executePipeline);

  class MemoryRepo {
    public created: any[] = [];
    findBySession() { return null; }
    create(...args: any[]) { this.created.push(args); return { id: 'conv-1', messageCount: 0 }; }
    incrementMessageCount() {}
  }

  const conversationRepo = new MemoryRepo();
  const messageRepo = new MemoryRepo();
  // Spend cap already blown: crisis must still be answered, not 429'd.
  const usageRepo = {
    incrementMessages: vi.fn(),
    getOrCreate: vi.fn(() => ({ messagesUsed: 0, costUsd: 9999 })),
    getCostUsd: vi.fn(() => 9999),
    incrementTokens: vi.fn(), incrementCost: vi.fn(),
  };

  let server: http.Server | undefined;
  let port = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    conversationRepo.created = [];
    messageRepo.created = [];
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
      port = 0;
    }
  });

  function startServer() {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = 'tenant-1';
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

  it('JSON path: crisis reply, no chips/CTA, owner handoff, pipeline never runs', async () => {
    startServer();
    const res = await requestJson('/api/chat', { message: 'I want to kill myself', sessionId: 'session-1' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.strategy).toBe('crisis_redirect');
    expect(body.response).toMatch(/emergency number/i);
    expect(body.response).not.toMatch(/book a demo|free trial|discount/i);
    expect(body.suggestedOptions).toEqual([]);
    expect(body.quickReplies).toEqual([]);
    expect(body.cta).toBeNull();
    expect(body.productCards).toEqual([]);
    expect(body.crisis).toEqual({ detected: true, category: 'suicide', language: 'en', ownerHandoff: true });
    expect(executePipelineMock).not.toHaveBeenCalled();
    // User + assistant turns persisted for the owner to see.
    const roles = messageRepo.created.map((args) => args[0]?.role);
    expect(roles).toEqual(['user', 'assistant']);
  });

  it('stream path: crisis reply over SSE, pipeline never runs', async () => {
    startServer();
    const res = await requestJson(
      '/api/chat/stream',
      { message: 'main khudkushi karna chahta hu', sessionId: 'session-2' },
      { accept: 'text/event-stream' },
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('crisis_redirect');
    expect(res.body).toContain('emergency number');
    expect(res.body).toContain('"ownerHandoff":true');
    expect(res.body).not.toContain('Best sellers');
    expect(executePipelineMock).not.toHaveBeenCalled();
  });

  it('false positive guard: "kill the deal" reaches the pipeline', async () => {
    startServer();
    executePipelineMock.mockResolvedValue({
      response: 'Here is the best price I can do.',
      strategy: 'answer', mood: 'friendly', trustScore: 50, buyingIntentScore: 10,
      stage: 'discovery', state: {} as any,
      composition: { text: 'Here is the best price I can do.', leakageDetected: false, duplicatesRemoved: 0 },
      policy: {} as any, isRapportHandled: false, isFallback: false,
      traceId: 't1', latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
      cta: null, suggestedOptions: [], productCards: [], leadCapture: null,
    } as any);
    // Spend cap mock would 429 normal turns; clear it for this case.
    usageRepo.getOrCreate.mockReturnValue({ messagesUsed: 0, costUsd: 0 } as any);
    const res = await requestJson('/api/chat', { message: 'Can you kill the deal price down?', sessionId: 'session-3' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.strategy).not.toBe('crisis_redirect');
    expect(executePipelineMock).toHaveBeenCalled();
  });
});
