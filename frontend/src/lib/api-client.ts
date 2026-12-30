import { storage } from './storage';
import { prepareKnowledgeUpload } from './knowledge-upload';
import { oneShotReadTimeoutMs, timeoutSignal, uploadTimeoutMs } from './poll-guard-core';

// Canonical meaning of VITE_API_URL: the API base INCLUDING the /api suffix
// (e.g. "https://api.example.com/api"). Leave it unset/empty for same-origin
// "/api" (Vercel/nginx proxy). Callers append paths like "/auth/login".
export const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') || '/api';

export interface ApiResponse<T = unknown> {
  data?: T;
  error?: string;
  [key: string]: unknown;
}

interface RequestOptions {
  parseAs?: 'json' | 'text';
  /** Extra per-request headers (e.g. a widget token that must not ride
   *  in the URL query string, where access logs would keep it). */
  headers?: Record<string, string>;
  /** Bound the attempt (headers + body) so a hung cold-wake socket
   *  settles instead of piling up behind a poll. One-shot reads
   *  (GET/HEAD) bound at the shared 30s ladder by default (lat0753,
   *  same class as lat0653 fetchWithAuth); pass a number to bound
   *  tighter/looser (linked with `signal`), or null to opt out for
   *  legitimately long reads. Mutations stay unbounded by default:
   *  aborting the client does not cancel the server and a retry
   *  could double-apply them (lat0232). */
  timeoutMs?: number | null;
  /** Caller abort (e.g. unmount), linked with timeoutMs. */
  signal?: AbortSignal;
}

class ApiClient {
  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = storage.getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  private async request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    // Explicit timeoutMs wins and stays linked with a caller signal;
    // otherwise the shared one-shot decision applies (GET/HEAD 30s,
    // caller-signal ladder untouched, mutations unbounded, null opts
    // out) — lat0753.
    const boundMs = options.timeoutMs !== undefined && options.timeoutMs !== null && options.timeoutMs > 0
      ? options.timeoutMs
      : oneShotReadTimeoutMs(method, !!options.signal, options.timeoutMs);
    if (boundMs === null && !options.signal) {
      return this.requestInner<T>(method, path, body, options, undefined);
    }
    const bound = boundMs !== null
      ? timeoutSignal(boundMs, options.signal)
      : null;
    try {
      return await this.requestInner<T>(method, path, body, options, bound?.signal ?? options.signal);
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

  private async requestInner<T>(method: string, path: string, body: unknown, options: RequestOptions, signal: AbortSignal | undefined): Promise<T> {
    const parseAs = options.parseAs ?? 'json';
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { ...this.getHeaders(), ...(options.headers || {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });

    if (parseAs === 'text') {
      const text = await res.text();
      if (!res.ok) {
        // fe1432: raw error body (unbounded) must not reach the UI.
        const err = new Error(`Request failed (${res.status})`);
        (err as any).status = res.status;
        throw err;
      }
      return text as T;
    }

    // 204 No Content (e.g. webhook delete) is success with no body —
    // parsing it as JSON used to report a successful delete as failed.
    if (res.status === 204) return {} as T;
    // fe1753: clone before json() consumes the body — a text() read
    // after a failed json() always rejects on a real Response, so
    // emptiness was always '' and a 200 non-JSON body returned fake
    // {} success (and !ok non-JSON claimed 'Empty response'). The
    // clone carries the actual body; responses without clone (test
    // stubs) keep the old read.
    let probe: Response | null = null;
    try { probe = typeof res.clone === 'function' ? res.clone() : null; } catch { probe = null; }
    let data: any;
    try {
      data = await res.json();
    } catch (err: any) {
      // Mid-body abort (bound expiry or unmount) must propagate: the
      // empty-body fallback below used to swallow it and return {}
      // as success, so a timed-out read looked like empty data
      // (lat0753). Outer request() maps a bound expiry to
      // REQUEST_TIMEOUT; a caller abort stays an AbortError.
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      const text = await (probe ?? res).text().catch(() => '');
      if (res.ok && !text) return {} as T;
      // fe1432: non-JSON body is untrusted server/proxy text — never
      // join it into the user-displayed Error.message; status only.
      throw new Error(`HTTP ${res.status}: ${text ? 'Server error' : 'Empty response'}`);
    }

    if (!res.ok) {
      const err = new Error(data.error?.message || data.error || `Request failed (${res.status})`);
      (err as any).status = res.status;
      // Preserve machine-readable fields (e.g. checkout_not_configured)
      // so callers can tell "not configured" apart from a real failure
      // instead of falling back on every error.
      (err as any).code = data.code;
      (err as any).checkoutConfigured = data.checkoutConfigured;
      (err as any).data = data;
      throw err;
    }

    return data as T;
  }

  get<T = ApiResponse>(path: string, options?: RequestOptions) {
    return this.request<T>('GET', path, undefined, options);
  }

  getText(path: string, options?: RequestOptions) {
    return this.request<string>('GET', path, undefined, { ...options, parseAs: 'text' });
  }

  post<T = ApiResponse>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>('POST', path, body, options);
  }

  put<T = ApiResponse>(path: string, body?: unknown) {
    return this.request<T>('PUT', path, body);
  }

  patch<T = ApiResponse>(path: string, body?: unknown) {
    return this.request<T>('PATCH', path, body);
  }

  delete<T = ApiResponse>(path: string, body?: unknown) {
    return this.request<T>('DELETE', path, body);
  }

  async uploadFile(path: string, file: File, onProgress?: (pct: number) => void, options?: { timeoutMs?: number | null }): Promise<ApiResponse> {
    if (path === '/knowledge/upload') {
      // PDF/DOCX are extracted to real text in the browser first;
      // file.text() on binary corrupted the document and the server
      // indexed garbage/nothing while the UI showed "uploaded".
      // prepareKnowledgeUpload throws on empty extraction / .doc, so
      // the caller shows a failed status instead of uploaded 100%.
      const payload = await prepareKnowledgeUpload(file);
      return this.request<ApiResponse>('POST', path, payload);
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}${path}`);
      // Bound the whole transfer so a hung socket settles instead
      // of spinning forever; generous default, explicit opt-out
      // for legit long uploads (lat0753).
      xhr.timeout = uploadTimeoutMs(options?.timeoutMs);

      const token = storage.getToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      if (onProgress) {
        xhr.upload.addEventListener('progress', (e) => {
          if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
        });
      }

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) resolve(data);
          else reject(new Error(data.error || `Upload failed (${xhr.status})`));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Upload failed: network error'));
      xhr.ontimeout = () => {
        const timeoutErr = new Error('Upload timed out — the server took too long to answer. Retrying…');
        (timeoutErr as any).code = 'REQUEST_TIMEOUT';
        reject(timeoutErr);
      };

      const formData = new FormData();
      formData.append('file', file);
      xhr.send(formData);
    });
  }

  async uploadFiles(path: string, files: File[], onProgress?: (pct: number) => void, options?: { timeoutMs?: number | null }): Promise<ApiResponse> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}${path}`);
      // Bound the whole transfer so a hung socket settles instead
      // of spinning forever; generous default, explicit opt-out
      // for legit long uploads (lat0753).
      xhr.timeout = uploadTimeoutMs(options?.timeoutMs);

      const token = storage.getToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      if (onProgress) {
        xhr.upload.addEventListener('progress', (e) => {
          if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
        });
      }

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) resolve(data);
          else reject(new Error(data.error || `Upload failed (${xhr.status})`));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Upload failed: network error'));
      xhr.ontimeout = () => {
        const timeoutErr = new Error('Upload timed out — the server took too long to answer. Retrying…');
        (timeoutErr as any).code = 'REQUEST_TIMEOUT';
        reject(timeoutErr);
      };

