import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { publicChatAuth, requireAllowedOrigin } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createQuotaGuard } from '../middleware/quota-guard';
import { mintWidgetToken } from '../utils/widget-token';
import {
  recordChatTurn,
  recordChatAdmissionFailure,
  chatTurnStats,
  resetChatTurnStats,
  CHAT_ADMISSION_DEGRADED_THRESHOLD,
} from '../utils/chat-turn-stats';

// Team OPS hunt 1853 (2026-12-28): pre-route admission failures on
// the /api/chat mount chain were invisible in checks.chat. A visitor
// POST whose widget-token account lookup, origin/widget-config
// lookup, tenant-row read or quota verification hit a DB error got
// a 503/500 (widget retries, then the unavailable bubble) BEFORE the
// chat route ran — so no turn, no CHAT_BUSY, no persistence event
// was recorded and checks.chat read healthy through exactly the
// intermittent "temporarily unavailable" class. The DB probe beside
// it only proves SELECT-1 liveness; a failing quota-count or
// widget-config read passes it. Server-side admission failures now
// count in the same recent window, by coarse kind (counts only —
// never tenant/session/IP on this unauthenticated endpoint), and
// degrade at the retry-ladder threshold (CHAT_BUSY precedent: the
// widget's 1.5s/4s/8s ladder absorbs a lone blip; three is one
// visitor exhausting it or the start of an outage). Client faults
// stay out: 401/403/404 auth/origin rejections and 429 quota/rate
// limits are not system failures. Still NOT part of
// allHealthy/readiness (ops-0232 precedent).

const MIN = 60_000;
const SECRET = 'synthetic-test-secret-ops1853';
const chatPost = { method: 'POST', baseUrl: '/api/chat', originalUrl: '/api/chat/stream' };

function request(
  app: express.Express,
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          server.close();
          let body: any = null;
          try { body = JSON.parse(data); } catch { body = data; }
          resolve({ status: res.statusCode, body });
        });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

