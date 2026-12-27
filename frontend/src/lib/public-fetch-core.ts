import { oneShotReadTimeoutMs, timeoutSignal } from './poll-guard-core.ts';

/**
 * Bounded JSON fetch for the unauthenticated public surfaces
 * (lat0953). Public pages bypass apiClient/fetchWithAuth (no token
 * to carry) and the owner core (no owner_token) — and with them the
 * lat0653/lat0753/lat0832 one-shot read bounds. GET
 * /public/billing-config was raw-fetched with no signal on Pricing,
 * Signup and LandingV3, and the landing widget bootstrap pair
 * (GET /widget/public-token, then GET /widget/config) likewise: one
 * hung cold-wake socket left checkoutConfigured unknown / the
 * widget health check in 'loading' for the whole page view, never
 * settling so not even the honest-unknown catch could run.
 * Neighbours /widget/homepage-tenant and /auth/google/status
 * already carry their own AbortSignal.timeout(8000) ladders and
 * stay untouched.
 *
 * Same decision as the other clients, via the shared core:
 * GET/HEAD bound at the 30s one-shot ladder by default, a caller
 * signal keeps its own ladder, an explicit timeoutMs wins (linked
 * with the caller signal) or null/0 opts out, and mutations stay
 * unbounded — aborting the client does not cancel the server and a
 * retry could double-apply them (lat0453; public leads/chat/
 * preview-scan/checkout keep their current behaviour). Callers keep
 * building their own headers (x-widget-token); this core owns only
 * the bound, the JSON parse, and the error shape. A mid-body abort
 * propagates; bound expiry maps to REQUEST_TIMEOUT like
 * apiClient/fetchWithAuth/ownerFetchJson, a caller abort stays an
 * AbortError. Callers' honest-unknown semantics are preserved: a
 * timeout rejects into their existing catch, so unknown is never
 * read as "checkout unconfigured" or as widget config.
 */
export async function publicFetchJson<T>(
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
      throw new Error(body?.error || body?.message || `Request failed (${res.status})`);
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
