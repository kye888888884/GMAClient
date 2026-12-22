import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { clearToken, currentToken, finishLogin, login, remoteRequest } from "./remote";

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
    (async () => {
      try {
        await (exchange ??= finishLogin());
        if (controller.signal.aborted || !currentToken()) return;
        const response = await remoteRequest("/auth/me", { signal: controller.signal });
        if (!response.ok) throw new Error("로그인 상태를 확인하지 못했습니다.");
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (data.authenticated && data.user && currentToken()) setUser(data.user);
        else clearToken();
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error.message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      controller.abort();
      window.removeEventListener("gm-logout", signedOut);
    };
  }, []);

  const logout = useCallback(() => {
    if (currentToken()) void remoteRequest("/auth/logout", { method: "POST" }).catch(() => {});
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
