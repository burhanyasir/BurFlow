import { describe, it, expect } from 'vitest';
import pino from 'pino';
import { Writable } from 'stream';
import { REDACT_PATHS } from '@conversation-engine/logger';

// security26: visitor session ids are bearer credentials within a
// tenant, but REDACT_PATHS had no sessionId entry — they were logged
// in full via context-logger child bindings, agent-chat takeover
// logs and the crisis log. Same gap for refresh/access/widget
// tokens, nested apiKey, and the cookie / x-widget-token /
// x-session-id headers. These tests use the REAL exported list.
function capture() {
  const logs: any[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      try { logs.push(JSON.parse(chunk.toString().trim())); } catch {}
      cb();
    },
  });
  const logger = pino({
    level: 'info',
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: undefined,
  }, stream);
  return { logger, logs };
}

describe('security26 log redaction', () => {
  it('redacts sessionId top-level and nested', () => {
    const { logger, logs } = capture();
    logger.info({ sessionId: 'session_secret-1', ctx: { sessionId: 'session_secret-2' } }, 'x');
    expect(logs[0].sessionId).toBe('[REDACTED]');
    expect(logs[0].ctx.sessionId).toBe('[REDACTED]');
    expect(JSON.stringify(logs[0])).not.toContain('session_secret');
  });

  it('redacts sessionId bound on a child logger (context logger shape)', () => {
    const { logger, logs } = capture();
    logger.child({ requestId: 'r1', tenantId: 't1', sessionId: 'session_secret-3' }).info('x');
    expect(logs[0].sessionId).toBe('[REDACTED]');
    expect(logs[0].tenantId).toBe('t1');
    expect(JSON.stringify(logs[0])).not.toContain('session_secret');
  });

  it('redacts refresh/access/widget tokens and nested apiKey', () => {
    const { logger, logs } = capture();
    logger.info({
      refreshToken: 'rt-1', accessToken: 'at-1', widgetToken: 'wt-1',
      nested: { refreshToken: 'rt-2', apiKey: 'sk-1', apiKeyHash: 'h-1' },
    }, 'x');
    expect(logs[0].refreshToken).toBe('[REDACTED]');
    expect(logs[0].accessToken).toBe('[REDACTED]');
    expect(logs[0].widgetToken).toBe('[REDACTED]');
    expect(logs[0].nested.refreshToken).toBe('[REDACTED]');
    expect(logs[0].nested.apiKey).toBe('[REDACTED]');
    expect(logs[0].nested.apiKeyHash).toBe('[REDACTED]');
  });

  it('redacts cookie and bearer headers under req.headers and headers', () => {
    const { logger, logs } = capture();
    logger.info({
      req: { headers: { cookie: 'burflow_google_state=abc', 'x-widget-token': 'wt-2', 'x-session-id': 'session_secret-4' } },
      headers: { cookie: 'a=b', 'x-widget-token': 'wt-3', 'x-session-id': 'session_secret-5' },
    }, 'x');
    expect(logs[0].req.headers.cookie).toBe('[REDACTED]');
    expect(logs[0].req.headers['x-widget-token']).toBe('[REDACTED]');
    expect(logs[0].req.headers['x-session-id']).toBe('[REDACTED]');
    expect(logs[0].headers.cookie).toBe('[REDACTED]');
    expect(JSON.stringify(logs[0])).not.toContain('session_secret');
    expect(JSON.stringify(logs[0])).not.toContain('burflow_google_state');
  });

  it('still logs non-secret correlation fields', () => {
    const { logger, logs } = capture();
    logger.info({ tenantId: 't1', conversationId: 'c1', requestId: 'r1' }, 'x');
    expect(logs[0].tenantId).toBe('t1');
    expect(logs[0].conversationId).toBe('c1');
    expect(logs[0].requestId).toBe('r1');
  });
});
