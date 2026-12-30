// Freeze/latency fast-track 2026-12-30: intermittent unavailable was
// un-diagnosable because distinct freeze mechanisms collapsed into
// 'database'/'provider-timeout'/'unknown'. Internal reason codes
// must separate sync-bridge circuit, pool queue wait, bridge stall
// and turn-budget-spent; client codes stay coarse and leak-free.
import { describe, it, expect } from 'vitest';
import { classifyUnavailable, safeUnavailableClientCode } from '../pilot-policy';

describe('unavailable reason codes (freeze-dec30)', () => {
  it('sync-bridge circuit open is its own reason', () => {
    expect(classifyUnavailable(new Error('database unavailable (circuit open after repeated stalls)')))
      .toBe('sync-bridge-circuit');
  });
  it('pool queue-wait timeout is its own reason, not generic database', () => {
    expect(classifyUnavailable(new Error('async pool query timed out after 700ms (queue wait + execution)')))
      .toBe('pool-queue-timeout');
  });
  it('bridge op stall stays database-family but distinct', () => {
    expect(classifyUnavailable(new Error('database operation timed out after 3500ms')))
      .toBe('sync-bridge-stall');
  });
  it('existing classifications unchanged', () => {
    expect(classifyUnavailable(new Error('chat deadline 12000ms exceeded'))).toBe('provider-timeout');
    expect(classifyUnavailable({ status: 429, message: 'rate limit' })).toBe('provider-429');
    expect(classifyUnavailable(new Error('monthly quota exceeded'))).toBe('quota');
    expect(classifyUnavailable(new Error('ECONNRESET'))).toBe('provider-down');
    expect(classifyUnavailable(new Error('???'))).toBe('unknown');
  });
  it('new internal reasons map to coarse client codes only', () => {
    expect(safeUnavailableClientCode('sync-bridge-circuit')).toBe('temporarily_unavailable');
    expect(safeUnavailableClientCode('sync-bridge-stall')).toBe('temporarily_unavailable');
    expect(safeUnavailableClientCode('pool-queue-timeout')).toBe('temporarily_unavailable');
    expect(safeUnavailableClientCode('turn-budget-spent')).toBe('timeout');
    expect(safeUnavailableClientCode('empty-answer')).toBe('temporarily_unavailable');
  });
});
