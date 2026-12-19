import { describe, it, expect } from 'vitest';
import { nextHistoryPollDelayMs, nextConfigPollDelayMs } from '../poll-schedule';

// Load P1-2 (2026-12-19 hunt): every mounted widget polled history every
// 4s forever — no visibility pause, jitter or backoff — so idle audience
// alone saturated the single sync DB bridge.
describe('nextHistoryPollDelayMs', () => {
  const base = { hidden: false, sseConnected: false, panelOpen: true, hasConversation: true, consecutiveFailures: 0 };

  it('polls fast (4s base) only when visible, panel open, SSE down', () => {
    expect(nextHistoryPollDelayMs(base, () => 0.5)).toBe(4000);
  });

  it('backs off hard when the tab is hidden', () => {
    expect(nextHistoryPollDelayMs({ ...base, hidden: true }, () => 0.5)).toBeGreaterThanOrEqual(60_000);
  });

  it('slows to a fallback cadence while SSE is connected (SSE delivers operator msgs)', () => {
    const d = nextHistoryPollDelayMs({ ...base, sseConnected: true }, () => 0.5);
    expect(d).toBeGreaterThanOrEqual(15_000);
    expect(d).toBeLessThanOrEqual(30_000);
  });

  it('slows down when panel closed and no conversation yet (no operator can reply)', () => {
    const d = nextHistoryPollDelayMs({ ...base, panelOpen: false, hasConversation: false }, () => 0.5);
    expect(d).toBeGreaterThanOrEqual(15_000);
  });

  it('keeps takeover-speed polling during human takeover even if panel closed', () => {
    const d = nextHistoryPollDelayMs({ ...base, panelOpen: false, humanTakeover: true }, () => 0.5);
    expect(d).toBeLessThanOrEqual(6000);
  });

  it('exponentially backs off on consecutive failures, capped', () => {
    const d1 = nextHistoryPollDelayMs({ ...base, consecutiveFailures: 1 }, () => 0.5);
    const d3 = nextHistoryPollDelayMs({ ...base, consecutiveFailures: 3 }, () => 0.5);
    const d9 = nextHistoryPollDelayMs({ ...base, consecutiveFailures: 9 }, () => 0.5);
    expect(d1).toBeGreaterThan(4000);
    expect(d3).toBeGreaterThan(d1);
    expect(d9).toBeLessThanOrEqual(90_000);
  });

  it('jitters so a store full of widgets does not poll in lockstep', () => {
    const lo = nextHistoryPollDelayMs(base, () => 0);
    const hi = nextHistoryPollDelayMs(base, () => 1);
    expect(lo).toBeLessThan(4000);
    expect(hi).toBeGreaterThan(4000);
    expect(hi - lo).toBeGreaterThanOrEqual(1000);
  });
});

describe('nextConfigPollDelayMs', () => {
  it('is at least 60s and pauses while hidden', () => {
    expect(nextConfigPollDelayMs({ hidden: false }, () => 0.5)).toBeGreaterThanOrEqual(60_000);
    expect(nextConfigPollDelayMs({ hidden: true }, () => 0.5)).toBeGreaterThanOrEqual(120_000);
  });
});
