/**
 * Poll cadence for the widget's history/config polls (load P1-2,
 * 2026-12-19 hunt). The old fixed 4s history interval ran for every
 * mounted widget forever — hidden tabs, closed panels, healthy SSE —
 * and each poll costs blocking DB work server-side, so idle audience
 * alone could saturate the API. Cadence now follows need:
 *  - hidden tab: effectively paused (long recheck; visibilitychange
 *    also triggers an immediate poll on return)
 *  - SSE connected: slow fallback only (SSE delivers operator msgs)
 *  - panel closed + no conversation yet: nobody can reply, slow down
 *  - human takeover / open panel with SSE down: fast 4s base
 * Failures back off exponentially; every delay is jittered ±25% so a
 * store full of widgets never polls in lockstep.
 */

export interface HistoryPollState {
  hidden: boolean;
  sseConnected: boolean;
  panelOpen: boolean;
  hasConversation: boolean;
  humanTakeover?: boolean;
  consecutiveFailures: number;
}

const HISTORY_FAST_MS = 4_000;
const HISTORY_SSE_FALLBACK_MS = 20_000;
const HISTORY_IDLE_MS = 30_000;
const HISTORY_HIDDEN_MS = 60_000;
const HISTORY_MAX_MS = 90_000;
const CONFIG_MS = 60_000;
const CONFIG_HIDDEN_MS = 180_000;

function jitter(ms: number, random: () => number): number {
  const r = Math.min(1, Math.max(0, random()));
  return Math.round(ms * (0.75 + r * 0.5));
}

export function nextHistoryPollDelayMs(
  state: HistoryPollState,
  random: () => number = Math.random,
): number {
  let base: number;
  if (state.hidden) base = HISTORY_HIDDEN_MS;
  else if (state.humanTakeover) base = HISTORY_FAST_MS;
  else if (state.sseConnected) base = HISTORY_SSE_FALLBACK_MS;
  else if (!state.panelOpen && !state.hasConversation) base = HISTORY_IDLE_MS;
  else base = HISTORY_FAST_MS;

  if (state.consecutiveFailures > 0) {
    base = Math.min(base * 2 ** state.consecutiveFailures, HISTORY_MAX_MS);
  }
  return Math.min(jitter(base, random), HISTORY_MAX_MS);
}

export function nextConfigPollDelayMs(
  state: { hidden: boolean },
  random: () => number = Math.random,
): number {
  return jitter(state.hidden ? CONFIG_HIDDEN_MS : CONFIG_MS, random);
}
