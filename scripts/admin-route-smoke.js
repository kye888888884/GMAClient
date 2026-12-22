import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { isValidAdminRouteSlug } from "../project/adminRouting.js";
import { createRequireAdmin } from "../project/authMiddleware.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const slug = "k7m9p2x4";
assert(isValidAdminRouteSlug(slug), "valid admin slug rejected");
assert(!isValidAdminRouteSlug(""), "empty slug accepted");
assert(!isValidAdminRouteSlug("Admin123"), "uppercase slug accepted");
assert(!isValidAdminRouteSlug("dashboard"), "reserved slug accepted");
assert(!isValidAdminRouteSlug("1234567"), "7-character slug accepted");

const app = express();
app.use((req, res, next) => {
  if (req.path === "/admin" || req.path.startsWith("/admin/")) {
    return res.status(404).json({ ok: false, error: "Not Found" });
  }
  next();
});
const adminBase = `/${slug}`;
const adminApi = `${adminBase}/api`;
app.get(adminBase, (_req, res) => res.status(200).send("admin"));
app.get(`${adminApi}/users`, createRequireAdmin({
  SESSION_SECRET: "admin-route-smoke-secret"
}), (_req, res) => res.status(200).json({ ok: true }));

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});

try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const fixedResponse = await fetch(`${origin}/admin`);
  assert(fixedResponse.status === 404, `/admin must return 404, got ${fixedResponse.status}`);

  const slugResponse = await fetch(`${origin}/${slug}`);
  assert(slugResponse.status === 200, `/${slug} must return 200, got ${slugResponse.status}`);

  const usersResponse = await fetch(`${origin}/${slug}/api/users`);
  assert(usersResponse.status === 401, `/${slug}/api/users must return 401, got ${usersResponse.status}`);

  const serverSource = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "../../asset-server/src/central/routes.js"),
    "utf8"
  );
  assert(!serverSource.includes('app.get("/admin"'), "fixed /admin route is still mounted");
  assert(!serverSource.includes('app.use("/admin/api"'), "fixed /admin/api middleware is still mounted");
  assert(serverSource.includes("path: adminBasePath"), "admin cookie Path is not scoped");

  console.log(JSON.stringify({
    ok: true,
    slug,
    routes: {
      "/admin": fixedResponse.status,
      [`/${slug}`]: slugResponse.status,
      [`/${slug}/api/users`]: usersResponse.status
    }
  }, null, 2));
} finally {
  await new Promise((resolve) => server.close(resolve));
}
