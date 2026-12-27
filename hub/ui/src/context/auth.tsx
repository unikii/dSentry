import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getUser, logout, type UserResponse } from "@/client";
import { AuthContext } from "@/context/auth-context";
import { TOKEN_KEY, UNAUTHORIZED_EVENT, USER_KEY, unwrap } from "@/lib/api";
import { storageGet, storageRemove, storageSet } from "@/lib/storage";

function loadStoredUser(): UserResponse | null {
  try {
    const raw = storageGet(USER_KEY);
    return raw ? (JSON.parse(raw) as UserResponse) : null;
  } catch {
    return null;
  }
}

function parseTokenUserId(token: string | null): number | null {
  if (!token) return null;
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded)) as { sub?: string | number };
    const id = Number(payload.sub);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => storageGet(TOKEN_KEY));
  const [user, setUserState] = useState<UserResponse | null>(loadStoredUser);
  const [ready, setReady] = useState(false);
  const sessionGenRef = useRef(0);

  const setUser = useCallback((u: UserResponse) => {
    storageSet(USER_KEY, JSON.stringify(u));
    setUserState(u);
  }, []);

  const signOut = useCallback((opts?: { revokeServer?: boolean }) => {
    sessionGenRef.current += 1;
    const currentToken = storageGet(TOKEN_KEY);
    storageRemove(TOKEN_KEY);
    storageRemove(USER_KEY);
    setToken(null);
    setUserState(null);
    if (opts?.revokeServer !== false && currentToken) {
      // Best effort: revoke the server-side session as well. Use the captured
      // token explicitly because local storage is already cleared.
      void unwrap(
        logout({ headers: { Authorization: `Bearer ${currentToken}` } }),
      ).catch(() => {});
    }
  }, []);

  const signIn = useCallback((t: string, u: UserResponse) => {
    sessionGenRef.current += 1;
    storageSet(TOKEN_KEY, t);
    storageSet(USER_KEY, JSON.stringify(u));
    setToken(t);
    setUserState(u);
  }, []);

  const refreshUser = useCallback(async () => {
    const gen = sessionGenRef.current;
    const storedToken = storageGet(TOKEN_KEY);
    const uid = loadStoredUser()?.id ?? parseTokenUserId(storedToken);
    if (!uid) {
      if (storedToken) signOut({ revokeServer: false });
      return;
    }
    try {
      const u = await unwrap(getUser({ path: { user_id: uid } }));
      if (gen !== sessionGenRef.current) return;
      storageSet(USER_KEY, JSON.stringify(u));
      setUserState(u);
    } catch {
      /* keep stale user (401 already dispatches UNAUTHORIZED_EVENT) */
    }
  }, [signOut]);

  useEffect(() => {
    const onUnauthorized = (ev: Event) => {
      const failedToken = (ev as CustomEvent<{ token?: string | null }>).detail?.token;
      const activeToken = storageGet(TOKEN_KEY);
      // Ignore stale 401s from a previous session after the user has signed back in.
      if (failedToken && activeToken && failedToken !== activeToken) return;
      if (!activeToken) return;
      signOut({ revokeServer: false });
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === TOKEN_KEY || e.key === USER_KEY || e.key === null) {
        sessionGenRef.current += 1;
        const nextToken = storageGet(TOKEN_KEY);
        setToken(nextToken);
        setUserState(nextToken ? loadStoredUser() : null);
      }
    };
    globalThis.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    globalThis.addEventListener("storage", onStorage);
    return () => {
      globalThis.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      globalThis.removeEventListener("storage", onStorage);
    };
  }, [signOut]);

  useEffect(() => {
    if (token) {
      void refreshUser().finally(() => setReady(true));
    } else {
      setReady(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo(
    () => ({ token, user, ready, signIn, signOut, setUser, refreshUser }),
    [token, user, ready, signIn, signOut, setUser, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
