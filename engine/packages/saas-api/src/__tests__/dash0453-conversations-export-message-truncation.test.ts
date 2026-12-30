/**
 * dash0453: the conversations bulk export caps each conversation at
 * its OLDEST 500 messages, but the truncation headers and the
 * dashboard completion message only ever counted conversations.
 * A tenant with one 505-message chat exported "1 record" with
 * X-Export-Truncated: false while the newest 5 messages were
 * silently missing from the file — an owner keeping the export as
 * their record (or handing it over for an erasure request) lost
 * the latest part of the conversation with no signal anywhere:
 * not in the headers, not in the completion message, not in the
 * file itself.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createConversationRoutes } from '../routes/conversations';
// @ts-ignore - frontend pure core, no component-test harness in this repo
import { exportResultMessage } from '../../../../../frontend/src/lib/owner-powers-core';

const JWT_SECRET = 'dash0453-test-secret';

let server: any;
let base: string;
let ownerToken: string;
let longConvId: string;
let shortConvId: string;

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const messageRepo = new MessageRepository(db);

  const owner = userRepo.create({ email: 'owner@dash0453.test', password: 'password123', name: 'Owner' });
  const tenant = tenantRepo.create({ name: 'Dash0453 Co', ownerId: owner.id });
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );

  const long = conversationRepo.create(tenant.id, 'session-long');
  longConvId = long.id;
  for (let i = 1; i <= 505; i++) {
    messageRepo.create({
      conversationId: long.id, tenantId: tenant.id,
      role: i % 2 ? 'user' : 'assistant',
      content: `message ${i}`, sequenceNumber: i,
    });
  }
  const short = conversationRepo.create(tenant.id, 'session-short');
  shortConvId = short.id;
  messageRepo.create({
    conversationId: short.id, tenantId: tenant.id, role: 'user',
    content: 'only message', sequenceNumber: 1,
  });

  const app = express();
  app.use(express.json());
  app.use('/api/conversations', authMiddleware(JWT_SECRET), requireTenant(tenantRepo),
    createConversationRoutes(conversationRepo, messageRepo));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('dash0453 — conversations export names its per-conversation message cut', () => {
  it('headers and file records disclose messages past the 500 cap', async () => {
    const res = await fetch(`${base}/api/conversations/export`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(res.status).toBe(200);
    // Conversation-level counts stay exact...
    expect(res.headers.get('x-export-total')).toBe('2');
    expect(res.headers.get('x-export-returned')).toBe('2');
    expect(res.headers.get('x-export-truncated')).toBe('false');
    // ...but the message-level cut is named too.
    expect(res.headers.get('x-export-messages-truncated')).toBe('1');
    expect(res.headers.get('x-export-messages-per-conversation-limit')).toBe('500');

    const body = await res.json();
    const long = body.find((c: any) => c.id === longConvId);
    const short = body.find((c: any) => c.id === shortConvId);
    expect(long.messages).toHaveLength(500);
    expect(long.messagesTotal).toBe(505);
    expect(long.messagesTruncated).toBe(true);
    expect(short.messages).toHaveLength(1);
    expect(short.messagesTotal).toBe(1);
    expect(short.messagesTruncated).toBe(false);
  });

  it('dashboard completion message names the message cut, complete exports stay plain', () => {
    const cut = exportResultMessage('conversations', {
      total: '2', returned: '2', truncated: 'false',
      messagesTruncated: '1', messagesPerConversationLimit: '500',
    });
    expect(cut).toContain('2 records');
    expect(cut).toContain('1 conversation');
    expect(cut).toContain('500');

    const both = exportResultMessage('conversations', {
      total: '1500', returned: '1000', truncated: 'true',
      messagesTruncated: '3', messagesPerConversationLimit: '500',
    });
    expect(both).toContain('1000 of 1500');
    expect(both).toContain('3 conversations');

    // No cut reported (leads, legacy payload): unchanged wording.
    expect(exportResultMessage('conversations', {
      total: '5', returned: '5', truncated: 'false',
      messagesTruncated: '0', messagesPerConversationLimit: '500',
    })).toBe('Conversations export downloaded — 5 records.');
    expect(exportResultMessage('leads', { total: '5', returned: '5', truncated: 'false' }))
      .toBe('Leads export downloaded — 5 records.');
  });
});
