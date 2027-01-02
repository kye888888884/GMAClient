import { openSession, sealSession } from "./desktopSession";

export const centralUrl = String(import.meta.env.VITE_REMOTE_API_URL ||
  import.meta.env.VITE_ASSET_SERVER_URL).trim().replace(/\/+$/, "");
const tokenKey = "gm_desktop_token:" + centralUrl;
const verifierKey = "gm_login_verifier:" + centralUrl;
export const sessionKey = "gm_desktop_session:" + centralUrl;
let active = null;
let expiryTimer;

function activate(session, saved) {
  clearTimeout(expiryTimer);
  active = session ? { ...session, saved } : null;
  if (session) expiryTimer = setTimeout(() => clearToken(session.token), Math.max(0, session.expiresAt - Date.now()));
}

export async function restoreLogin() {
  const saved = localStorage.getItem(sessionKey);
  activate(null);
  if (!saved) return;
  const session = await openSession(sessionKey, saved).catch(() => null);
  if (saved !== localStorage.getItem(sessionKey)) return;
  if (!session) { localStorage.removeItem(sessionKey); return; }
  sessionStorage.removeItem(tokenKey);
  activate(session, saved);
}

export const currentToken = () => active?.token || sessionStorage.getItem(tokenKey);
export function clearToken(token) {
  if (token && token !== currentToken()) return;
  if (active?.saved && active.saved === localStorage.getItem(sessionKey)) localStorage.removeItem(sessionKey);
  activate(null);
  sessionStorage.removeItem(tokenKey);
  window.dispatchEvent(new Event("gm-logout"));
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function login() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  sessionStorage.setItem(verifierKey, verifier);
  const params = new URLSearchParams({ origin: location.origin, challenge: base64Url(new Uint8Array(digest)) });
  location.assign(centralUrl + "/auth/google?" + params);
}

export async function finishLogin() {
  const code = new URLSearchParams(location.hash.slice(1)).get("gma_code");
  if (!code) return restoreLogin();
  history.replaceState(history.state, "", location.pathname + location.search);
  const verifier = sessionStorage.getItem(verifierKey);
  sessionStorage.removeItem(verifierKey);
  if (!verifier) throw new Error("로그인을 다시 시작하세요.");
  const response = await fetch(centralUrl + "/auth/desktop/exchange", {
    method: "POST", credentials: "omit", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, verifier, remember: true })
  });
  const data = await response.json();
  if (!response.ok || !data.token || !Number.isSafeInteger(data.expiresAt)) throw new Error("로그인을 다시 시작하세요.");
  sessionStorage.removeItem(tokenKey);
  let saved;
  try {
    saved = await sealSession(sessionKey, data.token, data.expiresAt);
    localStorage.setItem(sessionKey, saved);
  } catch {
    try { localStorage.removeItem(sessionKey); } catch {}
    try { sessionStorage.setItem(tokenKey, data.token); } catch {}
    saved = null;
  }
  activate(data, saved);
}

export async function remoteRequest(path, options = {}) {
  const token = currentToken();
  if (!token) throw Object.assign(new Error("로그인이 필요합니다."), { status: 401 });
  const response = await fetch(centralUrl + path, {
    ...options, cache: "no-store", credentials: "omit", redirect: "error",
    headers: { ...options.headers, Authorization: "Bearer " + token }
  });
  if (response.status === 401) {
    clearToken(token);
    throw Object.assign(new Error("로그인이 만료되었습니다. 다시 로그인하세요."), { status: 401 });
  }
  return response;
}

export async function assetRequest(baseUrl, apiKey, path, options = {}) {
  if (baseUrl === centralUrl) return remoteRequest(path, options);
  if (!apiKey) throw Object.assign(new Error("별도 서버의 API 키를 설정하세요."), { status: 401 });
  return fetch(baseUrl + path, { ...options, credentials: "omit", redirect: "error",
    headers: { ...options.headers, "x-api-key": apiKey } });
}
