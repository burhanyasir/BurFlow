/**
 * dash1253: owner handoff counts only counted chats CURRENTLY in
 * human_takeover. setSessionState clears takeover_at on release, so
 * a chat handed to a person and handed back vanished from every
 * historical surface: Results "Asked for a person" %, Executive
 * "Human Handoff", the insight note "were handed to a human agent",
 * the Human handoffs trend and the ROI report — all read lower as
 * the owner handled chats, exactly the dash0953 defect on the
 * remaining surfaces (residual: "real escalation history absent").
 * Release must keep a last-takeover record so history counts stay
 * true, while countTakeovers (live queue depth) stays current-only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
} from '@conversation-engine/saas-core';
import {
  aggregateAnalytics, computeInsightOverview, computeInsightTrends,
} from '../services/conversation-intel';
import { buildRoiReport } from '../services/copilot-autopilot';

describe('handoff history survives release (dash1253)', () => {
  let db: any;
  let entries: any[];
  let conversationRepo: ConversationRepository;
  let tenantId: string;

  beforeAll(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    conversationRepo = new ConversationRepository(db);
    const owner = userRepo.create({ email: 'dash1253@test.example', password: 'password123', name: 'Owner' });
    tenantId = tenantRepo.create({ name: 'Dash1253', ownerId: owner.id }).id;
    const otherId = tenantRepo.create({ name: 'Dash1253 Other', ownerId: owner.id }).id;

    const held = conversationRepo.create(tenantId, 'held');
    conversationRepo.setSessionState(held.id, 'human_takeover', 'agent-1', tenantId);
    const released = conversationRepo.create(tenantId, 'released');
    conversationRepo.setSessionState(released.id, 'human_takeover', 'agent-1', tenantId);
    conversationRepo.setSessionState(released.id, 'ai_managed', undefined, tenantId);
    const closed = conversationRepo.create(tenantId, 'closed-after');
    conversationRepo.setSessionState(closed.id, 'human_takeover', 'agent-1', tenantId);
    conversationRepo.setSessionState(closed.id, 'closed', undefined, tenantId);
    const plain = conversationRepo.create(tenantId, 'plain');

    // Cross-tenant released handoff must not leak in.
    const other = conversationRepo.create(otherId, 'other-released');
    conversationRepo.setSessionState(other.id, 'human_takeover', 'agent-2', otherId);
    conversationRepo.setSessionState(other.id, 'ai_managed', undefined, otherId);

    entries = [held, released, closed, plain].map((c) => ({
      conversation: conversationRepo.findById(c.id, tenantId),
      messages: [],
      lead: null,
    }));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('released/closed handoffs still count in the Results handoff rate', () => {
    // 3 of 4 chats were handed to a person; only 1 is still held.
    expect(aggregateAnalytics(entries).handoffRate).toBe(75);
  });

  it('insight note counts handed-back chats as handed to a human', () => {
    const note = computeInsightOverview(entries, 30).find((i) => i.id === 'handoffs');
    expect(note?.text).toContain('(3)');
  });

  it('trend Human handoffs counts released handoffs', () => {
    const trend = computeInsightTrends(entries, 30).find((t) => t.metric === 'Human handoffs');
    expect(trend?.currentPeriod).toBe(3);
  });

  it('ROI report handoffs counts released handoffs', () => {
    const report = buildRoiReport({
      entries, leads: [], periodDays: 30, avgDealValue: null,
      closeRatePct: null, monthlyCost: null, currency: 'AUD',
    } as any);
    expect(report.handoffs).toBe(3);
  });

  it('guard: live queue depth stays current-only', () => {
    expect(conversationRepo.countTakeovers(tenantId)).toBe(1);
  });

  it('guard: never-handed chat carries no takeover record', () => {
    const plain = entries[3].conversation;
    expect(plain.takeoverAt).toBeUndefined();
    expect(plain.lastTakeoverAt).toBeUndefined();
  });
});
