/**
 * security44: chat idempotency-key replay reprocessed the whole turn.
 *
 * The widget retries a timed-out turn with the SAME idempotencyKey
 * (stream-client.ts: "a retry after a timeout cannot double-persist
 * the visitor message"), and messages(conversation_id,
 * idempotency_key) is unique. But the chat handler treated the
 * unique-violation on the retry's user-message insert as a database
 * outage ("persistence unavailable — answering degraded") and then:
 *   - ran the brain/LLM again (second spend for one visitor turn),
 *   - incremented usage messages/tokens/cost again (quota + spend
 *     cap double-counted for a network retry),
 *   - re-ran lead capture / booking side effects,
 *   - stored NEITHER the retried user message NOR the assistant
 *     reply (persistenceDegraded), so the owner never sees a turn
 *     the visitor was answered on — and a replay with different
 *     text got a fresh, unrecorded answer.
 *
 * Fix: look the key up before processing. Completed turn -> replay
 * the stored assistant reply (duplicate:true, no brain/usage/lead
 * side effects). Turn still in flight -> 429 CHAT_TURN_IN_PROGRESS
 * (the widget retry ladder already retries 429, then gets the
 * replay). Abandoned turn (user row old, no assistant) -> resume
 * processing without re-inserting the user message.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
} from '@conversation-engine/saas-core';
import { createChatRoutes } from '../routes/chat';
import { executePipeline } from '../orchestrator';

vi.mock('../orchestrator', () => ({
  executePipeline: vi.fn(),
  getState: vi.fn(),
}));

let db: any;
let tenantId: string;
let server: any;
let base: string;
let usageRepo: UsageRepository;
let messageRepo: MessageRepository;
let conversationRepo: ConversationRepository;

const tick = () => new Promise((r) => setImmediate(r));
async function settle() { await tick(); await tick(); }

async function chat(body: any) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

function usageMessages(): number {
  const period = new Date().toISOString().slice(0, 7);
  return (usageRepo.getOrCreate(tenantId, period) as any).messagesUsed || 0;
}

beforeAll(async () => {
  vi.mocked(executePipeline).mockResolvedValue({
    response: 'stored answer', strategy: 'answer', mood: 'friendly', trustScore: 50,
    buyingIntentScore: 0, stage: 'discovery', state: {}, composition: { text: 'stored answer' },
    policy: { strategy: 'answer', priority: 1, buyingSignalDetected: false, canQualify: false, canShowCTA: false, detectedTopics: [], detectedUseCase: null, detectedIndustry: null },
    isRapportHandled: false, traceId: 't', latencyMs: 1, quickReplies: [],
    uiState: { buttons: [], suggestedActions: [] }, cta: null,
  } as any);

  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const user = userRepo.create({ email: 'owner44@example.test', password: 'password123', name: 'Owner44' });
  tenantId = tenantRepo.create({ name: 'Security44 Co', ownerId: user.id }).id;
  conversationRepo = new ConversationRepository(db);
  messageRepo = new MessageRepository(db);
  usageRepo = new UsageRepository(db);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.tenantId = tenantId; next(); });
  app.use('/api/chat', createChatRoutes(conversationRepo, messageRepo, usageRepo));
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

describe('security44 chat idempotency replay', () => {
  it('replay of a completed turn returns the stored reply without re-running brain or usage', async () => {
    const first = await chat({ message: 'price of the vest?', sessionId: 's-replay', idempotencyKey: 'key-replay-1' });
    expect(first.status).toBe(200);
    expect(first.body.response).toBe('stored answer');
    await settle();
    const pipelineCalls = vi.mocked(executePipeline).mock.calls.length;
    const usageBefore = usageMessages();

    const replay = await chat({ message: 'price of the vest?', sessionId: 's-replay', idempotencyKey: 'key-replay-1' });
    await settle();

    expect(replay.status).toBe(200);
    expect(replay.body.response).toBe('stored answer');
    expect(replay.body.duplicate).toBe(true);
    expect(vi.mocked(executePipeline).mock.calls.length).toBe(pipelineCalls);
    expect(usageMessages()).toBe(usageBefore);
    const conv = conversationRepo.findBySession(tenantId, 's-replay')!;
    const { messages, total } = messageRepo.listByConversation(conv.id, 1, 50);
    expect(total).toBe(2);
    expect(messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
  });

  it('replay with different text still returns the original turn, never a fresh unrecorded answer', async () => {
    const pipelineCalls = vi.mocked(executePipeline).mock.calls.length;
    const replay = await chat({ message: 'totally different question', sessionId: 's-replay', idempotencyKey: 'key-replay-1' });
    await settle();
    expect(replay.status).toBe(200);
    expect(replay.body.response).toBe('stored answer');
    expect(replay.body.duplicate).toBe(true);
    expect(vi.mocked(executePipeline).mock.calls.length).toBe(pipelineCalls);
  });

  it('same key in another session is a new turn (key is conversation-scoped)', async () => {
    const pipelineCalls = vi.mocked(executePipeline).mock.calls.length;
    const res = await chat({ message: 'price of the vest?', sessionId: 's-other', idempotencyKey: 'key-replay-1' });
    await settle();
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBeUndefined();
    expect(vi.mocked(executePipeline).mock.calls.length).toBe(pipelineCalls + 1);
  });

  it('in-flight turn (user stored, no assistant yet) gets retryable 429, not a second brain run', async () => {
    const conv = conversationRepo.create(tenantId, 's-inflight');
    messageRepo.create({
      conversationId: conv.id, tenantId, role: 'user', content: 'are you there?',
      sequenceNumber: 1, idempotencyKey: 'key-inflight-1',
    });
    const pipelineCalls = vi.mocked(executePipeline).mock.calls.length;
    const res = await chat({ message: 'are you there?', sessionId: 's-inflight', idempotencyKey: 'key-inflight-1' });
    await settle();
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('CHAT_TURN_IN_PROGRESS');
    expect(vi.mocked(executePipeline).mock.calls.length).toBe(pipelineCalls);
  });

  it('abandoned turn (old user row, no assistant) resumes and records the assistant reply', async () => {
    const conv = conversationRepo.create(tenantId, 's-abandoned');
    const userMsg = messageRepo.create({
      conversationId: conv.id, tenantId, role: 'user', content: 'old question',
      sequenceNumber: 1, idempotencyKey: 'key-abandoned-1',
    });
    db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 10 * 60_000).toISOString(), userMsg.id);
    const res = await chat({ message: 'old question', sessionId: 's-abandoned', idempotencyKey: 'key-abandoned-1' });
    await settle();
    expect(res.status).toBe(200);
    expect(res.body.response).toBe('stored answer');
    const { messages, total } = messageRepo.listByConversation(conv.id, 1, 50);
    expect(total).toBe(2);
    expect(messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
  });
});
