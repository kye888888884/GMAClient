import crypto from "node:crypto";

let developmentSessionSecret = "";
let developmentSecretWarningShown = false;

export function parseCookies(header) {
  const cookies = Object.create(null);
  for (const part of String(header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (!key) continue;
    let value = part.slice(separator + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the original value for invalid percent encoding.
    }
    cookies[key] = value;
  }
  return cookies;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path || "/"}`];
  if (options.maxAge != null) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
  return parts.join("; ");
}

export function resolveSessionSecret(env = process.env) {
  const configured = String(env.SESSION_SECRET || "").trim();
  if (configured) return configured;
  if (!developmentSessionSecret) developmentSessionSecret = crypto.randomBytes(32).toString("hex");
  if (!developmentSecretWarningShown) {
    console.warn("[Auth] SESSION_SECRET is not configured; using a random development fallback. Set SESSION_SECRET for persistent sessions.");
    developmentSecretWarningShown = true;
  }
  return developmentSessionSecret;
}

export function isHttpsRequest(req) {
  const forwardedProto = String(
    req?.headers?.["x-forwarded-proto"]
    || req?.headers?.["X-Forwarded-Proto"]
    || ""
  ).split(",")[0].trim().toLowerCase();
  return forwardedProto === "https"
    || String(req?.protocol || "").toLowerCase() === "https"
    || req?.secure === true;
}

export function getRequestOrigin(req) {
  const forwardedHost = String(
    req?.headers?.["x-forwarded-host"]
    || req?.headers?.["X-Forwarded-Host"]
    || ""
  ).split(",")[0].trim();
  const directHost = typeof req?.get === "function"
    ? req.get("host")
    : (req?.headers?.host || "");
  const host = forwardedHost || String(directHost || "").trim();
  if (!host) return "";

  const forwardedProto = String(
    req?.headers?.["x-forwarded-proto"]
    || req?.headers?.["X-Forwarded-Proto"]
    || ""
  ).split(",")[0].trim().toLowerCase();
  const protocol = forwardedProto
    || (typeof req?.protocol === "string" ? req.protocol.toLowerCase() : "")
    || (req?.secure === true ? "https" : "http");
  return `${protocol}://${host}`;
}

export function getGoogleRedirectUri(req, env = process.env) {
  const configured = String(env.GOOGLE_REDIRECT_URI || "").trim();
  if (configured) return configured;
  const origin = getRequestOrigin(req);
  return origin ? `${origin}/auth/google/callback` : "";
}

export function createOAuthState() {
  return crypto.randomBytes(32).toString("base64url");
}

export function createSessionToken(uid, secret, options = {}) {
  const ttlSeconds = Math.floor(options.ttlSeconds ?? 7 * 24 * 60 * 60);
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const payload = {
    uid: String(uid),
    exp: Math.floor(nowMs / 1000) + ttlSeconds
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(encodedPayload).digest();
  return `${encodedPayload}.${signature.toString("base64url")}`;
}

export function verifySessionToken(token, secret, options = {}) {
  const value = String(token || "");
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return null;
  const encodedPayload = value.slice(0, separator);
  const encodedSignature = value.slice(separator + 1);
  let signature;
  let expectedSignature;
  try {
    signature = Buffer.from(encodedSignature, "base64url");
    expectedSignature = crypto.createHmac("sha256", secret).update(encodedPayload).digest();
  } catch {
    return null;
  }
  if (signature.length !== expectedSignature.length ||
    !crypto.timingSafeEqual(signature, expectedSignature)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (!payload || typeof payload.uid !== "string" || !payload.uid) return null;
    if (!Number.isFinite(payload.exp)) return null;
    const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    if (payload.exp <= Math.floor(nowMs / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function timingSafeStateEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ""));
  const rightBuffer = Buffer.from(String(right || ""));
  return leftBuffer.length === rightBuffer.length &&
    crypto.timingSafeEqual(leftBuffer, rightBuffer);
}
