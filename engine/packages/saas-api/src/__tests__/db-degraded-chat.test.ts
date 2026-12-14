import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes } from '../routes/chat';
import { composeResponse } from '../orchestrator/response-composer';
import { createInitialState } from '../orchestrator/state-manager';
import { DEFAULT_TENANT_POLICY } from '../orchestrator/types';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

const circuitError = () => { throw new Error('database unavailable (circuit open after repeated stalls)'); };

describe('chat during database stall', () => {
  let server: http.Server | undefined;
  let port = 0;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function start() {
    const conversationRepo = { findBySession: circuitError, create: circuitError, incrementMessageCount: circuitError };
    const messageRepo = { create: circuitError, listOperatorAfter: circuitError };
    const usageRepo = { getOrCreate: circuitError, incrementMessages: circuitError, incrementTokens: circuitError, incrementCost: circuitError };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-1'; next(); });
    app.use('/api/chat', createChatRoutes(conversationRepo as any, messageRepo as any, usageRepo as any));
    server = app.listen(0);
    port = (server.address() as any).port;
  }

  function request(method: string, path: string, body?: any) {
    return new Promise<{ status: number; json: any }>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json' } }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(raw || '{}') }));
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : '');
    });
  }

  it('still answers when persistence is circuit-open', async () => {
    start();
    vi.mocked(executePipeline).mockResolvedValue({
      response: 'The cooling vest is A$59.95.', strategy: 'answer', mood: 'friendly',
      trustScore: 80, buyingIntentScore: 40, stage: 'discovery', composition: {},
      policy: {}, latencyMs: 5, quickReplies: [], uiState: { state: 'idle' },
      cta: null, suggestedOptions: [],
    } as any);
    const res = await request('POST', '/api/chat', { message: 'How much is the vest?', sessionId: 's1' });
    expect(res.status).toBe(200);
    expect(res.json.response).toContain('A$59.95');
  });

  it('composer keeps decimal prices intact', () => {
    const state = createInitialState('s-price', 'tenant-1', DEFAULT_TENANT_POLICY);
    const out = composeResponse(
      'The Dog Cooling Vest — Wet, Wring & Wear is A$59.95.',
      state,
      'How much is the dog cooling vest?',
    );
    expect(out.text).toContain('A$59.95');
  });

  it('history poll returns empty instead of 500 during a stall', async () => {
    start();
    const res = await request('GET', '/api/chat/history?sessionId=s1&after=0');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ messages: [], total: 0 });
  });
});
