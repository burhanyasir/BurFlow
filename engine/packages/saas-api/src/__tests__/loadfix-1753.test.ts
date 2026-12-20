import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import {
  createChatMountIpLimiter,
  createChatConcurrencyCap,
  resolveChatMaxInFlight,
  CHAT_BUSY_CODE,
  CHAT_BUSY_MESSAGE,
  CHAT_MAX_MESSAGES_PER_IP,
  DEFAULT_CHAT_MAX_IN_FLIGHT,
} from '../middleware/chat-load';
import { createQuotaGuard, DEFAULT_QUOTA_COUNT_CACHE_TTL_MS } from '../middleware/quota-guard';

// Load-fix batch 2026-12-20 17:53 (hunt P1-3/P2-4): IP limiter ahead
// of DB middleware on the chat mount, in-flight concurrency cap with
// honest 503 busy, and a 30-60s quota-count cache.

function mockRes() {
  const res: any = new EventEmitter();
  res.statusCode = 200;
  res.body = null;
  res.headers = {} as Record<string, string>;
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: any) => { res.body = b; return res; };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  return res;
}

afterEach(() => { delete process.env.CHAT_MAX_IN_FLIGHT; vi.useRealTimers(); });

describe('chat mount IP limiter (ahead of DB middleware)', () => {
  it('rejects the 21st POST from one IP with 429 before downstream runs', () => {
    const limiter = createChatMountIpLimiter();
    const downstream = vi.fn(); // stands in for auth/tenant/quota DB middleware
    let lastRes: any;
    for (let i = 0; i < CHAT_MAX_MESSAGES_PER_IP + 1; i++) {
      lastRes = mockRes();
      limiter({ method: 'POST', ip: '203.0.113.7' } as any, lastRes, downstream);
    }
    expect(downstream).toHaveBeenCalledTimes(CHAT_MAX_MESSAGES_PER_IP);
    expect(lastRes.statusCode).toBe(429);
    expect(lastRes.body.error).toContain('Rate limit exceeded');
    expect(lastRes.headers['Retry-After']).toBeTruthy();
  });

  it('does not count GET history/events polls against the message budget', () => {
    const limiter = createChatMountIpLimiter();
    const next = vi.fn();
    for (let i = 0; i < 50; i++) {
      limiter({ method: 'GET', ip: '203.0.113.8' } as any, mockRes(), next);
    }
    expect(next).toHaveBeenCalledTimes(50);
    // Full POST budget still available after the polls.
    const postNext = vi.fn();
    for (let i = 0; i < CHAT_MAX_MESSAGES_PER_IP; i++) {
      limiter({ method: 'POST', ip: '203.0.113.8' } as any, mockRes(), postNext);
    }
    expect(postNext).toHaveBeenCalledTimes(CHAT_MAX_MESSAGES_PER_IP);
  });

  it('budgets are per-IP, not global', () => {
    const limiter = createChatMountIpLimiter();
    const nextA = vi.fn(); const nextB = vi.fn();
    for (let i = 0; i < CHAT_MAX_MESSAGES_PER_IP + 5; i++) {
      limiter({ method: 'POST', ip: '203.0.113.9' } as any, mockRes(), nextA);
      limiter({ method: 'POST', ip: '203.0.113.10' } as any, mockRes(), nextB);
    }
    expect(nextA).toHaveBeenCalledTimes(CHAT_MAX_MESSAGES_PER_IP);
    expect(nextB).toHaveBeenCalledTimes(CHAT_MAX_MESSAGES_PER_IP);
  });
});

