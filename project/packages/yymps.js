import fs from "node:fs";
import path from "node:path";
import { createZip, isGzipBuffer, isZipBuffer, readTarGz, readZip, safeArchivePath } from "./archive.js";
import { commit } from "../backupManager.js";
import { parseGmJson, serializeGmYy } from "../gmYySchema.js";
import { missingSequenceVersion } from "../spriteIntegrity.js";

export const RESOURCE_TYPE_BY_CATEGORY = {
  sprites: "GMSprite",
  tilesets: "GMTileSet",
  sounds: "GMSound",
  fonts: "GMFont",
  animcurves: "GMAnimCurve",
  paths: "GMPath",
  particles: "GMParticleSystem",
  sequences: "GMSequence",
  shaders: "GMShader",
  scripts: "GMScript",
  timelines: "GMTimeline",
  objects: "GMObject",
  rooms: "GMRoom",
  extensions: "GMExtension",
  notes: "GMNotes"
};

export const RESOURCE_CATEGORIES = Object.keys(RESOURCE_TYPE_BY_CATEGORY);
const VALID_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const VALID_PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;
const VALID_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function normPosix(p) {
  return String(p || "").replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+/g, "/");
}

function stripJsonStringValue(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Collect direct resource references inside a parsed .yy JSON object.
 */
function extractYyDependencies(doc, selfPath) {
  const deps = new Set();
  const visit = (val, key = "", depth = 0) => {
    if (depth > 40 || !val || typeof val !== "object") return;
    if (Array.isArray(val)) {
      for (const item of val) visit(item, key, depth + 1);
      return;
    }
    if (typeof val.name === "string" && typeof val.path === "string" && key !== "parent" && key !== "propertyId") {
      const target = normPosix(val.path);
      const cat = target.split("/")[0];
      if (target !== selfPath && Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, cat) && target.endsWith(".yy")) {
        deps.add(`${cat}/${val.name}`);
      }
    }
    for (const [k, v] of Object.entries(val)) {
      if (v && typeof v === "object") visit(v, k, depth + 1);
    }
  };
  visit(doc);
  return [...deps];
}

function walkDirFiles(absDir, relPrefix, out = []) {
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name.endsWith(".tmp")) continue;
    const absChild = path.join(absDir, entry.name);
    const relChild = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkDirFiles(absChild, relChild, out);
    } else if (entry.isFile()) {
      const stat = fs.statSync(absChild);
      out.push({ absPath: absChild, relPath: relChild, size: stat.size, mtime: stat.mtime });
    }
  }
  return out;
}

/**
 * Scan current project's resources, folders, included files, and direct dependencies
 * so the user can pick assets to export into a .yymps local package.
 */
export function scanProjectExportables(projectRoot, yypPath, assertSafeProjectPath) {
  assertSafeProjectPath(yypPath);
  const rawYyp = fs.readFileSync(yypPath, "utf8");
  const parsed = parseGmJson(rawYyp);
  if (parsed?.resourceType !== "GMProject" || !Array.isArray(parsed.resources)) {
    throw httpError(400, "유효한 GameMaker .yyp 프로젝트가 아닙니다.");
  }

  const folders = (Array.isArray(parsed.Folders) ? parsed.Folders : [])
    .filter((f) => typeof f?.folderPath === "string")
    .map((f) => ({
      name: f.name || f["%Name"] || "",
      folderPath: normPosix(f.folderPath)
    }));

  const resources = [];
  for (const entry of parsed.resources) {
    const id = entry?.id;
    if (!id?.name || !id?.path) continue;
    const relPath = normPosix(id.path);
    const category = relPath.split("/")[0];
    if (!Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, category)) continue;
    const absYy = path.join(projectRoot, relPath);
    try { assertSafeProjectPath(absYy); } catch { continue; }
    if (!fs.existsSync(absYy)) continue;

    let yyDoc = null;
    try { yyDoc = parseGmJson(fs.readFileSync(absYy, "utf8")); } catch { continue; }
    const absDir = path.dirname(absYy);
    const dirRel = path.posix.dirname(relPath);
    const dirFiles = walkDirFiles(absDir, dirRel);
    const sizeBytes = dirFiles.reduce((sum, f) => sum + f.size, 0);
    const deps = extractYyDependencies(yyDoc, relPath);

    resources.push({
      key: `${category}/${id.name}`,
      category,
      name: id.name,
      path: relPath,
      resourceType: yyDoc.resourceType || RESOURCE_TYPE_BY_CATEGORY[category],
      parentFolder: normPosix(yyDoc.parent?.path || ""),
      fileCount: dirFiles.length,
      sizeBytes,
      deps
    });
  }

  resources.sort((a, b) =>
    a.category.localeCompare(b.category) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
  );

  // Scan IncludedFiles (datafiles)
  const includedFiles = [];
  const seenIncluded = new Set();
  const datafilesRoot = path.join(projectRoot, "datafiles");
  for (const inc of Array.isArray(parsed.IncludedFiles) ? parsed.IncludedFiles : []) {
    const fileName = stripJsonStringValue(inc?.name || inc?.["%Name"]);
    const filePath = normPosix(inc?.filePath || "datafiles");
    if (!fileName) continue;
    const rel = normPosix(filePath ? `${filePath}/${fileName}` : `datafiles/${fileName}`);
    const abs = path.join(projectRoot, rel);
    try { assertSafeProjectPath(abs); } catch { continue; }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    seenIncluded.add(rel.toLowerCase());
    includedFiles.push({
      key: rel,
      name: fileName,
      filePath,
      relPath: rel,
      sizeBytes: fs.statSync(abs).size,
      copyToMask: inc.CopyToMask ?? -1
    });
  }
  if (fs.existsSync(datafilesRoot) && fs.statSync(datafilesRoot).isDirectory()) {
    for (const file of walkDirFiles(datafilesRoot, "datafiles")) {
      if (seenIncluded.has(file.relPath.toLowerCase())) continue;
      const dir = path.posix.dirname(file.relPath);
      includedFiles.push({
        key: file.relPath,
        name: path.posix.basename(file.relPath),
        filePath: dir,
        relPath: file.relPath,
        sizeBytes: file.size,
        copyToMask: -1
      });
    }
  }
  includedFiles.sort((a, b) => a.relPath.localeCompare(b.relPath));

  return {
    projectName: parsed.name || parsed["%Name"] || path.parse(yypPath).name,
    ideVersion: parsed.MetaData?.IDEVersion || "2024.13.1.193",
    folders,
    resources,
    includedFiles
  };
}

function buildAncestorFolderPaths(folderPath) {
  const clean = normPosix(folderPath);
  if (!clean.startsWith("folders/") || !clean.endsWith(".yy")) return [];
  const inner = clean.slice("folders/".length, -".yy".length);
  const parts = inner.split("/").filter(Boolean);
  const result = [];
  for (let i = 0; i < parts.length; i++) {
    result.push(`folders/${parts.slice(0, i + 1).join("/")}.yy`);
  }
  return result;
}

