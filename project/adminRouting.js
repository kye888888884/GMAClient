const RESERVED_ADMIN_SLUGS = new Set([
  "admin123",
  "admin000",
  "dashboard",
  "password",
  "settings",
  "login111",
  "default1",
  "00000000",
  "11111111",
  "12345678",
  "abcdefgh"
]);

export function isValidAdminRouteSlug(value) {
  const slug = String(value || "").trim();
  return /^[a-z0-9]{8}$/.test(slug) && !RESERVED_ADMIN_SLUGS.has(slug);
}
