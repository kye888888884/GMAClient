import { cachePath } from "./projectCache.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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
  return path.relative(projectRoot, backupPath).replace(/\\/g, "/");
}

// Stage in the destination directory. The project index is committed last.
export function commit(root, changes, buildFile) {
  const staged = [], applied = [], backups = [];
  try {
    for (const [file, data] of changes) {
      if (data === null) {
        if (fs.existsSync(file)) {
          const backup = createBackup(root, file);
          backups.push(backup);
          staged.push({ file, backup });
        }
        continue;
      }
      if (file !== buildFile && fs.existsSync(file) && fs.readFileSync(file).equals(Buffer.from(data))) continue;
      const backup = createBackup(root, file);
      if (backup) backups.push(backup);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + "." + randomUUID() + ".tmp";
      staged.push({ file, backup, tmp });
      fs.writeFileSync(tmp, data, { flag: "wx" });
    }
    for (const item of staged) {
      if (item.tmp) fs.renameSync(item.tmp, item.file);
      else fs.unlinkSync(item.file);
      applied.push(item);
    }
  } catch (error) {
    for (const { file, backup } of applied.reverse()) {
      if (backup) fs.copyFileSync(path.join(root, backup), file);
      else fs.unlinkSync(file);
    }
    throw error;
  } finally {
    for (const { tmp } of staged) if (tmp) fs.rmSync(tmp, { force: true });
  }
  return { changed: applied.length, backups };
}

