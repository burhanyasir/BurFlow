/**
 * fe1832 — widget twin of fe1753 (frontend ok+non-JSON fake {}
 * success). The handoff, request-human and behavior endpoints all
 * answer JSON on success ({success:true}, {ok:true},
 * 202 {recorded}); deciding success on res.ok alone meant a 200
 * proxy/SPA-fallback HTML body showed "Request sent" for a lead
 * that never reached the server, claimed a human was notified
 * when no handoff existed, and counted visitor-behavior events
 * as sent while dropping them.
 *
 * readOkJson parses the body and reports what actually arrived:
 *   - 'json':       ok + a JSON object body (the real success)
 *   - 'empty':      ok + a truly empty body (not our server)
 *   - 'invalid':    ok + a non-JSON / non-object body (proxy HTML)
 *   - 'http-error': !ok (caller keeps its status handling)
 * Callers must treat only 'json' as success; 'empty'/'invalid'
 * take the honest failure/requeue path. The raw body never
 * leaves this helper (fe1632: no raw server/proxy text in the
 * tenant console or UI).
 *
 * Empty-vs-invalid is decided from a clone taken BEFORE json()
 * consumes the body — a text() read after a failed json() always
 * rejects on a real Response (fe1753), so it would call every
 * body empty. Responses without clone (test stubs) keep the old
 * text() read; stubs with neither are 'invalid' (unverifiable is
 * not success). An abort mid-body rethrows so callers keep their
 * network-error / transient-requeue handling.
 */
export type OkJsonResult =
  | { kind: 'json'; data: Record<string, unknown> }
  | { kind: 'empty' | 'invalid' | 'http-error' };

export async function readOkJson(res: Response): Promise<OkJsonResult> {
  if (!res?.ok) return { kind: 'http-error' };
  let probe: Response | null = null;
  try { probe = typeof res.clone === 'function' ? res.clone() : null; } catch { probe = null; }
  let data: unknown;
  try {
    data = await res.json();
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    const text = await (probe ?? res).text?.().catch(() => '') ?? '';
    return { kind: text ? 'invalid' : 'empty' };
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { kind: 'json', data: data as Record<string, unknown> };
  }
  return { kind: 'invalid' };
}