function makeFolderObject(folderPath) {
  const clean = normPosix(folderPath);
  const inner = clean.slice("folders/".length, -".yy".length);
  const name = inner.split("/").filter(Boolean).pop() || "Folder";
  return {
    $GMFolder: "",
    "%Name": name,
    folderPath: clean,
    name,
    resourceType: "GMFolder",
    resourceVersion: "2.0"
  };
}

function defaultAudioGroup() {
  return {
    $GMAudioGroup: "v1",
    "%Name": "audiogroup_default",
    exportDir: "",
    name: "audiogroup_default",
    resourceType: "GMAudioGroup",
    resourceVersion: "2.0",
    targets: -1
  };
}

function defaultTextureGroup() {
  return {
    $GMTextureGroup: "",
    "%Name": "Default",
    autocrop: true,
    border: 2,
    compressFormat: "bz2",
    customOptions: "",
    directory: "",
    groupParent: null,
    isScaled: true,
    loadType: "default",
    mipsToGenerate: 0,
    name: "Default",
    resourceType: "GMTextureGroup",
    resourceVersion: "2.0",
    targets: -1
  };
}

function sanitizePackageFileBase(value) {
  const cleaned = String(value || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "");
  return cleaned || "gma_package";
}

function derivePackageId(displayName) {
  const slug = String(displayName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "custom_package";
  return `com.gma.${slug}`;
}

/**
 * Export selected project resources & included files into a GameMaker-compatible .yymps ZIP buffer.
 */
export function exportLocalPackage({
  projectRoot,
  yypPath,
  resourceOrderPath,
  assertSafeProjectPath,
  resources: selectedResourceKeys = [],
  includedFiles: selectedIncludedKeys = [],
  metadata = {}
}) {
  assertSafeProjectPath(yypPath);
  const rawYyp = fs.readFileSync(yypPath, "utf8");
  const parsedYyp = parseGmJson(rawYyp);
  if (parsedYyp?.resourceType !== "GMProject" || !Array.isArray(parsedYyp.resources)) {
    throw httpError(400, "유효한 GameMaker .yyp 프로젝트가 아닙니다.");
  }

  const displayName = stripJsonStringValue(metadata.display_name ?? metadata.displayName);
  if (!displayName || displayName.length > 120) {
    throw httpError(400, "패키지 표시 이름(display_name)을 1~120자 이내로 입력하세요.");
  }
  const packageId = stripJsonStringValue(metadata.package_id ?? metadata.packageId) || derivePackageId(displayName);
  if (!VALID_PACKAGE_ID.test(packageId)) {
    throw httpError(400, "Package ID는 영문/숫자로 시작하며 영문, 숫자, 점(.), 밑줄(_), 하이픈(-)만 사용할 수 있습니다.");
  }
  const version = stripJsonStringValue(metadata.version) || "1.0.0";
  if (!VALID_VERSION.test(version)) {
    throw httpError(400, "버전은 SemVer 형식(예: 1.0.0)으로 입력하세요.");
  }
  const publisher = stripJsonStringValue(metadata.publisher);
  const description = stripJsonStringValue(metadata.description);
  const ideVersion = stripJsonStringValue(metadata.ide_version ?? parsedYyp.MetaData?.IDEVersion) || "2024.13.1.193";

  const resourceKeySet = new Set(
    (Array.isArray(selectedResourceKeys) ? selectedResourceKeys : [])
      .map((item) => typeof item === "string" ? normPosix(item) : `${item?.category}/${item?.name}`)
      .filter(Boolean)
  );
  const includedKeySet = new Set(
    (Array.isArray(selectedIncludedKeys) ? selectedIncludedKeys : [])
      .map((item) => normPosix(item))
      .filter(Boolean)
  );

  if (!resourceKeySet.size && !includedKeySet.size) {
    throw httpError(400, "패키지에 포함할 에셋 또는 포함 파일을 1개 이상 선택하세요.");
  }

  const folderByPath = new Map();
  for (const f of Array.isArray(parsedYyp.Folders) ? parsedYyp.Folders : []) {
    if (typeof f?.folderPath === "string") {
      folderByPath.set(normPosix(f.folderPath).toLowerCase(), f);
    }
  }
  const audioGroupByName = new Map();
  for (const g of Array.isArray(parsedYyp.AudioGroups) ? parsedYyp.AudioGroups : []) {
    if (typeof g?.name === "string") audioGroupByName.set(g.name, g);
  }
  const textureGroupByName = new Map();
  for (const g of Array.isArray(parsedYyp.TextureGroups) ? parsedYyp.TextureGroups : []) {
    if (typeof g?.name === "string") textureGroupByName.set(g.name, g);
  }

  const zipEntries = [];
  const exportedResources = [];
  const exportedRooms = [];
  const neededFolders = new Map();
  const neededAudioGroups = new Map();
  const neededTextureGroups = new Map();

  neededAudioGroups.set("audiogroup_default", audioGroupByName.get("audiogroup_default") || defaultAudioGroup());
  neededTextureGroups.set("Default", textureGroupByName.get("Default") || defaultTextureGroup());

  const projectResourceByKey = new Map();
  for (const entry of parsedYyp.resources) {
    const id = entry?.id;
    if (!id?.name || !id?.path) continue;
    const relPath = normPosix(id.path);
    const category = relPath.split("/")[0];
    if (!Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, category)) continue;
    projectResourceByKey.set(`${category}/${id.name}`, { name: id.name, path: relPath, category });
  }

  for (const key of resourceKeySet) {
    const info = projectResourceByKey.get(key);
    if (!info) throw httpError(404, `프로젝트에서 리소스를 찾을 수 없습니다: ${key}`);
    const absYy = path.join(projectRoot, info.path);
    assertSafeProjectPath(absYy);
    if (!fs.existsSync(absYy)) throw httpError(404, `리소스 파일이 존재하지 않습니다: ${info.path}`);

    const yyDoc = parseGmJson(fs.readFileSync(absYy, "utf8"));
    const expectedType = RESOURCE_TYPE_BY_CATEGORY[info.category];
    if (yyDoc.resourceType !== expectedType) {
      throw httpError(400, `리소스 스키마 불일치(${info.path}): expected ${expectedType}, got ${yyDoc.resourceType}`);
    }

    const absDir = path.dirname(absYy);
    const relDir = path.posix.dirname(info.path);
    const files = walkDirFiles(absDir, relDir);
    for (const file of files) {
      assertSafeProjectPath(file.absPath);
      zipEntries.push({
        path: file.relPath,
        data: fs.readFileSync(file.absPath),
        mtime: file.mtime
      });
    }

    exportedResources.push({ id: { name: info.name, path: info.path } });
    if (info.category === "rooms") {
      exportedRooms.push({ roomId: { name: info.name, path: info.path } });
    }

    const parentPath = normPosix(yyDoc.parent?.path || "");
    for (const ancestor of buildAncestorFolderPaths(parentPath)) {
      const lower = ancestor.toLowerCase();
      if (!neededFolders.has(lower)) {
        neededFolders.set(lower, folderByPath.get(lower) || makeFolderObject(ancestor));
      }
    }

    if (yyDoc.textureGroupId?.name && textureGroupByName.has(yyDoc.textureGroupId.name)) {
      neededTextureGroups.set(yyDoc.textureGroupId.name, textureGroupByName.get(yyDoc.textureGroupId.name));
    }
    if (yyDoc.audioGroupId?.name && audioGroupByName.has(yyDoc.audioGroupId.name)) {
      neededAudioGroups.set(yyDoc.audioGroupId.name, audioGroupByName.get(yyDoc.audioGroupId.name));
    }
  }

  // Export selected IncludedFiles (datafiles)
  const existingIncludedMap = new Map();
  for (const inc of Array.isArray(parsedYyp.IncludedFiles) ? parsedYyp.IncludedFiles : []) {
    const fileName = stripJsonStringValue(inc?.name || inc?.["%Name"]);
    const filePath = normPosix(inc?.filePath || "datafiles");
    if (!fileName) continue;
    const rel = normPosix(`${filePath}/${fileName}`);
    existingIncludedMap.set(rel.toLowerCase(), inc);
  }

  const exportedIncluded = [];
  for (const rel of includedKeySet) {
    const clean = safeArchivePath(rel);
    if (!clean || !clean.startsWith("datafiles/")) {
      throw httpError(400, `포함 파일 경로는 datafiles/ 아래여야 합니다: ${rel}`);
    }
    const abs = path.join(projectRoot, clean);
    assertSafeProjectPath(abs);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw httpError(404, `포함 파일을 찾을 수 없습니다: ${clean}`);
    }
    const stat = fs.statSync(abs);
    zipEntries.push({ path: clean, data: fs.readFileSync(abs), mtime: stat.mtime });

    const existingInc = existingIncludedMap.get(clean.toLowerCase());
    const fileName = path.posix.basename(clean);
    const filePath = path.posix.dirname(clean);
    exportedIncluded.push(existingInc || {
      $GMIncludedFile: "",
      "%Name": fileName,
      CopyToMask: -1,
      filePath,
      name: fileName,
      resourceType: "GMIncludedFile",
      resourceVersion: "2.0"
    });
  }

  const safeBase = sanitizePackageFileBase(packageId);
  const miniYyp = {
    $GMProject: "v1",
    "%Name": safeBase,
    AudioGroups: [...neededAudioGroups.values()],
    configs: { children: [], name: "Default" },
    defaultScriptType: parsedYyp.defaultScriptType ?? 1,
    Folders: [...neededFolders.values()],
    ForcedPrefabProjectReferences: [],
    IncludedFiles: exportedIncluded,
    isEcma: false,
    LibraryEmitters: [],
    MetaData: { IDEVersion: ideVersion },
    name: safeBase,
    resources: exportedResources,
    resourceType: "GMProject",
    resourceVersion: "2.0",
    RoomOrderNodes: exportedRooms,
    templateType: null,
    TextureGroups: [...neededTextureGroups.values()]
  };

  // Official GameMaker .yymps metadata.json
  const metadataJson = {
    package_id: packageId,
    display_name: displayName,
    version,
    package_type: "asset",
    ide_version: ideVersion,
    ...(publisher ? { publisher } : {}),
    ...(description ? { description } : {})
  };

  // Filtered .resource_order
  let folderOrders = [];
  let resourceOrders = [];
  if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
    try {
      const parsedOrder = parseGmJson(fs.readFileSync(resourceOrderPath, "utf8"));
      const exportedPathSet = new Set(exportedResources.map((r) => r.id.path.toLowerCase()));
      folderOrders = (Array.isArray(parsedOrder.FolderOrderSettings) ? parsedOrder.FolderOrderSettings : [])
        .filter((f) => typeof f?.path === "string" && neededFolders.has(normPosix(f.path).toLowerCase()));
      resourceOrders = (Array.isArray(parsedOrder.ResourceOrderSettings) ? parsedOrder.ResourceOrderSettings : [])
        .filter((r) => typeof r?.path === "string" && exportedPathSet.has(normPosix(r.path).toLowerCase()));
    } catch {
      // Optional file
    }
  }
  const miniOrder = {
    FolderOrderSettings: folderOrders,
    ResourceOrderSettings: resourceOrders
  };

  const allEntries = [
    { path: "metadata.json", data: JSON.stringify(metadataJson, null, 2) + "\n" },
    { path: `${safeBase}.yyp`, data: JSON.stringify(miniYyp, null, 2) + "\n" },
    { path: `${safeBase}.resource_order`, data: JSON.stringify(miniOrder, null, 2) + "\n" },
    ...zipEntries
  ];

  const buffer = createZip(allEntries);

  // Strict round-trip self-verification before returning
  const verified = readZip(buffer);
  if (!verified.has("metadata.json") || !verified.has(`${safeBase}.yyp`)) {
    throw httpError(500, "생성된 .yymps 패키지 무결성 검증에 실패했습니다.");
  }
  const reparsedMeta = parseGmJson(verified.get("metadata.json").toString("utf8"));
  const reparsedYyp = parseGmJson(verified.get(`${safeBase}.yyp`).toString("utf8"));
  if (reparsedMeta.package_id !== packageId || reparsedYyp.resources.length !== exportedResources.length) {
    throw httpError(500, "생성된 .yymps 패키지 스키마 왕복 검증에 실패했습니다.");
  }

  return {
    buffer,
    fileName: `${safeBase}-${version}.yymps`,
    metadata: metadataJson,
    resourceCount: exportedResources.length,
    includedFileCount: exportedIncluded.length,
    totalFiles: allEntries.length,
    sizeBytes: buffer.length
  };
}

