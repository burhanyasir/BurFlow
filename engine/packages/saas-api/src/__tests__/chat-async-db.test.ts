import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

function mockPipeline() {
  vi.mocked(executePipeline).mockResolvedValue({
    response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50,
    buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
    isFallback: true, latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
    cta: null, suggestedOptions: [], productCards: [], citations: [],
  } as any);
}

function buildRepos() {
  const syncBomb = () => { throw new Error('sync repo must not be used with asyncDb'); };
  return {
    conversationRepo: {
      findBySession: vi.fn(syncBomb),
      create: vi.fn(syncBomb),
      incrementMessageCount: vi.fn(syncBomb),
      findBySessionAsync: vi.fn(async () => null),
      createAsync: vi.fn(async () => ({ id: 'conv-async', messageCount: 0 })),
      incrementMessageCountAsync: vi.fn(async () => undefined),
    },
    messageRepo: {
      create: vi.fn(syncBomb),
      listOperatorAfter: vi.fn(syncBomb),
      createAsync: vi.fn(async (d: any) => ({ id: 'msg', ...d })),
      listOperatorAfterAsync: vi.fn(async () => [{
        id: 'op-1', conversationId: 'conv-async', role: 'assistant',
        content: 'agent reply', sequenceNumber: 3, sender: 'agent',
        createdAt: new Date().toISOString(),
      }]),
    },
    usageRepo: {
      getOrCreate: vi.fn(syncBomb),
      incrementMessages: vi.fn(syncBomb),
      incrementTokens: vi.fn(syncBomb),
      incrementCost: vi.fn(syncBomb),
      incrementUsage: vi.fn(syncBomb),
      getOrCreateAsync: vi.fn(async () => ({ costUsd: 0 })),
      incrementMessagesAsync: vi.fn(async () => undefined),
      incrementUsageAsync: vi.fn(async () => undefined),
    },
    analyticsRepo: {
      record: vi.fn(syncBomb),
      recordAsync: vi.fn(async () => undefined),
    },
    unansweredRepo: {
      capture: vi.fn(syncBomb),
      captureAsync: vi.fn(async () => ({})),
    },
    widgetConfigRepo: {
      get: vi.fn(syncBomb),
      getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Async Co' })),
    },
  };
}

let server: http.Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

function start(app: express.Express): number {
  server = app.listen(0);
  return (server.address() as any).port;
}

function requestJson(port: number, method: string, path: string, body?: any) {
  return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json' } },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw }));
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

describe('chat route — asyncDb wiring', () => {
  it('uses async repo variants (and no sync repos) when asyncDb is present', async () => {
    mockPipeline();
    const repos = buildRepos();
    const asyncDb = { dialect: 'postgres' } as any;
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-async-1'; next(); });
    app.use('/api/chat', createChatRoutes(
      repos.conversationRepo as any, repos.messageRepo as any, repos.usageRepo as any,
      undefined,
      { analyticsRepo: repos.analyticsRepo as any, getStarterOptions: () => ['hello'] },
      undefined, repos.unansweredRepo as any, repos.widgetConfigRepo as any,
      undefined, asyncDb,
    ));
    const port = start(app);

    const res = await requestJson(port, 'POST', '/api/chat/', { message: 'hello', sessionId: 'session_async1' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).response).toBe('ok');

    // Post-response bookkeeping runs on setImmediate.
    await vi.waitFor(() => {
      expect(repos.unansweredRepo.captureAsync).toHaveBeenCalled();
      expect(repos.usageRepo.incrementUsageAsync).toHaveBeenCalled();
      expect(repos.conversationRepo.incrementMessageCountAsync).toHaveBeenCalledTimes(2);
    });

    expect(repos.conversationRepo.findBySessionAsync).toHaveBeenCalledWith(asyncDb, 'tenant-async-1', 'session_async1');
    expect(repos.conversationRepo.createAsync).toHaveBeenCalledWith(asyncDb, 'tenant-async-1', 'session_async1');
    expect(repos.messageRepo.createAsync).toHaveBeenCalledTimes(2); // user + assistant
    expect(repos.usageRepo.getOrCreateAsync).toHaveBeenCalledWith(asyncDb, 'tenant-async-1', expect.any(String));
    expect(repos.analyticsRepo.recordAsync).toHaveBeenCalledWith(
      asyncDb, 'tenant-async-1', 'starter_chip_click', expect.objectContaining({ option: 'hello' }),
    );
    expect(repos.widgetConfigRepo.getAsync).toHaveBeenCalledWith(asyncDb, 'tenant-async-1');
    expect(repos.unansweredRepo.captureAsync).toHaveBeenCalledWith(
      asyncDb, expect.objectContaining({ tenantId: 'tenant-async-1', question: 'hello' }),
    );

    const hist = await requestJson(port, 'GET', '/api/chat/history?sessionId=session_async1&after=2');
    expect(hist.statusCode).toBe(200);
    expect(JSON.parse(hist.body).messages).toHaveLength(1);
    expect(repos.messageRepo.listOperatorAfterAsync).toHaveBeenCalledWith(
      asyncDb, 'tenant-async-1', 'session_async1', 2, 50,
    );

    // No sync repo method was touched anywhere on the turn.
    for (const repo of Object.values(repos)) {
      for (const [name, fn] of Object.entries(repo)) {
        if (!name.endsWith('Async')) expect(fn, name).not.toHaveBeenCalled();
      }
    }
  });

  it('falls back to sync repos when asyncDb is absent', async () => {
    mockPipeline();
    const conversationRepo = {
      findBySession: vi.fn(() => null),
      create: vi.fn(() => ({ id: 'conv-sync', messageCount: 0 })),
      incrementMessageCount: vi.fn(),
    };
    const messageRepo = { create: vi.fn(() => ({ id: 'm' })), listOperatorAfter: vi.fn(() => []) };
    const usageRepo = {
      getOrCreate: vi.fn(() => ({ costUsd: 0 })),
      incrementMessages: vi.fn(), incrementTokens: vi.fn(), incrementCost: vi.fn(),
      incrementUsage: vi.fn(),
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-sync-1'; next(); });
    app.use('/api/chat', createChatRoutes(
      conversationRepo as any, messageRepo as any, usageRepo as any,
    ));
    const port = start(app);

    const res = await requestJson(port, 'POST', '/api/chat/', { message: 'hi there', sessionId: 'session_sync1' });
    expect(res.statusCode).toBe(200);
    expect(conversationRepo.create).toHaveBeenCalled();
    expect(messageRepo.create).toHaveBeenCalled();
    await vi.waitFor(() => expect(usageRepo.incrementUsage).toHaveBeenCalled());
  });
});
