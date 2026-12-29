import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  recordVisitorEvents, getVisitorFunnelSummary,
} from '../services/visitor-behavior';

// dash1953: proactive help-prompt rates were capped at 100% instead
// of refused. A prompt shown just before the window and opened or
// dismissed inside it (or a variant tag lost between shown and
// clicked) makes clicked/dismissed exceed shown in-window; every
// other dashboard surface answers that shape with a null percent
// (raw stages, sequential funnel, source shares), but proactive
// shipped a fabricated "100%" — and the A/B leader could be named
// on that capped rate. Counts stay exact; the rate must be null.

function setup() {
  const db = createDatabase(':memory:');
  const users = new UserRepository(db);
  const tenants = new TenantRepository(db);
  const owner = users.create({ email: 'dash1953@test.example', password: 'password123', name: 'D1953' });
  const tenantId = tenants.create({ name: 'Dash1953 Co', ownerId: owner.id }).id;
  const ev = (type: string, variant?: string) => ({
    type, path: '/pricing', pageType: 'pricing', trigger: 'hesitation',
    ...(variant ? { variant } : {}),
  });
  const many = (type: string, n: number, variant?: string) =>
    Array.from({ length: n }, () => ev(type, variant));
  const record = (events: any[]) =>
    recordVisitorEvents(db as any, tenantId, { sessionHash: 'hash-1953', events } as any);
  return { db, tenantId, many, record };
}

describe('proactive rate honesty (dash1953)', () => {
  it('clicked/dismissed past shown reads null rate, never capped 100%', () => {
    const { db, tenantId, many, record } = setup();
    try {
      // Shown before the window, opened/dismissed inside it.
      record([
        ...many('proactive_shown', 2),
        ...many('proactive_clicked', 3),
        ...many('proactive_dismissed', 3),
      ]);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.proactive.shown).toBe(2);
      expect(summary.proactive.clicked).toBe(3);
      expect(summary.proactive.dismissed).toBe(3);
      expect(summary.proactive.clickRatePct).toBeNull();
      expect((summary.proactive as any).dismissRatePct).toBeNull();
    } finally { db.close(); }
  });

  it('no A/B leader is named on a capped rate', () => {
    const { db, tenantId, many, record } = setup();
    try {
      record([
        ...many('proactive_shown', 30, 'a'),
        ...many('proactive_clicked', 31, 'a'),
        ...many('proactive_dismissed', 31, 'a'),
        ...many('proactive_shown', 30, 'b'),
        ...many('proactive_clicked', 15, 'b'),
      ]);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      const a = summary.proactive.variants.find((v) => v.variant === 'a');
      const b = summary.proactive.variants.find((v) => v.variant === 'b');
      expect(a).toMatchObject({ shown: 30, clicked: 31, dismissed: 31, clickRatePct: null, dismissRatePct: null });
      expect(b).toMatchObject({ shown: 30, clicked: 15, clickRatePct: 50 });
      expect(summary.proactive.leadingVariant).toBeNull();
    } finally { db.close(); }
  });

  it('ordinary rates stay exact', () => {
    const { db, tenantId, many, record } = setup();
    try {
      record([
        ...many('proactive_shown', 4),
        ...many('proactive_clicked', 1),
        ...many('proactive_dismissed', 2),
      ]);
      const summary = getVisitorFunnelSummary(db as any, tenantId, 30);
      expect(summary.proactive.clickRatePct).toBe(25);
      expect((summary.proactive as any).dismissRatePct).toBe(50);
    } finally { db.close(); }
  });
});