/**
 * Unpack an archive buffer (.yymps ZIP or .tgz TAR.GZ) into a normalized Map<relPath, Buffer>.
 * If a .tgz wraps an inner .yymps file, unwraps that .yymps while keeping outer package.json metadata.
 */
export function unpackPackageArchive(buffer, fileName = "package.yymps") {
  let files;
  let outerPackageJson = null;

  if (isZipBuffer(buffer)) {
    files = readZip(buffer);
  } else if (isGzipBuffer(buffer) || /\.t(?:ar\.)?gz$|\.tgz$|\.tar$/i.test(fileName)) {
    files = readTarGz(buffer, { stripPackagePrefix: true });
    if (files.has("package.json")) {
      try { outerPackageJson = JSON.parse(files.get("package.json").toString("utf8")); } catch { /* ignore */ }
    }
    // Check if the GMPM tarball wraps a .yymps payload
    const innerYymps = [...files.keys()].find((k) => /\.yymps$/i.test(k));
    if (innerYymps && ![...files.keys()].some((k) => k.endsWith(".yyp"))) {
      files = readZip(files.get(innerYymps));
    }
  } else {
    throw httpError(400, "지원하지 않는 패키지 형식입니다. .yymps(ZIP) 또는 .tgz 파일을 사용하세요.");
  }

  // Strip optional single wrapper directory or assets/ prefix if metadata.json / *.yyp lives inside it
  const keys = [...files.keys()];
  let prefix = "";
  const rootMeta = keys.find((k) => k === "metadata.json" || k.endsWith(".yyp"));
  if (!rootMeta && keys.length > 0) {
    const firstSegs = new Set(keys.map((k) => k.split("/")[0]));
    if (firstSegs.size === 1) {
      const candidate = [...firstSegs][0] + "/";
      const hasInnerRoot = keys.some((k) => {
        const sub = k.slice(candidate.length);
        return sub === "metadata.json" || sub.endsWith(".yyp") || Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, sub.split("/")[0]);
      });
      if (hasInnerRoot) prefix = candidate;
    }
  }
  if (prefix) {
    const stripped = new Map();
    for (const [k, v] of files) {
      if (k.startsWith(prefix)) {
        const next = k.slice(prefix.length);
        if (next) stripped.set(next, v);
      }
    }
    files = stripped;
  }

  // Handle legacy assets/ folder layout where resources live under assets/<category>/...
  const hasRootResources = [...files.keys()].some((k) => Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, k.split("/")[0]));
  const hasAssetsSubfolder = !hasRootResources && [...files.keys()].some((k) =>
    k.startsWith("assets/") && Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, k.split("/")[1])
  );
  if (hasAssetsSubfolder) {
    const promoted = new Map();
    for (const [k, v] of files) {
      if (k.startsWith("assets/")) promoted.set(k.slice("assets/".length), v);
      else promoted.set(k, v);
    }
    files = promoted;
  }

  return { files, outerPackageJson };
}

