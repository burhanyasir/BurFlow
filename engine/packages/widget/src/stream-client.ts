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
    try {
      const res = await fetch(
        `${apiUrl}/api/widget/public-token?tenantId=${encodeURIComponent(tenantId)}`,
        { signal },
      );
      if (!res?.ok) return false;
      const data = await res.json();
      if (!data?.token) return false;
      headers['x-widget-token'] = data.token;
      options.onTokenRefreshed?.(data.token);
      return true;
    } catch {
      return false;
    }
  };

  // Last server error code seen (e.g. CHAT_BUSY), so the final
  // onError can render honest busy copy after the ladder exhausts.
  let lastErrorCode: string | undefined;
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
        try {
          const data = typeof res?.json === 'function' ? await res.json() : null;
          if (typeof data?.code === 'string') code = data.code;
        } catch {}
        lastErrorCode = code;
        return { ok: false, status: res?.status, code };
      }
      const data = await res.json();
      if (!data?.response) return { ok: false };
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

  const fail = async (errorMsg: string, status?: number, code?: string): Promise<void> => {
    if (code) lastErrorCode = code;
    if (completeCalled) return;
    // Quota 429 is terminal for the month — never enter the ladder.
    if (lastErrorCode === CONVERSATION_QUOTA_CODE) {
      if (!signal?.aborted) onError(CONVERSATION_QUOTA_MESSAGE);
      return;
    }
    if (fallbackTried || signal?.aborted) { onError(errorMsg); return; }
    fallbackTried = true;
    if (code === CHAT_TURN_IN_PROGRESS_CODE) {
      if (await pollInProgress()) return;
      if (!signal?.aborted) onError(errorMsg);
      return;
    }
    let lastStatus = status;
    if (lastStatus === 401 || lastStatus === 403) {
      if (await refreshToken()) {
        const attempt = await jsonAttempt();
        if (attempt.ok || signal?.aborted) return;
        lastStatus = attempt.status;
        if (lastStatus === 401 || lastStatus === 403) { onError(errorMsg); return; }
      } else {
        onError(errorMsg);
        return;
      }
    } else {
      await sleep(1_500);
      if (signal?.aborted) return;
      let attempt = await jsonAttempt();
      if (attempt.ok || signal?.aborted) return;
      if (attempt.code === CONVERSATION_QUOTA_CODE) { onError(CONVERSATION_QUOTA_MESSAGE); return; }
      lastStatus = attempt.status;
      if (lastStatus === 401 || lastStatus === 403) {
        if (await refreshToken()) {
          attempt = await jsonAttempt();
          if (attempt.ok || signal?.aborted) return;
          lastStatus = attempt.status;
        }
      }
    }
    const retryable = lastErrorCode !== CONVERSATION_QUOTA_CODE
      && (lastStatus === undefined || lastStatus === 429 || lastStatus >= 500);
    if (retryable && !signal?.aborted) {
      await sleep(4_000);
      if (signal?.aborted) return;
      let attempt = await jsonAttempt();
      if (attempt.ok || signal?.aborted) return;
      lastStatus = attempt.status;
      // Fast-failing 502s (instance waking/restarting) exhaust the
      // 1.5s+4s ladder in ~6s, well before a 12-60s cold wake
      // finishes. One more attempt after 8s covers that window —
      // but only when attempts failed fast: if they already burned
      // most of the 90s UI watchdog on timeouts, settle honestly
      // instead of starting an attempt the watchdog will cut off.
      const stillRetryable = lastErrorCode !== CONVERSATION_QUOTA_CODE
        && (lastStatus === undefined || lastStatus === 429 || lastStatus >= 500);
      if (stillRetryable && Date.now() - ladderStartedAt < 45_000 && !signal?.aborted) {
        await sleep(8_000);
        if (signal?.aborted) return;
        attempt = await jsonAttempt();
        if (attempt.ok || signal?.aborted) return;
      }
    }
    if (lastErrorCode === CHAT_TURN_IN_PROGRESS_CODE && !signal?.aborted) {
      if (await pollInProgress()) return;
    }
    if (!signal?.aborted) {
      onError(lastErrorCode === CHAT_BUSY_CODE ? CHAT_BUSY_MESSAGE
        : lastErrorCode === CONVERSATION_QUOTA_CODE ? CONVERSATION_QUOTA_MESSAGE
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
    try {
      const data = typeof response.json === 'function' ? await response.json() : null;
      errorMsg = data?.error || errorMsg;
      if (typeof data?.code === 'string') errorCode = data.code;
    } catch {}
    // fe1632: status only in the tenant console; the JSON
    // data.error intended copy still reaches onError untouched.
    console.error('[BurFlow Widget] HTTP error: status', response.status);
    cleanupTimeout();
    await fail(errorMsg, response.status, errorCode);
    return;
  }

  const headersObj = response.headers as Headers | { get?: (name: string) => string | null } | undefined;
  const contentType = headersObj && typeof headersObj.get === 'function' ? headersObj.get('content-type') || '' : '';
  if (contentType.includes('application/json')) {
    try {
      const data = await response.json();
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
              if (event.content) {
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
              if (options.onUiState && (event.suggestedOptions || event.uiState || event.cta || event.quickReplies || event.productCards)) {
                options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies, event.productCards, event.citations);
              }
              if (!completeCalled) {
                const content = event.fullContent || fullContent;
                if (content) { completeCalled = true; onComplete(content, event.turnId || ''); }
                else await fail('Empty response from server');
              }
              if (event.humanTakeover) options.onHumanTakeover?.();
              break;
            case 'ui_state':
              if (options.onUiState) options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies, event.productCards, event.citations);
              if (event.humanTakeover) options.onHumanTakeover?.();
              break;
            case 'error':
              await fail(event.error || 'Unknown error');
              break;
          }
        } catch {}
      }
    }
    // Fallback: if stream ended without [DONE] sentinel, fire onComplete with
    // whatever content was accumulated so the UI can finalize the message.
    if (!completeCalled && fullContent) {
      completeCalled = true;
      onComplete(fullContent, lastTurnId);
    } else if (!completeCalled) {
      await fail(timedOut ? 'Response timed out' : 'Empty response from server');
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
