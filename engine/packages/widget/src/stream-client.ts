import { StreamClientOptions, StreamEvent } from './types';

// Server in-flight cap (saas-api middleware/chat-load.ts) rejects
// over-cap chat turns with 503 + code CHAT_BUSY. The retry ladder
// below already retries 5xx, so a busy turn usually lands on a later
// attempt; if every attempt is busy, onError receives this exact
// message and chat-ui renders its localized busy bubble instead of
// the generic unavailable copy. Keep the literal in sync with the
// server's CHAT_BUSY_MESSAGE.
export const CHAT_BUSY_CODE = 'CHAT_BUSY';
export const CHAT_BUSY_MESSAGE =
  "We're handling a lot of chats right now — please wait a few seconds and try again.";

// Same idempotency key already running server-side (security44): the
// turn is not lost, it is still being produced. Polling the JSON
// endpoint with the same key replays the stored answer once it lands,
// so the visitor never has to tap Try again to collect it.
export const CHAT_TURN_IN_PROGRESS_CODE = 'CHAT_TURN_IN_PROGRESS';

// Monthly conversation quota exhausted (saas-api quota-guard): HTTP
// 429 like a rate limit, but terminal until the month resets —
// retrying only burns three more doomed POSTs and ends in generic
// "temporarily unavailable" (quota-dead demo tenants, live
// 2026-12-26). Surface honest limit copy immediately; chat-ui maps
// this sentinel to its localized error.quota bubble. Generic 429
// (no code) keeps the retry ladder.
export const CONVERSATION_QUOTA_CODE = 'CONVERSATION_QUOTA_EXCEEDED';
export const CONVERSATION_QUOTA_MESSAGE =
  "This chat has reached its monthly conversation limit, so I can't reply right now. Please contact the business directly, or try again next month.";

// Monthly spend cap exhausted (saas-api routes/chat.ts): the second
// month-terminal 429 beside the conversation quota. It carried no
// code, so the ladder retried it like a rate limit and settled on
// generic "temporarily unavailable" (ops 1953). Same terminal
// handling; chat-ui maps this sentinel to the localized
// error.quota bubble (same visitor meaning: monthly limit reached,
// contact the business, try next month).
export const MONTHLY_SPEND_LIMIT_CODE = 'MONTHLY_SPEND_LIMIT_REACHED';
export const MONTHLY_SPEND_LIMIT_MESSAGE =
  "This chat has reached its monthly response limit, so I can't reply right now. Please contact the business directly, or try again next month.";

// Demo daily cap (saas-api quota-guard demoDailyCap, platform-dec30):
// day-terminal like the month limits — retrying today cannot succeed.
export const DEMO_DAILY_CAP_CODE = 'DEMO_DAILY_CAP_REACHED';
export const DEMO_DAILY_CAP_MESSAGE =
  "This demo chat has reached today's limit, so I can't reply right now. Please try again tomorrow, or contact the business directly.";

/** Month/day-terminal limit refusals: retrying cannot succeed. */
export function isTerminalLimitCode(code: string | undefined): boolean {
  return code === CONVERSATION_QUOTA_CODE || code === MONTHLY_SPEND_LIMIT_CODE || code === DEMO_DAILY_CAP_CODE;
}

export function terminalLimitMessage(code: string | undefined): string {
  if (code === MONTHLY_SPEND_LIMIT_CODE) return MONTHLY_SPEND_LIMIT_MESSAGE;
  if (code === DEMO_DAILY_CAP_CODE) return DEMO_DAILY_CAP_MESSAGE;
  return CONVERSATION_QUOTA_MESSAGE;
}

// Owner kill-switch / domain allowlist refusals (saas-api
// evaluateOrigin + widgetOriginGate): coded terminal 403s. A fresh
// widget token cannot fix any of them, yet the ladder read 403 as
// "expired token" — it burned a public-token mint (itself gated)
// and settled on generic "temporarily unavailable" + Try again, a
// retry that can never succeed (ops 2053). One honest sentinel for
// all three; it must not leak which owner setting refused, and
// chat-ui maps it to error.chat_unavailable with no Try again.
// Plain 401/403 (no gate code) keeps the refresh ladder.
export const WIDGET_GATE_CODES = [
  'WIDGET_PAUSED',
  'DOMAIN_NOT_ALLOWED',
  'ALLOWLIST_NOT_CONFIGURED',
] as const;
export const WIDGET_GATE_MESSAGE =
  "This chat isn't available on this website right now. Please contact the business directly.";