function suggestUniqueName(baseName, takenLowerSet) {
  const clean = VALID_IDENTIFIER.test(baseName) ? baseName : baseName.replace(/[^A-Za-z0-9_]/g, "_").replace(/^[^A-Za-z_]/, "_");
  for (let i = 2; i < 10000; i++) {
    const candidate = `${clean}_${i}`.slice(0, 127);
    if (!takenLowerSet.has(candidate.toLowerCase())) return candidate;
  }
  return `${clean}_${Date.now()}`.slice(0, 127);
}

/**
 * Read a directory on disk into Map<relPath, Buffer> (for inspecting/importing installed GMPM prefabs).
 */
export function readPackageDirectoryAsMap(absDir) {
  const files = new Map();
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw httpError(404, `패키지 디렉터리를 찾을 수 없습니다: ${absDir}`);
  }
  const list = walkDirFiles(absDir, "");
  let outerPackageJson = null;
  for (const item of list) {
    const buf = fs.readFileSync(item.absPath);
    files.set(item.relPath, buf);
    if (item.relPath === "package.json") {
      try { outerPackageJson = JSON.parse(buf.toString("utf8")); } catch { /* ignore */ }
    }
  }
  const innerYymps = [...files.keys()].find((k) => /\.yymps$/i.test(k));
  if (innerYymps && ![...files.keys()].some((k) => k.endsWith(".yyp"))) {
    return { files: readZip(files.get(innerYymps)), outerPackageJson };
  }
  return { files, outerPackageJson };
}

/**
 * Inspect unpacked package files and compare against the target project.
 */
