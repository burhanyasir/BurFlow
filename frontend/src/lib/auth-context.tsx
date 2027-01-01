import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import { authClient } from './auth-client';
import { API_BASE } from './api-client';
import { storage } from './storage';
import { invalidateBusinessKindCache } from './business-kind';
import { SingleFlight, withTimeout } from './poll-guard-core';
import { rescopeTargetTenantId } from './auth-rescope-core';
import type { AuthState, AuthUser, AuthTenant } from './auth-types';

// Per-attempt bound for refreshUser's getMe (lat0553): a hung
// cold-wake socket settles as a retryable timeout instead of
// stalling the 4-attempt loop (and boot `loading`) forever.
export const AUTH_REFRESH_TIMEOUT_MS = 15_000;

// Bound for completeGoogleLogin's one-shot getMe (lat0632): the
// Google callback awaits it exactly once and only its catch
// navigates to the error page, so a hung socket spun forever.
// Same endpoint, same 15s bound as a refresh attempt.
export const AUTH_GOOGLE_LOGIN_TIMEOUT_MS = 15_000;

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, name: string, companyName?: string, websiteUrl?: string) => Promise<string>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  updateProfile: (name?: string, avatarUrl?: string) => Promise<void>;
  switchWorkspace: (subTenantId: string) => Promise<AuthTenant | null>;
  switchToWorkspace: (tenantId: string) => Promise<AuthTenant | null>;
  completeGoogleLogin: (token: string) => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function decodeTokenClaim(token: string, claim: string): string | undefined {
  try {
    const payload = token.split('.')[1];
    if (!payload) return undefined;
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof json[claim] === 'string' ? json[claim] : undefined;
  } catch {
    return undefined;
  }
}

