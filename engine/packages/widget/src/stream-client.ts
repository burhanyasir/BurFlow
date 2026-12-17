import { StreamClientOptions, StreamEvent } from './types';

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
  body.idempotencyKey = `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  let completeCalled = false;
  let fallbackTried = false;

  // Free-text turns go through the full LLM pipeline and can exceed the
  // stream ceiling while chip questions (fast deterministic answers)
  // succeed — live 2026-12-18 every typed question showed 'temporarily
  // unavailable'. A stream failure is therefore not final: retry once
  // through the plain JSON chat endpoint before surfacing an error.
  const fail = async (errorMsg: string): Promise<void> => {
    if (completeCalled) return;
    if (fallbackTried || signal?.aborted) { onError(errorMsg); return; }
    fallbackTried = true;
    try {
      const fbController = new AbortController();
      const fbTimer = setTimeout(() => fbController.abort(), 25_000);
      const onOuter = () => fbController.abort();
      if (signal) signal.addEventListener('abort', onOuter, { once: true });
      let res: Response;
      try {
        res = await fetch(`${apiUrl}/api/chat`, {
          method: 'POST',
          headers: { ...headers, Accept: 'application/json' },
          body: JSON.stringify(body),
          signal: fbController.signal,
        });
      } finally {
        clearTimeout(fbTimer);
        if (signal) signal.removeEventListener('abort', onOuter);
      }
      if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
      const data = await res.json();
      if (!data?.response) throw new Error('Empty response from server');
      if (data.humanTakeover) options.onHumanTakeover?.();
      if (options.onUiState) {
        options.onUiState(data.uiState, data.cta, data.suggestedOptions, data.quickReplies, data.productCards, data.citations);
      }
      if (!completeCalled) { completeCalled = true; onComplete(data.response, data.turnId || ''); }
    } catch {
      if (!signal?.aborted) onError(errorMsg);
    }
  };

  // Hard 25s ceiling for the stream attempt: a hung server must fall
  // back (see fail()) instead of leaving an empty bubble spinning.
  const timeoutController = new AbortController();
  let timedOut = false;
  const timeoutTimer = setTimeout(() => { timedOut = true; timeoutController.abort(); }, 25_000);
  const onOuterAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) timeoutController.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const cleanupTimeout = () => {
    clearTimeout(timeoutTimer);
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
    console.error('[BurFlow Widget] Fetch error:', err);
    await fail(err?.message || 'Network error');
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
    try {
      const data = typeof response.json === 'function' ? await response.json() : null;
      errorMsg = data?.error || errorMsg;
    } catch {}
    console.error('[BurFlow Widget] HTTP error:', errorMsg, 'status:', response.status);
    cleanupTimeout();
    await fail(errorMsg);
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
      await fail(err.message || 'Failed to parse JSON response');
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
      await fail(err?.message || 'Stream error');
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
      await fail(err?.message || 'Stream error');
    }
  } finally {
    cleanupTimeout();
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}
