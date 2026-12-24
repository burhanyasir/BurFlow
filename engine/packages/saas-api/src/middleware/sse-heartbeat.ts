import type { Response } from 'express';

/**
 * SSE heartbeat for streaming chat turns (load/502 hunt 2026-12-21).
 *
 * The stream path flushes SSE headers + one `: connected` comment
 * before the brain runs, then writes nothing until the full answer
 * is ready. Under load (sync DB bridge queueing + LLM latency) that
 * silent gap can stretch past a proxy's idle/read timeout on the
 * Vercel-rewrite -> Render-edge chain; the proxy then kills the
 * stream and the visitor sees a reset/502-class failure even though
 * the origin was still working — the same failure family as the
 * 2026-12-20 load-test 502s, on the streaming surface.
 *
 * A periodic SSE comment (`: ping`) keeps bytes flowing so no proxy
 * in the chain sees an idle connection. The widget parser ignores
 * non-`data:` lines (stream-client.ts), so comments are invisible to
 * visitors. The timer is unref'd (never holds the process open) and
 * cleared on response finish/close, whichever comes first, so every
 * return path in the handler is covered without a finally block.
 */
export const SSE_HEARTBEAT_INTERVAL_MS = 10_000;

export function startSseHeartbeat(
  res: Response,
  intervalMs: number = SSE_HEARTBEAT_INTERVAL_MS,
): () => void {
  const timer = setInterval(() => {
    try {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': ping\n\n');
        (res as any).flush?.();
      }
    } catch {
      // Client went away mid-write; the close handler clears us.
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
  res.once('finish', stop);
  res.once('close', stop);
  return stop;
}
