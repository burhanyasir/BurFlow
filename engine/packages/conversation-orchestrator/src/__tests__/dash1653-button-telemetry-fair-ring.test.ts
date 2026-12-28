import { describe, it, expect } from 'vitest';
import { ButtonTelemetry } from '../button-telemetry';

/**
 * dash1653 (sup1632 residual) — button telemetry ring fairness.
 * dash1632 tenant-scoped the snapshot, but retention was still one
 * global 10k FIFO ring: a single busy tenant recording >10k button
 * events evicted every other tenant's events, so a quiet tenant's
 * owner dashboard showed zero CTA shown/clicked (and the brain's
 * historical CTR scoring lost that tenant entirely) even though the
 * tenant had real activity. Eviction must come from the largest
 * bucket (per tenant, untagged = its own bucket), never from a
 * minority tenant, and the snapshot must say how many of the
 * tenant's events were evicted so a truncated window is never
 * passed off as a complete count.
 */
describe('button telemetry fair ring (dash1653)', () => {
  it('a flooding tenant cannot evict a quiet tenant', () => {
    const t = new ButtonTelemetry();
    for (let i = 0; i < 3; i++) t.recordShown('btn-a', 'A', 'sales', 's1', i + 1, 'tA');
    t.recordClicked('btn-a', 'A', 'sales', 's1', 4, 'tA');
    for (let i = 0; i < 10050; i++) t.recordShown('btn-b', 'B', 'sales', 's2', i + 1, 'tB');

    const a = t.snapshot('tA');
    expect(a.totalEvents).toBe(4);
    expect(a.byButton['btn-a']).toMatchObject({ shown: 3, clicked: 1, ctr: 33.33 });
    expect((a as any).evictedEvents).toBe(0);

    const b = t.snapshot('tB');
    expect(b.totalEvents).toBe(9996);
    expect((b as any).evictedEvents).toBe(54);
    expect(t.snapshot().totalEvents).toBe(10000);
  });

  it('untagged legacy flood cannot evict a tenant, and vice versa', () => {
    const t = new ButtonTelemetry();
    t.recordShown('btn-a', 'A', 'sales', 's1', 1, 'tA');
    t.recordClicked('btn-a', 'A', 'sales', 's1', 2, 'tA');
    for (let i = 0; i < 10050; i++) t.recordShown('btn-legacy', 'L', 'sales', 's0', i + 1);
    expect(t.snapshot('tA').totalEvents).toBe(2);
    expect(t.snapshot('tA').byButton['btn-a']).toMatchObject({ shown: 1, clicked: 1 });

    const t2 = new ButtonTelemetry();
    t2.recordShown('btn-legacy', 'L', 'sales', 's0', 1);
    for (let i = 0; i < 10050; i++) t2.recordShown('btn-b', 'B', 'sales', 's2', i + 1, 'tB');
    expect(t2.snapshot().byButton['btn-legacy']?.shown).toBe(1);
    expect(t2.snapshot('tB').totalEvents).toBe(9999);
  });

  it('two busy tenants share the ring instead of the later one taking it all', () => {
    const t = new ButtonTelemetry();
    for (let i = 0; i < 6000; i++) t.recordShown('btn-a', 'A', 'sales', 's1', i + 1, 'tA');
    for (let i = 0; i < 6000; i++) t.recordShown('btn-b', 'B', 'sales', 's2', i + 1, 'tB');
    expect(t.snapshot().totalEvents).toBe(10000);
    expect(t.snapshot('tA').totalEvents).toBeGreaterThanOrEqual(4900);
    expect(t.snapshot('tB').totalEvents).toBeGreaterThanOrEqual(4900);
    expect((t.snapshot('tA') as any).evictedEvents).toBe(6000 - t.snapshot('tA').totalEvents);
    expect((t.snapshot('tB') as any).evictedEvents).toBe(6000 - t.snapshot('tB').totalEvents);
  });

  it('a lone tenant still gets the full ring, oldest first out', () => {
    const t = new ButtonTelemetry();
    t.recordShown('btn-old', 'Old', 'sales', 's1', 1, 'tA');
    for (let i = 0; i < 10000; i++) t.recordShown('btn-new', 'New', 'sales', 's1', i + 2, 'tA');
    const a = t.snapshot('tA');
    expect(a.totalEvents).toBe(10000);
    expect(a.byButton['btn-old']).toBeUndefined();
    expect(a.byButton['btn-new'].shown).toBe(10000);
    expect((a as any).evictedEvents).toBe(1);
  });

  it('retained events stay chronological and reset clears eviction state', () => {
    const t = new ButtonTelemetry();
    t.recordShown('btn-a', 'A', 'sales', 's1', 1, 'tA');
    for (let i = 0; i < 10020; i++) t.recordShown('btn-b', 'B', 'sales', 's2', i + 1, 'tB');
    const retainedB = t.recent(10000).filter(e => e.tenantId === 'tB');
    const turns = retainedB.map(e => e.turnNumber ?? 0);
    expect(turns).toEqual([...turns].sort((x, y) => x - y));
    expect(turns[turns.length - 1]).toBe(10020);

    t.reset();
    expect(t.snapshot().totalEvents).toBe(0);
    expect((t.snapshot('tB') as any).evictedEvents).toBe(0);
    t.recordShown('btn-a', 'A', 'sales', 's1', 1, 'tA');
    for (let i = 0; i < 10050; i++) t.recordShown('btn-b', 'B', 'sales', 's2', i + 1, 'tB');
    expect(t.snapshot('tA').totalEvents).toBe(1);
  });
});