export function isTerminalGateCode(code: string | undefined): boolean {
  return !!code && (WIDGET_GATE_CODES as readonly string[]).includes(code);
}

/** Coded terminal refusals (month limits + widget gate): no ladder. */
export function isTerminalCode(code: string | undefined): boolean {
  return isTerminalLimitCode(code) || isTerminalGateCode(code);
}

// Generic rate limit (saas-api createRateLimit, chat 20/min/IP in a
// 60s fixed window): the last uncoded chat refusal (ops2253). The
// server sent Retry-After header-only and CORS did not expose it,
// and this ladder never read it — retries at 1.5s/4s/8s all landed
// inside the same window (three doomed POSTs) and settled on
// generic "temporarily unavailable" + Try again, inviting a tap
// the server just said would fail for up to a minute. Server now
// codes the 429 RATE_LIMITED with retryAfterSeconds in the body;
// the ladder waits the server wait when it fits the ladder budget,
// settles this honest copy at once when it cannot, and an
// exhausted generic 429 reads rate-limited, not unavailable.
// Temporary, so chat-ui keeps Try again (unlike terminal codes).
export const RATE_LIMITED_CODE = 'RATE_LIMITED';
export const RATE_LIMITED_MESSAGE =
  "You're sending messages a bit too fast — please wait a moment and tap Try again.";

// Always-200 unavailable fallback (saas-api sendChatFallback, slice B
// reason codes): the server answers a failed turn with isFallback +
// a coarse safe code (rate_limited / timeout / warming_up /
// temporarily_unavailable) + traceId, detailed reason logged
// server-side only. The widget used to render that payload as a
// normal answer — generic English bubble, no Try again, no retry,
// no local fallback. Decline-last wiring: treat it as a failed
// attempt, run the retry ladder, then settle reason-aware copy.
// Raw/internal codes (provider-429, database, anything an upstream
// error embedded) are bucketed, never shown to the visitor.
export const CHAT_FALLBACK_RESPONSE =
  "I couldn't check that just now — please try again in a moment, or message the team via the contact page.";
export const UNAVAILABLE_WARMING_UP_MESSAGE =
  "I'm still starting up — please wait a few seconds and tap Try again.";
export const UNAVAILABLE_TIMEOUT_MESSAGE =
  "That took longer than usual — please tap Try again.";
export const UNAVAILABLE_GENERIC_MESSAGE =
  "Sorry, that did not go through — please tap Try again.";
export type SafeUnavailableCode =
  | 'rate_limited' | 'timeout' | 'warming_up' | 'temporarily_unavailable';
const SAFE_UNAVAILABLE_CODES: readonly string[] = [
  'rate_limited', 'timeout', 'warming_up', 'temporarily_unavailable',
];
export function safeUnavailableCode(code: unknown): SafeUnavailableCode {
  return typeof code === 'string' && SAFE_UNAVAILABLE_CODES.includes(code)
    ? code as SafeUnavailableCode
    : 'temporarily_unavailable';
}
export function unavailableMessage(code: unknown): string {
  switch (safeUnavailableCode(code)) {
    case 'rate_limited': return RATE_LIMITED_MESSAGE;
    case 'timeout': return UNAVAILABLE_TIMEOUT_MESSAGE;
    case 'warming_up': return UNAVAILABLE_WARMING_UP_MESSAGE;
    default: return UNAVAILABLE_GENERIC_MESSAGE;
  }
}
/** True only for the server's unavailable fallback, never for a
 *  grounded degraded answer (isFallback with real tenant text and
 *  no safe code/strategy — that answer must reach the visitor). */
export function isUnavailableFallback(data: any): boolean {
  if (!data || data.isFallback !== true) return false;
  if (typeof data.code === 'string' && SAFE_UNAVAILABLE_CODES.includes(data.code)) return true;
  if (typeof data.unavailableReason === 'string'
    && SAFE_UNAVAILABLE_CODES.includes(data.unavailableReason)) return true;
  if (data.strategy === 'error_fallback' || data.strategy === 'deadline_fallback') return true;
  const text = data.response || data.fullContent || '';
  return text === CHAT_FALLBACK_RESPONSE;
}
export function fallbackCodeOf(data: any): SafeUnavailableCode {
  return safeUnavailableCode(data?.code ?? data?.unavailableReason);
}

