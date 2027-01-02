import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { writeJsonAtomic } from "../projectCache.js";
import { commit } from "../backupManager.js";
import { renameWithRetrySync, rmWithRetrySync } from "../atomicFs.js";
import { parseGmJson } from "../gmYySchema.js";
import { isGzipBuffer, isZipBuffer, readTarGz, readZip } from "./archive.js";
import { getGmaDataDir } from "./vault.js";
import {
  importPackageFilesIntoProject,
  inspectPackageFiles,
  readPackageDirectoryAsMap
} from "./yymps.js";

const DEFAULT_SOURCES = [
  {
    id: "gm-official",
    name: "GameMaker Official (GMPM)",
    url: "https://gmpm.gamemaker.io",
    type: "registry",
    enabled: true,
    builtin: true
  }
];

const CATALOG_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;
const MAX_TARBALL_BYTES = 150 * 1024 * 1024;
const VALID_PREFAB_DIR = /^[A-Za-z0-9@._+-]{1,180}$/;

const catalogCache = new Map();

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function sourcesFilePath() {
  const dir = getGmaDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "package_sources.json");
}

function normalizeRegistryUrl(rawUrl) {
  const value = String(rawUrl || "").trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw httpError(400, "유효한 HTTP/HTTPS 레지스트리 URL을 입력하세요.");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw httpError(400, "레지스트리 URL은 http:// 또는 https://만 지원합니다.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function listPackageSources() {
  const file = sourcesFilePath();
  let custom = [];
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(parsed?.sources)) custom = parsed.sources;
    } catch {
      custom = [];
    }
  }
  const byId = new Map();
  for (const def of DEFAULT_SOURCES) {
    byId.set(def.id, { ...def });
  }
  for (const item of custom) {
    if (!item?.id) continue;
    if (byId.has(item.id)) {
      byId.set(item.id, {
        ...byId.get(item.id),
        enabled: item.enabled !== false
      });
    } else if (item.name && item.url) {
      byId.set(item.id, {
        id: String(item.id),
        name: String(item.name),
        url: String(item.url),
        type: item.type === "local-dir" ? "local-dir" : "registry",
        enabled: item.enabled !== false,
        builtin: false
      });
    }
  }
  return [...byId.values()];
}

function savePackageSources(sources) {
  writeJsonAtomic(sourcesFilePath(), { version: 1, sources });
  catalogCache.clear();
}

export function addPackageSource({ name, url, type = "registry" }) {
  const cleanName = String(name || "").trim();
  if (!cleanName || cleanName.length > 80) {
    throw httpError(400, "소스 이름을 1~80자 이내로 입력하세요.");
  }
  const cleanType = type === "local-dir" ? "local-dir" : "registry";
  let cleanUrl;
  if (cleanType === "registry") {
    cleanUrl = normalizeRegistryUrl(url);
  } else {
    const abs = path.resolve(String(url || "").trim());
    if (!path.isAbsolute(abs) || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      throw httpError(400, "존재하는 로컬 폴더 경로를 입력하세요.");
    }
    cleanUrl = abs;
  }

  const current = listPackageSources();
  if (current.some((s) => s.url.toLowerCase() === cleanUrl.toLowerCase())) {
    throw httpError(409, "이미 등록된 패키지 소스 URL/경로입니다.");
  }

  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "source";
  const created = {
    id: `${slug}-${randomUUID().slice(0, 6)}`,
    name: cleanName,
    url: cleanUrl,
    type: cleanType,
    enabled: true,
    builtin: false
  };
  savePackageSources([...current, created]);
  return created;
}

export function updatePackageSource(id, patch = {}) {
  const current = listPackageSources();
  const idx = current.findIndex((s) => s.id === id);
  if (idx < 0) throw httpError(404, `패키지 소스를 찾을 수 없습니다: ${id}`);
  const target = { ...current[idx] };
  if (typeof patch.enabled === "boolean") target.enabled = patch.enabled;
  if (!target.builtin && typeof patch.name === "string" && patch.name.trim()) {
    target.name = patch.name.trim().slice(0, 80);
  }
  if (!target.builtin && typeof patch.url === "string" && patch.url.trim()) {
    target.url = target.type === "registry" ? normalizeRegistryUrl(patch.url) : path.resolve(patch.url.trim());
  }
  current[idx] = target;
  savePackageSources(current);
  return target;
}