export function inspectPackageFiles(files, { fileName = "package.yymps", outerPackageJson = null, projectRoot = null, yypPath = null } = {}) {
  const warnings = [];
  let meta = {};
  if (files.has("metadata.json")) {
    try {
      meta = parseGmJson(files.get("metadata.json").toString("utf8"));
    } catch {
      warnings.push("metadata.json을 파싱할 수 없어 기본 메타데이터를 사용합니다.");
    }
  }

  let embeddedYyp = null;
  let embeddedYypName = null;
  const rootYypKey = [...files.keys()].find((k) => !k.includes("/") && k.endsWith(".yyp"));
  if (rootYypKey) {
    embeddedYypName = rootYypKey;
    try {
      embeddedYyp = parseGmJson(files.get(rootYypKey).toString("utf8"));
    } catch {
      warnings.push(`${rootYypKey} 파일을 파싱할 수 없습니다.`);
    }
  }

  // Target project lookup for conflict & group validation
  const targetResourceLower = new Set();
  const targetIncludedLower = new Set();
  const targetTextureGroups = new Set(["Default"]);
  const targetAudioGroups = new Set(["audiogroup_default"]);
  if (projectRoot && yypPath && fs.existsSync(yypPath)) {
    try {
      const targetYyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
      for (const r of Array.isArray(targetYyp.resources) ? targetYyp.resources : []) {
        if (r?.id?.name) targetResourceLower.add(String(r.id.name).toLowerCase());
      }
      for (const inc of Array.isArray(targetYyp.IncludedFiles) ? targetYyp.IncludedFiles : []) {
        if (inc?.name) {
          const p = normPosix(`${inc.filePath || "datafiles"}/${inc.name}`);
          targetIncludedLower.add(p.toLowerCase());
        }
      }
      if (Array.isArray(targetYyp.TextureGroups) && targetYyp.TextureGroups.length) {
        targetTextureGroups.clear();
        for (const g of targetYyp.TextureGroups) if (g?.name) targetTextureGroups.add(g.name);
      }
      if (Array.isArray(targetYyp.AudioGroups) && targetYyp.AudioGroups.length) {
        targetAudioGroups.clear();
        for (const g of targetYyp.AudioGroups) if (g?.name) targetAudioGroups.add(g.name);
      }
    } catch {
      warnings.push("현재 프로젝트 .yyp를 읽지 못해 충돌 검사가 제한됩니다.");
    }
  }

  // Collect all resources from archive
  const discoveredByKey = new Map();
  const addDiscovered = (category, name, yyPath) => {
    const key = `${category}/${name}`;
    if (discoveredByKey.has(key)) return;
    if (!files.has(yyPath)) return;
    const prefix = `${category}/${name}/`;
    const companionFiles = [...files.keys()].filter((k) => k.startsWith(prefix));
    const sizeBytes = companionFiles.reduce((sum, k) => sum + files.get(k).length, 0);

    let yyDoc = null;
    const itemWarnings = [];
    try {
      yyDoc = parseGmJson(files.get(yyPath).toString("utf8"));
    } catch {
      itemWarnings.push(".yy JSON 파싱 실패");
    }
    const expectedType = RESOURCE_TYPE_BY_CATEGORY[category];
    if (yyDoc && yyDoc.resourceType !== expectedType) {
      itemWarnings.push(`예상 타입(${expectedType})과 다름(${yyDoc.resourceType})`);
    }
    if (yyDoc && yyDoc.resourceVersion && yyDoc.resourceVersion !== "2.0") {
      itemWarnings.push(`구버전 resourceVersion(${yyDoc.resourceVersion})`);
    }
    if (yyDoc && category === "sprites" && missingSequenceVersion(yyDoc)) {
      itemWarnings.push("스프라이트 내부 GMSequence 버전 누락");
    }

    const textureGroup = yyDoc?.textureGroupId?.name || null;
    const audioGroup = yyDoc?.audioGroupId?.name || null;
    if (textureGroup && !targetTextureGroups.has(textureGroup)) {
      itemWarnings.push(`Texture Group "${textureGroup}" 없음 → Default로 보정`);
    }
    if (audioGroup && !targetAudioGroups.has(audioGroup)) {
      itemWarnings.push(`Audio Group "${audioGroup}" 없음 → audiogroup_default로 보정`);
    }

    const dirExists = Boolean(projectRoot && fs.existsSync(path.join(projectRoot, category, name)));
    const conflict = targetResourceLower.has(name.toLowerCase()) || dirExists;
    const suggestedRename = conflict ? suggestUniqueName(name, targetResourceLower) : null;

    discoveredByKey.set(key, {
      key,
      category,
      name,
      path: yyPath,
      resourceType: yyDoc?.resourceType || expectedType,
      resourceVersion: yyDoc?.resourceVersion || null,
      parentFolder: normPosix(yyDoc?.parent?.path || ""),
      fileCount: companionFiles.length,
      sizeBytes,
      deps: yyDoc ? extractYyDependencies(yyDoc, yyPath) : [],
      textureGroup,
      audioGroup,
      conflict,
      suggestedRename,
      valid: Boolean(yyDoc && yyDoc.resourceType === expectedType),
      warnings: itemWarnings
    });
  };

  // 1) From embedded .yyp resources
  if (Array.isArray(embeddedYyp?.resources)) {
    for (const r of embeddedYyp.resources) {
      const name = r?.id?.name;
      const rel = normPosix(r?.id?.path);
      const cat = rel.split("/")[0];
      if (name && Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, cat)) {
        addDiscovered(cat, name, rel);
      }
    }
  }
  // 2) Scan archive paths for any <category>/<name>/<name>.yy not listed in .yyp
  for (const rel of files.keys()) {
    const parts = rel.split("/");
    if (parts.length === 3 && Object.hasOwn(RESOURCE_TYPE_BY_CATEGORY, parts[0]) && parts[2] === `${parts[1]}.yy`) {
      addDiscovered(parts[0], parts[1], rel);
    }
  }

  const resources = [...discoveredByKey.values()].sort((a, b) =>
    a.category.localeCompare(b.category) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
  );

  // Discover IncludedFiles (datafiles/...)
  const includedByKey = new Map();
  for (const rel of files.keys()) {
    if (!rel.startsWith("datafiles/")) continue;
    const existsOnDisk = Boolean(projectRoot && fs.existsSync(path.join(projectRoot, rel)));
    const conflict = targetIncludedLower.has(rel.toLowerCase()) || existsOnDisk;
    includedByKey.set(rel, {
      key: rel,
      relPath: rel,
      name: path.posix.basename(rel),
      filePath: path.posix.dirname(rel),
      sizeBytes: files.get(rel).length,
      conflict
    });
  }
  const includedFiles = [...includedByKey.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));

  const folders = (Array.isArray(embeddedYyp?.Folders) ? embeddedYyp.Folders : [])
    .filter((f) => typeof f?.folderPath === "string")
    .map((f) => ({ name: f.name || f["%Name"] || "", folderPath: normPosix(f.folderPath) }));

  const fallbackName = path.parse(fileName).name;
  const normalizedMeta = {
    package_id: stripJsonStringValue(meta.package_id || outerPackageJson?.name) || derivePackageId(fallbackName),
    display_name: stripJsonStringValue(meta.display_name || outerPackageJson?.gm?.displayName || meta.name || outerPackageJson?.name) || fallbackName,
    version: stripJsonStringValue(meta.version || outerPackageJson?.version) || "1.0.0",
    package_type: stripJsonStringValue(meta.package_type || meta.type) || "asset",
    ide_version: stripJsonStringValue(meta.ide_version || meta.gameMakerVersion || embeddedYyp?.MetaData?.IDEVersion) || "",
    publisher: stripJsonStringValue(meta.publisher || meta.author || (typeof outerPackageJson?.author === "string" ? outerPackageJson.author : outerPackageJson?.author?.name)) || "",
    description: stripJsonStringValue(meta.description || outerPackageJson?.description) || ""
  };

  return {
    fileName,
    embeddedYypName,
    metadata: normalizedMeta,
    folders,
    resources,
    includedFiles,
    conflictCount: resources.filter((r) => r.conflict).length + includedFiles.filter((f) => f.conflict).length,
    warnings
  };
}

export function inspectPackageBuffer(buffer, options = {}) {
  const { files, outerPackageJson } = unpackPackageArchive(buffer, options.fileName);
  return inspectPackageFiles(files, { ...options, outerPackageJson });
}

function replaceGroupReferenceInText(rawText, key, targetGroupName, groupPathPrefix) {
  const ref = { name: targetGroupName, path: `${groupPathPrefix}/${targetGroupName}` };
  const pattern = new RegExp(`"${key}"\\s*:\\s*(?:null|\\{[^{}]*\\})`);
  if (!pattern.test(rawText)) return rawText;
  const updated = rawText.replace(
    pattern,
    `"${key}":{\n    "name":"${targetGroupName}",\n    "path":"${groupPathPrefix}/${targetGroupName}",\n  }`
  );
  // Verify semantic integrity
  const before = parseGmJson(rawText);
  const after = parseGmJson(updated);
  if (JSON.stringify({ ...before, [key]: ref }) !== JSON.stringify(after)) {
    // Fallback to clean JSON rewrite preserving 64-bit masks only if regex couldn't safely replace
    return serializeGmYy({ ...before, [key]: ref });
  }
  return updated;
}

