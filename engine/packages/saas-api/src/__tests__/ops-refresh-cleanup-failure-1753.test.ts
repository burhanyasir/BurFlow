/**
 * Ops hunt 1753 (2026-12-29): refresh-token cleanup failure was
 * log-only and invisible to health.
 *
 * Ops 0853 guarded the hourly sweep so a throwing DELETE no longer
 * kills the process, but the failure path stopped there: log line,
 * next attempt a full hour later, and the sweep was not in the
 * background-jobs registry at all. A cleanup-specific persistent
 * failure (DELETE denied/timing out on a bloated refresh_tokens,
 * bridge stall hitting only that statement) therefore accumulated
 * expired rows forever while /health/detailed backgroundJobs read
 * healthy — the same silent-retention class ops 1653 closed for
 * the kb_jobs daily purge, on the one sweep that registry never
 * covered.
 *
 * Fix shape: the sweep reschedules itself (hourly after success,
 * 10m/20m/40m retry capped at the hourly cadence after failure),
 * every attempt records into the background-jobs registry as
 * refreshTokenCleanup (cleanupLastSuccessAt + cleanupFailingJobs
 * degrade at >=3 consecutive failures, success resets, heartbeat
 * on success only so a wedged sweep also ages stale), stop()
 * cancels a pending retry, timer stays unref'd.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { startRefreshTokenCleanup } from '../utils/refresh-token-cleanup';
import {
  backgroundJobStatuses,
  markBackgroundJob,
  resetBackgroundJobStatuses,
} from '../utils/background-jobs';

beforeEach(() => {
  resetBackgroundJobStatuses();
});

afterEach(() => {
  vi.useRealTimers();
  resetBackgroundJobStatuses();
});

describe('ops1753 refresh-token cleanup failure', () => {
  it('a failed sweep retries well before the next hourly tick', () => {
    vi.useFakeTimers();
    let calls = 0;
    const clean = vi.fn(() => {
      calls += 1;
      if (calls === 1) throw new Error('delete denied');
    });
    const onError = vi.fn();
    const handle = startRefreshTokenCleanup(clean, onError, 60_000);
    vi.advanceTimersByTime(60_000);
    expect(clean).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    // Retry at interval/6 (10s here, 10m at the hourly cadence),
    // not a full interval later.
    vi.advanceTimersByTime(10_000);
    expect(clean).toHaveBeenCalledTimes(2);
    // Success restores the full cadence.
    vi.advanceTimersByTime(59_999);
    expect(clean).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(clean).toHaveBeenCalledTimes(3);
    handle.stop();
  });

  it('persistent failure degrades backgroundJobs; success resets', () => {
    vi.useFakeTimers();
    markBackgroundJob('refreshTokenCleanup', 'running');
    let failing = true;
    const clean = vi.fn(() => {
      if (failing) throw new Error('bridge stall');
    });
    const handle = startRefreshTokenCleanup(clean, vi.fn(), 60_000);
    // Attempts at 60s, +10s, +20s = 3 consecutive failures.
    vi.advanceTimersByTime(90_000);
    expect(clean).toHaveBeenCalledTimes(3);
    let snap = backgroundJobStatuses();
    expect(snap.jobs.refreshTokenCleanup).toBe('running');
    expect(snap.cleanupFailingJobs).toContain('refreshTokenCleanup');
    expect(snap.cleanupLastSuccessAt.refreshTokenCleanup).toBeNull();
    expect(snap.status).toBe('degraded');
    // Next retry (+40s) succeeds: count resets, success stamped.
    failing = false;
    vi.advanceTimersByTime(40_000);
    expect(clean).toHaveBeenCalledTimes(4);
    snap = backgroundJobStatuses();
    expect(snap.cleanupFailingJobs).not.toContain('refreshTokenCleanup');
    expect(snap.cleanupLastSuccessAt.refreshTokenCleanup).not.toBeNull();
    expect(snap.lastTickAt.refreshTokenCleanup).not.toBeNull();
    handle.stop();
  });

  it('stop() cancels a pending retry; handle stays unref’d', () => {
    vi.useFakeTimers();
    const clean = vi.fn(() => { throw new Error('db locked'); });
    const handle = startRefreshTokenCleanup(clean, vi.fn(), 60_000);
    expect(handle.hasRef()).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(clean).toHaveBeenCalledTimes(1);
    handle.stop();
    vi.advanceTimersByTime(600_000);
    expect(clean).toHaveBeenCalledTimes(1);
  });

  it('a throwing sweep is still caught + logged, never escapes (0853 guard)', () => {
    vi.useFakeTimers();
    const clean = vi.fn(() => { throw new Error('bridge timeout'); });
    const onError = vi.fn();
    const handle = startRefreshTokenCleanup(clean, onError, 1000);
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
    // Pre-fix starter returned a bare interval; tolerate either so
    // this guard test passes on the base it reproduces against.
    if (typeof (handle as any).stop === 'function') handle.stop();
    else clearInterval(handle as any);
  });
});
