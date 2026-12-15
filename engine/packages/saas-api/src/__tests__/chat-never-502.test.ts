import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes, CHAT_FALLBACK_RESPONSE } from '../routes/chat';
import { executePipeline } from '../orchestrator';
import { UpstreamLLMError } from '@conversation-engine/conversation-orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

/**
 * Regression (WagBreeze 30Q eval Q18, 2026-12-15): "How long does it
 * stay cool?" returned HTTP 502 with a Render HTML error page and an
 * empty answer. The widget chat endpoint must never 5xx or return an
 * empty bubble for a visitor question — any orchestrator/LLM/DB throw,
 * timeout, or empty answer maps to a 200 honest fallback with
 * suggested options; the real error is logged server-side.
 */
describe('widget chat never 502/empty', () => {
  let server: http.Server | undefined;
  let port = 0;
  afterEach(async () => {
    vi.mocked(executePipeline).mockReset();
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  function start() {
    const conversationRepo = {
      findBySession: () => null,
      create: (_t: string, s: string) => ({ id: `conv_${s}`, messageCount: 0 }),
      incrementMessageCount: () => {},
    };
    const messageRepo = { create: () => {}, listOperatorAfter: () => [] };
    const usageRepo = {
      getOrCreate: () => ({ costUsd: 0 }),
      incrementMessages: () => {},
      incrementTokens: () => {},
      incrementCost: () => {},
      incrementUsage: () => {},
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-1'; next(); });
    app.use('/api/chat', createChatRoutes(conversationRepo as any, messageRepo as any, usageRepo as any));
    server = app.listen(0);
    port = (server.address() as any).port;
  }

  function request(path: string, body: any, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; raw: string; json: any }>((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let json: any = null;
            try { json = JSON.parse(raw || '{}'); } catch {}
            resolve({ status: res.statusCode || 0, raw, json });
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  }

  const okResult = (response: any) => ({
    response, strategy: 'answer', mood: 'neutral', trustScore: 0,
    buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
    latencyMs: 5, quickReplies: [], uiState: { state: 'idle' }, cta: null,
    suggestedOptions: [],
  }) as any;

  it('orchestrator throws => 200 honest fallback with suggested options (Q18 duration question)', async () => {
    start();
    vi.mocked(executePipeline).mockRejectedValue(new Error('boom'));
    const res = await request('/api/chat', { message: 'How long does it stay cool?', sessionId: 'q18' });
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(CHAT_FALLBACK_RESPONSE);
    expect(res.json.isFallback).toBe(true);
    expect(res.json.suggestedOptions.length).toBeGreaterThan(0);
    expect(res.json.sessionId).toBe('q18');
  });

  it('upstream LLM error => 200 fallback, never 502', async () => {
    start();
    vi.mocked(executePipeline).mockRejectedValue(
      new UpstreamLLMError('provider down', { code: 'UPSTREAM_LLM_FAILURE' }),
    );
    const res = await request('/api/chat', { message: 'How long does it stay cool?', sessionId: 'q18b' });
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(CHAT_FALLBACK_RESPONSE);
    expect(res.json.suggestedOptions.length).toBeGreaterThan(0);
  });

  it('empty answer => 200 fallback instead of empty bubble', async () => {
    start();
    vi.mocked(executePipeline).mockResolvedValue(okResult(''));
    const res = await request('/api/chat', { message: 'How long does it stay cool?', sessionId: 'q18c' });
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(CHAT_FALLBACK_RESPONSE);
    expect(res.json.isFallback).toBe(true);
  });

  it('whitespace / missing answer => 200 fallback', async () => {
    start();
    vi.mocked(executePipeline).mockResolvedValue(okResult('   '));
    const res = await request('/api/chat', { message: 'How long does it stay cool?', sessionId: 'q18d' });
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(CHAT_FALLBACK_RESPONSE);

    vi.mocked(executePipeline).mockResolvedValue(okResult(undefined));
    const res2 = await request('/api/chat', { message: 'How long does it stay cool?', sessionId: 'q18e' });
    expect(res2.status).toBe(200);
    expect(res2.json.response).toBe(CHAT_FALLBACK_RESPONSE);
  });

  it('SSE stream: orchestrator throws => fallback token + complete, status 200', async () => {
    start();
    vi.mocked(executePipeline).mockRejectedValue(new Error('boom'));
    const res = await request(
      '/api/chat/stream',
      { message: 'How long does it stay cool?', sessionId: 'q18f' },
      { accept: 'text/event-stream' },
    );
    expect(res.status).toBe(200);
    expect(res.raw).toContain(CHAT_FALLBACK_RESPONSE);
    expect(res.raw).toContain('"type":"complete"');
    expect(res.raw).not.toContain('"type":"error"');
  });

  it('normal answer still passes through untouched', async () => {
    start();
    vi.mocked(executePipeline).mockResolvedValue(
      okResult('It stays cool while damp — re-wet it as it dries.'),
    );
    const res = await request('/api/chat', { message: 'How long does it stay cool?', sessionId: 'q18g' });
    expect(res.status).toBe(200);
    expect(res.json.response).toContain('re-wet it as it dries');
    expect(res.json.isFallback).toBeUndefined();
  });
});
