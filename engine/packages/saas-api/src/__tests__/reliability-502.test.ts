/**
 * Reliability/502 batch (2026-12-18): supervisor crash isolation.
 *  - heap caps sized to the small instance, env-overridable
 *  - orchestrator child restart budget: bounded backoff, then give up
 *    (the API no longer dies for an internal worker crash)
 */
import { describe, it, expect } from 'vitest';

// engine/scripts (CommonJS, outside the TS project)
const { heapCapOptions, orchestratorRestartDelayMs, ORCHESTRATOR_MAX_RESTARTS } =
  require('../../../../scripts/start-prod.js');

describe('start-prod heap caps', () => {
  it('defaults to the given cap', () => {
    delete process.env.BURFLOW_TEST_HEAP_MB;
    expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 320)).toContain('--max-old-space-size=320');
  });

  it('honours a sane env override and ignores garbage', () => {
    process.env.BURFLOW_TEST_HEAP_MB = '1024';
    expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 320)).toContain('--max-old-space-size=1024');
    process.env.BURFLOW_TEST_HEAP_MB = 'not-a-number';
    expect(heapCapOptions('BURFLOW_TEST_HEAP_MB', 128)).toContain('--max-old-space-size=128');
    delete process.env.BURFLOW_TEST_HEAP_MB;
  });
});

describe('orchestrator restart budget', () => {
  it('backs off 1s..16s then refuses beyond the window budget', () => {
    const now = Date.now();
    const delays = Array.from({ length: ORCHESTRATOR_MAX_RESTARTS }, (_, i) =>
      orchestratorRestartDelayMs(now + i));
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000]);
    expect(orchestratorRestartDelayMs(now + 10)).toBeNull();
  });
});
