import { cachePath } from "./projectCache.js";
import { renameWithRetrySync, rmWithRetrySync, writeFileAtomicSync } from "./atomicFs.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_BACKUP_ENTRIES = 80;
const DEFAULT_MAX_BACKUP_BYTES = 256 * 1024 * 1024;
const AGENT_PROTECT_AGE_MS = 24 * 60 * 60 * 1000;
const PRUNE_MIN_INTERVAL_MS = 3 * 60 * 1000;
const PRUNE_EVERY_N_BACKUPS = 20;

const pruneStateByRoot = new Map();

function directorySizeBytes(dir, depth = 0) {
  if (depth > 16) return 0;
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += directorySizeBytes(full, depth + 1);
    else if (entry.isFile()) {
      try { total += fs.statSync(full).size; } catch { /* ignore vanished file */ }
    }
  }
  return total;
}

export function pruneBackups(projectRoot, {
  maxEntries = DEFAULT_MAX_BACKUP_ENTRIES,
  maxTotalBytes = DEFAULT_MAX_BACKUP_BYTES,
  force = false
} = {}) {
  let backupRoot;
  try {
    backupRoot = cachePath(projectRoot, "backup");
  } catch {
    return { removed: 0, remaining: 0, bytes: 0 };
  }
  if (!fs.existsSync(backupRoot)) return { removed: 0, remaining: 0, bytes: 0 };

  const key = path.resolve(projectRoot).toLowerCase();
  const state = pruneStateByRoot.get(key) || { count: 0, lastPrunedAt: 0 };
  state.count += 1;
  const now = Date.now();
  if (!force && state.count < PRUNE_EVERY_N_BACKUPS && (now - state.lastPrunedAt) < PRUNE_MIN_INTERVAL_MS) {
    pruneStateByRoot.set(key, state);
    return { removed: 0, skipped: true };
  }
  state.count = 0;
  state.lastPrunedAt = now;
  pruneStateByRoot.set(key, state);

  let rawEntries;
  try {
    rawEntries = fs.readdirSync(backupRoot, { withFileTypes: true });
  } catch {
    return { removed: 0, remaining: 0, bytes: 0 };
  }

  const items = [];
  let totalBytes = 0;
  for (const entry of rawEntries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(backupRoot, entry.name);
    let stat;
    try { stat = fs.lstatSync(full); } catch { continue; }
    const isAgent = entry.name.startsWith("agent-");
    const protectedAgent = isAgent && (now - stat.mtimeMs) < AGENT_PROTECT_AGE_MS;
    const bytes = stat.isDirectory() ? directorySizeBytes(full) : stat.size;
    totalBytes += bytes;
    items.push({ name: entry.name, full, mtimeMs: stat.mtimeMs, bytes, protectedAgent });
  }

  if (items.length <= maxEntries && totalBytes <= maxTotalBytes) {
    return { removed: 0, remaining: items.length, bytes: totalBytes };
  }

  // Delete oldest non-protected backups first.
  items.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let removed = 0;
  let remaining = items.length;
  for (const item of items) {
    if (remaining <= maxEntries && totalBytes <= maxTotalBytes) break;
    if (item.protectedAgent) continue;
    try {
      rmWithRetrySync(item.full, { recursive: true, force: true });
      removed += 1;
      remaining -= 1;
      totalBytes = Math.max(0, totalBytes - item.bytes);
    } catch {
      // Skip locked directories; try again on next prune cycle.
    }
  }
  return { removed, remaining, bytes: totalBytes };
}

export function createBackup(projectRoot, targetPath, snapshotDir = null) {
  if (!fs.existsSync(targetPath)) return null;
  const relative = path.relative(projectRoot, targetPath);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Invalid backup path");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupRoot = snapshotDir ?? cachePath(projectRoot, "backup", stamp);
  let backupPath = path.join(backupRoot, relative);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  for (let index = 1; ; index++) {
    try {
      fs.copyFileSync(targetPath, backupPath, fs.constants.COPYFILE_EXCL);
      break;
    } catch (error) {
      if (snapshotDir || error.code !== "EEXIST") throw error;
      backupPath = path.join(backupRoot + "-" + index, relative);
      fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    }
  }
  if (!snapshotDir) {
    try { pruneBackups(projectRoot); } catch { /* Best-effort retention pruning. */ }
  }
  return path.relative(projectRoot, backupPath).replace(/\\/g, "/");
}

// Stage in the destination directory. The project index is committed last.
export function commit(root, changes, buildFile) {
  const staged = [], applied = [], backups = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const sharedSnapshotDir = cachePath(root, "backup", `${stamp}-${randomUUID().slice(0, 8)}`);
  try {
    for (const [file, data] of changes) {
      if (data === null) {
        if (fs.existsSync(file)) {
          const backup = createBackup(root, file, sharedSnapshotDir);
          backups.push(backup);
          staged.push({ file, backup });
        }
        continue;
      }
      if (file !== buildFile && fs.existsSync(file) && fs.readFileSync(file).equals(Buffer.from(data))) continue;
      const backup = createBackup(root, file, sharedSnapshotDir);
      if (backup) backups.push(backup);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + "." + randomUUID() + ".tmp";
      staged.push({ file, backup, tmp });
      fs.writeFileSync(tmp, data, { flag: "wx" });
    }
    for (const item of staged) {
      if (item.tmp) renameWithRetrySync(item.tmp, item.file);
      else rmWithRetrySync(item.file, { force: true });
      applied.push(item);
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const { file, backup } of applied.reverse()) {
      try {
        if (backup) {
          const backupAbs = path.join(root, backup);
          writeFileAtomicSync(file, fs.readFileSync(backupAbs));
        } else {
          rmWithRetrySync(file, { force: true });
        }
      } catch (rollbackError) {
        rollbackErrors.push(`${path.relative(root, file)}: ${rollbackError?.message || rollbackError}`);
      }
    }
    if (rollbackErrors.length) {
      error.rollbackErrors = rollbackErrors;
    }
    throw error;
  } finally {
    for (const { tmp } of staged) {
      if (tmp) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      }
    }
    if (backups.length) {
      try { pruneBackups(root); } catch { /* Best-effort retention pruning. */ }
    }
  }
  return { changed: applied.length, backups };
}
