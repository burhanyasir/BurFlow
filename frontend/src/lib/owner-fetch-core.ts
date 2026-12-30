import { oneShotReadTimeoutMs, timeoutSignal } from './poll-guard-core.ts';

/**
 * Bounded JSON fetch for the platform-owner surfaces (lat0832).
 * Owner pages carry the separate owner_token, so they bypass
 * apiClient/fetchWithAuth — and with them the lat0653/lat0753
 * one-shot read bounds. Five duplicated ownerFetch helpers plus
 * AgentInboxPage's direct /owner/tenants fallback issued one-shot
 * GET loads (tenants, overview, platform-health, usage, signups,
 * tickets, payments…) with no signal: one hung cold-wake socket
 * left the owner dashboard loading forever, Promise.all loads never
 * settling so even per-section error states never rendered.
 *
 * Same decision as the other clients, via the shared core:
 * GET/HEAD bound at the 30s one-shot ladder by default, a caller
 * signal keeps its own ladder, an explicit timeoutMs wins (linked
 * with the caller signal) or null/0 opts out, and mutations stay
 * unbounded — aborting the client does not cancel the server and a
 * retry could double-apply them (lat0453). Callers keep building
 * their own headers (owner_token); this core owns only the bound,
 * the JSON parse, and the error shape. A mid-body abort propagates
 * (AdminManualBilling's catch-{} used to report a timed-out read as
 * empty success); bound expiry maps to REQUEST_TIMEOUT like
 * apiClient/fetchWithAuth, a caller abort stays an AbortError.
 */
export async function ownerFetchJson<T>(
  url: string,
  init?: RequestInit,
  options?: { timeoutMs?: number | null },
): Promise<T> {
  const boundMs = options?.timeoutMs !== undefined && options.timeoutMs !== null && options.timeoutMs > 0
    ? options.timeoutMs
    : oneShotReadTimeoutMs(init?.method, !!init?.signal, options?.timeoutMs);
  const bound = boundMs !== null ? timeoutSignal(boundMs, init?.signal ?? undefined) : null;
  const signal = bound?.signal ?? init?.signal;
  try {
    const res = await fetch(url, { ...init, signal });
    if (res.status === 204) return {} as T;
    // fe1753: clone before json() consumes the body — a text() read
    // after a failed json() always rejects on a real Response, so
    // emptiness was always '' and a 200 non-JSON body returned fake
    // {} success. The clone carries the actual body; responses
    // without clone (test stubs) keep the old read.
    let probe: Response | null = null;
    try { probe = typeof res.clone === 'function' ? res.clone() : null; } catch { probe = null; }
    let body: any;
    try {
      body = await res.json();
    } catch (err: any) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      const text = await (probe ?? res).text().catch(() => '');
      if (res.ok && !text) return {} as T;
      // fe1432/fe1553: raw non-JSON body never joins the displayed
      // message — and neither does the JSON SyntaxError, whose
      // message embeds a snippet of that body. Status only.
      throw new Error(`Request failed (${res.status})`);
    }
    if (!res.ok) {
      // Carry the status so owner pages can tell a dead session
      // (401/403 — back to the /owner login) from a transient
      // failure worth retrying in place.
      const httpErr = new Error(body?.error || body?.message || `Request failed (${res.status})`);
      (httpErr as any).status = res.status;
      throw httpErr;
    }
    return body as T;
  } catch (err: any) {
    if (bound?.timedOut()) {
      const timeoutErr = new Error('Request timed out — the server took too long to answer. Retrying…');
      (timeoutErr as any).code = 'REQUEST_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    bound?.cleanup();
  }
}