describe('chat in-flight concurrency cap', () => {
  it('admits up to the cap, then 503s with honest busy body + Retry-After', () => {
    const cap = createChatConcurrencyCap({ maxInFlight: 2 });
    const next = vi.fn();
    const r1 = mockRes(); const r2 = mockRes(); const r3 = mockRes();
    cap({ method: 'POST' } as any, r1, next);
    cap({ method: 'POST' } as any, r2, next);
    cap({ method: 'POST' } as any, r3, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(r3.statusCode).toBe(503);
    expect(r3.body.code).toBe(CHAT_BUSY_CODE);
    expect(r3.body.error).toBe(CHAT_BUSY_MESSAGE);
    expect(r3.body.message).toBe(CHAT_BUSY_MESSAGE);
    expect(r3.headers['Retry-After']).toBe('5');
  });

  it('releases the slot on finish and on client close, exactly once', () => {
    const cap = createChatConcurrencyCap({ maxInFlight: 1 });
    const next = vi.fn();
    const r1 = mockRes();
    cap({ method: 'POST' } as any, r1, next);
    const blocked = mockRes();
    cap({ method: 'POST' } as any, blocked, next);
    expect(blocked.statusCode).toBe(503);
    r1.emit('finish');
    r1.emit('close'); // double-release must not inflate capacity
    const r2 = mockRes();
    cap({ method: 'POST' } as any, r2, next);
    const stillBlocked = mockRes();
    cap({ method: 'POST' } as any, stillBlocked, next);
    expect(stillBlocked.statusCode).toBe(503);
    r2.emit('close'); // disconnect frees the slot too
    const r3 = mockRes();
    cap({ method: 'POST' } as any, r3, next);
    expect(r3.statusCode).toBe(200);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('GET polls never consume a slot', () => {
    const cap = createChatConcurrencyCap({ maxInFlight: 1 });
    const next = vi.fn();
    cap({ method: 'POST' } as any, mockRes(), next);
    for (let i = 0; i < 10; i++) cap({ method: 'GET' } as any, mockRes(), next);
    expect(next).toHaveBeenCalledTimes(11);
  });

  it('env-tunable with a safe default (typo never uncaps)', () => {
    expect(resolveChatMaxInFlight()).toBe(DEFAULT_CHAT_MAX_IN_FLIGHT);
    expect(DEFAULT_CHAT_MAX_IN_FLIGHT).toBe(20);
    process.env.CHAT_MAX_IN_FLIGHT = '7';
    expect(resolveChatMaxInFlight()).toBe(7);
    process.env.CHAT_MAX_IN_FLIGHT = 'not-a-number';
    expect(resolveChatMaxInFlight()).toBe(20);
    process.env.CHAT_MAX_IN_FLIGHT = '0';
    expect(resolveChatMaxInFlight()).toBe(20);
    expect(resolveChatMaxInFlight(3)).toBe(3);
    expect(resolveChatMaxInFlight(-5)).toBe(20);
  });
});

describe('quota count cache', () => {
  const post = (tenantId = 't1') => ({ method: 'POST', tenantId } as any);

  it('reads the count once within the TTL, subscription still fresh', () => {
    const getUsed = vi.fn(() => 5);
    const getSub = vi.fn(() => null);
    const guard = createQuotaGuard({
      getSubscription: getSub as any,
      getCurrentMonthConversations: getUsed,
      getConversationLimit: () => 10,
    });
    for (let i = 0; i < 5; i++) {
      const next = vi.fn();
      guard(post(), mockRes(), next);
      expect(next).toHaveBeenCalled();
    }
    expect(getUsed).toHaveBeenCalledTimes(1);
    expect(getSub).toHaveBeenCalledTimes(5); // plan/entitlement never cached
    expect(DEFAULT_QUOTA_COUNT_CACHE_TTL_MS).toBeGreaterThanOrEqual(30_000);
    expect(DEFAULT_QUOTA_COUNT_CACHE_TTL_MS).toBeLessThanOrEqual(60_000);
  });

  it('re-reads after TTL expiry and per tenant', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    const getUsed = vi.fn(() => 5);
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: getUsed,
      getConversationLimit: () => 10,
      countCacheTtlMs: 45_000,
    });
    guard(post('t1'), mockRes(), vi.fn());
    guard(post('t2'), mockRes(), vi.fn());
    expect(getUsed).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-12-20T12:00:44Z'));
    guard(post('t1'), mockRes(), vi.fn());
    expect(getUsed).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-12-20T12:00:46Z'));
    guard(post('t1'), mockRes(), vi.fn());
    expect(getUsed).toHaveBeenCalledTimes(3);
  });

  it('at-limit counts revalidate fresh: month reset unblocks immediately', () => {
    let used = 10;
    const getUsed = vi.fn(() => used);
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: getUsed,
      getConversationLimit: () => 10,
    });
    const blocked = mockRes();
    guard(post(), blocked, vi.fn());
    expect(blocked.statusCode).toBe(429);
    used = 0; // month rolled over inside the TTL window
    const next = vi.fn();
    guard(post(), mockRes(), next);
    expect(next).toHaveBeenCalled();
    expect(getUsed).toHaveBeenCalledTimes(2);
  });

  it('still blocks at the limit and fails closed on DB error (never cached)', () => {
    let fail = true;
    const getUsed = vi.fn(() => { if (fail) throw new Error('db down'); return 10; });
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: getUsed,
      getConversationLimit: () => 10,
    });
    const errRes = mockRes();
    guard(post(), errRes, vi.fn());
    expect(errRes.statusCode).toBe(503);
    expect(errRes.body.code).toBe('QUOTA_CHECK_FAILED');
    fail = false;
    const blocked = mockRes();
    guard(post(), blocked, vi.fn());
    expect(blocked.statusCode).toBe(429);
    expect(getUsed).toHaveBeenCalledTimes(2);
  });

  it('invalidateQuotaCache forces a fresh read; TTL 0 disables caching', () => {
    const getUsed = vi.fn(() => 5);
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: getUsed,
      getConversationLimit: () => 10,
    });
    guard(post(), mockRes(), vi.fn());
    guard.invalidateQuotaCache('t1');
    guard(post(), mockRes(), vi.fn());
    expect(getUsed).toHaveBeenCalledTimes(2);

    const getUsed2 = vi.fn(() => 5);
    const uncached = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: getUsed2,
      getConversationLimit: () => 10,
      countCacheTtlMs: 0,
    });
    uncached(post(), mockRes(), vi.fn());
    uncached(post(), mockRes(), vi.fn());
    expect(getUsed2).toHaveBeenCalledTimes(2);
  });
});