function applyRenamesToYyDocument(doc, selfCategory, oldName, newName, renameMap) {
  const cloned = structuredClone(doc);
  if (oldName !== newName) {
    cloned.name = newName;
    cloned["%Name"] = newName;
    if (selfCategory === "sprites" && cloned.sequence && typeof cloned.sequence === "object") {
      cloned.sequence.name = newName;
      cloned.sequence["%Name"] = newName;
    }
    if (selfCategory === "sounds" && typeof cloned.soundFile === "string") {
      const ext = path.posix.extname(cloned.soundFile);
      if (cloned.soundFile === `${oldName}${ext}`) {
        cloned.soundFile = `${newName}${ext}`;
      }
    }
    if (selfCategory === "rooms" && typeof cloned.creationCodeFile === "string" && cloned.creationCodeFile) {
      const normalized = normPosix(cloned.creationCodeFile);
      if (normalized.toLowerCase() === `rooms/${oldName}/RoomCreationCode.gml`.toLowerCase()) {
        cloned.creationCodeFile = `rooms/${newName}/RoomCreationCode.gml`;
      }
    }
  }
  // Rewrite cross-references pointing to any renamed resource in this import batch
  if (renameMap.size > 0) {
    const visit = (val) => {
      if (!val || typeof val !== "object") return;
      if (Array.isArray(val)) {
        for (const item of val) visit(item);
        return;
      }
      if (typeof val.name === "string" && typeof val.path === "string") {
        const cleanPath = normPosix(val.path);
        const mapped = renameMap.get(cleanPath);
        if (mapped) {
          // Only rewrite `name` when it refers to the resource itself.
          // Preserve distinct member names such as room instanceCreationOrder names,
          // sprite frame keyframe GUIDs, and overriddenProperties[].propertyId names.
          if (val.name === mapped.oldName) {
            val.name = mapped.newName;
          }
          val.path = mapped.newPath;
        }
      }
      for (const child of Object.values(val)) {
        if (child && typeof child === "object") visit(child);
      }
    };
    visit(cloned);
  }
  return cloned;
}

function remapFolderPath(parentPath, targetFolderPrefix) {
  const cleanPrefix = normPosix(targetFolderPrefix).replace(/^folders\/+/i, "").replace(/\.yy$/i, "").replace(/^\/+|\/+$/g, "");
  if (!cleanPrefix) return normPosix(parentPath);
  const clean = normPosix(parentPath);
  if (clean.startsWith("folders/") && clean.endsWith(".yy")) {
    const inner = clean.slice("folders/".length, -".yy".length);
    return `folders/${cleanPrefix}/${inner}.yy`;
  }
  return `folders/${cleanPrefix}.yy`;
}

function updateResourceOrderText(rawOrderText, addedFolders, addedResources) {
  let parsed;
  try {
    parsed = rawOrderText ? parseGmJson(rawOrderText) : {};
  } catch {
    return null;
  }
  const folderList = Array.isArray(parsed.FolderOrderSettings) ? [...parsed.FolderOrderSettings] : [];
  const resourceList = Array.isArray(parsed.ResourceOrderSettings) ? [...parsed.ResourceOrderSettings] : [];
  const existingFolders = new Set(folderList.map((f) => normPosix(f?.path).toLowerCase()));
  const existingResources = new Set(resourceList.map((r) => normPosix(r?.path).toLowerCase()));

  let changed = false;
  let maxFolderOrder = folderList.reduce((m, f) => Math.max(m, Number(f?.order) || 0), 0);
  for (const folder of addedFolders) {
    const p = normPosix(folder.folderPath);
    if (existingFolders.has(p.toLowerCase())) continue;
    existingFolders.add(p.toLowerCase());
    maxFolderOrder += 1;
    folderList.push({ name: folder.name, order: maxFolderOrder, path: p });
    changed = true;
  }
  let maxResOrder = resourceList.reduce((m, r) => Math.max(m, Number(r?.order) || 0), 0);
  for (const res of addedResources) {
    const p = normPosix(res.path);
    if (existingResources.has(p.toLowerCase())) continue;
    existingResources.add(p.toLowerCase());
    maxResOrder += 1;
    resourceList.push({ name: res.name, order: maxResOrder, path: p });
    changed = true;
  }
  if (!changed) return null;
  return JSON.stringify({
    ...parsed,
    FolderOrderSettings: folderList,
    ResourceOrderSettings: resourceList
  }, null, 2) + "\n";
}

function assertYypRoundTrip(rawBefore, rawAfter, expectedOverrides) {
  const before = parseGmJson(rawBefore);
  const after = parseGmJson(rawAfter);
  const expected = { ...before, ...expectedOverrides };
  if (JSON.stringify(expected) !== JSON.stringify(after)) {
    throw httpError(409, ".yyp 원본 구조를 무손실로 보존할 수 없어 가져오기를 중단했습니다.");
  }
}

/**
 * Safely import selected resources & included files from a package Map<relPath, Buffer>
 * into the active GameMaker project with atomic backup/rollback.
 */
