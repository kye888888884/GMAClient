import { cachePath, gamePlanPath } from "../projectCache.js";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { commit, createBackup } from "../backupManager.js";
import { rmdirWithRetrySync, writeJsonAtomicSync } from "../atomicFs.js";
import { parseGmJson, withGmWriteCheck } from "../gmYySchema.js";

const digest = data => createHash("sha256").update(data).digest("hex");
const hashFile = file => fs.existsSync(file) ? digest(fs.readFileSync(file)) : null;
const allowed = /^(?:(?:notes|objects|scripts|shaders|sprites|sounds|fonts|paths|animcurves|tilesets|extensions|particles|sequences|timelines|rooms|datafiles)(?:\/|$)|\.gm_cache\/(?:3d_models|room_3d|autotile_meta|brush_builder|sprite_layers)(?:\/|$)|[^/]+\.(?:yyp|resource_order)$)/;

export function safeRelative(relative) {
  if (typeof relative !== "string" || relative.split("/").some(piece => !piece || piece.trim() !== piece || /^(?:\.git|\.env(?:\..*)?)$/i.test(piece) ||
    /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(piece) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(piece))) {
    throw new Error("안전하지 않은 프로젝트 경로입니다.");
  }
  return relative;
}

export function projectFile(ctx, relative) {
  if (relative !== gamePlanPath && !allowed.test(safeRelative(relative))) throw new Error("도구가 접근할 수 없는 경로입니다.");
  const file = ctx.assertSafeProjectPath(path.join(ctx.projectRoot, relative));
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() && stat.nlink !== 1) throw new Error("공유된 파일 링크는 지원하지 않습니다.");
  return file;
}

function collect(ctx, targets, directories = new Set()) {
  const files = new Map();
  function visit(rel) {
    const file = projectFile(ctx, rel);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      directories.add(rel);
      for (const child of fs.readdirSync(file)) visit(rel + "/" + child);
    } else if (stat?.isFile()) files.set(rel, hashFile(file));
    else if (stat) throw new Error("지원하지 않는 파일입니다.");
  }
  for (const target of new Set(targets)) visit(target);
  return files;
}

function snapshotPath(ctx, id, relative) {
  if (typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new Error("잘못된 백업 ID입니다.");
  return ctx.assertSafeProjectPath(cachePath(ctx.projectRoot, "backup", "agent-" + id, safeRelative(relative)));
}

function save(ctx, state) {
  const file = snapshotPath(ctx, state.id, "transaction.json");
  writeJsonAtomicSync(file, state);
}

function restore(ctx, state) {
  // Check the entire set before touching any files. Leave later manual edits intact.
  const changes = new Map();
  const priority = item => item.relative.endsWith(".yyp") ? 2 : item.relative.endsWith(".gmvb") ? 1 : 0;
  const files = Array.isArray(state?.files) ? state.files : [];
  const newDirs = Array.isArray(state?.newDirs) ? state.newDirs : [];
  for (const { relative, before, after, step } of [...files].sort((a,b) => priority(a)-priority(b))) {
    const file = projectFile(ctx, relative);
    if (hashFile(file) !== after) throw new Error("이후 변경된 파일이 있어 전체 복원을 중단했습니다. " + relative);
    const data = before === null ? null : fs.readFileSync(snapshotPath(ctx, state.id, step + "/" + relative));
    if (data && digest(data) !== before) throw new Error("백업 파일이 손상되었습니다. " + relative);
    changes.set(file, data);
  }
  commit(ctx.projectRoot, changes);
  // The model list determines stale builds by comparing source and build times.
  for (const { relative, modified } of files) {
    if (modified != null) {
      try { fs.utimesSync(projectFile(ctx, relative), new Date(), modified / 1000); } catch { /* ignore timestamp restore failure */ }
    }
  }
  for (const dir of [...newDirs].sort((a, b) => b.length - a.length)) {
    try {
      const folder = projectFile(ctx, dir);
      if (fs.statSync(folder, { throwIfNoEntry:false })?.isDirectory() && !fs.readdirSync(folder).length) {
        rmdirWithRetrySync(folder);
      }
    } catch { /* ignore non-empty or locked dir cleanup */ }
  }
}

export function rollbackTransaction(ctx, id, owner) {
  const file = snapshotPath(ctx, id, "transaction.json");
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(error?.code === "ENOENT" ? "백업 기록을 찾을 수 없습니다." : "백업 기록 파일이 손상되었습니다.");
  }
  if (!state || !Array.isArray(state.files) || state.owner !== digest(owner) || state.id !== id || state.rolledBack) {
    throw new Error("복원할 수 없는 백업입니다.");
  }
  restore(ctx, state);
  save(ctx, { ...state, rolledBack: true });
  return state.files.map(item => item.relative);
}

