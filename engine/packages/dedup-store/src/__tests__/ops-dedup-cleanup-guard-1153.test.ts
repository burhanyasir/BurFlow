import { describe, it, expect, vi, afterEach } from 'vitest';
import { SqliteDedupStore } from '../index';

/**
 * Ops 1153: the dedup store's 60s cleanup interval was the last
 * unguarded background DB sweep (kb_jobs cleanup, WAL checkpoint and
 * the ops0853 refresh-token cleanup all catch). cleanup() is a sync
 * DELETE, so a locked/full SQLite file threw inside the timer
 * callback, escaped as uncaughtException, and the orchestrator's
 * process handler shut the whole pipeline down (exit 1) — a
 * transient DB fault became a full outage for a maintenance sweep
 * whose failure only costs expired rows surviving one more minute.
 * The timer was also ref'd, unlike every sibling sweep.
 */
describe('ops1153 dedup cleanup guard', () => {
  let store: SqliteDedupStore | null = null;

  afterEach(() => {
    vi.useRealTimers();
    try { store?.close(); } catch { /* db already closed by the test */ }
    store = null;
    vi.restoreAllMocks();
  });

  it('a failing cleanup sweep does not throw out of the timer callback', () => {
    vi.useFakeTimers();
    store = new SqliteDedupStore(':memory:');
    // Simulate the DB fault (locked/full/closed file): every later
    // statement throws, exactly what a SQLITE_BUSY/IOERR sweep hits.
    (store as any).db.close();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    expect(warn).toHaveBeenCalled();
    // Cadence continues: the next tick retries (and is also guarded).
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
  });

  it('healthy sweep still deletes expired rows and keeps live ones', async () => {
    vi.useFakeTimers();
    store = new SqliteDedupStore(':memory:');
    await store.checkAndSet('tenant-a', 'live-msg', 3600);
    (store as any).db.prepare(
      'INSERT INTO dedup_cache (tenant_id, message_id, original_sequence, created_at, expires_at, dedup_version) VALUES (?, ?, 0, ?, ?, 1)',
    ).run('tenant-a', 'expired-msg', Date.now() - 10_000, Date.now() - 5_000);
    vi.advanceTimersByTime(60_000);
    const rows = (store as any).db.prepare('SELECT message_id FROM dedup_cache').all() as any[];
    expect(rows.map((r) => r.message_id)).toEqual(['live-msg']);
  });

  it('cleanup timer is unref’d like every sibling sweep', () => {
    store = new SqliteDedupStore(':memory:');
    expect((store as any).cleanupTimer.hasRef()).toBe(false);
  });
});