      const formData = new FormData();
      files.forEach(f => formData.append('files', f));
      xhr.send(formData);
    });
  }
}

export const apiClient = new ApiClient();

/**
 * Drop-in replacement for window.fetch that automatically adds auth
 * header. One-shot reads (GET/HEAD) are bounded by default
 * (lat0653, see oneShotReadTimeoutMs): a hung cold-wake socket
 * settles as REQUEST_TIMEOUT instead of leaving the dashboard page
 * on its loading skeleton forever. Mutations stay unbounded and a
 * caller-supplied signal keeps its own ladder; pass
 * `{ timeoutMs: null }` to opt out (bulk downloads) or a number to
 * bound an idempotent non-GET. The bound covers headers + body:
 * the timer is left armed after headers arrive so a body that
 * stalls mid-read still settles — read the body promptly, or opt
 * out for long downloads.
 */
export async function fetchWithAuth(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { timeoutMs?: number | null },
): Promise<Response> {
  const token = storage.getToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  // Callers pass literal /api/... paths; honour a configured cross-origin
  // API base instead of always hitting the frontend origin.
  const url = typeof input === 'string' && input.startsWith('/api/')
    ? `${API_BASE}${input.slice(4)}`
    : input;
  const method = init?.method ?? (input instanceof Request ? input.method : undefined);
  const boundMs = oneShotReadTimeoutMs(method, !!init?.signal, options?.timeoutMs);
  if (boundMs === null) {
    return fetch(url, { ...init, headers });
  }
  const bound = timeoutSignal(boundMs);
  try {
    return await fetch(url, { ...init, headers, signal: bound.signal });
  } catch (err: any) {
    bound.cleanup();
    if (bound.timedOut()) {
      const timeoutErr = new Error('Request timed out — the server took too long to answer. Retrying…');
      (timeoutErr as any).code = 'REQUEST_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  }
}