export function transaction(ctx, owner) {
  let step = 0;
  let revision = 0;
  let state = { id: randomUUID(), owner: digest(owner), files: [], newDirs: [] };
  const index = () => [ctx.requireProjectYyp(), ctx.getProjectResourceOrderPath(ctx.requireProjectYyp())]
    .map(file => ctx.manager.toRelative(file));
  return {
    get id() { return state.files.length ? state.id : null; },
    get revision() { return revision; },
    get paths() { return state.files.map(entry => entry.relative); },
    async write(targets, action) {
      const executeWrite = async () => {
      const paths = [...targets, ...index()];
      const originals = new Set();
      const before = collect(ctx, paths, originals);
      for (const file of state.files) {
        if (hashFile(projectFile(ctx, file.relative)) !== file.after) throw new Error("편집 중 외부 변경이 감지되었습니다. " + file.relative);
      }
      const dirs = new Set();
      for (const target of paths) {
        // prepareCache owns the history directory. Never grant tools access to its other files.
        if (target === gamePlanPath) continue;
        let dir = path.posix.dirname(target);
        while (dir !== "." && dir !== ".gm_cache" && !fs.existsSync(projectFile(ctx, dir))) {
          dirs.add(dir);
          dir = path.posix.dirname(dir);
        }
      }
      const stepRoot = snapshotPath(ctx, state.id, String(++step));
      const times = new Map();
      for (const relative of before.keys()) {
        const file = projectFile(ctx, relative);
        if (/^(?:\.gm_cache\/3d_models\/|datafiles\/gma_3d\/)/.test(relative)) times.set(relative,fs.statSync(file).mtimeMs);
        createBackup(ctx.projectRoot, file, stepRoot);
      }
      const delta = () => {
        const current = new Set();
        const after = collect(ctx, paths, current);
        for (const dir of current) if (!originals.has(dir)) dirs.add(dir);
        const order = [...new Set([...before.keys(), ...after.keys()])].sort((a,b) => Number(a.endsWith(".yyp")) - Number(b.endsWith(".yyp")));
        return order.filter(rel => before.get(rel) !== after.get(rel)).map(relative => ({
          relative, before: before.get(relative) ?? null, after: after.get(relative) ?? null, step, modified:times.get(relative)
        }));
      };
      try {
        const result = await withGmWriteCheck((file, value) => {
          const relative = ctx.manager.toRelative(file);
          if (!paths.some(root => relative === root || relative.startsWith(root + "/"))) throw new Error("백업되지 않은 리소스입니다. " + relative);
          projectFile(ctx, relative);
          ctx.validateDocument(relative, value);
        }, action);
        const files = new Map(state.files.map(item => [item.relative, item]));
        const changed = delta();
        for (const item of changed) {
          if (item.after && /\.(?:yy|yyp|resource_order)$/.test(item.relative)) {
            const value = parseGmJson(fs.readFileSync(projectFile(ctx, item.relative), "utf8"));
            if (!item.relative.endsWith(".resource_order")) ctx.validateDocument(item.relative, value);
          }
          const original = files.get(item.relative) ?? item;
          if (original.before === item.after) files.delete(item.relative);
          else files.set(item.relative, { ...original, after: item.after });
        }
        const next = { ...state, files: [...files.values()], newDirs: [...new Set([...state.newDirs, ...dirs])] };
        save(ctx, next);
        state = next;
        if (changed.length) revision++;
        return result;
      } catch (error) {
        // A tool may span several CRUD calls. Undo just this step before Gemini retries.
        try {
          restore(ctx, { ...state, files: delta(), newDirs: dirs });
          ctx.manager.initialize();
        } catch (failure) {
          throw Object.assign(new Error("도구 복원 실패 · " + failure.message + " · 백업 agent-" + state.id), { rollbackFailed:true });
        }
        throw error;
      }
      };
      return typeof ctx.withWriteLock === "function" ? ctx.withWriteLock(executeWrite) : executeWrite();
    }
  };
}
