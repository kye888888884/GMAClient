import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAuthStore } from "../project/authStore.js";
import {
  createSessionToken,
  verifySessionToken,
  getRequestOrigin,
  getGoogleRedirectUri,
  isHttpsRequest,
  serializeCookie
} from "../project/authSession.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const nowMs = Date.now();
const secret = "auth-smoke-session-secret";
const normalToken = createSessionToken("google-user-123", secret, {
  ttlSeconds: 60,
  nowMs
});
assert(verifySessionToken(normalToken, secret, { nowMs })?.uid === "google-user-123", "valid session token failed");

const tamperedToken = `${normalToken.slice(0, -1)}${normalToken.endsWith("a") ? "b" : "a"}`;
assert(verifySessionToken(tamperedToken, secret, { nowMs }) === null, "tampered session token was accepted");

const expiredToken = createSessionToken("google-user-expired", secret, {
  ttlSeconds: 1,
  nowMs
});
assert(verifySessionToken(expiredToken, secret, { nowMs: nowMs + 3000 }) === null, "expired session token was accepted");

const forwardedRequest = {
  secure: false,
  protocol: "http",
  headers: {
    host: "127.0.0.1:5175",
    "x-forwarded-proto": "https",
    "x-forwarded-host": "gma.dengol.win"
  },
  get(name) {
    return name.toLowerCase() === "host" ? this.headers.host : undefined;
  }
};
assert(isHttpsRequest(forwardedRequest) === true, "x-forwarded-proto HTTPS was not detected");
assert(getRequestOrigin(forwardedRequest) === "https://gma.dengol.win", "Cloudflare origin calculation failed");
assert(getGoogleRedirectUri(forwardedRequest, {}) === "https://gma.dengol.win/auth/google/callback", "Cloudflare callback URL calculation failed");
assert(serializeCookie("gm_session", "test", { httpOnly: true, sameSite: "Lax", secure: isHttpsRequest(forwardedRequest), maxAge: 604800 }).includes("Secure"), "HTTPS session cookie lacks Secure");
assert(serializeCookie("oauth_state", "test", { httpOnly: true, sameSite: "Lax", secure: isHttpsRequest(forwardedRequest), maxAge: 300 }).includes("Secure"), "HTTPS OAuth state cookie lacks Secure");

const localRequest = {
  secure: false,
  protocol: "http",
  headers: { host: "localhost:5175" },
  get(name) {
    return name.toLowerCase() === "host" ? this.headers.host : undefined;
  }
};
assert(getGoogleRedirectUri(localRequest, {}) === "http://localhost:5175/auth/google/callback", "Local callback URL calculation failed");
assert(!serializeCookie("gm_session", "test", { httpOnly: true, sameSite: "Lax", secure: isHttpsRequest(localRequest), maxAge: 604800 }).includes("Secure"), "HTTP session cookie has Secure");

const clientRoot = path.resolve(".");
const serverSource = fs.readFileSync(path.join(clientRoot, "../../asset-server/src/central/routes.js"), "utf8");
const authContextSource = fs.readFileSync(path.join(clientRoot, "src", "auth", "remote.js"), "utf8");
const authHeaderSource = fs.readFileSync(path.join(clientRoot, "src", "components", "AuthHeader.jsx"), "utf8");
const appSource = fs.readFileSync(path.join(clientRoot, "src", "App.jsx"), "utf8");
assert(serverSource.includes('app.post("/auth/exchange"'), "OAuth /auth/exchange route is missing");
assert(serverSource.includes('app.get("/auth/google"'), "OAuth /auth/google route is missing");
assert(serverSource.includes('app.get("/auth/google/callback"'), "OAuth callback route is missing");
assert(serverSource.includes('app.get("/auth/me"'), "OAuth /auth/me route is missing");
assert(authContextSource.includes("VITE_REMOTE_API_URL"), "AuthContext remote API fallback is missing");
assert(authHeaderSource.includes("Google 로그인"), "Google login button is missing");
assert(appSource.includes("<AuthHeader />"), "AuthHeader is not rendered in the main app header");

const dbPath = path.join(os.tmpdir(), `gm-auth-smoke-${process.pid}.sqlite`);
fs.rmSync(dbPath, { force: true });
const store = createAuthStore(dbPath);
try {
  const first = store.upsertGoogleUser({
    sub: "google-user-123",
    email: "first@example.com",
    name: "First Name",
    picture: "https://example.com/first.png"
  });
  assert(first.id === "google-user-123", "SQLite insert failed");
  assert(first.email === "first@example.com", "SQLite insert lookup failed");

  const second = store.upsertGoogleUser({
    sub: "google-user-123",
    email: "updated@example.com",
    name: "Updated Name",
    picture: "https://example.com/updated.png"
  });
  assert(second.email === "updated@example.com", "SQLite email UPSERT failed");
  assert(second.name === "Updated Name", "SQLite name UPSERT failed");
  assert(second.created_at === first.created_at, "SQLite UPSERT changed created_at");

  const lookedUp = store.getUserById("google-user-123");
  assert(lookedUp?.picture === "https://example.com/updated.png", "SQLite lookup failed");
  assert(store.getUserById("missing") === null, "missing SQLite lookup should return null");
  console.log(JSON.stringify({
    ok: true,
    session: {
      normal: true,
      tamperedRejected: true,
      expiredRejected: true
    },
    sqlite: {
      upsert: true,
      createdAtPreserved: true,
      lookup: true
    },
    proxy: {
      callbackUrl: "https://gma.dengol.win/auth/google/callback",
      secureCookies: true,
      localCallbackUrl: "http://localhost:5175/auth/google/callback",
      localSecureCookies: false
    }
  }, null, 2));
} finally {
  store.close();
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
}