export function removePackageSource(id) {
  const current = listPackageSources();
  const target = current.find((s) => s.id === id);
  if (!target) throw httpError(404, `패키지 소스를 찾을 수 없습니다: ${id}`);
  if (target.builtin) throw httpError(400, "기본 공식 GameMaker 소스는 삭제할 수 없습니다. 비활성화를 사용하세요.");
  savePackageSources(current.filter((s) => s.id !== id));
  return { ok: true, id };
}

function assertSafePackageUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    throw httpError(400, "유효하지 않은 패키지 URL입니다.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw httpError(400, "HTTP/HTTPS 패키지 URL만 허용됩니다.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    /^169\.254\./.test(host) ||
    /^fe80:/i.test(host)
  ) {
    throw httpError(403, "허용되지 않은 메타데이터 주소입니다.");
  }
  return parsed.href;
}

async function fetchJsonWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const safeUrl = assertSafePackageUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(safeUrl, {
      signal: controller.signal,
      headers: { Accept: "application/json" }
    });
    if (!res.ok) {
      throw httpError(res.status === 404 ? 404 : 502, `레지스트리 응답 오류 (${res.status}): ${safeUrl}`);
    }
    return await res.json();
  } catch (err) {
    if (err.name === "AbortError") throw httpError(504, `레지스트리 요청 시간 초과: ${safeUrl}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBufferWithTimeout(url, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  const safeUrl = assertSafePackageUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(safeUrl, { signal: controller.signal });
    if (!res.ok) {
      throw httpError(502, `패키지 다운로드 실패 (${res.status}): ${safeUrl}`);
    }
    const contentLen = Number(res.headers.get("content-length") || 0);
    if (contentLen > MAX_TARBALL_BYTES) {
      throw httpError(413, "패키지 파일 크기가 허용 한도(150MB)를 초과했습니다.");
    }
    if (!res.body || typeof res.body.getReader !== "function") {
      const arr = new Uint8Array(await res.arrayBuffer());
      if (arr.byteLength > MAX_TARBALL_BYTES) {
        throw httpError(413, "패키지 파일 크기가 허용 한도(150MB)를 초과했습니다.");
      }
      return Buffer.from(arr);
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_TARBALL_BYTES) {
          await reader.cancel().catch(() => {});
          throw httpError(413, "패키지 파일 크기가 허용 한도(150MB)를 초과했습니다.");
        }
        chunks.push(Buffer.from(value));
      }
    }
    return Buffer.concat(chunks, total);
  } catch (err) {
    if (err.name === "AbortError") throw httpError(504, `패키지 다운로드 시간 초과: ${safeUrl}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function classifyPackage(name, pkgObj = {}) {
  const lower = String(name || "").toLowerCase();
  const dest = String(pkgObj?.gm?.destination || "").toLowerCase();
  if (lower.includes("gmrt") || lower.startsWith("@gm-tools/") || lower.includes("project-tool") || lower.includes("runtime")) {
    return "toolchain";
  }
  if (dest === "prefabs" || lower.startsWith("io.gamemaker.") || lower.startsWith("@gm-ide-prefabs/")) {
    return "prefab";
  }
  return "community";
}

function normalizeAuthor(author) {
  if (!author) return "";
  if (typeof author === "string") return author;
  if (typeof author === "object" && author.name) return String(author.name);
  return "";
}

function normalizeCatalogEntry(raw, source) {
  const pkg = raw?.package || raw || {};
  const name = String(pkg.name || "").trim();
  if (!name) return null;
  const version = String(pkg.version || pkg["dist-tags"]?.latest || "").trim();
  const displayName = String(pkg.gm?.displayName || pkg.displayName || name);
  const category = classifyPackage(name, pkg);
  return {
    name,
    displayName,
    version,
    description: String(pkg.description || ""),
    author: normalizeAuthor(pkg.author || pkg.publisher),
    license: typeof pkg.license === "string" ? pkg.license : "",
    keywords: Array.isArray(pkg.keywords) ? pkg.keywords.map(String) : [],
    category,
    sourceId: source.id,
    sourceName: source.name,
    sourceUrl: source.url,
    updatedAt: pkg.time?.modified || pkg.date || null
  };
}

function scanLocalDirSource(source) {
  if (!fs.existsSync(source.url) || !fs.statSync(source.url).isDirectory()) return [];
  const items = [];
  for (const entry of fs.readdirSync(source.url, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:tgz|yymps)$/i.test(entry.name)) continue;
    const abs = path.join(source.url, entry.name);
    const stat = fs.statSync(abs);
    const stem = entry.name.replace(/\.(?:tgz|yymps)$/i, "");
    const verMatch = stem.match(/^(.+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
    const name = verMatch ? verMatch[1] : stem;
    const version = verMatch ? verMatch[2] : "1.0.0";
    items.push({
      name,
      displayName: name,
      version,
      description: `로컬 파일 (${entry.name})`,
      author: "",
      license: "",
      keywords: [entry.name.endsWith(".yymps") ? "yymps" : "tgz"],
      category: "community",
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      localFile: abs,
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString()
    });
  }
  return items;
}

export async function fetchSourceCatalog(source, { query = "", refresh = false } = {}) {
  if (source.type === "local-dir") {
    const all = scanLocalDirSource(source);
    const q = query.trim().toLowerCase();
    return q ? all.filter((item) => item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q)) : all;
  }

  const cacheKey = source.id;
  const cached = catalogCache.get(cacheKey);
  if (!refresh && cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS && (!query || cached.isFull)) {
    const q = query.trim().toLowerCase();
    return q
      ? cached.items.filter((item) =>
        item.name.toLowerCase().includes(q) ||
        item.displayName.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.keywords.some((k) => k.toLowerCase().includes(q))
      )
      : cached.items;
  }

  // 1) Try Verdaccio full package list (used by https://gmpm.gamemaker.io/)
  try {
    const raw = await fetchJsonWithTimeout(`${source.url}/-/verdaccio/data/packages`);
    if (Array.isArray(raw)) {
      const items = raw.map((entry) => normalizeCatalogEntry(entry, source)).filter(Boolean);
      items.sort((a, b) => a.name.localeCompare(b.name));
      catalogCache.set(cacheKey, { fetchedAt: Date.now(), isFull: true, items });
      const q = query.trim().toLowerCase();
      return q
        ? items.filter((item) =>
          item.name.toLowerCase().includes(q) ||
          item.displayName.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.keywords.some((k) => k.toLowerCase().includes(q))
        )
        : items;
    }
  } catch {
    // Fallback to standard npm search endpoint
  }

  // 2) Standard npm registry v1 search
  const searchText = query.trim() || "gamemaker";
  const rawSearch = await fetchJsonWithTimeout(
    `${source.url}/-/v1/search?text=${encodeURIComponent(searchText)}&size=100`
  );
  const objects = Array.isArray(rawSearch?.objects) ? rawSearch.objects : [];
  const items = objects.map((entry) => normalizeCatalogEntry(entry, source)).filter(Boolean);
  if (!query.trim()) {
    catalogCache.set(cacheKey, { fetchedAt: Date.now(), isFull: false, items });
  }
  return items;
}

export async function searchAllCatalogs({ sourceId = "", query = "", refresh = false, includeToolchains = false } = {}) {
  const sources = listPackageSources().filter((s) => s.enabled && (!sourceId || s.id === sourceId));
  const results = [];
  const errors = [];

  await Promise.all(sources.map(async (source) => {
    try {
      const items = await fetchSourceCatalog(source, { query, refresh });
      for (const item of items) {
        if (!includeToolchains && item.category === "toolchain") continue;
        results.push(item);
      }
    } catch (err) {
      errors.push({ sourceId: source.id, sourceName: source.name, error: err.message });
    }
  }));

  results.sort((a, b) => a.name.localeCompare(b.name));
  return { packages: results, errors, sources: listPackageSources() };
}

function encodeNpmPackageName(name) {
  const clean = String(name || "").trim();
  if (!clean || clean.includes("..") || clean.includes("\\")) {
    throw httpError(400, `유효하지 않은 패키지 이름입니다: ${name}`);
  }
  return encodeURIComponent(clean).replace(/%40/g, "@");
}

export async function fetchPackageDetail({ sourceId, name }) {
  const sources = listPackageSources();
  const source = sourceId
    ? sources.find((s) => s.id === sourceId)
    : sources.find((s) => s.enabled);
  if (!source) throw httpError(404, "활성화된 패키지 소스를 찾을 수 없습니다.");

  if (source.type === "local-dir") {
    const matches = scanLocalDirSource(source).filter((item) => item.name === name);
    if (!matches.length) throw httpError(404, `로컬 소스에서 패키지를 찾을 수 없습니다: ${name}`);
    const latest = matches[0];
    return {
      name: latest.name,
      displayName: latest.displayName,
      description: latest.description,
      readme: "",
      author: "",
      license: "",
      sourceId: source.id,
      sourceName: source.name,
      latestVersion: latest.version,
      versions: matches.map((m) => ({
        version: m.version,
        tarball: m.localFile,
        localFile: m.localFile,
        dependencies: {},
        shasum: "",
        integrity: ""
      }))
    };
  }

  const encoded = encodeNpmPackageName(name);
  const raw = await fetchJsonWithTimeout(`${source.url}/${encoded}`);
  const distTags = raw["dist-tags"] || {};
  const versionsObj = raw.versions && typeof raw.versions === "object" ? raw.versions : {};
  const versionEntries = Object.entries(versionsObj)
    .map(([ver, meta]) => ({
      version: ver,
      displayName: meta?.gm?.displayName || raw.name,
      description: meta?.description || raw.description || "",
      tarball: meta?.dist?.tarball || "",
      shasum: meta?.dist?.shasum || "",
      integrity: meta?.dist?.integrity || "",
      dependencies: meta?.dependencies && typeof meta.dependencies === "object" ? meta.dependencies : {},
      gm: meta?.gm || null,
      publishedAt: raw.time?.[ver] || null
    }))
    .sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }));

  const latestVersion = distTags.latest || versionEntries[0]?.version || "";
  const latestMeta = versionsObj[latestVersion] || {};

  return {
    name: raw.name || name,
    displayName: latestMeta?.gm?.displayName || raw.name || name,
    description: raw.description || latestMeta.description || "",
    readme: typeof raw.readme === "string" ? raw.readme.slice(0, 32_000) : "",
    author: normalizeAuthor(raw.author || latestMeta.author),
    license: typeof (raw.license || latestMeta.license) === "string" ? String(raw.license || latestMeta.license) : "",
    category: classifyPackage(raw.name || name, latestMeta),
    sourceId: source.id,
    sourceName: source.name,
    latestVersion,
    distTags,
    versions: versionEntries
  };
}

