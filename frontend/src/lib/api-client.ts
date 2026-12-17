import { storage } from './storage';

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
}

function inferSourceType(filename: string): string {
  const normalized = filename.toLowerCase();
  if (normalized.endsWith('.pdf')) return 'pdf';
  if (normalized.endsWith('.docx') || normalized.endsWith('.doc')) return 'docx';
  if (normalized.endsWith('.md') || normalized.endsWith('.markdown')) return 'markdown';
  if (normalized.endsWith('.html')) return 'html';
  if (normalized.endsWith('.faq')) return 'faq';
  return 'text';
}

class ApiClient {
  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = storage.getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  private async request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const parseAs = options.parseAs ?? 'json';
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: this.getHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    });

    if (parseAs === 'text') {
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(text || `Request failed (${res.status})`);
        (err as any).status = res.status;
        throw err;
      }
      return text as T;
    }

    // 204 No Content (e.g. webhook delete) is success with no body —
    // parsing it as JSON used to report a successful delete as failed.
    if (res.status === 204) return {} as T;
    let data: any;
    try {
      data = await res.json();
    } catch {
      const text = await res.text().catch(() => '');
      if (res.ok && !text) return {} as T;
      throw new Error(text ? `Server error: ${text.slice(0, 200)}` : `HTTP ${res.status}: Empty response`);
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

  getText(path: string) {
    return this.request<string>('GET', path, undefined, { parseAs: 'text' });
  }

  post<T = ApiResponse>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body);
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

  async uploadFile(path: string, file: File, onProgress?: (pct: number) => void): Promise<ApiResponse> {
    if (path === '/knowledge/upload') {
      const content = await file.text();
      return this.request<ApiResponse>('POST', path, {
        filename: file.name,
        sourceType: inferSourceType(file.name),
        content,
      });
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}${path}`);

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
      xhr.ontimeout = () => reject(new Error('Upload timed out'));

      const formData = new FormData();
      formData.append('file', file);
      xhr.send(formData);
    });
  }

  async uploadFiles(path: string, files: File[], onProgress?: (pct: number) => void): Promise<ApiResponse> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}${path}`);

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
      xhr.ontimeout = () => reject(new Error('Upload timed out'));

      const formData = new FormData();
      files.forEach(f => formData.append('files', f));
      xhr.send(formData);
    });
  }
}

export const apiClient = new ApiClient();

/** Drop-in replacement for window.fetch that automatically adds auth header */
export function fetchWithAuth(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = storage.getToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  // Callers pass literal /api/... paths; honour a configured cross-origin
  // API base instead of always hitting the frontend origin.
  const url = typeof input === 'string' && input.startsWith('/api/')
    ? `${API_BASE}${input.slice(4)}`
    : input;
  return fetch(url, { ...init, headers });
}
