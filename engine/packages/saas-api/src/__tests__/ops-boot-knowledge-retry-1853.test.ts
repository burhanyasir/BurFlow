import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  scheduleBootKnowledgeHealthCheck,
  bootKnowledgeCheckStatus,
  resetBootKnowledgeCheckStatus,
} from '../utils/boot-health-check';

// Ops 1853: the boot knowledge health check was one-shot and
// log-only. If listTenants threw at boot+5s (cold-wake bridge stall
// is exactly when it runs) or one tenant's chunk count threw, that
// tenant's empty-knowledge self-heal was silently lost for the whole
// process lifetime while /health/detailed read healthy. The check
// now retries with bounded backoff (queue dedupes re-enqueues) and
// records its outcome for checks.bootKnowledge.

function deps(overrides: any = {}) {
  return {
    listTenants: () => [{ id: 't-empty', name: 'Empty' }],
    getWidgetConfig: () => ({ allowedDomains: ['example.com'] }),
    countChunks: () => 0,
    resolveWebsiteUrl: () => 'https://example.com',
    enqueueReindex: vi.fn(() => 'job-1'),
    warn: vi.fn(),
    error: vi.fn(),
    ...overrides,
  };
}

describe('boot knowledge check retry + visibility (ops 1853)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetBootKnowledgeCheckStatus();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('listTenants failing twice then succeeding still enqueues the empty tenant', async () => {
    let calls = 0;
    const d = deps({
      listTenants: () => {
        calls += 1;
        if (calls < 3) throw new Error('bridge stall');
        return [{ id: 't-empty', name: 'Empty' }];
      },
    });
    const handle = scheduleBootKnowledgeHealthCheck(d, 5_000, [30_000, 60_000, 120_000, 240_000]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(d.enqueueReindex).not.toHaveBeenCalled();
    expect(bootKnowledgeCheckStatus().status).toBe('degraded');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.enqueueReindex).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.enqueueReindex).toHaveBeenCalledTimes(1);
    const status = bootKnowledgeCheckStatus();
    expect(status.status).toBe('healthy');
    expect(status.attempts).toBe(3);
    expect(status.failedTenants).toBe(0);
    expect(status.lastSuccessAt).not.toBeNull();
    handle.stop();
  });

  it('persistent listTenants failure is bounded and stays degraded', async () => {
    const d = deps({
      listTenants: () => { throw new Error('db down'); },
    });
    const handle = scheduleBootKnowledgeHealthCheck(d, 5_000, [30_000, 60_000]);
    await vi.advanceTimersByTimeAsync(5_000 + 30_000 + 60_000);
    // Initial attempt + 2 retries, then no more timers fire work.
    expect(bootKnowledgeCheckStatus().attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(bootKnowledgeCheckStatus().attempts).toBe(3);
    expect(bootKnowledgeCheckStatus().status).toBe('degraded');
    expect(d.enqueueReindex).not.toHaveBeenCalled();
    handle.stop();
  });

  it('one tenant throwing retries the check and heals that tenant', async () => {
    let counts = 0;
    const d = deps({
      countChunks: () => {
        counts += 1;
        if (counts === 1) throw new Error('bridge stall');
        return 0;
      },
    });
    const handle = scheduleBootKnowledgeHealthCheck(d, 5_000, [30_000]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(d.enqueueReindex).not.toHaveBeenCalled();
    expect(bootKnowledgeCheckStatus().failedTenants).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.enqueueReindex).toHaveBeenCalledTimes(1);
    expect(bootKnowledgeCheckStatus().status).toBe('healthy');
    handle.stop();
  });

  it('clean first run is healthy with one attempt and no retry', async () => {
    const d = deps();
    expect(bootKnowledgeCheckStatus().status).toBe('pending');
    const handle = scheduleBootKnowledgeHealthCheck(d, 5_000, [30_000]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(d.enqueueReindex).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(bootKnowledgeCheckStatus().attempts).toBe(1);
    expect(bootKnowledgeCheckStatus().status).toBe('healthy');
    handle.stop();
  });

  it('stop() cancels a pending retry', async () => {
    const d = deps({
      listTenants: () => { throw new Error('db down'); },
    });
    const handle = scheduleBootKnowledgeHealthCheck(d, 5_000, [30_000, 60_000]);
    await vi.advanceTimersByTimeAsync(5_000);
    handle.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(bootKnowledgeCheckStatus().attempts).toBe(1);
  });
});
