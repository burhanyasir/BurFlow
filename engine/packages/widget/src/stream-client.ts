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

  let completeCalled = false;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'text/event-stream',
  };
  if (tenantId) headers['x-tenant-id'] = tenantId;
  if (apiKey) headers['x-api-key'] = apiKey;
  if (widgetToken) headers['x-widget-token'] = widgetToken;
  if (sessionId) headers['x-session-id'] = sessionId;

  // Hard 20s ceiling for the whole turn: a hung server must surface as
  // an error + Try again, never an empty bubble spinning forever.
  const timeoutController = new AbortController();
  let timedOut = false;
  const timeoutTimer = setTimeout(() => { timedOut = true; timeoutController.abort(); }, 20_000);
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
    if (timedOut) { onError('Response timed out'); return; }
    if (err?.name === 'AbortError') return;
    console.error('[BurFlow Widget] Fetch error:', err);
    onError(err?.message || 'Network error');
    return;
  }

  // A fetch implementation / interceptor can resolve with no response at
  // all; surface that through onError instead of throwing into the caller
  // (which would leave the UI stuck in its streaming state).
  if (!response) {
    cleanupTimeout();
    onError('No response from server');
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
    onError(errorMsg);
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
        onError('Empty response from server');
      }
      return;
    } catch (err: any) {
      cleanupTimeout();
      if (timedOut) { onError('Response timed out'); return; }
      onError(err.message || 'Failed to parse JSON response');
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
      onError(err?.message || 'Stream error');
    }
    return;
  }
  if (!reader) {
    onError('No response body');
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
            else onError('Empty response from server');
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
                else onError('Empty response from server');
              }
              if (event.humanTakeover) options.onHumanTakeover?.();
              break;
            case 'ui_state':
              if (options.onUiState) options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies, event.productCards, event.citations);
              if (event.humanTakeover) options.onHumanTakeover?.();
              break;
            case 'error':
              onError(event.error || 'Unknown error');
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
      onError(timedOut ? 'Response timed out' : 'Empty response from server');
    }
  } catch (err: any) {
    if (timedOut) {
      if (!completeCalled) onError('Response timed out');
    } else if (err?.name !== 'AbortError') {
      onError(err?.message || 'Stream error');
    }
  } finally {
    cleanupTimeout();
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}
