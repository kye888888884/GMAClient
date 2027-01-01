import { build as bundle } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { smokeLocal } from "./local-bridge-smoke.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gma-release-"));
const stage = path.join(temp, "app");
const zip = path.join(root, "gma-client-win-x64.zip");
const exclude = /^(?:server\.js|project\/(?:auth|admin|central)|data\/|scripts\/|\.env|\.gm_)/i;
const copy = file => {
  if (exclude.test(file)) throw new Error("Central or private file: " + file);
  const output = path.join(stage, file);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(file, output);
};
try {
  // Build into an empty directory so retired editor bundles are never published.
  await build({ build: { outDir: path.join(stage, "dist"), emptyOutDir: true, sourcemap: false } });
  copy("localServer.js");
  for (const file of fs.readdirSync("project", { recursive: true })) {
    const rel = "project/" + file.replaceAll("\\", "/");
    if (!exclude.test(rel) && /\.(js|gml)$/.test(rel)) copy(rel);
  }
  for (const file of [
    "utils/tileIndex.js", "utils/timelineAnalyzer.js", "utils/sequenceTracks.js",
    "utils/sequenceCurves.js", "utils/sequenceEval.ts", "shared/gmvbCodec.js",
    "shared/roomLayers.js", "components/room3d/instances.js",
    ...["meshOps.ts", "geometry.js", "editableMesh.js", "transform.js", "gmSpace.js"].map(f => "components/models3d/" + f)
  ]) copy("src/" + file);

  // Resolve the lossless Studio save planner in the build checkout, not on the user machine.
  await bundle({ entryPoints: ["project/studioPlanner.js"], platform: "node", target: "node22",
    bundle: true, format: "esm", mainFields: ["module", "main"], outfile: path.join(stage, "project/studioPlanner.js") });

  const { name, type, dependencies } = JSON.parse(fs.readFileSync("package.json"));
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
    name, type, private: true, scripts: { start: "node localServer.js" }, dependencies
  }, null, 2));
  // Copy only installed production packages selected by npm ci for this OS.
  const { packages } = JSON.parse(fs.readFileSync("package-lock.json"));
  for (const [dir, pkg] of Object.entries(packages)) {
    if (!dir.startsWith("node_modules/") || pkg.dev || (pkg.optional && !fs.existsSync(dir))) continue;
    if (dir.includes("..") || pkg.link) throw new Error("Unexpected dependency path: " + dir);
    fs.cpSync(dir, path.join(stage, dir), { recursive: true, filter: file =>
      path.basename(file) !== "node_modules" && !/^\.env(?:\.|$)/.test(path.basename(file)) });
  }
  const entries = fs.readdirSync(stage, { recursive: true }).map(f => f.replaceAll("\\", "/"));
  if (!entries.some(f => /^dist\/assets\/LivePreview-[\w-]+\.js$/.test(f)) ||
      !entries.some(f => /^dist\/assets\/preview\.worker-[\w-]+\.js$/.test(f)) ||
      !entries.includes("project/live/worker.js")) {
    throw new Error("Live preview UI, runtime worker or project worker missing from client package");
  }
  for (const asset of [/^partBoolean\.worker-[\w-]+\.js$/, /^simplifyMesh\.worker-[\w-]+\.js$/, /^manifold-[\w-]+\.wasm$/]) {
    if (!entries.some(f => f.startsWith("dist/assets/") && asset.test(path.basename(f)))) {
      throw new Error("Missing 3D editor asset: " + asset);
    }
  }
  if (!entries.includes("dist/avoidance/index.html") || !entries.includes("project/studioPlanner.js") ||
      !entries.some(f => /^dist\/assets\/avoidance-[\w-]+\.js$/.test(f)) ||
      !entries.some(f => /^dist\/assets\/GmlStudio-[\w-]+\.js$/.test(f)) ||
      entries.some(f => /^dist\/.*\.zip$/i.test(f))) {
    throw new Error("Invalid Avoidance Studio package");
  }
  if (entries.some(f => exclude.test(f) || /\.(sqlite|pem|key)$/.test(f))) throw new Error("Private release data");
  const files = ["package.json", "localServer.js", "dist", "node_modules", "project", "src"];
  execFileSync("tar.exe", ["-a", "-cf", path.join(temp, "client.zip"), ...files], { cwd: stage });
  const extracted = path.join(temp, "verified");
  fs.mkdirSync(extracted);
  execFileSync("tar.exe", ["-xf", path.join(temp, "client.zip")], { cwd: extracted });
  const planner = await import(pathToFileURL(path.join(extracted, "project/studioPlanner.js")).href);
  if (!planner.ProjectDisk || !planner.planSave) throw new Error("Studio planner failed to load");
  await smokeLocal(extracted);
  fs.copyFileSync(path.join(temp, "client.zip"), zip);
  console.log("Packaged", zip);
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
