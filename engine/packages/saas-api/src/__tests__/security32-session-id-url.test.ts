/**
 * Security32: the visitor session id is a bearer credential inside the
 * tenant (security26/27/30/31). Those fixes stopped it reaching logs,
 * webhook/email payloads, exports and weak minting — but the widget
 * still put it in the URL query string of every takeover history poll
 * (every ~4s) and the SSE events subscription:
 *   GET /api/chat/history?sessionId=<bearer>&after=N
 *   GET /api/chat/events?sessionId=<bearer>
 * URLs are copied into infrastructure access logs (proxy/CDN/host),
 * log aggregators and error trackers even when the app logger redacts
 * (security26) — so the bearer id accumulated in exactly the places
 * redaction cannot reach, thousands of copies per visitor session.
 * Both widget calls are fetch-based and already send tenant/api-key/
 * widget-token as headers; the session id now travels the same way
 * (x-session-id, already in the logger REDACT_PATHS and already used
 * by stream-client). The dashboard widget-config load likewise put
 * its widget token in ?token=; it now uses x-widget-token like the
 * landing page already does.
 * Server keeps the query fallback for already-embedded old widget
 * builds during transition (same pattern as the legacy widget token);
 * header wins when both are present.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository,
} from '@conversation-engine/saas-core';
import { createChatRoutes } from '../routes/chat';

const BEARER = 'session_bearer-not-in-url';
const OTHER = 'session_someone-else';

let db: any;
let server: any;
let base: string;
let tenant: any;

beforeAll(async () => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);
  const usageRepo = new UsageRepository(db);

  const owner = userRepo.create({ email: 'owner@security32.test', password: 'password123', name: 'Owner' });
  tenant = tenantRepo.create({ name: 'Security32 Co', ownerId: owner.id });
  const conv = conversationRepo.create(tenant.id, BEARER);
  messageRepo.create({
    conversationId: conv.id, tenantId: tenant.id, role: 'assistant',
    content: 'operator hello', sequenceNumber: 1, sender: 'agent',
  } as any);

  const app = express();
  app.use(express.json());
  // Stand-in for publicChatAuth + requireTenant (covered elsewhere):
  // the tenant is server-resolved, never client-selected here.
  app.use('/api/chat', (req: any, _res: any, next: any) => { req.tenantId = tenant.id; next(); });
  app.use('/api/chat', createChatRoutes(conversationRepo, messageRepo, usageRepo));

  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(resolve));
  try { db.close(); } catch { /* already closed */ }
});

describe('security32 bearer session id out of URLs', () => {
  it('history poll accepts x-session-id header (no sessionId in URL)', async () => {
    const res = await fetch(`${base}/api/chat/history?after=0`, {
      headers: { 'x-session-id': BEARER },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages.map((m: any) => m.content)).toContain('operator hello');
  });

  it('events SSE accepts x-session-id header (no sessionId in URL)', async () => {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/chat/events`, {
      headers: { 'x-session-id': BEARER, Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    controller.abort();
    try { await res.body?.cancel(); } catch { /* aborted */ }
  });

  it('header wins over a conflicting query sessionId', async () => {
    const res = await fetch(`${base}/api/chat/history?sessionId=${OTHER}&after=0`, {
      headers: { 'x-session-id': BEARER },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages.map((m: any) => m.content)).toContain('operator hello');
  });

  it('control: legacy query sessionId still works during transition', async () => {
    const res = await fetch(`${base}/api/chat/history?sessionId=${BEARER}&after=0`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages.map((m: any) => m.content)).toContain('operator hello');
  });

  it('widget source sends session id as header, never in poll/SSE URLs', () => {
    const src = readFileSync(
      join(__dirname, '../../../widget/src/chat-ui.ts'), 'utf8',
    );
    expect(src).not.toContain('sessionId=${');
    expect(src).not.toContain('?sessionId=');
    expect(src).toContain("'x-session-id'");
  });

  it('dashboard widget-config load sends widget token as header, not ?token=', () => {
    const src = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/widget/WidgetDashboard.tsx'), 'utf8',
    );
    expect(src).not.toContain('/widget/config?token=');
    expect(src).toContain("'x-widget-token'");
  });
});
