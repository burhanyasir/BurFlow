import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

// dash2053: proactive rows read "Visitors who opened/dismissed it"
// but shipped raw event counts — one visitor shown the prompt on
// three pages and opening it twice read as 2-3 visitors. The
// distinct hashed-session counts were already computed in byType
// and thrown away. Ship them (plus visitor rates) beside the exact
// event counts; event rates / A/B semantics stay untouched.

function setup() {
  const db = createDatabase(':memory:');
  const users = new UserRepository(db);
  const tenants = new TenantRepository(db);
  const owner = users.create({ email: 'dash2053@test.example', password: 'password123', name: 'D2053' });
  const tenantId = tenants.create({ name: 'Dash2053 Co', ownerId: owner.id }).id;
  const ev = (type: string) => ({ type, path: '/pricing', pageType: 'pricing', trigger: 'hesitation' });
  const many = (type: string, n: number) => Array.from({ length: n }, () => ev(type));
  const record = (sessionHash: string, events: any[]) =>
    recordVisitorEvents(db as any, tenantId, { sessionHash, events } as any);
  return { db, tenantId, many, record };
}

describe('proactive distinct-visitor counts (dash2053)', () => {
  it('repeat prompts from one visitor count once as a visitor', () => {
    const { db, tenantId, many, record } = setup();
    try {
      // A: shown 3x, opened 2x. B: shown 1x, dismissed 2x. C: shown 1x.
      record('hash-a', [...many('proactive_shown', 3), ...many('proactive_clicked', 2)]);
      record('hash-b', [...many('proactive_shown', 1), ...many('proactive_dismissed', 2)]);
      record('hash-c', [...many('proactive_shown', 1)]);
      const p = getVisitorFunnelSummary(db as any, tenantId, 30).proactive as any;
      // Event counts and event rates exact, unchanged.
      expect(p).toMatchObject({ shown: 5, clicked: 2, dismissed: 2, clickRatePct: 40, dismissRatePct: 40 });
      // Distinct visitors: 3 saw it, 1 opened, 1 dismissed.
      expect(p.shownSessions).toBe(3);
      expect(p.clickedSessions).toBe(1);
      expect(p.dismissedSessions).toBe(1);
      expect(p.clickVisitorRatePct).toBe(33.3);
      expect(p.dismissVisitorRatePct).toBe(33.3);
    } finally { db.close(); }
  });

  it('visitor rate refuses when opened visitors exceed shown visitors in-window', () => {
    const { db, tenantId, many, record } = setup();
    try {
      // A shown+opened in-window; B shown before the window, opened inside.
      record('hash-a', [...many('proactive_shown', 1), ...many('proactive_clicked', 1)]);
      record('hash-b', [...many('proactive_clicked', 1)]);
      const p = getVisitorFunnelSummary(db as any, tenantId, 30).proactive as any;
      expect(p.shownSessions).toBe(1);
      expect(p.clickedSessions).toBe(2);
      expect(p.clickVisitorRatePct).toBeNull();
    } finally { db.close(); }
  });
});