/**
 * Resolve global (gm-cli cache or GMA fallback), project-local, and optional GameMaker IDE prefabs dirs.
 */
export async function resolvePrefabDirectories(projectRoot, gmCli) {
  let globalDir = path.join(getGmaDataDir(), "prefabs");
  let globalOrigin = "gma-data";
  if (gmCli && typeof gmCli.getOfficialCacheRoot === "function") {
    try {
      const { cacheRoot } = await gmCli.getOfficialCacheRoot();
      if (cacheRoot) {
        globalDir = path.join(cacheRoot, "prefabs");
        globalOrigin = "gm-cli-cache";
      }
    } catch {
      // gm-cli cache not initialized yet; keep GMA fallback dir
    }
  }
  const projectDir = path.join(projectRoot, "prefabs");
  const ideDir = process.platform === "win32"
    ? path.join(process.env.ProgramData || "C:\\ProgramData", "GameMakerStudio2", "Prefabs")
    : null;

  return {
    globalDir,
    globalOrigin,
    projectDir,
    ideDir: ideDir && fs.existsSync(ideDir) ? ideDir : null
  };
}

function scanPrefabDir(absDir, scope) {
  if (!absDir || !fs.existsSync(absDir)) return [];
  const list = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const dirName = entry.name;
    const fullDir = path.join(absDir, dirName);
    let pkgJson = null;
    const pkgPath = path.join(fullDir, "package.json");
    if (fs.existsSync(pkgPath)) {
      try { pkgJson = JSON.parse(fs.readFileSync(pkgPath, "utf8")); } catch { /* ignore */ }
    }
    const yypFiles = fs.readdirSync(fullDir).filter((f) => f.endsWith(".yyp"));
    const yympsFiles = fs.readdirSync(fullDir).filter((f) => f.endsWith(".yymps"));
    const verMatch = dirName.match(/^(.+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);

    list.push({
      dirName,
      scope,
      absDir: fullDir,
      packageId: pkgJson?.name || (verMatch ? verMatch[1] : dirName),
      displayName: pkgJson?.gm?.displayName || pkgJson?.name || dirName,
      version: pkgJson?.version || (verMatch ? verMatch[2] : ""),
      description: pkgJson?.description || "",
      yypFile: yypFiles[0] || null,
      yympsFile: yympsFiles[0] || null,
      hasAssets: yypFiles.length > 0 || yympsFiles.length > 0
    });
  }
  return list.sort((a, b) => a.dirName.localeCompare(b.dirName));
}

