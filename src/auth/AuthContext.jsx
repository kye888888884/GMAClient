import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

const AuthContext = createContext(null);

function getAuthApiUrl(path) {
  const remoteApiUrl = String(import.meta.env.VITE_REMOTE_API_URL || "").trim().replace(/\/+$/, "");
  return remoteApiUrl ? `${remoteApiUrl}${path}` : path;
}

export function AuthProvider({ children }) {
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(getAuthApiUrl("/auth/me"), {
        cache: "no-store",
        credentials: "include"
      });
      const data = await response.json();
      setAuthenticated(data.authenticated === true);
      setUser(data.authenticated === true ? data.user : null);
    } catch {
      setAuthenticated(false);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  const logout = useCallback(async () => {
    try {
      await fetch(getAuthApiUrl("/auth/logout"), {
        method: "POST",
        credentials: "include"
      });
    } finally {
      setAuthenticated(false);
      setUser(null);
    }
  }, []);

  const value = useMemo(() => ({
    authenticated,
    user,
    loading,
    refreshAuth,
    logout
  }), [authenticated, user, loading, refreshAuth, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
