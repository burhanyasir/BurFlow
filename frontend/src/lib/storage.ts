const AUTH_SESSION_KEY = 'burflow_auth_session';

interface AuthSessionPayload {
  token: string;
  user?: unknown;
  tenant?: unknown;
}

function readSession(): AuthSessionPayload | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthSessionPayload;
  } catch {
    return null;
  }
}

function writeSession(session: AuthSessionPayload | null): void {
  try {
    if (!session) {
      localStorage.removeItem(AUTH_SESSION_KEY);
      return;
    }
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  } catch {}
}

export const storage = {
  getToken: (): string | null => {
    try {
      const session = readSession();
      return session?.token ?? null;
    } catch { return null; }
  },
  setToken: (token: string): void => {
    const current = readSession() ?? {} as AuthSessionPayload;
    writeSession({ ...current, token });
  },
  setAuthSession: (token: string, user?: unknown, tenant?: unknown): void => {
    writeSession({ token, user, tenant });
  },
  getAuthSession: (): AuthSessionPayload | null => readSession(),
  removeToken: (): void => {
    writeSession(null);
    // The platform-owner panel token must not survive a normal logout:
    // on a shared browser the next person opening /owner would still be
    // signed in as owner.
    try { localStorage.removeItem('owner_token'); } catch {}
    // Onboarding progress holds websites/FAQs/widget token for one
    // account; it must never survive into the next account on this
    // browser (audit P0 cross-account leak).
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k === 'onboarding_v2_progress' || k.startsWith('onboarding_v2_progress:'))) keys.push(k);
      }
      keys.forEach(k => localStorage.removeItem(k));
    } catch {}
  },
};
