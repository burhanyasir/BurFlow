import { describe, it, expect } from 'vitest';
import { processRapportRepair, createInitialState } from '../orchestrator';

// Brain177 (live retest 11:38 PKT 2026-12-25): "haha nice, demo
// for my bakery?" got only the laughter ack, no demo capture.
// Root cause is this rapport layer, which runs before the brain:
// HUMOR_PATTERNS prefix-matches "haha" and hasBusinessIntent
// needs >=2 business words, so a single-intent compound ("demo"
// alone) was swallowed as humor and the brain's Brain170 demo
// capture never saw it. Laughter/filler + a substantive intent
// must pass to the brain on every turn; pure laughter stays an
// ack here.
const policy = { qualification: {}, cta: {}, smallTalk: {}, trustBuilding: {} } as any;
let n = 0;
const state = (turnCount = 0) => {
  const c = createInitialState(`brain177-${++n}`, 'tenant', policy);
  c.turnCount = turnCount;
  return c;
};

describe('brain177: laughter+intent passes to the brain', () => {
  it.each([
    'haha nice, demo for my bakery?',
    'lol can I see a demo',
    'acha demo mil sakta hai',
    'nice one, book a demo',
    'haha, vest price?',
    'funny, book a demo',
    'just kidding, demo for my shop?',
    'haha thanks thats all',
  ])('"%s" not handled by rapport (turn 0 and mid-thread)', (m) => {
    expect(processRapportRepair(m, state(0)).handled).toBe(false);
    expect(processRapportRepair(m, state(3)).handled).toBe(false);
  });
});

describe('brain177: pure laughter/filler stays an ack', () => {
  it.each(['haha nice', 'haha', 'lol', 'hehe', 'just kidding', "that's funny"])(
    '"%s" handled as ack, no capture/decline', (m) => {
      const r = processRapportRepair(m, state(0));
      expect(r.handled).toBe(true);
      expect(r.response).toMatch(/smile|help|what else|great to meet/i);
      expect(r.response).not.toMatch(/demo request|unavailable/i);
    });
});
