import {
  parseCookies,
  resolveSessionSecret,
  verifySessionToken
} from "./authSession.js";

export function attachUser(authStore, env = process.env) {
  return (req, _res, next) => {
    req.user = null;
    const cookies = parseCookies(req.headers.cookie);
    const payload = verifySessionToken(cookies.gm_session, resolveSessionSecret(env));
    if (!payload) return next();
    req.user = authStore.getUserById(payload.uid) || null;
    next();
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({
    authenticated: false,
    error: "로그인이 필요합니다."
  });
  next();
}

export function createRequireAdmin(env = process.env) {
  return (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const payload = verifySessionToken(
      cookies.gm_admin_session,
      resolveSessionSecret(env)
    );
    if (!payload || payload.uid !== "admin") {
      return res.status(401).json({
        ok: false,
        error: "Unauthorized"
      });
    }
    req.admin = true;
    next();
  };
}

export function requireAdmin(req, res, next) {
  return createRequireAdmin(process.env)(req, res, next);
}
