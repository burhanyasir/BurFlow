import { storage } from './storage';
import { API_BASE } from './api-client';
import { boundedOneShotRead } from './poll-guard-core';

class AuthClient {
  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = storage.getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    // One-shot reads bound at the shared 30s ladder by default
    // (lat1353, same class as lat0753 apiClient): GET
    // /agency/workspaces carried no signal, so a hung cold-wake
    // socket left the workspace switcher silently absent forever,
    // and a bare getMe() hung with it. A caller signal keeps its
    // own ladder (refresh/Google withTimeout attempts, lat0553/
    // lat0632 — never double-bound); mutations stay unbounded,
    // aborting the client does not cancel the server and a retry
    // could double-apply them (lat0453).
    const bound = boundedOneShotRead(method, signal, undefined);
    if (!bound) return this.requestInner<T>(method, path, body, signal);
    try {
      return await this.requestInner<T>(method, path, body, bound.signal);
    } catch (err: any) {
      if (bound.timedOut()) {
        const timeoutErr = new Error('Request timed out — the server took too long to answer. Retrying…');
        (timeoutErr as any).code = 'REQUEST_TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    } finally {
      bound.cleanup();
    }
  }

  private async requestInner<T>(method: string, path: string, body: unknown, signal: AbortSignal | undefined): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: this.getHeaders(),
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });

    // fe1753: clone before json() consumes the body — a text() read
    // after a failed json() always rejects on a real Response, so
    // emptiness was always '' and every non-JSON body claimed the
    // misleading 'Empty response' frame. The clone carries the
    // actual body; responses without clone (test stubs) keep the
    // old read.
    let probe: Response | null = null;
    try { probe = typeof res.clone === 'function' ? res.clone() : null; } catch { probe = null; }
    let data: any;
    try {
      data = await res.json();
    } catch (err) {
      // A bounded attempt aborted mid-body must surface as the abort,
      // not a bogus empty-response error (lat0553).
      if ((err as any)?.name === 'AbortError') throw err;
      const text = await (probe ?? res).text().catch(() => '');
      // fe1432: non-JSON body is untrusted server/proxy text — never
      // join it into the user-displayed Error.message; status only.
      throw new Error(`HTTP ${res.status}: ${text ? 'Server error' : 'Empty response'}`);
    }

    if (!res.ok) {
      const err = new Error(data.error?.message || data.error || `Request failed (${res.status})`);
      (err as any).status = res.status;
      // Machine-readable code (e.g. EMAIL_NOT_VERIFIED on login/refresh)
      // must survive to the UI: without it the login page cannot tell a
      // verification lockout from wrong credentials and cannot offer the
      // resend path, so flipping REQUIRE_EMAIL_VERIFICATION would strand
      // unverified users with a dead-end toast.
      if (typeof data.code === 'string') (err as any).code = data.code;
      throw err;
    }

    return data as T;
  }

  signup(email: string, password: string, name: string, companyName?: string, websiteUrl?: string) {
    // websiteUrl lets the backend seed the widget domain allowlist
    // and enqueue the first crawl at signup; omitting it left the
    // widget embeddable from any origin until onboarding completed.
    return this.request<{ user: { id: string; email: string; name: string; emailVerified?: boolean }; token: string; tenant: { id: string; name: string; slug: string; plan: string } }>('POST', '/auth/signup', { email, password, name, companyName, websiteUrl });
  }

  login(email: string, password: string) {
    return this.request<{ user: { id: string; email: string; name: string; emailVerified?: boolean }; token: string; tenant: { id: string; name: string; slug: string; plan: string } | null }>('POST', '/auth/login', { email, password });
  }

  // Caller signal keeps its ladder for the bounded refreshUser /
  // Google attempts (lat0553/lat0632); without one the shared 30s
  // one-shot read bound applies (lat1353). Mutations above/below
  // stay unbounded — a client abort does not cancel the server and
  // a retry could double-apply them.
  getMe(signal?: AbortSignal) {
    return this.request<{ user: { id: string; email: string; name: string; avatarUrl?: string; emailVerified?: boolean }; tenants: Array<{ id: string; name: string; slug: string; plan: string; subscriptionStatus?: string }>; currentTenantId?: string | null }>('GET', '/auth/me', undefined, signal);
  }

  // dashboard1153: re-mint the access token scoped to a workspace
  // the caller belongs to, when the current claim is dead/absent
  // (/auth/me currentTenantId=null). Unlike switchWorkspace this
  // works from a dead claim — it is not behind the tenant guard.
  rescope(tenantId: string) {
    return this.request<{ token: string; tenant: { id: string; name: string; slug: string; plan: string; subscriptionStatus?: string }; role: string }>('POST', '/auth/rescope', { tenantId });
  }

  updateProfile(name?: string, avatarUrl?: string) {
    return this.request<{ user: { id: string; email: string; name: string; avatarUrl?: string } }>('PUT', '/auth/me', { name, avatarUrl });
  }

  switchWorkspace(subTenantId: string) {
    return this.request<{ token: string; tenant: { id: string; name: string; slug: string; plan: string; subscriptionStatus?: string } }>('POST', '/agency/switch-workspace', { subTenantId });
  }

  listAgencyWorkspaces() {
    return this.request<{
      workspaces: Array<{ id: string; name: string; slug: string; plan: string; subscriptionStatus?: string; customDomain?: string | null }>;
      parent: { id: string; name: string; slug: string; plan: string; subscriptionStatus?: string; customDomain?: string | null } | null;
    }>('GET', '/agency/workspaces');
  }

  changePassword(currentPassword: string, newPassword: string) {
    return this.request<{ message: string }>('PUT', '/auth/password', { currentPassword, newPassword });
  }

  forgotPassword(email: string) {
    return this.request<{ message: string }>('POST', '/auth/forgot-password', { email });
  }

  resetPassword(token: string, password: string) {
    return this.request<{ message: string }>('POST', '/auth/reset-password', { token, password });
  }

  verifyEmail(token: string) {
    return this.request<{ message: string }>('POST', '/auth/verify-email', { token });
  }

  resendVerification() {
    return this.request<{ message: string }>('POST', '/auth/resend-verification');
  }

  // Unauthenticated resend for a user locked out at login by
  // REQUIRE_EMAIL_VERIFICATION (they have no session for the authed
  // resend above). Backend replies generically either way, so the UI
  // must not claim the address is registered.
  resendVerificationByEmail(email: string) {
    return this.request<{ message: string }>('POST', '/auth/resend-verification-by-email', { email });
  }
}

export const authClient = new AuthClient();