export function importPackageFilesIntoProject({
  projectRoot,
  yypPath,
  resourceOrderPath,
  assertSafeProjectPath,
  gmCli,
  files,
  fileName = "package.yymps",
  outerPackageJson = null,
  selectedResources = null,
  selectedIncludedFiles = null,
  conflictPolicy = "skip",
  itemPolicies = {},
  remapMissingGroups = true,
  targetFolderPrefix = ""
}) {
  assertSafeProjectPath(yypPath);
  if (!["skip", "overwrite", "rename"].includes(conflictPolicy)) {
    throw httpError(400, `지원하지 않는 충돌 정책입니다: ${conflictPolicy}`);
  }

  const inspection = inspectPackageFiles(files, { fileName, outerPackageJson, projectRoot, yypPath });
  const rawYyp = fs.readFileSync(yypPath, "utf8");
  const parsedYyp = parseGmJson(rawYyp);
  if (parsedYyp?.resourceType !== "GMProject" || !Array.isArray(parsedYyp.resources)) {
    throw httpError(400, "유효한 GameMaker .yyp 프로젝트가 아닙니다.");
  }

  const targetTextureGroups = Array.isArray(parsedYyp.TextureGroups) && parsedYyp.TextureGroups.length
    ? parsedYyp.TextureGroups.map((g) => g.name).filter(Boolean)
    : ["Default"];
  const defaultTexGroup = targetTextureGroups.includes("Default") ? "Default" : targetTextureGroups[0];

  const targetAudioGroups = Array.isArray(parsedYyp.AudioGroups) && parsedYyp.AudioGroups.length
    ? parsedYyp.AudioGroups.map((g) => g.name).filter(Boolean)
    : ["audiogroup_default"];
  const defaultAudGroup = targetAudioGroups.includes("audiogroup_default") ? "audiogroup_default" : targetAudioGroups[0];

  const selectedResSet = Array.isArray(selectedResources)
    ? new Set(selectedResources.map(normPosix))
    : null;
  const selectedIncSet = Array.isArray(selectedIncludedFiles)
    ? new Set(selectedIncludedFiles.map(normPosix))
    : null;

  const takenNamesLower = new Set(
    parsedYyp.resources.map((r) => String(r?.id?.name || "").toLowerCase()).filter(Boolean)
  );

  // Plan phase: decide action and final name for each selected resource
  const plan = [];
  const renameMap = new Map(); // oldPath -> { newName, newPath }
  const skipped = [];
  const warnings = [];

  for (const res of inspection.resources) {
    if (selectedResSet && !selectedResSet.has(res.key)) continue;
    if (!res.valid) {
      warnings.push(`스키마가 올바르지 않아 건너뜀: ${res.key}`);
      skipped.push({ key: res.key, reason: "invalid-schema" });
      continue;
    }

    const override = itemPolicies?.[res.key] || {};
    const action = res.conflict
      ? (["skip", "overwrite", "rename"].includes(override.action) ? override.action : conflictPolicy)
      : "import";

    if (action === "skip") {
      skipped.push({ key: res.key, reason: "conflict-skip" });
      continue;
    }

    let finalName = res.name;
    if (action === "rename") {
      const requested = stripJsonStringValue(override.newName) || suggestUniqueName(res.name, takenNamesLower);
      if (!VALID_IDENTIFIER.test(requested)) {
        throw httpError(400, `유효하지 않은 리소스 이름입니다: ${requested}`);
      }
      if (takenNamesLower.has(requested.toLowerCase())) {
        throw httpError(409, `변경하려는 이름 "${requested}"이(가) 이미 프로젝트에 존재합니다.`);
      }
      finalName = requested;
    }
    takenNamesLower.add(finalName.toLowerCase());

    const finalPath = `${res.category}/${finalName}/${finalName}.yy`;
    if (finalName !== res.name) {
      renameMap.set(res.path, { oldName: res.name, newName: finalName, newPath: finalPath });
    }
    plan.push({ res, action, finalName, finalPath });
  }

  // Build file change map (all binary + text files + .yyp + .resource_order)
  const changes = new Map();
  const nextResources = [...parsedYyp.resources];
  const resourceIndexByLower = new Map();
  nextResources.forEach((r, idx) => {
    if (r?.id?.name) resourceIndexByLower.set(String(r.id.name).toLowerCase(), idx);
  });

  const nextFolders = Array.isArray(parsedYyp.Folders) ? [...parsedYyp.Folders] : [];
  const folderByPathLower = new Map(
    nextFolders.filter((f) => typeof f?.folderPath === "string").map((f) => [normPosix(f.folderPath).toLowerCase(), f])
  );
  const embeddedFolderByPathLower = new Map();
  for (const f of inspection.folders) {
    embeddedFolderByPathLower.set(f.folderPath.toLowerCase(), makeFolderObject(f.folderPath));
  }
  const addedFolders = [];

  const nextRooms = Array.isArray(parsedYyp.RoomOrderNodes) ? [...parsedYyp.RoomOrderNodes] : [];
  const existingRoomLower = new Set(nextRooms.map((r) => String(r?.roomId?.name || "").toLowerCase()));

  const imported = [];
  const overwritten = [];
  const renamed = [];
  const remappedGroups = [];
  const addedResourceEntries = [];

  for (const item of plan) {
    const { res, action, finalName, finalPath } = item;
    const srcPrefix = `${res.category}/${res.name}/`;
    const destDirRel = `${res.category}/${finalName}`;
    const destDirAbs = path.join(projectRoot, destDirRel);
    assertSafeProjectPath(destDirAbs);

    // If overwriting, mark removed stale files inside target dir? Keep safe by overwriting matching files.
    const companionEntries = [...files.entries()].filter(([rel]) => rel.startsWith(srcPrefix));

    for (const [srcRel, buf] of companionEntries) {
      const innerRel = srcRel.slice(srcPrefix.length);
      let destInner = innerRel;
      const isMainYy = innerRel === `${res.name}.yy`;

      if (finalName !== res.name) {
        if (isMainYy) {
          destInner = `${finalName}.yy`;
        } else if (res.category === "scripts" && innerRel === `${res.name}.gml`) {
          destInner = `${finalName}.gml`;
        } else if (res.category === "shaders" && (innerRel === `${res.name}.vsh` || innerRel === `${res.name}.fsh`)) {
          destInner = `${finalName}${path.posix.extname(innerRel)}`;
        } else if (res.category === "fonts" && innerRel === `${res.name}.png`) {
          destInner = `${finalName}.png`;
        } else if (res.category === "notes" && innerRel === `${res.name}.txt`) {
          destInner = `${finalName}.txt`;
        } else if (res.category === "sounds" && innerRel.startsWith(`${res.name}.`) && !innerRel.endsWith(".yy")) {
          destInner = `${finalName}${path.posix.extname(innerRel)}`;
        }
      }

      const destAbs = path.join(projectRoot, destDirRel, destInner);
      assertSafeProjectPath(destAbs);

      if (isMainYy) {
        let rawYyText = buf.toString("utf8");
        let parsedYy = parseGmJson(rawYyText);
        let needsJsonRewrite = false;

        if (finalName !== res.name || renameMap.size > 0) {
          parsedYy = applyRenamesToYyDocument(parsedYy, res.category, res.name, finalName, renameMap);
          needsJsonRewrite = true;
        }

        // Remap folder if targetFolderPrefix specified
        const origParentPath = normPosix(parsedYy.parent?.path || "");
        const finalParentPath = remapFolderPath(origParentPath, targetFolderPrefix);
        if (finalParentPath && finalParentPath !== origParentPath) {
          const folderName = finalParentPath.slice("folders/".length, -".yy".length).split("/").pop();
          parsedYy.parent = { name: folderName, path: finalParentPath };
          needsJsonRewrite = true;
        }

        // Ensure ancestor folders exist in target .yyp
        for (const ancestor of buildAncestorFolderPaths(finalParentPath)) {
          const lower = ancestor.toLowerCase();
          if (!folderByPathLower.has(lower)) {
            const folderObj = embeddedFolderByPathLower.get(lower) || makeFolderObject(ancestor);
            folderByPathLower.set(lower, folderObj);
            nextFolders.push(folderObj);
            addedFolders.push(folderObj);
          }
        }

        // Group remapping when missing in target project
        if (remapMissingGroups) {
          const texName = parsedYy.textureGroupId?.name;
          if (texName && !targetTextureGroups.includes(texName)) {
            remappedGroups.push({ resource: `${res.category}/${finalName}`, field: "textureGroupId", from: texName, to: defaultTexGroup });
            if (needsJsonRewrite) {
              parsedYy.textureGroupId = { name: defaultTexGroup, path: `texturegroups/${defaultTexGroup}` };
            } else {
              rawYyText = replaceGroupReferenceInText(rawYyText, "textureGroupId", defaultTexGroup, "texturegroups");
            }
          }
          const audName = parsedYy.audioGroupId?.name;
          if (audName && !targetAudioGroups.includes(audName)) {
            remappedGroups.push({ resource: `${res.category}/${finalName}`, field: "audioGroupId", from: audName, to: defaultAudGroup });
            if (needsJsonRewrite) {
              parsedYy.audioGroupId = { name: defaultAudGroup, path: `audiogroups/${defaultAudGroup}` };
            } else {
              rawYyText = replaceGroupReferenceInText(rawYyText, "audioGroupId", defaultAudGroup, "audiogroups");
            }
          }
        }

        const finalYyText = needsJsonRewrite ? serializeGmYy(parsedYy) : rawYyText;
        // Final verification that output .yy is valid GameMaker JSON
        const checkDoc = parseGmJson(finalYyText);
        if (checkDoc.name !== finalName || checkDoc.resourceType !== RESOURCE_TYPE_BY_CATEGORY[res.category]) {
          throw httpError(500, `가져온 .yy 스키마 검증 실패: ${finalPath}`);
        }
        changes.set(destAbs, finalYyText);
      } else {
        changes.set(destAbs, buf);
      }
    }

    const resEntry = { id: { name: finalName, path: finalPath } };
    const existingIdx = resourceIndexByLower.get(finalName.toLowerCase());
    if (existingIdx !== undefined) {
      nextResources[existingIdx] = resEntry;
    } else {
      resourceIndexByLower.set(finalName.toLowerCase(), nextResources.length);
      nextResources.push(resEntry);
    }
    addedResourceEntries.push({ name: finalName, path: finalPath });

    if (res.category === "rooms" && !existingRoomLower.has(finalName.toLowerCase())) {
      existingRoomLower.add(finalName.toLowerCase());
      nextRooms.push({ roomId: { name: finalName, path: finalPath } });
    }

    if (action === "overwrite") overwritten.push(`${res.category}/${finalName}`);
    else if (action === "rename") renamed.push({ from: res.key, to: `${res.category}/${finalName}` });
    else imported.push(`${res.category}/${finalName}`);
  }

  // Handle IncludedFiles (datafiles)
  const nextIncluded = Array.isArray(parsedYyp.IncludedFiles) ? [...parsedYyp.IncludedFiles] : [];
  const existingIncLower = new Map();
  nextIncluded.forEach((inc, idx) => {
    if (inc?.name) {
      const rel = normPosix(`${inc.filePath || "datafiles"}/${inc.name}`);
      existingIncLower.set(rel.toLowerCase(), idx);
    }
  });
  const importedIncluded = [];
  for (const inc of inspection.includedFiles) {
    if (selectedIncSet && !selectedIncSet.has(inc.key)) continue;
    const override = itemPolicies?.[inc.key] || {};
    const action = inc.conflict
      ? (["skip", "overwrite", "rename"].includes(override.action) ? override.action : conflictPolicy)
      : "import";
    if (action === "skip") {
      skipped.push({ key: inc.key, reason: "conflict-skip" });
      continue;
    }

    let destRel = inc.relPath;
    if (action === "rename") {
      const ext = path.posix.extname(inc.name);
      const stem = path.posix.basename(inc.name, ext);
      let idx = 2;
      while (idx < 1000) {
        const candidate = normPosix(`${inc.filePath}/${stem}_${idx}${ext}`);
        if (!existingIncLower.has(candidate.toLowerCase()) && !fs.existsSync(path.join(projectRoot, candidate))) {
          destRel = candidate;
          break;
        }
        idx += 1;
      }
    }

    const absDest = path.join(projectRoot, destRel);
    assertSafeProjectPath(absDest);
    changes.set(absDest, files.get(inc.relPath));

    const incObj = {
      $GMIncludedFile: "",
      "%Name": path.posix.basename(destRel),
      CopyToMask: -1,
      filePath: path.posix.dirname(destRel),
      name: path.posix.basename(destRel),
      resourceType: "GMIncludedFile",
      resourceVersion: "2.0"
    };
    const existingIdx = existingIncLower.get(destRel.toLowerCase());
    if (existingIdx !== undefined) {
      nextIncluded[existingIdx] = incObj;
    } else {
      existingIncLower.set(destRel.toLowerCase(), nextIncluded.length);
      nextIncluded.push(incObj);
    }
    importedIncluded.push(destRel);
  }

  // Only update .yyp if anything was actually imported/overwritten/renamed
  if (changes.size > 0) {
    let updatedYyp = rawYyp;
    const overrides = {};

    if (addedFolders.length > 0) {
      updatedYyp = gmCli.replaceYyArrayProperty(updatedYyp, "Folders", nextFolders);
      overrides.Folders = nextFolders;
    }
    if (plan.length > 0) {
      updatedYyp = gmCli.replaceYyArrayProperty(updatedYyp, "resources", nextResources);
      overrides.resources = nextResources;
    }
    if (importedIncluded.length > 0) {
      updatedYyp = gmCli.replaceYyArrayProperty(updatedYyp, "IncludedFiles", nextIncluded);
      overrides.IncludedFiles = nextIncluded;
    }
    if (nextRooms.length !== (Array.isArray(parsedYyp.RoomOrderNodes) ? parsedYyp.RoomOrderNodes.length : 0)) {
      updatedYyp = gmCli.replaceYyArrayProperty(updatedYyp, "RoomOrderNodes", nextRooms);
      overrides.RoomOrderNodes = nextRooms;
    }

    assertYypRoundTrip(rawYyp, updatedYyp, overrides);
    changes.set(yypPath, updatedYyp);

    if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
      assertSafeProjectPath(resourceOrderPath);
      const nextOrderText = updateResourceOrderText(
        fs.readFileSync(resourceOrderPath, "utf8"),
        addedFolders,
        addedResourceEntries
      );
      if (nextOrderText) changes.set(resourceOrderPath, nextOrderText);
    }

    const commitResult = commit(projectRoot, changes);
    return {
      ok: true,
      metadata: inspection.metadata,
      imported,
      overwritten,
      renamed,
      skipped,
      includedFiles: importedIncluded,
      foldersAdded: addedFolders.map((f) => f.folderPath),
      remappedGroups,
      warnings,
      changedFiles: commitResult.changed,
      backups: commitResult.backups
    };
  }

  return {
    ok: true,
    metadata: inspection.metadata,
    imported,
    overwritten,
    renamed,
    skipped,
    includedFiles: importedIncluded,
    foldersAdded: [],
    remappedGroups: [],
    warnings,
    changedFiles: 0,
    backups: []
  };
}

export function importPackageBufferIntoProject({ archiveBuffer, fileName = "package.yymps", ...rest }) {
  const { files, outerPackageJson } = unpackPackageArchive(archiveBuffer, fileName);
  return importPackageFilesIntoProject({ ...rest, files, fileName, outerPackageJson });
}