/** Server-advised wait from a 429 body/header, in ms (0 = none). */
export function parseRetryAfterMs(
  headers: { get?: (name: string) => string | null } | undefined,
  data: any,
): number {
  const bodySeconds = Number(data?.retryAfterSeconds);
  if (Number.isFinite(bodySeconds) && bodySeconds > 0) return bodySeconds * 1000;
  try {
    const raw = headers?.get?.('retry-after');
    if (raw) {
      const seconds = Number(raw);
      if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
      const at = Date.parse(raw);
      if (Number.isFinite(at)) return Math.max(0, at - Date.now());
    }
  } catch { /* header unreadable cross-origin on old servers */ }
  return 0;
}

export function terminalCodeMessage(code: string | undefined): string {
  return isTerminalGateCode(code) ? WIDGET_GATE_MESSAGE : terminalLimitMessage(code);
}

// Typed free-text turns run the slow LLM path (live median ~9s, tail
// past 25s under cold-wake/load) while chips answer deterministically
// fast. A fixed total timer killed slow-but-alive typed turns at 25s
// even though heartbeat pings proved the server was working — every
// typed question failed first attempt and only answered on Try again
// (visual retest 2026-12-24 19:12 PKT). The stream ceiling is now an
// IDLE timeout reset by any chunk (ping or token), with a hard cap so
// a truly hung stream still falls back inside the 90s UI watchdog.
export const STREAM_IDLE_TIMEOUT_MS = 25_000;
export const STREAM_HARD_CAP_MS = 75_000;

