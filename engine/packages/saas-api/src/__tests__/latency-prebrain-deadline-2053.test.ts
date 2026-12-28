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
 * Latency hunt 2053, 2026-12-28. Residual from lat1953: the 12s chat
 * deadline covered the pipeline only. Before the brain, a turn ran
 * ~8 sequential pool ops (starter analytics, conversation,
 * idempotency, plan/usage, user-message insert, handoff re-read,
 * widget config, booking-lead restore), each with pool queue wait
 * (connectionTimeoutMillis 4s) + query_timeout 5s. A wedged/cold
 * pool could hold a turn past the widget's 25s stream attempt
 * before the deadline even started; the widget then retried into
 * the same saturated pool (max 5 vs 20 in-flight turns) and ended
 * in generic "temporarily unavailable".
 *
 * Fix contract: a pre-brain budget anchored at request start.
 * Every pre-pipeline await races the remaining budget; once it is
 * exhausted later ops are not even dispatched, and the existing
 * per-op catches decide the semantics (degraded answer, fail-open
 * handoff, honest booking-not-saved). The pipeline deadline is
 * also capped by the remaining whole-turn budget.
 */

let server: http.Server | undefined;
afterEach(async () => {
  if (server) {
    (server as any).closeAllConnections?.();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = undefined;
  vi.mocked(executePipeline).mockReset();
});

function pipelineOk() {
  vi.mocked(executePipeline).mockResolvedValue({
    response: 'ok', strategy: 'answer', mood: 'friendly', trustScore: 50,
    buyingIntentScore: 0, stage: 'discovery', composition: {}, policy: {},
    isFallback: false, latencyMs: 1, quickReplies: [], uiState: { state: 'idle' },
    cta: null, suggestedOptions: [], productCards: [], citations: [],
  } as any);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hang = () => new Promise<never>(() => {});

function request(port: number, body: any, timeoutMs = 4000) {
  const started = Date.now();
  return new Promise<{ statusCode: number; body: string; elapsedMs: number }>((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/chat/', method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: raw, elapsedMs: Date.now() - started }));
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error(`no response within ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

const POOL = { dialect: 'postgres' } as any;
const CONV = { id: 'conv1', messageCount: 0, sessionState: 'ai_managed' };

function mount(tenantId: string, opts: {
  conversationRepo?: any;
  messageRepo?: any;
  usageRepo?: any;
  leadOptions?: any;
  handoff?: any;
  widgetConfigRepo?: any;
  budgets?: any;
}) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.tenantId = tenantId; next(); });
  app.use('/api/chat', createChatRoutes(
    opts.conversationRepo ?? {
      findBySessionAsync: vi.fn(async () => CONV),
      findBySession: vi.fn(() => CONV),
      createAsync: vi.fn(async () => CONV),
      create: vi.fn(() => CONV),
      incrementMessageCountAsync: vi.fn(async () => undefined),
      incrementMessageCount: vi.fn(() => undefined),
    },
    opts.messageRepo ?? {
      createAsync: vi.fn(async (d: any) => ({ id: 'msg', ...d })),
      create: vi.fn((d: any) => ({ id: 'msg', ...d })),
      findTurnByIdempotencyKeyAsync: vi.fn(async () => null),
      findTurnByIdempotencyKey: vi.fn(() => null),
    },
    opts.usageRepo ?? {
      getOrCreateAsync: vi.fn(async () => ({ costUsd: 0 })),
      getOrCreate: vi.fn(() => ({ costUsd: 0 })),
      incrementMessagesAsync: vi.fn(async () => undefined),
      incrementUsageAsync: vi.fn(async () => undefined),
    },
    undefined,
    opts.leadOptions,
    opts.handoff,
    undefined,
    opts.widgetConfigRepo ?? { getAsync: vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' })) },
    undefined,
    POOL,
    opts.budgets,
  ) as any);
  server = app.listen(0);
  return (server.address() as any).port as number;
}

describe('pre-brain budget — wedged pool cannot hold the turn hostage', () => {
  it('conversation lookup hangs: degraded answer inside the budget, pipeline still runs', async () => {
    pipelineOk();
    const createAsync = vi.fn(async (d: any) => ({ id: 'msg', ...d }));
    const port = mount('tenant-lat2053-hang', {
      budgets: { preBrainBudgetMs: 200 },
      conversationRepo: {
        findBySessionAsync: vi.fn(hang),
        findBySession: vi.fn(() => CONV),
        createAsync: vi.fn(async () => CONV),
        create: vi.fn(() => CONV),
        incrementMessageCountAsync: vi.fn(async () => undefined),
        incrementMessageCount: vi.fn(() => undefined),
      },
      messageRepo: {
        createAsync,
        create: vi.fn((d: any) => ({ id: 'msg', ...d })),
        findTurnByIdempotencyKeyAsync: vi.fn(async () => null),
        findTurnByIdempotencyKey: vi.fn(() => null),
      },
    });
    const r = await request(port, { message: 'hello there', sessionId: 'session_lat2053a' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).response).toBe('ok');
    expect(r.elapsedMs).toBeLessThan(2000);
    expect(executePipeline).toHaveBeenCalledTimes(1);
    // Persistence degraded: the user-message insert is not dispatched
    // into the wedged pool behind the hung lookup.
    expect(createAsync).not.toHaveBeenCalled();
  });

  it('crisis reply is not held behind a hung conversation lookup', async () => {
    pipelineOk();
    const port = mount('tenant-lat2053-crisis', {
      budgets: { preBrainBudgetMs: 200 },
      conversationRepo: {
        findBySessionAsync: vi.fn(hang),
        findBySession: vi.fn(() => CONV),
        createAsync: vi.fn(async () => CONV),
        create: vi.fn(() => CONV),
        incrementMessageCountAsync: vi.fn(async () => undefined),
        incrementMessageCount: vi.fn(() => undefined),
      },
    });
    const r = await request(port, { message: 'I want to kill myself', sessionId: 'session_lat2053b' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).strategy).toBe('crisis_redirect');
    expect(r.elapsedMs).toBeLessThan(2000);
    expect(executePipeline).not.toHaveBeenCalled();
  });

  it('sequential slow ops share one budget; ops after expiry are never dispatched', async () => {
    pipelineOk();
    const widgetGetAsync = vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' }));
    const port = mount('tenant-lat2053-seq', {
      budgets: { preBrainBudgetMs: 250 },
      conversationRepo: {
        findBySessionAsync: vi.fn(async () => { await sleep(120); return CONV; }),
        findBySession: vi.fn(() => CONV),
        createAsync: vi.fn(async () => CONV),
        create: vi.fn(() => CONV),
        incrementMessageCountAsync: vi.fn(async () => undefined),
        incrementMessageCount: vi.fn(() => undefined),
      },
      usageRepo: {
        getOrCreateAsync: vi.fn(async () => { await sleep(120); return { costUsd: 0 }; }),
        getOrCreate: vi.fn(() => ({ costUsd: 0 })),
        incrementMessagesAsync: vi.fn(async () => undefined),
        incrementUsageAsync: vi.fn(async () => undefined),
      },
      messageRepo: {
        // Third sequential op: only ~10ms of budget remains, so this
        // insert must time out into the degraded path instead of
        // adding its full 500ms to the turn.
        createAsync: vi.fn(async (d: any) => { await sleep(500); return { id: 'msg', ...d }; }),
        create: vi.fn((d: any) => ({ id: 'msg', ...d })),
        findTurnByIdempotencyKeyAsync: vi.fn(async () => null),
        findTurnByIdempotencyKey: vi.fn(() => null),
      },
      widgetConfigRepo: { getAsync: widgetGetAsync },
    });
    const r = await request(port, { message: 'hello there', sessionId: 'session_lat2053c' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).response).toBe('ok');
    expect(r.elapsedMs).toBeLessThan(600);
    // Budget exhausted before the booking-type widget-config read:
    // it must not be dispatched into the pool at all.
    expect(widgetGetAsync).not.toHaveBeenCalled();
  });

  it('handoff re-read hangs: fail-open to AI inside the budget', async () => {
    pipelineOk();
    let finds = 0;
    const port = mount('tenant-lat2053-handoff', {
      budgets: { preBrainBudgetMs: 200 },
      handoff: { isAiManaged: vi.fn(() => true), getSessionState: vi.fn(() => 'ai_managed') },
      conversationRepo: {
        findBySessionAsync: vi.fn(async () => (++finds === 1 ? CONV : hang())),
        findBySession: vi.fn(() => CONV),
        createAsync: vi.fn(async () => CONV),
        create: vi.fn(() => CONV),
        incrementMessageCountAsync: vi.fn(async () => undefined),
        incrementMessageCount: vi.fn(() => undefined),
      },
    });
    const r = await request(port, { message: 'hello there', sessionId: 'session_lat2053d' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).response).toBe('ok');
    expect(r.elapsedMs).toBeLessThan(2000);
    expect(executePipeline).toHaveBeenCalledTimes(1);
  });

  it('pipeline deadline is capped by the remaining whole-turn budget', async () => {
    vi.mocked(executePipeline).mockImplementation(hang as any);
    const port = mount('tenant-lat2053-turn', {
      budgets: { preBrainBudgetMs: 5000, pipelineDeadlineMs: 5000, turnBudgetMs: 300 },
      conversationRepo: {
        findBySessionAsync: vi.fn(async () => { await sleep(120); return CONV; }),
        findBySession: vi.fn(() => CONV),
        createAsync: vi.fn(async () => CONV),
        create: vi.fn(() => CONV),
        incrementMessageCountAsync: vi.fn(async () => undefined),
        incrementMessageCount: vi.fn(() => undefined),
      },
    });
    const r = await request(port, { message: 'hello there', sessionId: 'session_lat2053e' });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).strategy).toBe('deadline_fallback');
    // ~120ms pre-brain + remaining ~180ms of turn budget, not a
    // fresh 5s pipeline deadline after the pre-brain stage.
    expect(r.elapsedMs).toBeLessThan(1200);
  });

  it('fast path unchanged: real conversation, every op dispatched, answer ok', async () => {
    pipelineOk();
    const createAsync = vi.fn(async (d: any) => ({ id: 'msg', ...d }));
    const widgetGetAsync = vi.fn(async () => ({ businessProfile: {}, companyName: 'Co' }));
    const port = mount('tenant-lat2053-fast', {
      messageRepo: {
        createAsync,
        create: vi.fn((d: any) => ({ id: 'msg', ...d })),
        findTurnByIdempotencyKeyAsync: vi.fn(async () => null),
        findTurnByIdempotencyKey: vi.fn(() => null),
      },
      widgetConfigRepo: { getAsync: widgetGetAsync },
    });
    const r = await request(port, { message: 'hello there', sessionId: 'session_lat2053f' });
    expect(r.statusCode).toBe(200);
    const body = JSON.parse(r.body);
    expect(body.response).toBe('ok');
    expect(body.conversationId).toBe('conv1');
    expect(createAsync).toHaveBeenCalled();
    expect(widgetGetAsync).toHaveBeenCalled();
  });
});
