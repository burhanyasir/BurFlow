/**
 * Ops 2353: SSE stream-cap 429s were the last uncoded refusals.
 * Visitor /chat/events sent Retry-After header-only with a bare
 * {error} body; agent /sessions/events sent neither header nor
 * code. Clients (widget reconnect, dashboard) could not tell a
 * wait-and-retry cap from a terminal refusal, nor how long to
 * wait where CORS/body was the only readable channel. Both now
 * share one coded body: EVENT_STREAM_LIMIT + retryAfterSeconds,
 * header and body agree (ops2253 precedent).
 */
import { describe, it, expect } from 'vitest';
import {
  sendEventStreamLimitExceeded,
  EVENT_STREAM_LIMIT_RETRY_AFTER_SECONDS,
} from '../services/takeover-events';

function fakeRes() {
  const res: any = {
    headers: {} as Record<string, string>,
    statusCode: 200,
    body: undefined as any,
    setHeader(name: string, value: string) { res.headers[name] = value; },
    status(s: number) { res.statusCode = s; return res; },
    json(b: any) { res.body = b; return res; },
  };
  return res;
}

describe('event-stream cap 429 honesty (ops2353)', () => {
  it('coded body, retryAfterSeconds matches the Retry-After header', () => {
    const res = fakeRes();
    sendEventStreamLimitExceeded(res, 'Too many live event streams. Please retry shortly.');
    expect(res.statusCode).toBe(429);
    expect(res.body.error).toContain('Too many live event streams');
    expect(res.body.code).toBe('EVENT_STREAM_LIMIT');
    expect(res.body.retryAfterSeconds).toBe(EVENT_STREAM_LIMIT_RETRY_AFTER_SECONDS);
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(String(res.body.retryAfterSeconds)).toBe(res.headers['Retry-After']);
  });
});