describe('chat admission-failure observability (ops 1853)', () => {
  beforeEach(() => {
    resetChatTurnStats();
    process.env.WIDGET_SECRET = SECRET;
  });
  afterEach(() => { delete process.env.WIDGET_SECRET; });

  it('empty process: zero admission failures, healthy', () => {
    const s = chatTurnStats();
    expect(s.status).toBe('healthy');
    expect(s.recent.admissionFailed).toBe(0);
    expect(s.recent.admissionByKind).toEqual({
      auth_lookup: 0, account_lookup: 0, origin_lookup: 0, quota_check: 0,
    });
    expect(s.recent.lastAdmissionFailureAt).toBeNull();
    expect(s.sinceBoot.admissionFailed).toBe(0);
  });

  it('below the ladder threshold: visible but healthy; at threshold: degraded despite answered turns', () => {
    const now = Date.now();
    for (let i = 0; i < 10; i++) recordChatTurn('answered', 400, now - i * 1000);
    recordChatAdmissionFailure('quota_check', chatPost, now - 3000);
    recordChatAdmissionFailure('account_lookup', chatPost, now - 2000);
    let s = chatTurnStats(now);
    expect(s.recent.admissionFailed).toBe(2);
    expect(s.recent.admissionByKind.quota_check).toBe(1);
    expect(s.recent.admissionByKind.account_lookup).toBe(1);
    expect(s.recent.lastAdmissionFailureAt).toBe(new Date(now - 2000).toISOString());
    expect(s.status).toBe('healthy');

    recordChatAdmissionFailure('quota_check', chatPost, now - 1000);
    s = chatTurnStats(now);
    expect(s.recent.admissionFailed).toBe(CHAT_ADMISSION_DEGRADED_THRESHOLD);
    expect(s.sinceBoot.admissionFailed).toBe(3);
    expect(s.sinceBoot.admissionByKind.quota_check).toBe(2);
    expect(s.recent.errorFallback).toBe(0);
    expect(s.recent.busyRejected).toBe(0);
    expect(s.status).toBe('degraded');
  });

  it('events older than the window do not degrade; since-boot keeps them', () => {
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      recordChatAdmissionFailure('origin_lookup', chatPost, now - (20 + i) * MIN);
    }
    recordChatTurn('answered', 400, now);
    const s = chatTurnStats(now);
    expect(s.recent.admissionFailed).toBe(0);
    expect(s.recent.lastAdmissionFailureAt).toBeNull();
    expect(s.sinceBoot.admissionFailed).toBe(5);
    expect(s.sinceBoot.admissionByKind.origin_lookup).toBe(5);
    expect(s.status).toBe('healthy');
  });

  it('only chat-turn POSTs count — polls and other mounts never pollute the signal', () => {
    const now = Date.now();
    recordChatAdmissionFailure('account_lookup', { method: 'GET', baseUrl: '/api/chat', originalUrl: '/api/chat/history' }, now);
    recordChatAdmissionFailure('account_lookup', { method: 'POST', baseUrl: '/api/dashboard', originalUrl: '/api/dashboard/x' }, now);
    recordChatAdmissionFailure('account_lookup', { method: 'POST', baseUrl: '/api/chatbot', originalUrl: '/api/chatbot' }, now);
    recordChatAdmissionFailure('account_lookup', { method: 'POST', baseUrl: '/api/widget/behavior', originalUrl: '/api/widget/behavior' }, now);
    expect(chatTurnStats(now).recent.admissionFailed).toBe(0);
    // Bare originalUrl (no baseUrl) still recognises the chat mount.
    recordChatAdmissionFailure('account_lookup', { method: 'POST', originalUrl: '/api/chat/stream?x=1' }, now);
    recordChatAdmissionFailure('account_lookup', { method: 'POST', originalUrl: '/api/chat' }, now);
    expect(chatTurnStats(now).recent.admissionFailed).toBe(2);
  });

  it('ring stays bounded under an admission outage flood', () => {
    const now = Date.now();
    for (let i = 0; i < 2000; i++) recordChatAdmissionFailure('auth_lookup', chatPost, now - i);
    const s = chatTurnStats(now);
    expect(s.sinceBoot.admissionFailed).toBe(2000);
    expect(s.recent.admissionFailed).toBeLessThanOrEqual(500);
    expect(s.status).toBe('degraded');
  });

  it('quota guard DB failure on chat POST counts quota_check; quota-exceeded 429 does not', async () => {
    let fail = true;
    const guard = createQuotaGuard({
      getSubscription: () => null,
      getCurrentMonthConversations: () => { if (fail) throw new Error('db down'); return 10; },
      getConversationLimit: () => 10,
      countCacheTtlMs: 0,
    });
    const app = express();
    app.use('/api/chat', (req: any, _res: any, next: any) => { req.tenantId = 't-ops1853'; next(); }, guard,
      (_req: any, res: any) => res.json({ ok: true }));
    const down = await request(app, 'POST', '/api/chat/stream');
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('QUOTA_CHECK_FAILED');
    expect(chatTurnStats().recent.admissionByKind.quota_check).toBe(1);

    fail = false; // at limit now: 429 is a plan state, not a system failure
    const limited = await request(app, 'POST', '/api/chat/stream');
    expect(limited.status).toBe(429);
    expect(chatTurnStats().recent.admissionFailed).toBe(1);
  });

  it('origin/widget-config lookup failure on chat POST counts origin_lookup; GET poll does not', async () => {
    const throwingConfigRepo: any = { get: () => { throw new Error('db down'); } };
    const app = express();
    app.use('/api/chat', (req: any, _res: any, next: any) => { req.tenantId = 't-ops1853-origin'; next(); },
      requireAllowedOrigin(throwingConfigRepo),
      (_req: any, res: any) => res.json({ ok: true }));
    const down = await request(app, 'POST', '/api/chat/stream');
    expect(down.status).toBe(503);
    expect(chatTurnStats().recent.admissionByKind.origin_lookup).toBe(1);
    const poll = await request(app, 'GET', '/api/chat/history');
    expect(poll.status).toBe(503);
    expect(chatTurnStats().recent.admissionFailed).toBe(1);
  });

  it('widget-token account lookup failure counts account_lookup; API-key DB failure counts auth_lookup', async () => {
    const throwingTenantRepo: any = {
      findById: () => { throw new Error('db down'); },
      findBySlug: () => { throw new Error('db down'); },
    };
    const throwingKeyRepo: any = { findByPrefix: () => { throw new Error('db down'); } };
    const app = express();
    app.use('/api/chat', publicChatAuth('jwt-secret-ops1853', throwingKeyRepo, throwingTenantRepo),
      (_req: any, res: any) => res.json({ ok: true }));
    const now = Math.floor(Date.now() / 1000);
    const token = mintWidgetToken(
      { tenantId: 't-ops1853-auth', type: 'widget', iat: now, exp: now + 1800 }, SECRET);
    const down = await request(app, 'POST', '/api/chat/stream', { 'x-widget-token': token });
    expect(down.status).toBe(503);
    expect(chatTurnStats().recent.admissionByKind.account_lookup).toBe(1);

    const keyDown = await request(app, 'POST', '/api/chat/stream', { 'x-api-key': 'bfk_ops1853key' });
    expect(keyDown.status).toBe(401); // masked as auth today — but now counted
    expect(chatTurnStats().recent.admissionByKind.auth_lookup).toBe(1);
  });

  it('tenant-row read failure (next(err) 500) counts on chat mount only', async () => {
    const throwingTenantRepo: any = { findById: () => { throw new Error('db down'); } };
    const app = express();
    const preset = (req: any, _res: any, next: any) => { req.tenantId = 't-ops1853-tenant'; next(); };
    app.use('/api/chat', preset, requireTenant(throwingTenantRepo),
      (_req: any, res: any) => res.json({ ok: true }));
    app.use('/api/dashboard', preset, requireTenant(throwingTenantRepo),
      (_req: any, res: any) => res.json({ ok: true }));
    app.use((err: any, _req: any, res: any, _next: any) => res.status(500).json({ error: 'x' }));

    const chat = await request(app, 'POST', '/api/chat/stream');
    expect(chat.status).toBe(500);
    expect(chatTurnStats().recent.admissionByKind.account_lookup).toBe(1);

    const dash = await request(app, 'POST', '/api/dashboard/x');
    expect(dash.status).toBe(500);
    expect(chatTurnStats().recent.admissionFailed).toBe(1); // dashboard fault is not a chat signal
  });

  it('/health/detailed carries the counts, stays 200 while chat degraded, counts only', async () => {
    recordChatTurn('answered', 400);
    for (let i = 0; i < CHAT_ADMISSION_DEGRADED_THRESHOLD; i++) {
      recordChatAdmissionFailure('quota_check', chatPost);
    }
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const { status, body } = await request(app, 'GET', '/health/detailed');
    expect(status).toBe(200);
    expect(body.checks.chat.status).toBe('degraded');
    expect(body.checks.chat.recent.admissionFailed).toBe(CHAT_ADMISSION_DEGRADED_THRESHOLD);
    expect(body.checks.chat.recent.admissionByKind.quota_check)
      .toBe(CHAT_ADMISSION_DEGRADED_THRESHOLD);
    expect(body.checks.chat.sinceBoot.admissionFailed).toBe(CHAT_ADMISSION_DEGRADED_THRESHOLD);
    expect(JSON.stringify(body.checks.chat)).not.toMatch(/tenant|session|message|conversation|ip/i);
  });
});