function decodeTokenRole(token: string): string | undefined {
  return decodeTokenClaim(token, 'role');
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    tenant: null,
    isAuthenticated: false,
    loading: true,
  });

  const activeTenantId = useRef<string | null>(null);

  const setUser = useCallback((user: AuthUser | null, tenant?: AuthTenant | null) => {
    // The dashboard business kind is per-workspace: any identity
    // change (login, signup, logout, workspace switch, Google
    // login, or a refresh discovering another tenant) must drop
    // the cached kind so the next workspace never inherits the
    // previous one's nav/cards/funnel gating.
    const nextTenantId = tenant?.id ?? null;
    if (nextTenantId !== activeTenantId.current) {
      activeTenantId.current = nextTenantId;
      invalidateBusinessKindCache();
    }
    setState({
      user,
      tenant: tenant || null,
      isAuthenticated: !!user,
      loading: false,
    });
  }, []);

  const refreshFlightRef = useRef(new SingleFlight());

  const refreshUser = useCallback(async () => {
    const token = storage.getToken();
    if (!token) {
      setUser(null);
      return;
    }
    // Boot, window-focus and explicit callers join one flight keyed
    // by the token (lat0553): focus re-fires during a hang join the
    // in-flight chain instead of stacking unbounded duplicates, and
    // a new identity (login/switch mints a new token) never joins a
    // chain started under the old one.
    return refreshFlightRef.current.run(`refresh-user:${token}`, async () => {
      const applyUser = (data: any) => {
        // The token decides the active workspace (e.g. after a switch);
        // falling back to the first owned tenant would show one
        // workspace while API calls hit another.
        const activeId = data.currentTenantId || decodeTokenClaim(token, 'tenantId');
        const primaryTenant = data.tenants?.find((t: any) => t.id === activeId) || data.tenants?.[0] || null;
        setUser(
          { ...data.user, emailVerified: data.user.emailVerified ?? false, role: decodeTokenRole(token) },
          primaryTenant ? { id: primaryTenant.id, name: primaryTenant.name, slug: primaryTenant.slug, plan: primaryTenant.plan, subscriptionStatus: primaryTenant.subscriptionStatus } : null,
        );
      };
      const isAuthError = (err: any) => {
        const status = err?.status ?? err?.statusCode ?? err?.response?.status;
        return status === 401 || status === 403;
      };
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const data = await withTimeout(AUTH_REFRESH_TIMEOUT_MS, undefined, (signal) =>
            authClient.getMe(signal));
          // Identity changed mid-flight (login/switch/logout): the
          // newer session owns state now, discard this stale result.
          if (storage.getToken() !== token) return;
          // dashboard1153: /me currentTenantId=null means the token
          // claim is dead/absent while workspaces exist. Displaying
          // tenants[0] under that token left every tenant-scoped
          // call failing (Settings load error, Retry forever) with
          // no recovery. Re-scope the session to the displayed
          // workspace first; on failure fall through to the old
          // degraded display and retry on the next refresh.
          const rescopeTarget = rescopeTargetTenantId(
            (data as any).currentTenantId, data.tenants);
          if (rescopeTarget) {
            try {
              const scoped = await authClient.rescope(rescopeTarget);
              if (storage.getToken() !== token) return;
              const user = { ...data.user, emailVerified: data.user.emailVerified ?? false, role: decodeTokenRole(scoped.token) };
              const tenant = scoped.tenant
                ? { id: scoped.tenant.id, name: scoped.tenant.name, slug: scoped.tenant.slug, plan: scoped.tenant.plan, subscriptionStatus: scoped.tenant.subscriptionStatus }
                : null;
              storage.setAuthSession(scoped.token, user, tenant);
              setUser(user, tenant);
              return;
            } catch {
              if (storage.getToken() !== token) return;
              // Rescope failed (offline/cold wake): keep the
              // degraded display below; next focus/boot retries.
            }
          }
          applyUser(data);
          return;
        } catch (err: any) {
          if (storage.getToken() !== token) return;
          if (isAuthError(err)) {
            storage.removeToken();
            setUser(null);
            return;
          }
          // A timeout lands here as a retryable non-auth failure:
          // it must never clear the session by itself.
          if (attempt < 3) await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
      if (storage.getToken() === token) {
        setState(prev => ({ ...prev, loading: false }));
      }
    });
  }, [setUser]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    const onFocus = () => {
      if (storage.getToken()) refreshUser();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshUser]);

  const login = useCallback(async (email: string, password: string) => {
    const data = await authClient.login(email.trim().toLowerCase(), password);
    const user = { id: data.user.id, email: data.user.email, name: data.user.name, emailVerified: data.user.emailVerified ?? false, role: decodeTokenRole(data.token) };
    const tenant = data.tenant ? { id: data.tenant.id, name: data.tenant.name, slug: data.tenant.slug, plan: data.tenant.plan } : null;
    storage.setAuthSession(data.token, user, tenant);
    setUser(user, tenant);
  }, [setUser]);

  const signup = useCallback(async (email: string, password: string, name: string, companyName?: string, websiteUrl?: string) => {
    const data = await authClient.signup(email.trim().toLowerCase(), password, name, companyName, websiteUrl);
    const user = { id: data.user.id, email: data.user.email, name: data.user.name, emailVerified: data.user.emailVerified ?? false, role: decodeTokenRole(data.token) };
    const tenant = data.tenant ? { id: data.tenant.id, name: data.tenant.name, slug: data.tenant.slug, plan: data.tenant.plan } : null;
    storage.setAuthSession(data.token, user, tenant);
    setUser(user, tenant);
    return user.id;
  }, [setUser]);

  const logout = useCallback(async () => {
    // Notify server to revoke refresh tokens — fire-and-forget, don't block UI
    try {
      const token = storage.getToken();
      if (token) {
        fetch(`${API_BASE}/auth/logout`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}` },
        }).catch(() => {});
      }
    } catch {}
    storage.removeToken();
    setUser(null);
  }, [setUser]);

  const updateProfile = useCallback(async (name?: string, avatarUrl?: string) => {
    const data = await authClient.updateProfile(name, avatarUrl);
    setState(prev => ({
      ...prev,
      user: prev.user ? { ...prev.user, ...data.user } : null,
    }));
  }, []);

  const switchWorkspace = useCallback(async (subTenantId: string) => {
    const data = await authClient.switchWorkspace(subTenantId);
    const user = state.user ? { ...state.user, role: decodeTokenRole(data.token) } : null;
    const tenant: AuthTenant | null = data.tenant
      ? { id: data.tenant.id, name: data.tenant.name, slug: data.tenant.slug, plan: data.tenant.plan, subscriptionStatus: data.tenant.subscriptionStatus }
      : null;
    storage.setAuthSession(data.token, user, tenant);
    setUser(user, tenant);
    return tenant;
  }, [state.user, setUser]);

  // Switch to any workspace the user owns or belongs to (not just
  // agency children): /auth/rescope role-checks membership server-side
  // and mints the exact DB role. Without this a multi-workspace owner
  // whose session landed in a secondary workspace (Dantal) had no way
  // back to their main business (WagBreeze) short of a password login.
  const switchToWorkspace = useCallback(async (tenantId: string) => {
    const data = await authClient.rescope(tenantId);
    const user = state.user ? { ...state.user, role: decodeTokenRole(data.token) } : null;
    const tenant: AuthTenant | null = data.tenant
      ? { id: data.tenant.id, name: data.tenant.name, slug: data.tenant.slug, plan: data.tenant.plan, subscriptionStatus: data.tenant.subscriptionStatus }
      : null;
    storage.setAuthSession(data.token, user, tenant);
    setUser(user, tenant);
    return tenant;
  }, [state.user, setUser]);

  const completeGoogleLogin = useCallback(async (token: string) => {
    storage.setAuthSession(token);
    // Bounded one-shot (lat0632): a timeout rejects into the
    // callback's google_failed navigation instead of spinning
    // forever. The stored token is deliberately left in place on
    // failure — it may be valid, and refreshUser can still recover
    // the session on boot/focus.
    const data = await withTimeout(AUTH_GOOGLE_LOGIN_TIMEOUT_MS, undefined, (signal) =>
      authClient.getMe(signal));
    // Identity changed mid-flight (logout / another login): the
    // newer session owns state now, discard this stale result.
    if (storage.getToken() !== token) {
      throw new Error('Google sign-in superseded by a newer session');
    }
    // Fasttrack: same rule as refreshUser — the token decides the
    // active workspace. tenants[0] could be an empty duplicate
    // workspace, so every dashboard tab read empty under the wrong
    // name while API calls hit the token's tenant.
    const activeId = (data as any).currentTenantId || decodeTokenClaim(token, 'tenantId');
    const primaryTenant = data.tenants?.find((t: any) => t.id === activeId) || data.tenants?.[0] || null;
    const user = { id: data.user.id, email: data.user.email, name: data.user.name, emailVerified: data.user.emailVerified ?? false, role: decodeTokenRole(token) };
    const tenant = primaryTenant ? { id: primaryTenant.id, name: primaryTenant.name, slug: primaryTenant.slug, plan: primaryTenant.plan, subscriptionStatus: primaryTenant.subscriptionStatus } : null;
    storage.setAuthSession(token, user, tenant);
    setUser(user, tenant);
    return user.id;
  }, [setUser]);

  return (
    <AuthContext.Provider value={{ ...state, login, signup, logout, refreshUser, updateProfile, switchWorkspace, switchToWorkspace, completeGoogleLogin }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
