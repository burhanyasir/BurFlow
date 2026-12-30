import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createChatRoutes, CHAT_FALLBACK_RESPONSE } from '../routes/chat';
import { executePipeline } from '../orchestrator';
import {
  unavailableSnapshot, applyFactChange, clearFactChangesForTest,
} from '@conversation-engine/conversation-orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

// Slice B: unavailable reason codes through the chat response
// (internal log + safe client code, no secret leak) and bundle
// prove-or-suppress + fact-change policy on the live answer path.
describe('chat unavailable reason + bundle live wiring', () => {
  let server: http.Server | undefined;
  let port = 0;
  let kbText = '';
  beforeEach(() => { clearFactChangesForTest(); kbText = ''; });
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
      incrementMessages: () => {}, incrementTokens: () => {},
      incrementCost: () => {}, incrementUsage: () => {},
    };
    const kbProvider = {
      getTopicResponse: () => null,
      getAvailableTopics: () => [],
      getBusinessKnowledge: () => kbText,
      hasOwnKnowledge: () => !!kbText,
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = 'tenant-b'; next(); });
    app.use('/api/chat', createChatRoutes(
      conversationRepo as any, messageRepo as any, usageRepo as any, kbProvider as any,
    ));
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
    suggestedOptions: [], productCards: [], citations: [],
  }) as any;

  it('provider 429: safe client code, internal reason logged, secret never in body', async () => {
    start();
    const err: any = new Error('rate limit for key sk-live-SECRETVALUE');
    err.status = 429;
    vi.mocked(executePipeline).mockRejectedValue(err);
    const before = unavailableSnapshot().length;
    const res = await request('/api/chat', { message: 'vest price?', sessionId: 'b1' });
    expect(res.status).toBe(200);
    expect(res.json.response).toBe(CHAT_FALLBACK_RESPONSE);
    expect(res.json.code).toBe('rate_limited');
    expect(res.json.unavailableReason).toBe('rate_limited');
    expect(res.json.traceId).toBeTruthy();
    expect(res.raw).not.toContain('SECRETVALUE');
    expect(res.raw).not.toContain('provider-429');
    const events = unavailableSnapshot().slice(before);
    expect(events.some((e) => e.reason === 'provider-429' && e.tenantId === 'tenant-b')).toBe(true);
  });

  it('pipeline deadline: client code timeout, internal provider-timeout', async () => {
    start();
    vi.mocked(executePipeline).mockRejectedValue(new Error('chat deadline 12000ms exceeded'));
    const before = unavailableSnapshot().length;
    const res = await request('/api/chat', { message: 'vest price?', sessionId: 'b2' });
    expect(res.json.code).toBe('timeout');
    expect(unavailableSnapshot().slice(before).some((e) => e.reason === 'provider-timeout')).toBe(true);
  });

  it('SSE fallback complete event carries the safe code', async () => {
    start();
    const err: any = new Error('fetch failed 502 upstream');
    vi.mocked(executePipeline).mockRejectedValue(err);
    const res = await request('/api/chat/stream', { message: 'vest price?', sessionId: 'b3' }, { accept: 'text/event-stream' });
    expect(res.status).toBe(200);
    expect(res.raw).toContain('"code":"temporarily_unavailable"');
    expect(res.raw).not.toContain('upstream');
  });

  it('bundle: unproven VAT+sale suppresses whole quote on live path', async () => {
    start();
    kbText = '[Products] Cooling Vest — £59.95. 2-Pack — £99.95.';
    vi.mocked(executePipeline).mockResolvedValue(okResult(
      '3 vests would be £159.90 in total including VAT, sale ends 31 Dec.',
    ));
    const res = await request('/api/chat', { message: '3 vests price including VAT?', sessionId: 'b4' });
    expect(res.status).toBe(200);
    expect(res.json.response).not.toContain('159');
    expect(res.json.response).toMatch(/can't confirm the full price/i);
    expect(res.json.productCards).toEqual([]);
  });

  it('bundle: proven price+VAT+sale passes unchanged', async () => {
    start();
    kbText = '[Products] Cooling Vest — £59.95 including VAT. 2-Pack — £99.95 including VAT. Sale ends 31 Dec.';
    const answer = '3 vests would be £159.90 in total including VAT — £99.95 + £59.95 = £159.90, sale ends 31 Dec.';
    vi.mocked(executePipeline).mockResolvedValue(okResult(answer));
    const res = await request('/api/chat', { message: '3 vests price including VAT?', sessionId: 'b5' });
    expect(res.json.response).toBe(answer);
  });

  it('fact-change: scan suppresses price quote, store-api publish restores it', async () => {
    start();
    kbText = '[Products] Cooling Vest — £59.95 including VAT.';
    // Fresh result per turn: the route mutates pipelineResult when
    // suppressing, exactly as the real pipeline's per-turn object.
    vi.mocked(executePipeline).mockImplementation(async () => okResult('The vest is £59.95 including VAT.'));
    applyFactChange({ tenantId: 'tenant-b', factKey: 'price', source: 'scan', newValue: '£64.95' });
    const suppressed = await request('/api/chat', { message: 'vest price?', sessionId: 'b6' });
    expect(suppressed.json.response).not.toContain('59.95');
    applyFactChange({ tenantId: 'tenant-b', factKey: 'price', source: 'store-api', newValue: '£59.95' });
    const published = await request('/api/chat', { message: 'vest price?', sessionId: 'b7' });
    expect(published.json.response).toContain('£59.95 including VAT');
  });
});
