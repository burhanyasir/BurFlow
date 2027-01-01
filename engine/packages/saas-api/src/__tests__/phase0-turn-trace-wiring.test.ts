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
 * Phase 0 turn trace wiring (2027-01-01): with BURFLOW_TURN_TRACE=1
 * a real chat turn through createChatRoutes emits exactly one
 * burflow_turn_trace JSON line (JSON and SSE paths); with the flag
 * unset the same turn emits none and answers identically.
 */
describe('phase0 turn trace wiring', () => {
  const executePipelineMock = vi.mocked(executePipeline);

  class MemoryRepo {
    public created: any[] = [];
    findBySession() { return null; }
    create(data: any) { this.created.push(data); return { id: 'conv-1', ...data }; }
    incrementMessageCount() {}
  }

  const conversationRepo = new MemoryRepo();
  const messageRepo = new MemoryRepo();
  const usageRepo = {
    incrementMessages: vi.fn(),
    getOrCreate: vi.fn(() => ({ messagesUsed: 0 })),
    getCostUsd: vi.fn(() => 0),
    incrementTokens: vi.fn(),
    incrementCost: vi.fn(),
  };

  let server: http.Server | undefined;
  let port = 0;
  const originalFlag = process.env.BURFLOW_TURN_TRACE;

  beforeEach(() => {
    vi.clearAllMocks();
    conversationRepo.created = [];
    messageRepo.created = [];
    executePipelineMock.mockReturnValue({
      response: 'The vest is A$59.95 — order at https://wagbreeze.store/vest?token=secret',
      strategy: 'answer',
      mood: 'friendly',
      trustScore: 80,
      buyingIntentScore: 40,
      stage: 'discovery',
      state: {} as any,
      composition: { text: 'x', leakageDetected: false, duplicatesRemoved: 0 },
      policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
      uiState: { buttons: [], suggestedActions: [] },
      cta: null,
      isRapportHandled: false,
      traceId: 'trace-1',
      latencyMs: 12,
      productCards: [],
      suggestedOptions: [],
      quickReplies: [],
      citations: [],
    } as any);
  });

  afterEach(async () => {
    if (originalFlag === undefined) delete process.env.BURFLOW_TURN_TRACE;
    else process.env.BURFLOW_TURN_TRACE = originalFlag;
    vi.restoreAllMocks();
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
      req.tenant = { id: 'tenant-1', slug: 'demo-fashion' };
      next();
    });
    app.use('/api/chat', createChatRoutes(
      conversationRepo as any, messageRepo as any, usageRepo as any,
    ));
    server = app.listen(0);
    port = (server.address() as any).port;
  }

  function requestJson(path: string, body: any, headers?: Record<string, string>) {
    return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1', port, path, method: 'POST',
          headers: { 'content-type': 'application/json', ...(headers || {}) },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw }));
        },
      );
      req.on('error', reject);
      req.write(JSON.stringify(body));
      req.end();
    });
  }

  function traceLines(spy: ReturnType<typeof vi.spyOn>): any[] {
    return spy.mock.calls
      .map((call: any[]) => String(call[0]))
      .filter((line: string) => line.includes('"burflow_turn_trace"'))
      .map((line: string) => JSON.parse(line));
  }

  it('flag ON: JSON turn emits one trace line with claim ledger, no token leak', async () => {
    process.env.BURFLOW_TURN_TRACE = '1';
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    startServer();
    const res = await requestJson('/api/chat', { message: 'price?', sessionId: 'abc' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).response).toContain('A$59.95');

    const lines = traceLines(spy);
    expect(lines).toHaveLength(1);
    expect(lines[0].tenantSlug).toBe('demo-fashion');
    expect(lines[0].route).toBe('llm');
    expect(lines[0].claims.prices).toEqual(['A$59.95']);
    expect(lines[0].claims.links).toEqual(['https://wagbreeze.store/vest']);
    expect(JSON.stringify(lines[0])).not.toContain('secret');
    expect(lines[0].latencyMs.total).toBeGreaterThanOrEqual(0);
    expect(lines[0].latencyMs.pipeline).not.toBeNull();
  });

  it('flag ON: SSE turn emits one trace line', async () => {
    process.env.BURFLOW_TURN_TRACE = '1';
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    startServer();
    const res = await requestJson(
      '/api/chat/stream', { message: 'price?', sessionId: 'abc' },
      { accept: 'text/event-stream' },
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('complete');
    expect(traceLines(spy)).toHaveLength(1);
  });

  it('flag OFF (default): no trace line, answer unchanged', async () => {
    delete process.env.BURFLOW_TURN_TRACE;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    startServer();
    const res = await requestJson('/api/chat', { message: 'price?', sessionId: 'abc' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).response).toContain('A$59.95');
    expect(traceLines(spy)).toEqual([]);
  });
});
