import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { writeJsonAtomic } from "../projectCache.js";
import { writeFileAtomicSync } from "../atomicFs.js";
import { inspectPackageBuffer } from "./yymps.js";

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function getGmaDataDir() {
  return process.env.GMA_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), "GMAssistant");
}

function vaultDir() {
  const dir = path.join(getGmaDataDir(), "packages");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function vaultIndexPath() {
  return path.join(vaultDir(), "vault.json");
}

function readIndex() {
  const file = vaultIndexPath();
  if (!fs.existsSync(file)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

function saveIndex(items) {
  writeJsonAtomic(vaultIndexPath(), { version: 1, items });
}

function safeVaultFileName(id) {
  const clean = String(id || "").replace(/[^A-Za-z0-9._-]/g, "");
  if (!clean || clean !== id) throw httpError(400, "유효하지 않은 보관함 패키지 ID입니다.");
  return `${clean}.yymps`;
}

export function listVaultPackages() {
  const dir = vaultDir();
  const items = readIndex();
  const valid = [];
  let pruned = false;
  for (const item of items) {
    if (!item?.id) { pruned = true; continue; }
    const abs = path.join(dir, `${item.id}.yymps`);
    if (!fs.existsSync(abs)) { pruned = true; continue; }
    valid.push(item);
  }
  if (pruned) saveIndex(valid);
  return valid.sort((a, b) => String(b.savedAt || "").localeCompare(String(a.savedAt || "")));
}

export function savePackageToVault(buffer, fileName = "package.yymps") {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const inspected = inspectPackageBuffer(buf, { fileName });
  const sha256 = createHash("sha256").update(buf).digest("hex");

  const dir = vaultDir();
  const items = listVaultPackages();

  // Deduplicate identical binary if already saved
  const duplicate = items.find((item) => item.sha256 === sha256);
  if (duplicate) {
    return { item: duplicate, deduplicated: true };
  }

  const baseSlug = String(inspected.metadata.package_id || "pkg")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .slice(0, 48);
  const verSlug = String(inspected.metadata.version || "1.0.0")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .slice(0, 24);
  const id = `${baseSlug}-${verSlug}-${randomUUID().slice(0, 8)}`;
  const destPath = path.join(dir, safeVaultFileName(id));

  writeFileAtomicSync(destPath, buf);

  const entry = {
    id,
    fileName: fileName.endsWith(".yymps") ? fileName : `${baseSlug}-${verSlug}.yymps`,
    packageId: inspected.metadata.package_id,
    displayName: inspected.metadata.display_name,
    version: inspected.metadata.version,
    publisher: inspected.metadata.publisher,
    description: inspected.metadata.description,
    ideVersion: inspected.metadata.ide_version,
    resourceCount: inspected.resources.length,
    includedFileCount: inspected.includedFiles.length,
    categories: [...new Set(inspected.resources.map((r) => r.category))].sort(),
    sizeBytes: buf.length,
    sha256,
    savedAt: new Date().toISOString()
  };

  saveIndex([entry, ...items]);
  return { item: entry, deduplicated: false };
}

export function readVaultPackage(id) {
  const items = listVaultPackages();
  const item = items.find((entry) => entry.id === id);
  if (!item) throw httpError(404, `보관함에서 패키지를 찾을 수 없습니다: ${id}`);
  const abs = path.join(vaultDir(), safeVaultFileName(id));
  if (!fs.existsSync(abs)) throw httpError(404, `보관함 파일이 존재하지 않습니다: ${id}`);
  return { item, buffer: fs.readFileSync(abs) };
}

export function deleteVaultPackage(id) {
  const items = listVaultPackages();
  const next = items.filter((entry) => entry.id !== id);
  if (next.length === items.length) {
    throw httpError(404, `보관함에서 패키지를 찾을 수 없습니다: ${id}`);
  }
  const abs = path.join(vaultDir(), safeVaultFileName(id));
  fs.rmSync(abs, { force: true });
  saveIndex(next);
  return { ok: true, id };
}