function parseForcedPrefabReferences(rawYyp) {
  const parsed = parseGmJson(rawYyp);
  const refs = Array.isArray(parsed.ForcedPrefabProjectReferences) ? parsed.ForcedPrefabProjectReferences : [];
  return {
    parsed,
    refs: refs.map((ref) => {
      if (typeof ref === "string") {
        return { link: ref, name: ref, path: `${ref}.yyp` };
      }
      const name = String(ref?.name || ref?.link || "").trim();
      return {
        link: String(ref?.link || name),
        name,
        path: String(ref?.path || `${name}.yyp`)
      };
    }).filter((r) => r.name)
  };
}

export async function getGmpmStatus({ projectRoot, yypPath, gmCli, assertSafeProjectPath }) {
  assertSafeProjectPath(yypPath);
  const dirs = await resolvePrefabDirectories(projectRoot, gmCli);
  const rawYyp = fs.readFileSync(yypPath, "utf8");
  const { refs } = parseForcedPrefabReferences(rawYyp);

  const globalInstalled = scanPrefabDir(dirs.globalDir, "global");
  const projectInstalled = scanPrefabDir(dirs.projectDir, "project");
  const ideInstalled = dirs.ideDir ? scanPrefabDir(dirs.ideDir, "ide") : [];

  const installedByDir = new Map();
  for (const item of [...ideInstalled, ...globalInstalled, ...projectInstalled]) {
    installedByDir.set(item.dirName.toLowerCase(), item);
  }

  const projectLinks = refs.map((ref) => {
    const found = installedByDir.get(ref.name.toLowerCase()) || null;
    const verMatch = ref.name.match(/^(.+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
    return {
      ...ref,
      packageId: found?.packageId || (verMatch ? verMatch[1] : ref.name),
      version: found?.version || (verMatch ? verMatch[2] : ""),
      installed: Boolean(found),
      scope: found?.scope || null,
      displayName: found?.displayName || ref.name,
      hasAssets: Boolean(found?.hasAssets)
    };
  });

  const missingLinks = projectLinks.filter((l) => !l.installed);

  return {
    directories: dirs,
    projectLinks,
    missingCount: missingLinks.length,
    installed: {
      global: globalInstalled,
      project: projectInstalled,
      ide: ideInstalled
    },
    sources: listPackageSources()
  };
}

function verifyTarballIntegrity(buffer, { shasum, integrity }) {
  if (integrity && typeof integrity === "string") {
    const [algo, expectedB64] = integrity.split("-");
    if (["sha512", "sha384", "sha256", "sha1"].includes(algo) && expectedB64) {
      const actual = createHash(algo).update(buffer).digest("base64");
      if (actual !== expectedB64) {
        throw httpError(502, `패키지 무결성 검증(${algo})에 실패했습니다.`);
      }
      return;
    }
  }
  if (shasum && typeof shasum === "string") {
    const actual = createHash("sha1").update(buffer).digest("hex");
    if (actual.toLowerCase() !== shasum.toLowerCase()) {
      throw httpError(502, "패키지 SHA-1 체크섬 검증에 실패했습니다.");
    }
  }
}

function safePrefabDirName(packageName, version) {
  const cleanName = String(packageName || "").replace(/^@/, "").replaceAll("/", ".");
  const dirName = `${cleanName}-${version}`;
  if (!VALID_PREFAB_DIR.test(dirName) || dirName.includes("..")) {
    throw httpError(400, `허용되지 않는 프리팹 폴더 이름입니다: ${dirName}`);
  }
  return dirName;
}

function extractArchiveToDirectory(buffer, fileName, destDir) {
  let files;
  if (isZipBuffer(buffer)) {
    files = readZip(buffer);
  } else if (isGzipBuffer(buffer) || /\.t(?:ar\.)?gz$|\.tgz$|\.tar$/i.test(fileName)) {
    files = readTarGz(buffer, { stripPackagePrefix: true });
  } else {
    throw httpError(400, "다운로드한 패키지가 유효한 .tgz 또는 .yymps 형식이 아닙니다.");
  }

  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  const stageDir = `${destDir}.stage-${randomUUID().slice(0, 8)}`;
  try {
    fs.mkdirSync(stageDir, { recursive: true });
    for (const [rel, data] of files) {
      const target = path.resolve(stageDir, rel);
      const relativeCheck = path.relative(stageDir, target);
      if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
        throw httpError(400, `경로 탈출 시도가 차단되었습니다: ${rel}`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
    let backupDir = null;
    if (fs.existsSync(destDir)) {
      backupDir = `${destDir}.bak-${randomUUID().slice(0, 8)}`;
      renameWithRetrySync(destDir, backupDir);
    }
    try {
      renameWithRetrySync(stageDir, destDir);
      if (backupDir) {
        try { rmWithRetrySync(backupDir, { recursive: true, force: true }); } catch { /* ignore cleanup failure */ }
      }
    } catch (renameErr) {
      if (backupDir && !fs.existsSync(destDir) && fs.existsSync(backupDir)) {
        try { renameWithRetrySync(backupDir, destDir); } catch { /* best-effort restore */ }
      }
      throw renameErr;
    }
  } catch (err) {
    try { rmWithRetrySync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw err;
  }

  const yypFile = [...files.keys()].find((k) => !k.includes("/") && k.endsWith(".yyp")) || null;
  return { fileCount: files.size, yypFile };
}

function writeForcedPrefabReferences({ projectRoot, yypPath, assertSafeProjectPath, gmCli, updater }) {
  assertSafeProjectPath(yypPath);
  const rawYyp = fs.readFileSync(yypPath, "utf8");
  const { parsed, refs } = parseForcedPrefabReferences(rawYyp);
  const nextRefs = updater(refs);
  const updatedYyp = gmCli.replaceYyArrayProperty(rawYyp, "ForcedPrefabProjectReferences", nextRefs);

  const after = parseGmJson(updatedYyp);
  const expected = { ...parsed, ForcedPrefabProjectReferences: nextRefs };
  if (JSON.stringify(expected) !== JSON.stringify(after)) {
    throw httpError(409, ".yyp ForcedPrefabProjectReferences 무손실 검증에 실패했습니다.");
  }

  const changes = new Map([[yypPath, updatedYyp]]);
  const result = commit(projectRoot, changes);
  return { refs: nextRefs, changed: result.changed, backups: result.backups };
}

export function linkPrefabToProject({ projectRoot, yypPath, assertSafeProjectPath, gmCli, dirName, yypFile, packageId }) {
  if (!VALID_PREFAB_DIR.test(dirName) || dirName.includes("..")) {
    throw httpError(400, `유효하지 않은 프리팹 이름입니다: ${dirName}`);
  }
  const refPath = yypFile || `${dirName}.yyp`;
  const newEntry = { link: dirName, name: dirName, path: refPath };
  return writeForcedPrefabReferences({
    projectRoot,
    yypPath,
    assertSafeProjectPath,
    gmCli,
    updater(refs) {
      // Replace any existing version of the same packageId so upgrades stay clean
      const filtered = refs.filter((r) => {
        if (r.name.toLowerCase() === dirName.toLowerCase()) return false;
        if (packageId) {
          const match = r.name.match(/^(.+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
          if (match && match[1].toLowerCase() === packageId.toLowerCase()) return false;
        }
        return true;
      });
      return [...filtered, newEntry];
    }
  });
}

export function unlinkPrefabFromProject({ projectRoot, yypPath, assertSafeProjectPath, gmCli, name }) {
  return writeForcedPrefabReferences({
    projectRoot,
    yypPath,
    assertSafeProjectPath,
    gmCli,
    updater(refs) {
      return refs.filter((r) => r.name.toLowerCase() !== String(name || "").toLowerCase());
    }
  });
}

function pickDependencyVersion(availableVersions, rangeSpec) {
  const clean = String(rangeSpec || "").trim().replace(/^[~^=<>]+/, "");
  if (clean && availableVersions.some((v) => v.version === clean)) {
    return clean;
  }
  return availableVersions[0]?.version || "";
}

/**
 * Install a package (and its dependencies) from a configured GMPM/npm source into global or project prefabs dir,
 * and optionally link it in .yyp ForcedPrefabProjectReferences.
 */
export async function installGmpmPackage({
  projectRoot,
  yypPath,
  assertSafeProjectPath,
  gmCli,
  sourceId,
  name,
  version = "",
  scope = "global",
  linkToProject = true,
  visited = new Set(),
  depth = 0
}) {
  if (depth > 8) return { installed: [] };
  const dirs = await resolvePrefabDirectories(projectRoot, gmCli);
  const targetBaseDir = scope === "project" ? dirs.projectDir : dirs.globalDir;

  const detail = await fetchPackageDetail({ sourceId, name });
  const targetVersion = version || detail.latestVersion;
  const verInfo = detail.versions.find((v) => v.version === targetVersion);
  if (!verInfo) {
    throw httpError(404, `패키지 버전을 찾을 수 없습니다: ${name}@${targetVersion}`);
  }

  const visitKey = `${detail.name}@${verInfo.version}`;
  if (visited.has(visitKey)) return { installed: [] };
  visited.add(visitKey);

  const dirName = safePrefabDirName(detail.name, verInfo.version);
  const destDir = path.join(targetBaseDir, dirName);

  let tarballBuf;
  if (verInfo.localFile) {
    tarballBuf = fs.readFileSync(verInfo.localFile);
  } else {
    if (!verInfo.tarball) throw httpError(502, `패키지 다운로드 URL이 없습니다: ${visitKey}`);
    tarballBuf = await fetchBufferWithTimeout(verInfo.tarball);
    verifyTarballIntegrity(tarballBuf, verInfo);
  }

  const extracted = extractArchiveToDirectory(tarballBuf, verInfo.localFile || `${dirName}.tgz`, destDir);
  const installedList = [{
    name: detail.name,
    version: verInfo.version,
    dirName,
    scope,
    yypFile: extracted.yypFile || `${dirName}.yyp`,
    fileCount: extracted.fileCount
  }];

  // Recursively install dependencies from the same source
  const depErrors = [];
  for (const [depName, depRange] of Object.entries(verInfo.dependencies || {})) {
    try {
      const depDetail = await fetchPackageDetail({ sourceId: detail.sourceId, name: depName });
      const depVer = pickDependencyVersion(depDetail.versions, depRange);
      if (depVer) {
        const sub = await installGmpmPackage({
          projectRoot,
          yypPath,
          assertSafeProjectPath,
          gmCli,
          sourceId: detail.sourceId,
          name: depName,
          version: depVer,
          scope,
          linkToProject: false,
          visited,
          depth: depth + 1
        });
        installedList.push(...sub.installed);
      }
    } catch (err) {
      depErrors.push({ dependency: depName, error: err.message });
    }
  }

  let projectLinkResult = null;
  if (linkToProject) {
    projectLinkResult = linkPrefabToProject({
      projectRoot,
      yypPath,
      assertSafeProjectPath,
      gmCli,
      dirName,
      yypFile: extracted.yypFile || `${dirName}.yyp`,
      packageId: detail.name
    });
  }

  return {
    ok: true,
    installed: installedList,
    depErrors,
    projectLinked: Boolean(linkToProject),
    refs: projectLinkResult?.refs
  };
}

export async function repairMissingPrefabs({ projectRoot, yypPath, assertSafeProjectPath, gmCli, scope = "global" }) {
  const status = await getGmpmStatus({ projectRoot, yypPath, gmCli, assertSafeProjectPath });
  const missing = status.projectLinks.filter((l) => !l.installed);
  if (!missing.length) {
    return { ok: true, repaired: [], failed: [], message: "누락된 프리팹이 없습니다." };
  }

  const enabledSources = listPackageSources().filter((s) => s.enabled);
  const repaired = [];
  const failed = [];

  for (const item of missing) {
    let success = false;
    let lastError = "등록된 소스에서 패키지를 찾지 못했습니다.";
    for (const source of enabledSources) {
      try {
        await installGmpmPackage({
          projectRoot,
          yypPath,
          assertSafeProjectPath,
          gmCli,
          sourceId: source.id,
          name: item.packageId,
          version: item.version,
          scope,
          linkToProject: false
        });
        repaired.push(item.name);
        success = true;
        break;
      } catch (err) {
        lastError = err.message;
      }
    }
    if (!success) failed.push({ name: item.name, error: lastError });
  }

  return { ok: failed.length === 0, repaired, failed };
}

export async function uninstallCachedPrefab({ projectRoot, yypPath, assertSafeProjectPath, gmCli, dirName, scope = "global", unlink = true }) {
  if (!VALID_PREFAB_DIR.test(dirName) || dirName.includes("..")) {
    throw httpError(400, `유효하지 않은 프리팹 이름입니다: ${dirName}`);
  }
  if (scope === "ide") {
    throw httpError(400, "GameMaker IDE 공용 폴더의 프리팹은 여기서 삭제할 수 없습니다.");
  }
  const dirs = await resolvePrefabDirectories(projectRoot, gmCli);
  const baseDir = scope === "project" ? dirs.projectDir : dirs.globalDir;
  const targetDir = path.resolve(baseDir, dirName);
  const rel = path.relative(baseDir, targetDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw httpError(400, "허용되지 않는 삭제 경로입니다.");
  }
  if (!fs.existsSync(targetDir)) {
    throw httpError(404, `설치된 프리팹을 찾을 수 없습니다: ${dirName}`);
  }
  fs.rmSync(targetDir, { recursive: true, force: true });

  if (unlink) {
    unlinkPrefabFromProject({ projectRoot, yypPath, assertSafeProjectPath, gmCli, name: dirName });
  }
  return { ok: true, dirName, scope };
}

export async function inspectInstalledPrefab({ projectRoot, yypPath, gmCli, dirName, scope = "global" }) {
  if (!VALID_PREFAB_DIR.test(dirName) || dirName.includes("..")) {
    throw httpError(400, `유효하지 않은 프리팹 이름입니다: ${dirName}`);
  }
  const dirs = await resolvePrefabDirectories(projectRoot, gmCli);
  const baseDir = scope === "project" ? dirs.projectDir : scope === "ide" ? dirs.ideDir : dirs.globalDir;
  if (!baseDir) throw httpError(404, "해당 스코프의 프리팹 폴더를 찾을 수 없습니다.");
  const targetDir = path.resolve(baseDir, dirName);
  const rel = path.relative(baseDir, targetDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw httpError(400, "허용되지 않는 프리팹 경로입니다.");
  }
  const { files, outerPackageJson } = readPackageDirectoryAsMap(targetDir);
  return inspectPackageFiles(files, {
    fileName: dirName,
    outerPackageJson,
    projectRoot,
    yypPath
  });
}

export async function duplicatePrefabAssetsIntoProject({
  projectRoot,
  yypPath,
  resourceOrderPath,
  assertSafeProjectPath,
  gmCli,
  dirName,
  scope = "global",
  selectedResources = null,
  selectedIncludedFiles = null,
  conflictPolicy = "skip",
  itemPolicies = {},
  remapMissingGroups = true,
  targetFolderPrefix = ""
}) {
  if (!VALID_PREFAB_DIR.test(dirName) || dirName.includes("..")) {
    throw httpError(400, `유효하지 않은 프리팹 이름입니다: ${dirName}`);
  }
  const dirs = await resolvePrefabDirectories(projectRoot, gmCli);
  const baseDir = scope === "project" ? dirs.projectDir : scope === "ide" ? dirs.ideDir : dirs.globalDir;
  if (!baseDir) throw httpError(404, "해당 스코프의 프리팹 폴더를 찾을 수 없습니다.");
  const targetDir = path.resolve(baseDir, dirName);
  const rel = path.relative(baseDir, targetDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw httpError(400, "허용되지 않는 프리팹 경로입니다.");
  }
  const { files, outerPackageJson } = readPackageDirectoryAsMap(targetDir);
  return importPackageFilesIntoProject({
    projectRoot,
    yypPath,
    resourceOrderPath,
    assertSafeProjectPath,
    gmCli,
    files,
    fileName: dirName,
    outerPackageJson,
    selectedResources,
    selectedIncludedFiles,
    conflictPolicy,
    itemPolicies,
    remapMissingGroups,
    targetFolderPrefix
  });
}
