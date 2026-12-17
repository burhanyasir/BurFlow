import { describe, it, expect } from 'vitest';
import { createDatabase, ActivityRepository, SignupEventRepository } from '@conversation-engine/saas-core';
import { createTtlCache } from '../utils/ttl-cache';
import { ConversationStateManager, createInitialState } from '../orchestrator/state-manager';
import { getActionInbox } from '../services/action-inbox';

describe('load/concurrency bounds', () => {
  it('ttl cache evicts oldest past its entry cap', () => {
    const cache = createTtlCache<number>(60_000, 3);
    cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
    cache.set('a', 10); // refresh order: b is now oldest
    cache.set('d', 4);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(10);
    expect(cache.get('d')).toBe(4);
  });

  it('state manager save() cannot bypass the entry cap', () => {
    const mgr = new ConversationStateManager();
    for (let i = 0; i < 1005; i++) {
      mgr.save(`s${i}`, createInitialState(`s${i}`, 'tenant-1'));
    }
    // Oldest sessions evicted; newest retained; size never exceeds cap.
    expect(mgr.get('s0', 'tenant-1')).toBeUndefined();
    expect(mgr.get('s1004', 'tenant-1')).toBeDefined();
    let present = 0;
    for (let i = 0; i < 1005; i++) if (mgr.get(`s${i}`, 'tenant-1')) present++;
    expect(present).toBeLessThanOrEqual(1000);
  });

  it('activity/signup pagination clamps negative page and limit', () => {
    const db: any = createDatabase(':memory:');
    try {
      const activity = new ActivityRepository(db);
      const res = activity.listByTenant('t1', -5, -10);
      expect(res.events).toEqual([]);
      const signups = new SignupEventRepository(db);
      const page = signups.list({ page: -2, limit: -50 });
      expect(page.page).toBe(1);
      expect(page.items).toEqual([]);
      expect(Number.isFinite(page.totalPages)).toBe(true);
    } finally { db.close(); }
  });

  it('action inbox counts stay exact while row fetch is bounded', () => {
    const db: any = createDatabase(':memory:');
    try {
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at) VALUES ('u1','a@b.c','x','A',?,?)`).run(now, now);
      db.prepare(`INSERT INTO tenants (id,name,slug,owner_id,created_at,updated_at) VALUES ('t1','T','t1','u1',?,?)`).run(now, now);
      const ins = db.prepare(
        `INSERT INTO unanswered_questions (id,tenant_id,conversation_id,question,created_at) VALUES (?,?,?,?,?)`);
      for (let i = 0; i < 60; i++) ins.run(`q${i}`, 't1', 'c1', `question ${i}`, now);
      const inbox = getActionInbox(db, 't1', { limit: 50 });
      expect(inbox.counts.unanswered).toBe(60);
      expect(inbox.items.length).toBe(50);
    } finally { db.close(); }
  });

  it('hot-path indexes exist on the SQLite schema (migration 021 mirror)', () => {
    const db: any = createDatabase(':memory:');
    try {
      const names = new Set(
        (db.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all() as any[]).map((r) => r.name));
      for (const name of [
        'idx_users_lower_email', 'idx_refresh_tokens_hash',
        'idx_conversations_tenant_session', 'idx_messages_conversation_created',
        'idx_kb_chunks_tenant_created', 'idx_team_members_tenant_user',
        'idx_leads_tenant_session', 'idx_handoff_tenant_status_created',
      ]) expect(names.has(name), name).toBe(true);
    } finally { db.close(); }
  });
});
