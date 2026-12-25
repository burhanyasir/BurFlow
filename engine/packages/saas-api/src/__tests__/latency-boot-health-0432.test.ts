import { describe, it, expect, vi } from 'vitest';
import {
  runBootKnowledgeHealthCheck,
  scheduleBootKnowledgeHealthCheck,
  BOOT_HEALTH_CHECK_DELAY_MS,
} from '../utils/boot-health-check';

// Latency 2026-12-25 04:32 (Team 3): the C4 startup knowledge health
// check ran SYNCHRONOUSLY inside the app.listen callback — per tenant
// a widget-config sync read + chunk count (+ snapshot load / reindex
// enqueue for empty tenants), all on the sync PG bridge in prod. On a
// cold wake (29.42s observed) the first health/chat requests queued
// behind that freeze. The check is maintenance, not readiness: it must
// be deferred past the first-request window and yield between tenants.

function deps(overrides: any = {}) {
  return {
    listTenants: () => [
      { id: 't-empty', name: 'Empty' },
      { id: 't-full', name: 'Full' },
      { id: 't-noconfig', name: 'NoConfig' },
    ],
    getWidgetConfig: (id: string) => (id === 't-noconfig' ? null : { allowedDomains: ['example.com'] }),
    countChunks: (id: string) => (id === 't-full' ? 12 : 0),
    resolveWebsiteUrl: () => 'https://example.com',
    enqueueReindex: vi.fn(() => 'job-1'),
    warn: vi.fn(),
    error: vi.fn(),
    ...overrides,
  };
}

describe('boot knowledge health check (latency-0432)', () => {
  it('defers: scheduling runs no tenant work synchronously', () => {
    const d = deps();
    const timer = scheduleBootKnowledgeHealthCheck(d, 60_000);
    expect(d.enqueueReindex).not.toHaveBeenCalled();
    expect(d.warn).not.toHaveBeenCalled();
    clearTimeout(timer);
    expect(BOOT_HEALTH_CHECK_DELAY_MS).toBeGreaterThanOrEqual(1000);
  });

  it('yields to the event loop between tenants (no back-to-back sync freeze)', async () => {
    const order: string[] = [];
    const d = deps({
      countChunks: (id: string) => {
        order.push(`count:${id}`);
        setImmediate(() => order.push(`immediate-after:${id}`));
        return 0;
      },
    });
    await runBootKnowledgeHealthCheck(d);
    // First tenant runs, then the loop breathes before the next tenant.
    expect(order[0]).toBe('count:t-empty');
    expect(order.indexOf('immediate-after:t-empty')).toBeLessThan(order.indexOf('count:t-full'));
  });

  it('behaviour parity: only empty+configured tenants warn and enqueue', async () => {
    const d = deps();
    await runBootKnowledgeHealthCheck(d);
    expect(d.enqueueReindex).toHaveBeenCalledTimes(1);
    expect(d.enqueueReindex).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't-empty' }), 'https://example.com',
    );
    const warns = d.warn.mock.calls.map((c: any[]) => String(c[0]));
    expect(warns.some((w: string) => w.includes('TENANT_NO_KNOWLEDGE') && w.includes('t-empty'))).toBe(true);
    expect(warns.some((w: string) => w.includes('t-full'))).toBe(false);
    expect(d.error).not.toHaveBeenCalled();
  });

  it('one tenant throwing does not stop the rest; list failure is caught', async () => {
    const d = deps({
      countChunks: (id: string) => {
        if (id === 't-empty') throw new Error('bridge stall');
        return 0;
      },
    });
    await runBootKnowledgeHealthCheck(d);
    expect(d.error).toHaveBeenCalledTimes(1);
    // t-full (now empty in this stub) still processed after the throw.
    expect(d.enqueueReindex).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't-full' }), 'https://example.com',
    );

    const d2 = deps({ listTenants: () => { throw new Error('db down'); } });
    await runBootKnowledgeHealthCheck(d2);
    expect(d2.error).toHaveBeenCalledTimes(1);
    expect(String(d2.error.mock.calls[0][1])).toContain('Startup health check failed');
  });
});
