import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const retention = 7 * 24 * 60 * 60 * 1000;
const hashedAsset = /-[\w-]{8}\.(?:js|css)$/;

// Start the retention clock when a chunk is first superseded. Its original
// build time can be much older than the window still using it.
function expireChunks(dist, current) {
  const assets = path.join(dist, "assets");
  const history = path.join(dist, ".vite", "retired.json");
  const previous = fs.existsSync(history) ? JSON.parse(fs.readFileSync(history, "utf8")) : {};
  const now = Date.now();
  const retired = {};
  for (const entry of fs.readdirSync(assets, { withFileTypes: true })) {
    const name = entry.name;
    if (!entry.isFile() || !hashedAsset.test(name) || current.has(name)) continue;
    const since = Number.isFinite(previous[name]) ? previous[name] : now;
    if (now - since >= retention) fs.unlinkSync(path.join(assets, name));
    else retired[name] = since;
  }
  fs.mkdirSync(path.dirname(history), { recursive: true });
  fs.writeFileSync(history, JSON.stringify(retired));
}

export function publishClient(stage, dist) {
  const home = path.join(stage, "index.html");
  const studio = path.join(stage, "avoidance", "index.html");
  if (!fs.statSync(home).isFile()) throw new Error("Missing client entry");
  const current = new Set(fs.readdirSync(path.join(stage, "assets")));
  fs.mkdirSync(dist, { recursive: true });
  for (const entry of fs.readdirSync(stage, { recursive: true, withFileTypes: true })) {
    const source = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || source === home || source === studio) continue;
    const dest = path.join(dist, path.relative(stage, source));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(source, dest);
  }
  // Old and new entry points now both have complete dependency trees.
  if (fs.existsSync(studio)) {
    fs.mkdirSync(path.join(dist, "avoidance"), { recursive: true });
    fs.renameSync(studio, path.join(dist, "avoidance", "index.html"));
  }
  fs.renameSync(home, path.join(dist, "index.html"));
  try {
    expireChunks(dist, current);
  } catch (err) {
    console.warn("이전 빌드 파일 정리 보류", err.message);
  }
}

// Build outside the folder served by Express. A failed build leaves the
// currently published index and its lazy imports available.
export function stagedClientBuild() {
  let stage, dist;
  return {
    name: "gma-staged-client",
    apply: "build",
    config(config) {
      if (config.build?.outDir || config.build?.write === false) return;
      const root = path.resolve(config.root ?? process.cwd());
      dist = path.join(root, "dist");
      stage = path.join(root, ".gm_build-" + randomUUID());
      return { build: { outDir: stage, emptyOutDir: false } };
    },
    writeBundle: {
      order: "post",
      sequential: true,
      handler(options) {
        if (stage && options.dir && path.resolve(options.dir) === stage) publishClient(stage, dist);
      }
    },
    closeBundle() {
      if (stage) fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}
