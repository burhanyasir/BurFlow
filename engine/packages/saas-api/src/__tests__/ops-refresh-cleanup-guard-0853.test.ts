/**
 * Ops hunt 0853 (2026-12-29): the hourly refresh-token cleanup was
 * the one background DB interval with no error guard.
 *
 * index.ts armed `setInterval(() => refreshTokenRepo.cleanExpired(),
 * 3600000)` bare. cleanExpired is a sync DELETE — on the production
 * Postgres bridge a stall/timeout (or a locked/full SQLite file
 * locally) makes it THROW inside the timer callback, which escapes
 * as uncaughtException, and the process handler shuts the whole API
 * down (exit 1). A transient DB hiccup at the top of an hour thus
 * became a full outage + restart, visitors on 502s, for a pure
 * maintenance sweep whose only cost of failure is expired rows
 * surviving one more hour. Every sibling loop already guards:
 * kb_jobs cleanup (try/catch), WAL checkpoint (try/catch), knowledge
 * poll (.catch), webhook pass (.catch), reminder/autopilot ticks
 * (per-tenant + tick catches).
 *
 * Fix shape: startRefreshTokenCleanup in utils/refresh-token-cleanup
 * owns the interval, catches + logs a failed sweep, and keeps the
 * hourly cadence so the next tick retries; timer stays unref'd.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  startRefreshTokenCleanup,
  REFRESH_TOKEN_CLEANUP_INTERVAL_MS,
} from '../utils/refresh-token-cleanup';

afterEach(() => {
  vi.useRealTimers();
});

describe('ops0853 refresh-token cleanup guard', () => {
  it('a throwing sweep is caught + logged, never escapes the timer', () => {
    vi.useFakeTimers();
    const clean = vi.fn(() => { throw new Error('bridge timeout'); });
    const onError = vi.fn();
    const timer = startRefreshTokenCleanup(clean, onError, 1000);
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(clean).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
    timer.stop();
  });

  it('cadence survives a failed sweep — next tick retries and can succeed', () => {
    vi.useFakeTimers();
    let calls = 0;
    const clean = vi.fn(() => {
      calls += 1;
      if (calls === 1) throw new Error('db locked');
    });
    const onError = vi.fn();
    const timer = startRefreshTokenCleanup(clean, onError, 1000);
    vi.advanceTimersByTime(3000);
    expect(clean).toHaveBeenCalledTimes(3);
    expect(onError).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it('healthy sweep runs on cadence with no error log; default interval is hourly', () => {
    vi.useFakeTimers();
    const clean = vi.fn();
    const onError = vi.fn();
    const timer = startRefreshTokenCleanup(clean, onError);
    expect(REFRESH_TOKEN_CLEANUP_INTERVAL_MS).toBe(3600000);
    vi.advanceTimersByTime(REFRESH_TOKEN_CLEANUP_INTERVAL_MS * 2);
    expect(clean).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
    timer.stop();
  });

  it('timer is unref’d so cleanup never holds the process open', () => {
    const timer = startRefreshTokenCleanup(() => undefined, () => undefined, 60_000);
    expect(timer.hasRef()).toBe(false);
    timer.stop();
  });

  it('index.ts wires the guarded starter, bare interval gone', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
    expect(src).toContain('startRefreshTokenCleanup(');
    expect(src).not.toContain('setInterval(() => refreshTokenRepo.cleanExpired()');
  });
});