export async function streamChat(options: StreamClientOptions): Promise<void> {
  const { apiUrl, tenantId, apiKey, widgetToken, sessionId, message, onToken, onDone, onComplete, onError, signal } = options;

  const body: Record<string, string> = {
    message: message || '',
  };
  if (sessionId) body.sessionId = sessionId;
  // Visitor timezone so booking "tomorrow"/slot times resolve in the
  // visitor's local day, not server UTC. Best-effort only.
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (timezone) body.timezone = timezone;
  } catch { /* timezone stays unknown; server never guesses */ }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'text/event-stream',
  };
  if (tenantId) headers['x-tenant-id'] = tenantId;
  if (apiKey) headers['x-api-key'] = apiKey;
  if (widgetToken) headers['x-widget-token'] = widgetToken;
  if (sessionId) headers['x-session-id'] = sessionId;

  // Same key on the stream attempt and the non-stream fallback retry, so
  // a retry after a timeout cannot double-persist the visitor message.
  body.idempotencyKey = options.idempotencyKey
    || `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  let completeCalled = false;
  let fallbackTried = false;
  const ladderStartedAt = Date.now();

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

  // Expired/invalid widget token: exchange a fresh public token for
  // this tenant and retry with it. Without this, stream and fallback
  // fail identically with 401 and the visitor sees 'temporarily
  // unavailable' for a question the server answers deterministically
  // (live WagBreeze 2026-12-18, "book a demo").
  const refreshToken = async (): Promise<boolean> => {
    if (!tenantId) return false;
    // Lat0653: bound the exchange like the JSON attempt (20s,
    // headers + body inside the bound). It carried only the
    // caller's outer signal, so one hung cold-wake socket froze
    // the whole retry ladder past the 90s UI watchdog — no
    // retry, no onError, terminal "temporarily unavailable".
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    const onOuter = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onOuter, { once: true });
    }
    try {
      const res = await fetch(
        `${apiUrl}/api/widget/public-token?tenantId=${encodeURIComponent(tenantId)}`,
        { signal: controller.signal },
      );
      if (!res?.ok) return false;
      const data = await res.json();
      if (!data?.token) return false;
      headers['x-widget-token'] = data.token;
      options.onTokenRefreshed?.(data.token);
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuter);
    }
  };

  // Last server error code seen (e.g. CHAT_BUSY), so the final
  // onError can render honest busy copy after the ladder exhausts.
  let lastErrorCode: string | undefined;
  // Wiring dec30: last safe unavailable code from a 200 fallback.
  let lastUnavailableCode: SafeUnavailableCode | undefined;
  // Ops2253: last HTTP status + server-advised 429 wait deadline,
  // so the ladder can honour Retry-After instead of retrying
  // inside the rate-limit window.
  let lastStatusCode: number | undefined;
  let retryAfterUntil = 0;
  const remainingRetryAfterMs = (): number => Math.max(0, retryAfterUntil - Date.now());
  const recordRateLimitWait = (status: number | undefined, retryAfterMs: number): void => {
    if (status === 429 && retryAfterMs > 0) {
      retryAfterUntil = Math.max(retryAfterUntil, Date.now() + retryAfterMs);
    }
  };
  type JsonAttempt = { ok: true } | { ok: false; status?: number; code?: string };
  const jsonAttempt = async (): Promise<JsonAttempt> => {
    const fbController = new AbortController();
    // 20s, matching the ladder math below and the chat-ui watchdog:
    // at 30s the ladder settled at ~90.5s (empty) / ~140s (partial
    // token + heartbeat hard cap), past the 90s UI watchdog that is
    // supposed to outlast it (chip-no-reply 2026-12-26; the
    // stream-timeout test encoding the 20s design was failing).
    const fbTimer = setTimeout(() => fbController.abort(), 20_000);
    const onOuter = () => fbController.abort();
    if (signal) signal.addEventListener('abort', onOuter, { once: true });
    try {
      const res = await fetch(`${apiUrl}/api/chat`, {
        method: 'POST',
        headers: { ...headers, Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: fbController.signal,
      });
      if (!res?.ok) {
        let code: string | undefined;
        let retryAfterMs = 0;
        try {
          const data = typeof res?.json === 'function' ? await res.json() : null;
          if (typeof data?.code === 'string') code = data.code;
          retryAfterMs = parseRetryAfterMs(res?.headers, data);
        } catch {}
        lastErrorCode = code;
        lastStatusCode = res?.status;
        recordRateLimitWait(res?.status, retryAfterMs);
        return { ok: false, status: res?.status, code };
      }
      const data = await res.json();
      if (!data?.response) return { ok: false };
      if (isUnavailableFallback(data)) {
        // Decline-last: a 200 fallback is a failed attempt, not an
        // answer. Record only the coarse safe code; the ladder
        // retries and the final settle is reason-aware.
        lastUnavailableCode = fallbackCodeOf(data);
        return { ok: false, code: lastUnavailableCode };
      }
      if (data.humanTakeover) options.onHumanTakeover?.();
      if (options.onUiState) {
        options.onUiState(data.uiState, data.cta, data.suggestedOptions, data.quickReplies, data.productCards, data.citations);
      }
      if (!completeCalled) { completeCalled = true; onComplete(data.response, data.turnId || ''); }
      return { ok: true };
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(fbTimer);
      if (signal) signal.removeEventListener('abort', onOuter);
    }
  };

  // Retry ladder: a stream failure is never final on first sight.
  // 401/403 -> refresh token once, retry. 429/5xx/network/timeout ->
  // backoff JSON retries (1.5s, then 4s) so a restart/rate window
  // does not swallow both attempts. Same idempotency key throughout,
  // so no attempt can double-persist the visitor message. Worst-case
  // settle ~25s stream + 1.5 + 20 + 4 + 20 = ~71s; the chat-ui
  // watchdog (90s) outlasts it even under mobile timer throttling.
  // Poll while the same turn is still in flight server-side. Each
  // poll is a cheap replay check, not a new brain run. Bounded so the
  // 90s UI watchdog still outlasts the whole ladder.
  const pollInProgress = async (): Promise<boolean> => {
    while (!signal?.aborted && Date.now() - ladderStartedAt < 80_000) {
      await sleep(4_000);
      if (signal?.aborted) return true;
      const attempt = await jsonAttempt();
      if (attempt.ok || signal?.aborted) return true;
      if (attempt.code !== CHAT_TURN_IN_PROGRESS_CODE) return false;
    }
    return false;
  };

  // Ops2253: a 429 whose server wait outlasts the remaining ladder
  // sleeps can only fail again — settle honest rate-limit copy
  // instead of burning doomed POSTs inside the window. In-progress
  // 429s poll (the turn exists); terminal codes settle above.
  const rateLimitWaitExceeds = (ladderBudgetMs: number): boolean =>
    lastStatusCode === 429
    && lastErrorCode !== CHAT_TURN_IN_PROGRESS_CODE
    && !isTerminalCode(lastErrorCode)
    && remainingRetryAfterMs() > ladderBudgetMs;
  const settleRateLimited = (): void => {
    if (!signal?.aborted) onError(RATE_LIMITED_MESSAGE);
  };

  const fail = async (errorMsg: string, status?: number, code?: string, retryAfterMs = 0): Promise<void> => {
    if (code) lastErrorCode = code;
    if (status !== undefined) lastStatusCode = status;
    recordRateLimitWait(status, retryAfterMs);
    if (completeCalled) return;
    // Coded terminal refusal (month limit / widget gate) — never ladder.
    if (isTerminalCode(lastErrorCode)) {
      if (!signal?.aborted) onError(terminalCodeMessage(lastErrorCode));
      return;
    }
    if (fallbackTried || signal?.aborted) { onError(errorMsg); return; }
    fallbackTried = true;
    if (code === CHAT_TURN_IN_PROGRESS_CODE) {
      if (await pollInProgress()) return;
      if (!signal?.aborted) {
        onError(isTerminalCode(lastErrorCode) ? terminalCodeMessage(lastErrorCode)
          : lastUnavailableCode ? unavailableMessage(lastUnavailableCode)
          : lastStatusCode === 429 && lastErrorCode !== CHAT_TURN_IN_PROGRESS_CODE
            ? RATE_LIMITED_MESSAGE
            : errorMsg);
      }
      return;
    }
    // Whole ladder sleeps 1.5s+4s+8s; a longer server wait dooms
    // every retry (ops2253).
    if (rateLimitWaitExceeds(13_500)) { settleRateLimited(); return; }
    let lastStatus = status;
    if (lastStatus === 401 || lastStatus === 403) {
      if (await refreshToken()) {
        const attempt = await jsonAttempt();
        if (attempt.ok || signal?.aborted) return;
        if (isTerminalCode(attempt.code)) { onError(terminalCodeMessage(attempt.code)); return; }
        lastStatus = attempt.status;
        if (lastStatus === 401 || lastStatus === 403) { onError(errorMsg); return; }
      } else {
        onError(errorMsg);
        return;
      }
    } else {
      // Honour a server wait that fits the ladder (ops2253): a 3s
      // Retry-After retried at 1.5s is a doomed POST.
      await sleep(Math.max(1_500, Math.min(remainingRetryAfterMs(), 13_500)));
      if (signal?.aborted) return;
      let attempt = await jsonAttempt();
      if (attempt.ok || signal?.aborted) return;
      if (isTerminalCode(attempt.code)) { onError(terminalCodeMessage(attempt.code)); return; }
      lastStatus = attempt.status;
      if (rateLimitWaitExceeds(12_000)) { settleRateLimited(); return; }
      if (lastStatus === 401 || lastStatus === 403) {
        if (await refreshToken()) {
          attempt = await jsonAttempt();
          if (attempt.ok || signal?.aborted) return;
          if (isTerminalCode(attempt.code)) { onError(terminalCodeMessage(attempt.code)); return; }
          lastStatus = attempt.status;
          if (rateLimitWaitExceeds(12_000)) { settleRateLimited(); return; }
        }
      }
    }
    const retryable = !isTerminalCode(lastErrorCode)
      && (lastStatus === undefined || lastStatus === 429 || lastStatus >= 500);
    if (retryable && !signal?.aborted) {
      if (rateLimitWaitExceeds(12_000)) { settleRateLimited(); return; }
      await sleep(Math.max(4_000, Math.min(remainingRetryAfterMs(), 12_000)));
      if (signal?.aborted) return;
      let attempt = await jsonAttempt();
      if (attempt.ok || signal?.aborted) return;
      lastStatus = attempt.status;
      // Cold wake (group D jan2): free-plan spin-down + migration
      // + Neon wake measured >30s first hit, up to ~60s. The old
      // ladder allowed ONE extra attempt and only when elapsed
      // <45s: fast 502s exhausted it by ~14s, and a hung attempt
      // against the waking instance settled unavailable at ~70s
      // even though the server was up and the 90s UI watchdog had
      // room. Keep retrying every 8s while an attempt can still
      // finish inside the watchdog (start <58s + 8s sleep + 20s
      // attempt cap = <86s). Same idempotency key throughout, so
      // no attempt can double-persist the visitor message.
      let stillRetryable = !isTerminalCode(lastErrorCode)
        && (lastStatus === undefined || lastStatus === 429 || lastStatus >= 500);
      // Cap the extra attempts (shared per-IP limiter until
      // TRUST_PROXY=2 lands — a waking instance must not turn
      // every visitor into a retry storm).
      let wakeAttempts = 0;
      while (stillRetryable && !signal?.aborted && wakeAttempts < 4
        && Date.now() - ladderStartedAt < 58_000) {
        wakeAttempts += 1;
        if (rateLimitWaitExceeds(8_000)) { settleRateLimited(); return; }
        await sleep(Math.max(8_000, remainingRetryAfterMs()));
        if (signal?.aborted) return;
        attempt = await jsonAttempt();
        if (attempt.ok || signal?.aborted) return;
        if (isTerminalCode(attempt.code)) { onError(terminalCodeMessage(attempt.code)); return; }
        lastStatus = attempt.status;
        stillRetryable = !isTerminalCode(lastErrorCode)
          && (lastStatus === undefined || lastStatus === 429 || lastStatus >= 500);
      }
    }
    if (lastErrorCode === CHAT_TURN_IN_PROGRESS_CODE && !signal?.aborted) {
      if (await pollInProgress()) return;
    }
    if (!signal?.aborted) {
      // Exhausted generic 429 (incl. old servers with no wait info)
      // is a rate limit, not generic unavailable (ops2253).
      onError(lastErrorCode === CHAT_BUSY_CODE ? CHAT_BUSY_MESSAGE
        : isTerminalCode(lastErrorCode) ? terminalCodeMessage(lastErrorCode)
        : lastUnavailableCode ? unavailableMessage(lastUnavailableCode)
        : lastStatusCode === 429 && lastErrorCode !== CHAT_TURN_IN_PROGRESS_CODE
          ? RATE_LIMITED_MESSAGE
          : errorMsg);
    }
  };

  // Idle ceiling for the stream attempt (see STREAM_IDLE_TIMEOUT_MS):
  // any chunk — heartbeat ping or token — proves the server is alive
  // and re-arms the timer; silence for the full window, or the hard
  // cap, aborts into the fallback ladder instead of leaving an empty
  // bubble spinning.
  const timeoutController = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { timedOut = true; timeoutController.abort(); }, STREAM_IDLE_TIMEOUT_MS);
  };
  armIdleTimer();
  const hardCapTimer = setTimeout(() => { timedOut = true; timeoutController.abort(); }, STREAM_HARD_CAP_MS);
  const onOuterAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) timeoutController.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const cleanupTimeout = () => {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(hardCapTimer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  };

  let response: Response;
  try {
    response = await fetch(`${apiUrl}/api/chat/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: timeoutController.signal,
    });
  } catch (err: any) {
    cleanupTimeout();
    if (timedOut) { await fail('Response timed out'); return; }
    if (err?.name === 'AbortError') return;
    // fe1632: generic frames only — the err object/message must
    // not print on the tenant page or reach onError raw.
    console.error('[BurFlow Widget] Fetch error: request failed.');
    await fail('Network error');
    return;
  }

  // A fetch implementation / interceptor can resolve with no response at
  // all; surface that through onError instead of throwing into the caller
  // (which would leave the UI stuck in its streaming state).
  if (!response) {
    cleanupTimeout();
    await fail('No response from server');
    return;
  }

  if (!response.ok) {
    let errorMsg = `HTTP ${response.status}`;
    let errorCode: string | undefined;
    let retryAfterMs = 0;
    try {
      const data = typeof response.json === 'function' ? await response.json() : null;
      errorMsg = data?.error || errorMsg;
      if (typeof data?.code === 'string') errorCode = data.code;
      retryAfterMs = parseRetryAfterMs(response.headers, data);
    } catch {}
    // fe1632: status only in the tenant console; the JSON
    // data.error intended copy still reaches onError untouched.
    console.error('[BurFlow Widget] HTTP error: status', response.status);
    cleanupTimeout();
    await fail(errorMsg, response.status, errorCode, retryAfterMs);
    return;
  }

  const headersObj = response.headers as Headers | { get?: (name: string) => string | null } | undefined;
  const contentType = headersObj && typeof headersObj.get === 'function' ? headersObj.get('content-type') || '' : '';
  if (contentType.includes('application/json')) {
    try {
      const data = await response.json();
      if (isUnavailableFallback(data)) {
        lastUnavailableCode = fallbackCodeOf(data);
        cleanupTimeout();
        await fail(unavailableMessage(lastUnavailableCode));
        return;
      }
      if (data.humanTakeover) {
        options.onHumanTakeover?.();
      }
      if (options.onUiState) {
        options.onUiState(data.uiState, data.cta, data.suggestedOptions, data.quickReplies, data.productCards, data.citations);
      }
      cleanupTimeout();
      if (data.response) {
        if (!completeCalled) { completeCalled = true; onComplete(data.response, data.turnId || ''); }
      } else if (!completeCalled) {
        await fail('Empty response from server');
      }
      return;
    } catch (err: any) {
      cleanupTimeout();
      if (timedOut) { await fail('Response timed out'); return; }
      // fe1632: SyntaxError.message embeds a raw-body snippet.
      await fail('Failed to parse JSON response');
      return;
    }
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    // getReader() throws if the body is already locked (e.g. another
    // consumer grabbed it first) — route that to onError, never throw.
    reader = typeof response.body?.getReader === 'function'
      ? response.body.getReader()
      : undefined;
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      await fail('Stream error');
    }
    return;
  }
  if (!reader) {
    await fail('No response body');
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let fullContent = '';
  let lastTurnId = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      armIdleTimer();
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;

        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') {
          cleanupTimeout();
          if (!completeCalled) {
            if (fullContent) { completeCalled = true; onComplete(fullContent, lastTurnId); }
            else await fail('Empty response from server');
          }
          return;
        }

        try {
          const event: StreamEvent = JSON.parse(data);
          switch (event.type) {
            case 'token':
              // fe2053: a terminal event already settled this turn —
              // trailing tokens must not mutate the finalized bubble.
              if (event.content && !completeCalled) {
                fullContent += event.content;
                onToken(event.content);
              }
              break;
            case 'done':
              if (event.finishReason) onDone(event.finishReason);
              if (event.turnId) lastTurnId = event.turnId;
              if (event.humanTakeover) options.onHumanTakeover?.();
              break;
            case 'complete':
              if (completeCalled) break;
              if (isUnavailableFallback(event)) {
                // Token already streamed the generic text; chat-ui
                // clears that exact bubble. Ladder first (decline-
                // last), reason-aware settle only if it exhausts.
                lastUnavailableCode = fallbackCodeOf(event);
                await fail(unavailableMessage(lastUnavailableCode));
                return;
              }
              if (options.onUiState && (event.suggestedOptions || event.uiState || event.cta || event.quickReplies || event.productCards)) {
                options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies, event.productCards, event.citations);
              }
              if (event.humanTakeover) options.onHumanTakeover?.();
              if (!completeCalled) {
                const content = event.fullContent || fullContent;
                if (content) { completeCalled = true; onComplete(content, event.turnId || ''); }
                else {
                  // Terminal like error: EOF after this must not
                  // re-run fail() and fire onError a second time.
                  await fail('Empty response from server');
                  return;
                }
              }
              break;
            case 'ui_state':
              if (!completeCalled && options.onUiState) options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies, event.productCards, event.citations);
              if (!completeCalled && event.humanTakeover) options.onHumanTakeover?.();
              break;
            case 'error':
              // fe2053: error is terminal for this stream. Keeping
              // the reader loop alive after fail() let later
              // token/complete events mutate (or re-complete) a
              // turn the ladder had already settled.
              await fail(event.error || 'Unknown error');
              return;
          }
        } catch {}
      }
    }
    // fe2053: EOF without complete/[DONE] is a truncated turn, not
    // a finished answer — both servers always send complete after
    // tokens. Finalizing the partial here presented a cut-off
    // reply (price mid-number, chips/cards from the lost complete
    // event missing) as the whole answer with no retry. Run the
    // JSON ladder instead: same idempotency key replays the
    // stored full answer, and only an exhausted ladder settles
    // on the partial + Try again (chat-ui showUnavailable).
    if (!completeCalled) {
      await fail(timedOut ? 'Response timed out'
        : fullContent ? 'Stream ended before complete'
        : 'Empty response from server');
    }
  } catch (err: any) {
    if (timedOut) {
      if (!completeCalled) await fail('Response timed out');
    } else if (err?.name !== 'AbortError') {
      await fail('Stream error');
    }
  } finally {
    cleanupTimeout();
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}
