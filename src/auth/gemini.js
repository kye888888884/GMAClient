import { currentToken, clearToken } from "./remote";

const preference = "gm_gemini_connection";
const sessionKey = "gm_gemini_byok";

export function geminiMode(authenticated) {
  try {
    return authenticated && localStorage.getItem(preference) !== "byok" ? "server" : "byok";
  } catch {
    return authenticated ? "server" : "byok";
  }
}

export function personalKey() {
  try {
    return sessionStorage.getItem(sessionKey) || "";
  } catch {
    return "";
  }
}

export function saveGeminiSettings(form, authenticated) {
  const mode = form.get("geminiMode");
  try {
    if (authenticated && mode) localStorage.setItem(preference, mode);
    if (mode === "byok") {
      const key = String(form.get("geminiKey") || "").trim();
      if (key) sessionStorage.setItem(sessionKey, key);
      else sessionStorage.removeItem(sessionKey);
    } else if (mode === "server") sessionStorage.removeItem(sessionKey);
  } catch {
    // Ignore storage quota or blocked storage errors.
  }
}

export function geminiCredentials() {
  const token = currentToken();
  if (geminiMode(!!token) === "server") return { Authorization: "Bearer " + token };
  const key = personalKey();
  if (!key) throw new Error(token
    ? "Connection settings에서 Gemini API 키를 입력하거나 서버 요청을 선택하세요."
    : "로그인하거나 Connection settings에서 개인 Gemini API 키를 입력하세요.");
  return { "X-GMA-Gemini-Key": key };
}

// Only explicit local AI requests may receive a credential. Never include it
// in a chat message, the project cache, or requests to a custom asset server.
export async function geminiRequest(path, options) {
  const url = new URL(path, location.href);
  if (url.origin !== location.origin || !["localhost", "127.0.0.1"].includes(url.hostname) ||
      !/^\/(api\/)?local\//.test(url.pathname)) throw new Error("로컬 클라이언트에서 AI를 실행하세요.");
  const credentials = geminiCredentials();
  const response = await fetch(path, {
    ...options, redirect: "error", headers: { ...options.headers, ...credentials }
  });
  if (response.status === 401 && credentials.Authorization) clearToken(credentials.Authorization.slice(7));
  return response;
}
