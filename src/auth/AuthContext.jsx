import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { clearToken, currentToken, finishLogin, login, remoteRequest, restoreLogin, sessionKey } from "./remote";

const AuthContext = createContext(null);
// One exchange per page, including React StrictMode remounts.
let exchange;

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const signedOut = () => { setUser(null); setMessage("다시 로그인하세요."); };
    window.addEventListener("gm-logout", signedOut);
    let revision = 0;
    async function check(start) {
      const id = ++revision;
      const stale = () => controller.signal.aborted || id !== revision;
      setLoading(true);
      setUser(null);
      setMessage("");
      try {
        await start;
        const token = currentToken();
        if (stale() || !token) return;
        const response = await remoteRequest("/auth/me", { signal: controller.signal });
        if (!response.ok) throw new Error("로그인 상태를 확인하지 못했습니다.");
        const data = await response.json();
        if (stale() || token !== currentToken()) return;
        if (data.authenticated && data.user) setUser(data.user);
        else clearToken(token);
      } catch (error) {
        if (!stale()) setMessage(error.message);
      } finally {
        if (!stale()) setLoading(false);
      }
    }
    void check(exchange ??= finishLogin());
    const onStorage = event => {
      if (event.storageArea === localStorage && (event.key === sessionKey || event.key === null)) {
        void check(restoreLogin());
      }
    };
    const reconnect = () => { if (currentToken()) void check(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("online", reconnect);
    return () => {
      controller.abort();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("gm-logout", signedOut);
    };
  }, []);

  const logout = useCallback(() => {
    if (currentToken()) void remoteRequest("/auth/logout", { method: "POST", keepalive: true }).catch(() => {});
    clearToken();
    setMessage("");
  }, []);
  const value = useMemo(() => ({ authenticated: !!user, user, loading, logout, login, message }),
    [user, loading, logout, message]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
