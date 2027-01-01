import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const sections = new Set(["backup", "autotile_meta", "brush_builder", "sequence_meta",
  "3d_models", "room_3d", "sprite_layers", "history", "dev_logs", "particle_meta", "path_grid", "avoidance"]);

export function cacheRelative(section) {
  if (!sections.has(section)) throw new Error("Unknown project cache directory");
  return ".gm_cache/" + section;
}

export const gamePlanPath = cacheRelative("history") + "/game_plan.json";

export function cachePath(root, section, ...parts) {
  const dir = path.join(root, cacheRelative(section));
  const target = path.resolve(dir, ...parts);
  const relative = path.relative(dir, target);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Invalid project cache path");
  }
  let current = root;
  for (const name of path.relative(root, target).split(path.sep)) {
    current = path.join(current, name);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) throw new Error("캐시에서 심볼릭 링크를 사용할 수 없습니다.");
  }
  return target;
}

export function writeJsonAtomic(file, data) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

// Copy only known project data. Never follow links or replace newer files.
// A per-directory marker prevents resurrecting deleted items on later opens.
export async function prepareCache(root) {
  const old = path.join(root, "_gm_client");
  const legacy = fs.lstatSync(old, { throwIfNoEntry: false })?.isDirectory();
  for (const section of sections) {
    const dir = cachePath(root, section);
    fs.mkdirSync(dir, { recursive: true });
    if (!legacy) continue;
    const from = path.join(old, ".gm_" + section);
    const marker = path.join(root, ".gm_cache", ".imported-" + section);
    if (fs.existsSync(marker) || !fs.lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) continue;
    await fs.promises.cp(from, dir, {
      recursive: true, force: false, preserveTimestamps: true,
      filter(src, dest) {
        const info = fs.lstatSync(src);
        const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
        return info.isDirectory() ? !existing || existing.isDirectory() : info.isFile() && !existing;
      }
    });
    fs.writeFileSync(marker, "", { flag: "wx" });
  }
}
