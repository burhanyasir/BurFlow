import { describe, it, expect, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository,
} from '@conversation-engine/saas-core';
import { computeSla } from '../services/copilot-autopilot';

// dash0153 (dashboard/owner-power honesty): the autopilot "Chats
// waiting" list promises "Longest-waiting first" and each row reads
// "waiting X min" / "Reply target missed" against the first-reply
// target — but computeSla measured the wait from the visitor's
// LAST message. A visitor unanswered for 2 hours who pings "?"
// a minute ago read "waiting 1 min", lost the breached status,
// and sank below genuinely fresh chats: the owner's queue hid
// exactly the chat that had waited longest. The wait must run
// from the first message of the current unanswered run (the
// trailing visitor messages since the last reply), on both the
// full-message path and the DB message-summary path.

const NOW = new Date('2026-12-29T12:00:00.000Z');
const POLICY = { firstResponseMinutes: 30 } as any;

function entry(messages: any[], summary?: any): any {
  return {
    conversation: {
      id: 'conv-1', sessionId: 'sess-1', sessionState: 'active',
      status: 'active', assignedAgentId: null,
    },
    messages,
    lead: null,
    ...(summary ? { messageSummary: summary } : {}),
  };
}
const msg = (role: string, at: string, sequenceNumber: number): any =>
  ({ role, content: 'x', createdAt: at, sequenceNumber });

describe('SLA waiting runs from first unanswered message (dash0153)', () => {
  it('a fresh ping does not reset a 2-hour unanswered wait', () => {
    const sla = computeSla([entry([
      msg('user', '2026-12-29T10:00:00.000Z', 1),
      msg('user', '2026-12-29T11:59:00.000Z', 2),
    ])], POLICY, NOW);
    expect(sla.rows[0].waitingMinutes).toBe(120);
    expect(sla.rows[0].waitingSinceAt).toBe('2026-12-29T10:00:00.000Z');
    expect(sla.rows[0].lastVisitorMessageAt).toBe('2026-12-29T11:59:00.000Z');
    expect(sla.rows[0].status).toBe('breached');
    expect(sla.summary.breached).toBe(1);
  });

  it('an answered run does not leak into the next wait', () => {
    const sla = computeSla([entry([
      msg('user', '2026-12-29T10:00:00.000Z', 1),
      msg('assistant', '2026-12-29T10:05:00.000Z', 2),
      msg('user', '2026-12-29T11:50:00.000Z', 3),
      msg('user', '2026-12-29T11:59:00.000Z', 4),
    ])], POLICY, NOW);
    expect(sla.rows[0].waitingMinutes).toBe(10);
    expect(sla.rows[0].waitingSinceAt).toBe('2026-12-29T11:50:00.000Z');
    expect(sla.rows[0].status).toBe('waiting');
    expect(sla.summary.breached).toBe(0);
  });

  it('message-summary path honours waitingSinceAt the same way', () => {
    const sla = computeSla([entry([], {
      messageCount: 2,
      firstVisitorAt: '2026-12-29T10:00:00.000Z',
      firstReplyAt: null,
      lastRole: 'user',
      lastVisitorAt: '2026-12-29T11:59:00.000Z',
      lastVisitorPreview: '?',
      maxCreatedAt: '2026-12-29T11:59:00.000Z',
      waitingSinceAt: '2026-12-29T10:00:00.000Z',
    })], POLICY, NOW);
    expect(sla.rows[0].waitingMinutes).toBe(120);
    expect(sla.rows[0].status).toBe('breached');
  });

  it('answered chat has no wait (null, not a fabricated 0)', () => {
    const sla = computeSla([entry([
      msg('user', '2026-12-29T10:00:00.000Z', 1),
      msg('assistant', '2026-12-29T10:05:00.000Z', 2),
    ])], POLICY, NOW);
    expect(sla.rows[0].waitingMinutes).toBeNull();
    expect(sla.rows[0].waitingSinceAt).toBeNull();
    expect(sla.rows[0].status).toBe('answered');
  });

  describe('DB message summary carries waitingSinceAt', () => {
    let db: any;
    afterAll(() => { if (db) db.close(); });

    it('trailing unanswered run start; null once answered', () => {
      db = createDatabase(':memory:');
      const userRepo = new UserRepository(db);
      const tenantRepo = new TenantRepository(db);
      const conversationRepo = new ConversationRepository(db);
      const messageRepo = new MessageRepository(db);
      const owner = userRepo.create({ email: 'o@dash0153.test', password: 'password123', name: 'O' });
      const tenantId = tenantRepo.create({ name: 'Dash0153', ownerId: owner.id }).id;

      const waiting = conversationRepo.create(tenantId, 'sess-waiting');
      const answered = conversationRepo.create(tenantId, 'sess-answered');
      const add = (convId: string, role: string, seq: number, at: string) => {
        const m = messageRepo.create({
          conversationId: convId, tenantId, role: role as any,
          content: 'x', sequenceNumber: seq,
        });
        db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, m.id);
      };
      add(waiting.id, 'user', 1, '2026-12-29T09:00:00.000Z');
      add(waiting.id, 'assistant', 2, '2026-12-29T09:05:00.000Z');
      add(waiting.id, 'user', 3, '2026-12-29T10:00:00.000Z');
      add(waiting.id, 'user', 4, '2026-12-29T11:59:00.000Z');
      add(answered.id, 'user', 1, '2026-12-29T10:00:00.000Z');
      add(answered.id, 'assistant', 2, '2026-12-29T10:05:00.000Z');

      const summaries = messageRepo.summarizeByConversations(tenantId, [waiting.id, answered.id]);
      expect(summaries.get(waiting.id)?.waitingSinceAt).toBe('2026-12-29T10:00:00.000Z');
      expect(summaries.get(waiting.id)?.lastVisitorAt).toBe('2026-12-29T11:59:00.000Z');
      expect(summaries.get(answered.id)?.waitingSinceAt).toBeNull();
    });
  });
});
