/**
 * Privacy / data-lifecycle deletion guarantees.
 *
 * Workspace and account deletion must remove the records that have no
 * ON DELETE CASCADE FK (support tickets/messages, payment
 * confirmations, subscription requests, billing events, signup
 * events, invitations) — previously they survived forever as orphans
 * holding names, emails and messages.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository,
} from '../db/repositories';
import type { SqlDatabase } from '../db/types';

let db: SqlDatabase;
let users: UserRepository;
let tenants: TenantRepository;

const NOW = '2026-12-17T00:00:00.000Z';

function count(table: string, where = '', ...params: unknown[]): number {
  const row = db.prepare(
    `SELECT COUNT(*) AS c FROM ${table} ${where ? `WHERE ${where}` : ''}`,
  ).get(...params) as any;
  return row.c;
}

/** Tables the support/subscription routes create lazily on SQLite. */
function createLazyTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL,
      user_name TEXT, subject TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'dashboard',
      status TEXT DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, sender_type TEXT NOT NULL,
      sender_email TEXT, content TEXT NOT NULL, attachment_url TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payment_confirmations (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL,
      requested_plan TEXT NOT NULL, billing_period TEXT DEFAULT 'monthly',
      amount TEXT NOT NULL, currency TEXT DEFAULT 'PKR', wallet_account TEXT NOT NULL,
      screenshot_url TEXT, status TEXT DEFAULT 'pending', owner_notes TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subscription_requests (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL, user_name TEXT,
      requested_plan TEXT NOT NULL, billing_period TEXT DEFAULT 'monthly',
      status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
}

function seedTenantWithOrphans(ownerId: string, email: string) {
  const tenant = tenants.create({ name: 'Acme', ownerId });
  db.prepare(
    'INSERT INTO support_tickets (id, tenant_id, user_email, subject, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('ticket-1', tenant.id, email, 'Help', NOW, NOW);
  db.prepare(
    'INSERT INTO support_messages (id, ticket_id, sender_type, sender_email, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('msg-1', 'ticket-1', 'user', email, 'my private message', NOW);
  db.prepare(
    'INSERT INTO payment_confirmations (id, tenant_id, user_email, requested_plan, amount, wallet_account, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('pay-1', tenant.id, email, 'pro', '10', 'wallet-x', NOW, NOW);
  db.prepare(
    'INSERT INTO subscription_requests (id, tenant_id, user_email, requested_plan, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('sub-req-1', tenant.id, email, 'pro', NOW, NOW);
  db.prepare(
    'INSERT INTO billing_events (id, tenant_id, paddle_event_id, event_type, payload, processed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('bill-1', tenant.id, 'evt-1', 'subscription.created', '{"email":"x@example.com"}', NOW, NOW);
  return tenant;
}

beforeEach(() => {
  db = createDatabase(':memory:') as unknown as SqlDatabase;
  createLazyTables();
  users = new UserRepository(db);
  tenants = new TenantRepository(db);
});

describe('TenantRepository.delete', () => {
  it('removes non-FK tenant records (support, payments, billing) with the workspace', () => {
    const owner = users.create({ email: 'owner@example.com', password: 'secret123', name: 'Owner' });
    const tenant = seedTenantWithOrphans(owner.id, owner.email);
    const conversations = new ConversationRepository(db);
    const conv = conversations.create(tenant.id, 'sess-1');
    new MessageRepository(db).create({
      conversationId: conv.id, tenantId: tenant.id, role: 'user',
      content: 'hi', sequenceNumber: 1,
    });
    new LeadRepository(db).create({
      tenantId: tenant.id, sessionId: 'sess-1', email: 'lead@example.com', name: 'Lead',
    } as any);

    expect(tenants.delete(tenant.id)).toBe(true);

    expect(count('tenants', 'id = ?', tenant.id)).toBe(0);
    expect(count('conversations', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('messages', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('leads', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('support_tickets', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('support_messages')).toBe(0);
    expect(count('payment_confirmations', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('subscription_requests', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('billing_events', 'tenant_id = ?', tenant.id)).toBe(0);
    // The owner account itself survives workspace deletion.
    expect(users.findById(owner.id)).not.toBeNull();
  });

  it('does not touch another tenant\'s orphan-prone rows', () => {
    const owner = users.create({ email: 'a@example.com', password: 'secret123', name: 'A' });
    const mine = seedTenantWithOrphans(owner.id, owner.email);
    const other = tenants.create({ name: 'Other', ownerId: owner.id });
    db.prepare(
      'INSERT INTO support_tickets (id, tenant_id, user_email, subject, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('ticket-2', other.id, owner.email, 'Keep me', NOW, NOW);

    tenants.delete(mine.id);

    expect(count('support_tickets', 'tenant_id = ?', other.id)).toBe(1);
    expect(tenants.findById(other.id)).not.toBeNull();
  });
});

describe('UserRepository.deleteAccount', () => {
  it('removes the user and email-keyed records after owned tenants are deleted', () => {
    const owner = users.create({ email: 'gone@example.com', password: 'secret123', name: 'Gone' });
    const tenant = seedTenantWithOrphans(owner.id, owner.email);
    db.prepare(
      'INSERT INTO signup_events (id, user_id, email, name, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('signup-1', owner.id, owner.email, 'Gone', NOW);
    db.prepare(
      'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('rt-1', owner.id, 'hash', NOW, NOW);
    // A pending invitation to this person in someone else's workspace.
    const other = users.create({ email: 'other@example.com', password: 'secret123', name: 'Other' });
    const otherTenant = tenants.create({ name: 'OtherCo', ownerId: other.id });
    db.prepare(
      'INSERT INTO invitations (id, tenant_id, email, role, token, invited_by, invited_by_name, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('inv-1', otherTenant.id, owner.email, 'viewer', 'tok-1', other.id, 'Other', NOW, NOW, NOW);

    tenants.delete(tenant.id);
    expect(users.deleteAccount(owner.id)).toBe(true);

    expect(users.findById(owner.id)).toBeNull();
    expect(count('signup_events', 'email = ?', owner.email)).toBe(0);
    expect(count('refresh_tokens', 'user_id = ?', owner.id)).toBe(0);
    expect(count('invitations', 'email = ?', owner.email)).toBe(0);
    expect(count('support_tickets', 'user_email = ?', owner.email)).toBe(0);
    // Other people's account/workspace untouched.
    expect(users.findById(other.id)).not.toBeNull();
    expect(tenants.findById(otherTenant.id)).not.toBeNull();
  });

  it('returns false for an unknown user', () => {
    expect(users.deleteAccount('no-such-user')).toBe(false);
  });
});

describe('ConversationRepository.delete', () => {
  it('removes messages, handoffs and unanswered questions with the conversation', () => {
    const owner = users.create({ email: 'c@example.com', password: 'secret123', name: 'C' });
    const tenant = tenants.create({ name: 'Acme', ownerId: owner.id });
    const conversations = new ConversationRepository(db);
    const conv = conversations.create(tenant.id, 'sess-9');
    new MessageRepository(db).create({
      conversationId: conv.id, tenantId: tenant.id, role: 'user',
      content: 'my phone is 123', sequenceNumber: 1,
    });
    db.prepare(
      'INSERT INTO handoff_requests (id, tenant_id, session_id, visitor_email, conversation_summary, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('h-1', tenant.id, 'sess-9', 'v@example.com', 'summary', 'pending', NOW);
    db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('q-1', tenant.id, conv.id, 'secret question', NOW);

    expect(conversations.delete(conv.id, tenant.id)).toBe(true);
    expect(count('conversations', 'id = ?', conv.id)).toBe(0);
    expect(count('messages', 'conversation_id = ?', conv.id)).toBe(0);
    expect(count('handoff_requests', 'tenant_id = ?', tenant.id)).toBe(0);
    expect(count('unanswered_questions', 'tenant_id = ?', tenant.id)).toBe(0);
  });

  it('refuses to delete another tenant\'s conversation', () => {
    const owner = users.create({ email: 'd@example.com', password: 'secret123', name: 'D' });
    const tenant = tenants.create({ name: 'Acme', ownerId: owner.id });
    const conversations = new ConversationRepository(db);
    const conv = conversations.create(tenant.id, 'sess-10');
    expect(conversations.delete(conv.id, 'some-other-tenant')).toBe(false);
    expect(conversations.findById(conv.id)).not.toBeNull();
  });
});
