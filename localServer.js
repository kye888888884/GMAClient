import { registerWorkspace, registerMetadata } from "./project/workspace.js";
import { registerStudio, checkSource } from "./project/studio.js";
import { registerLiveProject } from "./project/live/routes.js";
import { studioExplorerMiddleware } from "./project/studioExplorer.js";
import { emptyRoom } from "./project/projectTemplate.js";
import { cachePath, gamePlanPath, writeJsonAtomic } from "./project/projectCache.js";
import { chatWindow } from "./project/agentContext.js";
import { isDeepStrictEqual } from "node:util";
import { assetServerUrl, localPort, projectPath } from "./project/localConfig.js";
import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import multer from "multer";
import { PNG } from "pngjs";
import { resourceSync } from "./project/resourceSync.js";
import { chokidar, startProjectWatcher } from "./project/syncManager.js";
import { ProjectManager } from "./project/projectManager.js";
import { createBackup, pruneBackups } from "./project/backupManager.js";
import {
  writeFileAtomicSync,
  writeTextAtomicSync,
  writeJsonAtomicSync,
  renameWithRetrySync,
  renameWithRetry,
  rmWithRetrySync,
  registerSelfWriteObserver
} from "./project/atomicFs.js";
import { createProjectLocks } from "./project/projectLock.js";
import { killProcessTree, killProcessTreeFireAndForget } from "./project/processKill.js";
import { registerModels3d } from "./project/models3d/routes.js";
import { convertObjectTo3d, extractObject3dMeta, updateObject3dModel } from "./project/models3d/object3d.js";
import { registerRoom3d } from "./project/room3d.js";
import { registerTextureGroups } from "./project/textureGroups.js";
import { registerPackageManager } from "./project/packages/routes.js";
import {
  buildWindowsPackageArgs,
  defaultWindowsBuildDir,
  detectVisualStudioDevCmds,
  listWindowsBuildArtifacts,
  resolveArtifactInBuildDir,
  resolveWindowsBuildOptions,
  revealBuildFile
} from "./project/windowsBuild.js";
import { registerObjectVariables } from "./project/objectVariables.js";
import {
  GmCliBridge,
  findJsonArrayBounds,
  insertJsonArrayItem,
  resolveObjectEventSpec,
  buildMissingRoomToolResult,
  shouldFallbackFromDirectIgor
} from "./project/gmCliBridge.js";
import { registerAgent } from "./project/projectAgent.js";
import { sharedControllers } from "./project/mcpTools/crud.js";
import { executeGetObjectInfo as executeGetObjectInfoFromDisk } from "./project/objectInfoTool.js";
import { Worker } from "node:worker_threads";
import { createGmlService } from "./project/gmlService.js";
import { mapGmObjectEvent, resolveGmObjectEvent, sortGmObjectEvents } from "./project/gmObjectEvents.js";
import { buildObjectAiContext } from "./project/buildObjectAiContext.js";
import { optimizeElevenLabsSfxPrompt } from "./project/sfxPromptOptimizer.js";
import {
  geminiConnection,
  callGeminiGenerateContent,
  callGeminiGenerateContentWithUsage,
  getGeminiUsageUserKey,
  readGeminiMainModel,
  readGeminiInlineModel,
  normalizeGeminiCodeModel,
  normalizeGeminiThinkingLevel
} from "./project/geminiClient.js";
import {
  calculateElevenLabsEstimatedCredits,
  readAIAgentWeeklyCreditLimit,
} from "./project/creditManager.js";
import { reencodeTileLayer, decodeTileLayer } from "./project/tileCodec.js";
import { calculateTileGrid } from "./src/utils/tileIndex.js";
import {
  stripTrailingCommas as stripGmTrailingCommas,
  parseGmJson as parseGmJsonShared,
  normalizeGmYy,
  checkGmYyWrite,
  writeGmYyText,
  writeGmYy
} from "./project/gmYySchema.js";
import { assetKeyframe, keyframeStore } from "./project/sequenceKeyframes.js";
import { spriteSequence, missingSequenceVersion } from "./project/spriteIntegrity.js";
import { sequenceTrack } from "./project/sequenceTracks.js";
import {
  analyzeTimelineOrder,
  extractMomentSymbols,
  createTimelineSymbolCache
} from "./src/utils/timelineAnalyzer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.join(__dirname, ".env"), quiet: true });
// A router owns one immutable project selection and all editor caches.
// Replacing the router also isolates outstanding asynchronous reads.
function createProjectContext(project, broadcast, workspaceId, notifyEditors, studioOpen) {
const app = express.Router();
const projectLocks = createProjectLocks();
const projectRoot = project.rootPath;
const manager = new ProjectManager(projectRoot, project.yypPath);
manager.initialize();
const gmCli = new GmCliBridge(projectRoot, project.yypPath);
const gmlParserManager = createGmlService(findProjectYyp);
let disposed = false;

let systemFontsCache = null;
let systemFontFacesCache = [];
const systemFontFileWhitelist = new Map();
let systemFileFontCache = null;
const systemFileFontWhitelist = new Map();

const DEFAULT_SYSTEM_FONTS = [
  "Consolas",
  "Cascadia Code",
  "Cascadia Mono",
  "JetBrains Mono",
  "Fira Code",
  "D2Coding",
  "Source Code Pro",
  "IBM Plex Mono",
  "Menlo",
  "Monaco",
  "monospace"
];

function execUtf8(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
      ...options
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || "").trim();
        reject(new Error(detail || error.message));
        return;
      }
      resolve(String(stdout || ""));
    });
  });
}

function sortAndDeduplicateFonts(fontNames) {
  const unique = new Map();
  for (const value of fontNames) {
    const name = String(value || "").trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    if (!unique.has(key)) unique.set(key, name);
  }
  return [...unique.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base", numeric: true })
  );
}

async function discoverSystemFonts() {
  if (process.platform === "win32") {
    const script = `$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName PresentationCore
$result = [System.Collections.Generic.List[object]]::new()
foreach ($ff in [System.Windows.Media.Fonts]::SystemFontFamilies) {
  $name = $ff.FamilyNames[[System.Windows.Markup.XmlLanguage]::GetLanguage("en-us")]
  if (-not $name) { $name = $ff.Source }
  foreach ($tf in $ff.GetTypefaces()) {
    $gtf = $null
    if ($tf.TryGetGlyphTypeface([ref]$gtf)) {
      $p = $gtf.FontUri.LocalPath
      if ($p -and ($p -match '\\.(ttf|otf|woff2?)$')) {
        $result.Add([PSCustomObject]@{
          family = $name
          weight = $tf.Weight.ToOpenTypeWeight()
          style = $tf.Style.ToString()
          path = $p
        })
      }
    }
  }
}
$result | ConvertTo-Json -Compress`;
    try {
      const stdout = await execUtf8("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script
      ]);
      const parsed = JSON.parse(stdout.trim() || "[]");
      return Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
    } catch (presentationError) {
      const gdiScript = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }";
      try {
        const stdout = await execUtf8("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          gdiScript
        ]);
        return sortAndDeduplicateFonts(stdout.split(/\r?\n/)).map((family) => ({
          family,
          weight: 400,
          style: "Normal",
          path: ""
        }));
      } catch {
        throw presentationError;
      }
    }
  }

  const stdout = await execUtf8("fc-list", ["-f", "%{family}\\t%{weight}\\t%{style}\\t%{file}\\n"]);
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [familyText, weightText, styleText, fileText] = line.split("\t");
    const families = String(familyText || "").split(",").map((value) => value.trim()).filter(Boolean);
    const weight = Number.parseInt(String(weightText || "400"), 10);
    const style = /italic|oblique/i.test(String(styleText || "")) ? "Italic" : "Normal";
    const path = String(fileText || "").trim();
    return families.map((family) => ({
      family,
      weight: Number.isFinite(weight) ? weight : 400,
      style,
      path
    }));
  });
}

function buildWeightsByFamily(faces) {
  const weights = new Map();
  for (const face of faces) {
    if (!weights.has(face.family)) weights.set(face.family, new Set());
    weights.get(face.family).add(Number(face.weight));
  }
  return Object.fromEntries(
    [...weights.entries()].map(([family, values]) => [
      family,
      [...values].sort((a, b) => a - b)
    ])
  );
}

function readUint16BigEndian(buffer, offset) {
  if (offset < 0 || offset + 2 > buffer.length) return null;
  return buffer.readUInt16BE(offset);
}

function readUint32BigEndian(buffer, offset) {
  if (offset < 0 || offset + 4 > buffer.length) return null;
  return buffer.readUInt32BE(offset);
}

function decodeOpenTypeName(buffer, platformId, encodingId, languageId, offset, length) {
  const slice = buffer.subarray(offset, offset + length);
  if (!slice.length) return "";
  if (platformId === 0 || platformId === 3) {
    let value = "";
    for (let index = 0; index + 1 < slice.length; index += 2) {
      value += String.fromCharCode(slice.readUInt16BE(index));
    }
    return value.replace(/\0/g, "").trim();
  }
  if (platformId === 1) return slice.toString("latin1").replace(/\0/g, "").trim();
  return slice.toString("utf8").replace(/\0/g, "").trim();
}

function parseOpenTypeNames(filePath) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd);
    if (stat.size < 12) return {};
    const header = Buffer.allocUnsafe(12);
    if (fs.readSync(fd, header, 0, 12, 0) < 12) return {};
    const signature = header.readUInt32BE(0);
    if (signature !== 0x00010000 && signature !== 0x4F54544F && signature !== 0x74727565) {
      return {};
    }
    const numTables = readUint16BigEndian(header, 4);
    if (!Number.isInteger(numTables) || numTables < 1 || numTables > 100) return {};

    const dirBytes = numTables * 16;
    if (12 + dirBytes > stat.size) return {};
    const dirBuffer = Buffer.allocUnsafe(dirBytes);
    if (fs.readSync(fd, dirBuffer, 0, dirBytes, 12) < dirBytes) return {};

    let nameTableOffset = null;
    let nameTableLength = null;
    for (let index = 0; index < numTables; index++) {
      const recordOffset = index * 16;
      const tag = dirBuffer.subarray(recordOffset, recordOffset + 4).toString("ascii");
      if (tag === "name") {
        nameTableOffset = readUint32BigEndian(dirBuffer, recordOffset + 8);
        nameTableLength = readUint32BigEndian(dirBuffer, recordOffset + 12);
        break;
      }
    }
    if (!Number.isInteger(nameTableOffset) || !Number.isInteger(nameTableLength) ||
      nameTableOffset < 0 || nameTableLength < 6 || nameTableLength > 512 * 1024 ||
      nameTableOffset + nameTableLength > stat.size) {
      return {};
    }

    const nameBuffer = Buffer.allocUnsafe(nameTableLength);
    if (fs.readSync(fd, nameBuffer, 0, nameTableLength, nameTableOffset) < nameTableLength) return {};
    const count = readUint16BigEndian(nameBuffer, 2);
    const stringOffset = readUint16BigEndian(nameBuffer, 4);
    if (!Number.isInteger(count) || !Number.isInteger(stringOffset) || count > 500) return {};

    const names = { 1: [], 4: [] };
    for (let index = 0; index < count; index++) {
      const recordOffset = 6 + index * 12;
      if (recordOffset + 12 > nameBuffer.length) break;
      const platformId = readUint16BigEndian(nameBuffer, recordOffset);
      const encodingId = readUint16BigEndian(nameBuffer, recordOffset + 2);
      const languageId = readUint16BigEndian(nameBuffer, recordOffset + 4);
      const nameId = readUint16BigEndian(nameBuffer, recordOffset + 6);
      const length = readUint16BigEndian(nameBuffer, recordOffset + 8);
      const relativeOffset = readUint16BigEndian(nameBuffer, recordOffset + 10);
      if (!names[nameId]) continue;
      if (!Number.isInteger(length) || !Number.isInteger(relativeOffset)) continue;
      const absoluteOffset = stringOffset + relativeOffset;
      if (absoluteOffset < 0 || absoluteOffset + length > nameBuffer.length) continue;
      const value = decodeOpenTypeName(
        nameBuffer,
        platformId,
        encodingId,
        languageId,
        absoluteOffset,
        length
      );
      if (value) names[nameId].push({ value, platformId, languageId });
    }
    const preferredName = (nameId) => {
      const entries = names[nameId];
      return entries.find((entry) => entry.platformId === 3 && entry.languageId === 1033)?.value ||
        entries.find((entry) => entry.platformId === 3)?.value ||
        entries.find((entry) => entry.platformId === 0)?.value ||
        entries[0]?.value ||
        "";
    };
    return {
      familyName: preferredName(1),
      fullName: preferredName(4)
    };
  } catch {
    return {};
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function getSystemFileFontDirectories() {
  const directories = [];
  if (process.platform === "win32") {
    if (process.env.WINDIR) directories.push({ dir: path.join(process.env.WINDIR, "Fonts"), source: "system" });
    else directories.push({ dir: path.join(process.env.SystemRoot || "C:\\Windows", "Fonts"), source: "system" });
    if (process.env.LOCALAPPDATA) {
      directories.push({
        dir: path.join(process.env.LOCALAPPDATA, "Microsoft", "Windows", "Fonts"),
        source: "user"
      });
    }
  } else if (process.platform === "darwin") {
    directories.push({ dir: "/Library/Fonts", source: "system" });
    directories.push({ dir: path.join(os.homedir(), "Library", "Fonts"), source: "user" });
  } else {
    directories.push({ dir: "/usr/share/fonts", source: "system" });
    directories.push({ dir: path.join(os.homedir(), ".local", "share", "fonts"), source: "user" });
  }
  return directories;
}

function scanSystemFontDirectory(directory, source, output, seen, depth = 0) {
  if (depth > 8 || !fs.existsSync(directory)) return;
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch {
    return;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return;

  let entries = [];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      scanSystemFontDirectory(entryPath, source, output, seen, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLocaleLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") continue;
    const absolutePath = path.resolve(entryPath);
    const key = absolutePath.toLocaleLowerCase();
    if (seen.has(key)) continue;
    let fileStat;
    try {
      fileStat = fs.statSync(absolutePath);
    } catch {
      continue;
    }
    if (!fileStat.isFile()) continue;
    seen.add(key);
    const parsed = parseOpenTypeNames(absolutePath);
    const displayName = parsed.fullName || parsed.familyName || path.basename(entry.name, ext);
    const id = createHash("sha256").update(key).digest("hex").slice(0, 24);
    systemFileFontWhitelist.set(id, absolutePath);
    output.push({
      id,
      displayName,
      familyName: parsed.familyName || displayName,
      fullName: parsed.fullName || displayName,
      fileName: path.basename(entry.name),
      ext,
      sizeBytes: fileStat.size,
      source
    });
  }
}

function getSystemFileFonts(refresh = false) {
  if (!refresh && systemFileFontCache) return [...systemFileFontCache];
  const output = [];
  const seen = new Set();
  systemFileFontWhitelist.clear();
  for (const { dir, source } of getSystemFileFontDirectories()) {
    scanSystemFontDirectory(dir, source, output, seen);
  }
  output.sort((a, b) => {
    if (a.source !== b.source) return a.source === "user" ? -1 : 1;
    return a.displayName.localeCompare(b.displayName, undefined, { numeric: true, sensitivity: "base" })
      || a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: "base" });
  });
  systemFileFontCache = output;
  return [...output];
}

async function getSystemFonts(refresh = false) {
  if (!refresh && systemFontsCache) {
    return {
      fonts: [...systemFontsCache],
      weightsByFamily: buildWeightsByFamily(systemFontFacesCache),
      error: null
    };
  }
  try {
    const records = await discoverSystemFonts();
    if (!records.length) throw new Error("설치된 폰트를 찾을 수 없습니다.");

    systemFontFacesCache = [];
    systemFontFileWhitelist.clear();
    const familyNames = new Set();
    for (const record of records) {
      const family = String(record?.family || "").trim();
      if (!family) continue;
      familyNames.add(family);
      const rawPath = String(record?.path || "").trim();
      if (!rawPath) continue;
      const normalizedPath = rawPath.replace(/^file:\/\/\//i, "");
      const absolutePath = path.resolve(normalizedPath);
      const extension = path.extname(absolutePath).toLowerCase();
      if (![".ttf", ".otf", ".woff", ".woff2"].includes(extension)) continue;
      if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) continue;
      let weight = Number(record?.weight);
      if (!Number.isFinite(weight)) weight = 400;
      if (weight >= 0 && weight <= 100) weight *= 100;
      weight = Math.min(900, Math.max(100, Math.round(weight)));
      const style = /italic|oblique/i.test(String(record?.style || "")) ? "Italic" : "Normal";

      let id = createHash("sha256").update(absolutePath.toLocaleLowerCase()).digest("hex").slice(0, 20);
      if (systemFontFileWhitelist.has(id) && systemFontFileWhitelist.get(id) !== absolutePath) {
        id = createHash("sha256").update(`${absolutePath}:${Date.now()}:${systemFontFileWhitelist.size}`).digest("hex").slice(0, 20);
      }
      systemFontFileWhitelist.set(id, absolutePath);
      systemFontFacesCache.push({ id, family, weight, style, path: absolutePath });
    }

    systemFontsCache = sortAndDeduplicateFonts([
      ...familyNames,
      ...systemFontFacesCache.map((face) => face.family)
    ]);
    if (!systemFontsCache.length) throw new Error("설치된 폰트를 찾을 수 없습니다.");
    return {
      fonts: [...systemFontsCache],
      weightsByFamily: buildWeightsByFamily(systemFontFacesCache),
      error: null
    };
  } catch (error) {
    const fallback = [...DEFAULT_SYSTEM_FONTS];
    const message = error instanceof Error ? error.message : "시스템 폰트 조회에 실패했습니다.";
    if (!systemFontsCache) systemFontsCache = fallback;
    if (!systemFontFacesCache.length) systemFontFacesCache = [];
    return { fonts: [...systemFontsCache], weightsByFamily: {}, error: message };
  }
}

function scanAvailableLibraries() {
  const scriptsRoot = path.join(projectRoot, "scripts");
  if (!fs.existsSync(scriptsRoot)) return [];
  const names = new Set();
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".gml")) {
        names.add(path.basename(entry.name, path.extname(entry.name)));
      }
    }
  };
  visit(scriptsRoot);
  return [...names].sort();
}

function scanProjectFunctions(attachedFiles = []) {
  const names = new Set();
  const scriptsRoot = path.join(projectRoot, "scripts");
  const visit = (directory) => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".gml")) {
        names.add(path.basename(entry.name, path.extname(entry.name)));
        const source = fs.readFileSync(fullPath, "utf8");
        for (const match of source.matchAll(/\bfunction\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) names.add(match[1]);
      }
    }
  };
  visit(scriptsRoot);
  for (const attached of Array.isArray(attachedFiles) ? attachedFiles : []) {
    const content = typeof attached === "string" ? attached : attached?.content;
    if (typeof content !== "string") continue;
    for (const match of content.matchAll(/\bfunction\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) names.add(match[1]);
  }
  return [...names].sort();
}

function normalizeLibrarySource(source) {
  return String(source || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function sha256Library(source) {
  return createHash("sha256").update(normalizeLibrarySource(source), "utf8").digest("hex");
}

function findProjectYyp() {
  return manager.findYyp();
}

function stripTrailingCommas(text) {
  return stripGmTrailingCommas(text);
}

async function fetchAssetLibraries(names = null) {
  const apiKey = process.env.API_KEY || "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    if (names) {
      const response = await fetch(`${assetServerUrl}/api/libraries/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({ names }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Library bundle request failed (${response.status})`);
      return await response.json();
    }
    const response = await fetch(`${assetServerUrl}/api/libraries`, {
      headers: { "x-api-key": apiKey },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Library status request failed (${response.status})`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function createLibraryBackup(backupRoot, yypPath, names) {
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 17);
  const backupId = timestamp;
  const backupDir = path.join(backupRoot, backupId);
  fs.mkdirSync(backupDir, { recursive: true });
  if (yypPath && fs.existsSync(yypPath)) {
    fs.copyFileSync(yypPath, path.join(backupDir, path.basename(yypPath)));
  }
  for (const name of names) {
    const gmlPath = path.join(projectRoot, "scripts", name, `${name}.gml`);
    if (fs.existsSync(gmlPath)) {
      const backupGml = path.join(backupDir, "scripts", name, `${name}.gml`);
      fs.mkdirSync(path.dirname(backupGml), { recursive: true });
      fs.copyFileSync(gmlPath, backupGml);
    }
  }
  return { backupId, backupDir };
}

function findScriptReference() {
  const scriptsRoot = path.join(projectRoot, "scripts");
  if (!fs.existsSync(scriptsRoot)) return null;
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const found = visit(fullPath);
        if (found) return found;
      } else if (entry.isFile() && entry.name.endsWith(".yy")) {
        try {
          return JSON.parse(stripTrailingCommas(fs.readFileSync(fullPath, "utf8")));
        } catch {
          // Continue looking for a valid script metadata file.
        }
      }
    }
    return null;
  };
  return visit(scriptsRoot);
}

function getYypMetadata(yypPath) {
  try {
    return JSON.parse(stripTrailingCommas(fs.readFileSync(yypPath, "utf8")));
  } catch {
    return null;
  }
}

function matchingBracketIndex(text, openIndex) {
  let depth = 0;
  let quote = false;
  let escaped = false;
  for (let i = openIndex; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") quote = false;
      continue;
    }
    if (char === "\"") quote = true;
    else if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function addYypResource(yypPath, name) {
  const raw = fs.readFileSync(yypPath, "utf8");
  const resourcePath = `scripts/${name}/${name}.yy`;
  if (raw.includes(`"name":"${name}"`) && raw.includes(resourcePath)) return false;
  gmCli.ensureResourceInYyp({
    name,
    path: resourcePath,
    resourceType: "script"
  });
  return true;
}

function createScriptMetadata(name) {
  const scriptDir = path.join(projectRoot, "scripts", name);
  fs.mkdirSync(scriptDir, { recursive: true });
  const yyPath = path.join(scriptDir, `${name}.yy`);
  if (fs.existsSync(yyPath)) return;

  const reference = findScriptReference();
  const yypPath = findProjectYyp();
  const yyp = yypPath ? getYypMetadata(yypPath) : null;
  const gmscriptVersion = reference?.["$GMScript"] || "v1";
  const resourceVersion = reference?.resourceVersion || yyp?.resourceVersion || yyp?.["$GMProject"] || "2.0";
  const parentName = reference?.parent?.name || "Scripts";
  const parentPath = reference?.parent?.path || "folders/Scripts.yy";

  const yy = [
    "{",
    `  "$GMScript":"${gmscriptVersion}",`,
    `  "%Name":"${name}",`,
    "  \"isCompatibility\":false,",
    "  \"isDnD\":false,",
    `  "name":"${name}",`,
    "  \"parent\":{",
    `    "name":"${parentName}",`,
    `    "path":"${parentPath}",`,
    "  },",
    "  \"resourceType\":\"GMScript\",",
    `  "resourceVersion":"${resourceVersion}",`,
    "}"
  ].join("\n");
  writeGmYyText(yyPath, yy);

  if (yypPath) addYypResource(yypPath, name);
}

const historyDir = cachePath(projectRoot, "history");
const workLogPath = path.join(historyDir, "work_log.jsonl");
const chatLogPath = path.join(historyDir, "chat_log.json");
const chatSessionsPath = path.join(historyDir, "chat_sessions.json");
const MAX_CHAT_SESSIONS = 50;

function isValidChatSessionId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

function deriveChatSessionTitle(messages, fallback = "새 대화") {
  if (!Array.isArray(messages)) return fallback;
  const firstUser = messages.find((item) => item?.role === "user" && typeof item?.content === "string" && item.content.trim());
  if (!firstUser) return fallback;
  const firstLine = firstUser.content.trim().split(/\r?\n/)[0].trim();
  return firstLine.length > 32 ? `${firstLine.slice(0, 32)}…` : firstLine;
}

function readLegacyChatLog() {
  if (!fs.existsSync(chatLogPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(chatLogPath, "utf8"));
    return Array.isArray(parsed) ? chatWindow(parsed) : [];
  } catch {
    return [];
  }
}

function createEmptyChatSession(title = "새 대화", id = `s_${randomUUID().replace(/-/g, "").slice(0, 12)}`) {
  const now = Date.now();
  return { id, title, createdAt: now, updatedAt: now, messages: [] };
}

function readChatSessions() {
  fs.mkdirSync(historyDir, { recursive: true });
  if (fs.existsSync(chatSessionsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(chatSessionsPath, "utf8"));
      if (parsed && Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
        const sessions = parsed.sessions
          .filter((item) => item && isValidChatSessionId(item.id))
          .slice(0, MAX_CHAT_SESSIONS)
          .map((item) => ({
            id: item.id,
            title: typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 60) : deriveChatSessionTitle(item.messages),
            createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now(),
            updatedAt: Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : Date.now(),
            messages: Array.isArray(item.messages) ? chatWindow(item.messages) : []
          }));
        if (sessions.length > 0) {
          const activeSessionId = sessions.some((s) => s.id === parsed.activeSessionId)
            ? parsed.activeSessionId
            : sessions[0].id;
          return { activeSessionId, sessions };
        }
      }
    } catch {
      // Fall through to legacy migration when file is damaged.
    }
  }
  const legacyMessages = readLegacyChatLog();
  const now = Date.now();
  const defaultSession = {
    id: "default",
    title: legacyMessages.length ? deriveChatSessionTitle(legacyMessages, "기본 대화") : "새 대화",
    createdAt: now,
    updatedAt: now,
    messages: legacyMessages
  };
  return { activeSessionId: defaultSession.id, sessions: [defaultSession] };
}

function writeChatSessions(state) {
  fs.mkdirSync(historyDir, { recursive: true });
  const sessions = Array.isArray(state?.sessions) && state.sessions.length
    ? state.sessions.slice(0, MAX_CHAT_SESSIONS).map((item) => ({
        ...item,
        messages: Array.isArray(item.messages) ? chatWindow(item.messages) : []
      }))
    : [createEmptyChatSession()];
  const activeSessionId = sessions.some((s) => s.id === state?.activeSessionId)
    ? state.activeSessionId
    : sessions[0].id;
  const normalized = { activeSessionId, sessions };
  writeJsonAtomic(chatSessionsPath, normalized);
  const active = sessions.find((s) => s.id === activeSessionId) || sessions[0];
  writeJsonAtomic(chatLogPath, active.messages);
  return normalized;
}

function summarizeChatSessions(state) {
  return {
    activeSessionId: state.activeSessionId,
    sessions: state.sessions
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(({ id, title, createdAt, updatedAt, messages }) => ({
        id,
        title,
        createdAt,
        updatedAt,
        messageCount: Array.isArray(messages) ? messages.length : 0
      }))
  };
}

function readChatLog(sessionId) {
  const state = readChatSessions();
  const targetId = isValidChatSessionId(sessionId) ? sessionId : state.activeSessionId;
  const target = state.sessions.find((s) => s.id === targetId) || state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0];
  return target ? target.messages : [];
}

function writeChatLog(messages, sessionId) {
  const state = readChatSessions();
  const targetId = isValidChatSessionId(sessionId) && state.sessions.some((s) => s.id === sessionId)
    ? sessionId
    : state.activeSessionId;
  const recent = Array.isArray(messages) ? chatWindow(messages) : [];
  const nextSessions = state.sessions.map((s) => {
    if (s.id !== targetId) return s;
    const nextTitle = (!s.title || s.title === "새 대화") && recent.length
      ? deriveChatSessionTitle(recent, s.title || "새 대화")
      : s.title;
    return { ...s, title: nextTitle, updatedAt: Date.now(), messages: recent };
  });
  writeChatSessions({ activeSessionId: targetId, sessions: nextSessions });
  return recent;
}

function setChatApplyState(messageId, applyState) {
  if (!messageId) return;
  const chatMessages = readChatLog();
  let found = false;
  const updated = chatMessages.map((chatMessage) => {
    if (chatMessage.id !== messageId) return chatMessage;
    found = true;
    return { ...chatMessage, applyState };
  });
  if (found) writeChatLog(updated);
}

function readWorkLog(limit = 5) {
  fs.mkdirSync(historyDir, { recursive: true });
  if (!fs.existsSync(workLogPath)) return [];
  return fs.readFileSync(workLogPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-limit)
    .map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter(Boolean)
    .map((item) => {
      if (typeof item === "string") return item.slice(0, 120);
      if (typeof item === "object") return JSON.stringify(item).slice(0, 120);
      return String(item).slice(0, 120);
    });
}

function appendWorkLog(entry) {
  fs.mkdirSync(historyDir, { recursive: true });
  fs.appendFileSync(workLogPath, `${JSON.stringify(entry)}\n`, "utf8");
}

let gameProcess = null;
let gameRunTimer = null;
let gameStopPromise = null;
let gameLastExitCode = null;
let gameLogs = [];
let lastGameLogLine = null;
let gameLastError = null;
let cleanInProgress = false;
const MAX_GAME_LOG_LINES = 5000;

const GAME_ERROR_LINE_RE = /compile\s+errors?|compilation\s+failed|\b(?:fatal|failed|exception)\b|push\s*::|at gml_/i;
const ZERO_ERROR_ONLY_RE = /\b0\s+error(?:\(s\)|s)?\b/i;

function isGameErrorLogLine(text) {
  const line = String(text || "");
  if (GAME_ERROR_LINE_RE.test(line)) return true;
  if (/\berror\b/i.test(line) && !ZERO_ERROR_ONLY_RE.test(line)) return true;
  return false;
}

function stripAnsi(text) {
  return String(text)
    .replace(/\x1B(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\)|[@-_])/g, "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/\x9B[0-?]*[ -\/]*[@-~]/g, "");
}

function parseGameMakerLastError(exitCode) {
  const plainLines = gameLogs.map((line) => line.replace(/^\[[^\]]+\]\s+\[(?:stdout|stderr)\]\s*/, ""));
  const startPatterns = [
    /ERROR in action number/i,
    /FATAL ERROR/i,
    /Push\s*::\s*Execution Error/i,
    /Compile Errors?/i,
    /\bError\s*:/i,
    /\bException\b/i
  ];
  const startIndex = plainLines.findIndex((line) => startPatterns.some((pattern) => pattern.test(line)));
  if (startIndex < 0) {
    if (exitCode === 0) return null;
    const relevant = plainLines.filter((line) =>
      /\berror\b|\bfatal\b|exception|failed|compile|at gml_/i.test(line)
    );
    if (!relevant.length) return null;
    return {
      summary: relevant[0],
      rawTrace: plainLines.join("\n").trim(),
      exitCode,
      timestamp: new Date().toISOString()
    };
  }

  const stackLines = [];
  for (let index = startIndex; index < plainLines.length && stackLines.length < 80; index += 1) {
    const line = plainLines[index];
    stackLines.push(line);
    if (stackLines.length > 1 && /^\s*$/.test(line)) break;
  }
  const rawTrace = stackLines.join("\n");
  const summary = stackLines.find((line) => !/^\[|\]$/.test(line)) || rawTrace.split("\n")[0];
  return {
    summary,
    rawTrace,
    exitCode,
    timestamp: new Date().toISOString()
  };
}

let gameLogBroadcastTimer = null;
function scheduleGameLogBroadcast() {
  if (disposed || gameLogBroadcastTimer) return;
  gameLogBroadcastTimer = setTimeout(() => {
    gameLogBroadcastTimer = null;
    if (disposed) return;
    broadcast({
      gameStatus: getGameStatus(),
      gameLogs: gameLogs.slice(-500)
    });
  }, 120);
}

function appendGameLog(stream, text) {
  let added = false;
  for (const rawLine of stripAnsi(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === lastGameLogLine) continue;
    lastGameLogLine = line;
    gameLogs.push(`[${new Date().toISOString()}] [${stream}] ${line}`);
    added = true;
  }
  if (!added) return;
  if (gameLogs.length > MAX_GAME_LOG_LINES) {
    gameLogs = gameLogs.slice(-MAX_GAME_LOG_LINES);
  }
  scheduleGameLogBroadcast();
}

function createGameOutputBuffer(stream) {
  let rawBuffer = "";

  function processRawBuffer(final = false) {
    rawBuffer = rawBuffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const parts = rawBuffer.split("\n");
    if (final) {
      rawBuffer = "";
    } else {
      rawBuffer = parts.pop() || "";
    }

    if (parts.length) appendGameLog(stream, parts.join("\n"));
  }

  return {
    push(chunk) {
      rawBuffer += chunk.toString();
      processRawBuffer(false);
    },
    flush() {
      processRawBuffer(true);
    }
  };
}

let gameStatus = "idle";
let activeBuildMode = null; // "run" | "package" | null
let gameStarting = false;
let playtestInProgress = false;
let activePlaytestStop = null;
let windowsBuildState = {
  active: false,
  runtime: "vm",
  packageType: "zip",
  config: "Default",
  outputPath: "",
  outputDir: "",
  fileName: "",
  startedAt: null,
  finishedAt: null,
  lastExitCode: null,
  lastOutputFile: "",
  lastOutputSize: 0,
  error: null
};
const allowedBuildArtifacts = new Map(); // normalizedPath -> absolutePath

function getGameStatus() {
  return {
    status: gameStatus,
    mode: activeBuildMode,
    available: Boolean(gmCli.yypPath),
    running: Boolean(gameProcess && gameProcess.exitCode === null),
    cleaning: cleanInProgress,
    lastExitCode: gameLastExitCode,
    lastError: gameLastError,
    pid: gameProcess?.pid || null,
    windowsBuild: windowsBuildState
  };
}

function setGameStatus(status) {
  gameStatus = status;
  if (gameLogBroadcastTimer) {
    clearTimeout(gameLogBroadcastTimer);
    gameLogBroadcastTimer = null;
  }
  broadcast({ gameStatus: getGameStatus(), gameLogs: gameLogs.slice(-500) });
}

async function performClean() {
  if (gameStarting || playtestInProgress || (gameProcess && gameProcess.exitCode === null)) {
    const error = new Error(playtestInProgress
      ? "플레이 검사가 진행 중입니다. 잠시 후 다시 시도해 주세요."
      : "실행 중인 게임 또는 빌드를 먼저 종료해 주세요.");
    error.statusCode = 409;
    throw error;
  }
  if (cleanInProgress) {
    const error = new Error("빌드 캐시 정리가 이미 진행 중입니다.");
    error.statusCode = 409;
    throw error;
  }

  cleanInProgress = true;
  setGameStatus("cleaning");
  const startedAt = Date.now();
  try {
    await gmCli.cleanCache();
    const ms = Date.now() - startedAt;
    setGameStatus("idle");
    return {
      ok: true,
      method: "official-cache build-* cleanup",
      ms,
      message: "빌드 캐시 정리 완료 (런타임과 라이선스는 유지)"
    };
  } catch (error) {
    setGameStatus("error");
    throw error;
  } finally {
    cleanInProgress = false;
    setGameStatus(gameStatus === "error" ? "error" : "idle");
  }
}

const controllers = sharedControllers(app);
// Resized RGBA frames include both flattened and editable PNGs in a single save.
app.put("/local/sprites/:name/frames", express.json({ limit: "96mb" }));
app.use(express.json({ limit: "20mb" }));

// Serialize project writes and chat history mutations per project context so
// concurrent auto-saves, manual saves, package imports, and agent steps never
// interleave read-modify-write sequences on .yyp/.resource_order/.yy files.
// Placed after express.json() so request bodies finish parsing before queueing,
// and tracks pre-lock disconnects so aborted queued requests never deadlock.
function runWithHttpLock(lock, req, res, next) {
  let closedBeforeLock = false;
  const markClosed = () => { closedBeforeLock = true; };
  res.once("close", markClosed);
  void lock.run(() => new Promise((resolve) => {
    res.off("close", markClosed);
    if (closedBeforeLock || res.writableEnded || res.closed || res.destroyed) {
      resolve();
      return;
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      res.off("finish", release);
      res.off("close", release);
      res.off("error", release);
      resolve();
    };
    res.once("finish", release);
    res.once("close", release);
    res.once("error", release);
    try {
      next();
    } catch (error) {
      release();
      next(error);
    }
  }));
}

app.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const reqPath = req.path.toLowerCase();
  if (reqPath.includes("/chat-sessions") || reqPath.includes("/chat-history")) {
    runWithHttpLock(projectLocks.chat, req, res, next);
    return;
  }
  const skipWriteLock =
    /\/(?:agent\/(?:chat|compact|cancel|approval|context|shader-preview)|files\/read|gml\/|analyze-order|code\/inline-(?:suggest|fix)|ai-generate|ai\/(?:generate|suggest|elevenlabs)|command|game\/|build\/|packages\/(?:inspect|export|gmpm\/(?:catalog|detail|search|sources))|clean)/i.test(reqPath);
  if (skipWriteLock) return next();
  runWithHttpLock(projectLocks.write, req, res, next);
});

const resources = resourceSync({ root:projectRoot, safe:assertSafeProjectPath, publish:notifyEditors, lock:projectLocks.write });
resources.registrations(manager.projectMap.resources);
app.use(resources.middleware);
registerMetadata(app, projectRoot);
  const liveProject = registerLiveProject(app, { project, workspaceId, writeLock: projectLocks.write, notifyEditors, studioOpen,
    roomInfo: () => manager.projectMap.roomMeta });
const studio = registerStudio(app, project, workspaceId, (paths, settingsChanged) => {
  if (settingsChanged) notifyEditors({kind:"studioSettings"});
  if (!paths.length) return;
  for (const file of paths) liveProject.change(path.join(projectRoot, file));
  const structural = paths.some(p => /\.yyp?$/i.test(p));
  if (structural) manager.initialize();
  for (const file of paths) manager.updateFileCache(file);
  const sources = paths.filter(p => /\.gml$/i.test(p));
  if (structural || sources.length) invalidateGmlIndex(structural ? undefined : sources);
  const agentChange = { id:randomUUID(), paths };
  broadcast({ status:"synchronized", projectMap:manager.projectMap, recentlyModified:manager.recentlyModified, agentChange });
  // The normal resource stream pauses in background tabs. Deliver every
  // changed path on the always-connected workspace stream as well.
  notifyEditors({kind:"studioSaved",agentChange});
});
const includedFilesRoot = path.resolve(projectRoot, "datafiles");
const includedTextExtensions = new Set([
  ".txt", ".json", ".csv", ".ini", ".xml", ".md", ".markdown",
  ".yaml", ".yml", ".cfg", ".conf", ".shader", ".gml", ".glsl",
  ".hlsl", ".js", ".jsx", ".ts", ".tsx", ".css", ".html", ".log"
]);

function ensureIncludedFilesRoot() {
  assertSafeProjectPath(includedFilesRoot);
  fs.mkdirSync(includedFilesRoot, { recursive: true });
  return includedFilesRoot;
}

function isInsideIncludedFiles(targetPath) {
  const relative = path.relative(includedFilesRoot, targetPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function normalizeIncludedPath(input, { allowRoot = false } = {}) {
  const raw = String(input ?? "").replace(/\\/g, "/").trim();
  if (!raw) {
    if (allowRoot) return { relPath: "", targetPath: includedFilesRoot };
    throw Object.assign(new Error("경로가 필요합니다."), { status: 400 });
  }
  if (raw.includes("\0") || path.posix.isAbsolute(raw) || /^[a-zA-Z]:\//.test(raw)) {
    throw Object.assign(new Error("허용되지 않은 경로입니다."), { status: 400 });
  }
  const segments = raw.split("/").filter((segment) => segment && segment !== ".");
  if ((!allowRoot && !segments.length) || segments.some(segment => segment === ".." || /[:\0]|[. ]$/.test(segment))) {
    throw Object.assign(new Error("datafiles 루트 밖의 경로는 사용할 수 없습니다."), { status: 400 });
  }
  const targetPath = path.resolve(includedFilesRoot, ...segments);
  if (!isInsideIncludedFiles(targetPath)) {
    throw Object.assign(new Error("datafiles 루트 밖의 경로는 사용할 수 없습니다."), { status: 400 });
  }
  assertSafeProjectPath(targetPath);
  return { relPath: segments.join("/"), targetPath };
}

function assertIncludedName(name) {
  const value = String(name ?? "").trim();
  if (!value || value === "." || value === "..") {
    throw Object.assign(new Error("유효한 이름을 입력하세요."), { status: 400 });
  }
  if (/[\u0000-\u001f\\/:*?"<>|]/.test(value)) {
    throw Object.assign(new Error('이름에 \\ / : * ? " < > | 또는 제어 문자를 사용할 수 없습니다.'), { status: 400 });
  }
  if (value !== value.trim()) {
    throw Object.assign(new Error("이름 앞뒤 공백은 사용할 수 없습니다."), { status: 400 });
  }
  return value;
}

function assertRealIncludedPath(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  const rootReal = fs.realpathSync(includedFilesRoot);
  const targetReal = fs.realpathSync(targetPath);
  const relative = path.relative(rootReal, targetReal);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw Object.assign(new Error("datafiles 루트 밖의 경로는 사용할 수 없습니다."), { status: 400 });
  }
}

function parentIncludedRel(relPath) {
  const normalized = String(relPath || "").replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(0, index) : "";
}

function naturalIncludedNameCompare(left, right) {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

async function scanIncludedTree(directoryPath, relDirectory = "") {
  // The route has already checked and created the root. Never recreate a
  // subfolder that disappeared during an external editor's rename.
  let entries;
  try {
    entries = await fs.promises.readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  const folders = [];
  const files = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const relPath = relDirectory ? `${relDirectory}/${entry.name}` : entry.name;
    const targetPath = path.join(directoryPath, entry.name);
    let stat;
    try {
      stat = await fs.promises.lstat(targetPath);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
      throw error;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      folders.push({
        name: entry.name,
        relPath,
        type: "folder",
        size: 0,
        mtimeMs: stat.mtimeMs,
        ext: "",
        children: await scanIncludedTree(targetPath, relPath)
      });
    } else if (stat.isFile()) {
      files.push({
        name: entry.name,
        relPath,
        type: "file",
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ext: path.extname(entry.name).toLowerCase(),
        children: []
      });
    }
  }

  folders.sort((left, right) => naturalIncludedNameCompare(left.name, right.name));
  files.sort((left, right) => naturalIncludedNameCompare(left.name, right.name));
  return [...folders, ...files];
}

// Serialize async uploads, moves, deletes and text saves through completion,
// including a disconnected client's pending writes. Reads never join this queue.
let includedWrite = Promise.resolve();
function queueIncludedWrite(handler) {
  return (req, res) => {
    const result = includedWrite.then(() => { if (!res.destroyed) return handler(req, res); });
    includedWrite = result.catch(() => {});
    return result;
  };
}

const includedUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 64 * 1024 * 1024, files: 50 }
});

registerModels3d(controllers.routes, {
  projectRoot, requireProjectYyp, getProjectResourceOrderPath, assertSafeProjectPath,
  async refresh(runtimeChanged) {
    manager.initialize();
    if (!runtimeChanged) return;
    invalidateGmlProjectSymbols();
    await gmlParserManager.refresh().catch(() => {});
  }
});

registerTextureGroups(controllers.routes, {
  projectRoot, requireProjectYyp, assertSafeProjectPath, gmCli,
  invalidateCaches(spritePaths = []) {
    if (Array.isArray(spritePaths) && spritePaths.length) {
      for (const p of spritePaths) spriteMetadataCache.delete(path.resolve(p));
    } else {
      spriteMetadataCache.clear();
    }
    manager.initialize();
  }
});

registerPackageManager(controllers.routes, {
  projectRoot, requireProjectYyp, getProjectResourceOrderPath, assertSafeProjectPath, gmCli,
  invalidateCaches() {
    spriteMetadataCache.clear();
    manager.initialize();
    invalidateGmlProjectSymbols();
    void gmlParserManager.refresh().catch(() => {});
  }
});

registerObjectVariables(controllers.routes, {
  projectRoot, assertSafeProjectPath,
  invalidateCaches() {
    manager.initialize();
    invalidateGmlProjectSymbols();
  }
});

controllers.routes.get("/local/included-files/tree", async (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const stat = await fs.promises.stat(includedFilesRoot);
    const root = {
      name: "datafiles",
      relPath: "",
      type: "folder",
      size: 0,
      mtimeMs: stat.mtimeMs,
      ext: "",
      children: await scanIncludedTree(includedFilesRoot)
    };
    res.json({ ok: true, root, tree: root });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "Included Files 트리를 읽을 수 없습니다." });
  }
});

app.post("/local/included-files/upload", includedUpload.array("files", 100), queueIncludedWrite(async (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const targetDir = normalizeIncludedPath(req.body?.targetDir, { allowRoot: true });
    if (!fs.existsSync(targetDir.targetPath)) {
      await fs.promises.mkdir(targetDir.targetPath, { recursive: true });
    }
    const stat = await fs.promises.stat(targetDir.targetPath);
    if (!stat.isDirectory()) {
      return res.status(400).json({ ok: false, error: "targetDir이 폴더가 아닙니다." });
    }
    assertRealIncludedPath(targetDir.targetPath);

    const overwrite = String(req.body?.overwrite ?? "false").toLowerCase() === "true";
    const uploaded = [];
    const skipped = [];
    for (const file of req.files || []) {
      const fileName = path.basename(String(file.originalname || "").replace(/\\/g, "/"));
      const safeName = assertIncludedName(fileName);
      const targetPath = path.join(targetDir.targetPath, safeName);
      const normalizedTarget = normalizeIncludedPath(
        targetDir.relPath ? `${targetDir.relPath}/${safeName}` : safeName
      );
      if (normalizedTarget.targetPath !== targetPath) {
        return res.status(400).json({ ok: false, error: "허용되지 않은 업로드 파일명입니다." });
      }
      if (fs.existsSync(targetPath) && !overwrite) {
        skipped.push(targetDir.relPath ? `${targetDir.relPath}/${safeName}` : safeName);
        continue;
      }
      await fs.promises.writeFile(targetPath, file.buffer, { flag: "w" });
      uploaded.push({
        name: safeName,
        relPath: targetDir.relPath ? `${targetDir.relPath}/${safeName}` : safeName,
        size: file.size
      });
    }
    if (!uploaded.length && !(req.files || []).length) {
      return res.status(400).json({ ok: false, error: "업로드할 파일이 필요합니다." });
    }
    if (!uploaded.length && skipped.length) {
      return res.status(409).json({ ok: false, error: "같은 이름의 파일이 이미 존재합니다.", skipped });
    }
    res.status(200).json({ ok: true, uploaded, skipped, targetDir: targetDir.relPath });
  } catch (error) {
    res.status(error.status || (error.code === "LIMIT_FILE_SIZE" ? 413 : 500))
      .json({ ok: false, error: error.message || "파일 업로드에 실패했습니다." });
  }
}));

app.post("/local/included-files/folder", queueIncludedWrite(async (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const parent = normalizeIncludedPath(req.body?.parentDir, { allowRoot: true });
    const name = assertIncludedName(req.body?.name);
    const targetPath = path.join(parent.targetPath, name);
    const target = normalizeIncludedPath(parent.relPath ? `${parent.relPath}/${name}` : name);
    if (target.targetPath !== targetPath) {
      return res.status(400).json({ ok: false, error: "허용되지 않은 폴더명입니다." });
    }
    assertRealIncludedPath(parent.targetPath);
    if (fs.existsSync(targetPath)) {
      return res.status(409).json({ ok: false, error: "같은 이름의 파일 또는 폴더가 이미 존재합니다." });
    }
    await fs.promises.mkdir(targetPath, { recursive: false });
    res.status(201).json({
      ok: true,
      folder: { name, relPath: target.relPath, type: "folder", size: 0, mtimeMs: Date.now(), ext: "", children: [] }
    });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "폴더를 만들 수 없습니다." });
  }
}));

app.post("/local/included-files/rename", queueIncludedWrite(async (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const source = normalizeIncludedPath(req.body?.relPath);
    assertRealIncludedPath(source.targetPath);
    if (!fs.existsSync(source.targetPath)) {
      return res.status(404).json({ ok: false, error: "대상 항목을 찾을 수 없습니다." });
    }
    const newName = assertIncludedName(req.body?.newName);
    const parentRel = parentIncludedRel(source.relPath);
    const destination = normalizeIncludedPath(parentRel ? `${parentRel}/${newName}` : newName);
    if (fs.existsSync(destination.targetPath) && destination.targetPath !== source.targetPath) {
      return res.status(409).json({ ok: false, error: "같은 이름의 파일 또는 폴더가 이미 존재합니다." });
    }
    await fs.promises.rename(source.targetPath, destination.targetPath);
    const stat = await fs.promises.stat(destination.targetPath);
    res.json({
      ok: true,
      item: {
        name: newName,
        relPath: destination.relPath,
        type: stat.isDirectory() ? "folder" : "file",
        size: stat.isDirectory() ? 0 : stat.size,
        mtimeMs: stat.mtimeMs,
        ext: stat.isDirectory() ? "" : path.extname(newName).toLowerCase(),
        children: []
      }
    });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "이름을 변경할 수 없습니다." });
  }
}));

app.post("/local/included-files/move", queueIncludedWrite(async (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const source = normalizeIncludedPath(req.body?.srcPath);
    const dest = normalizeIncludedPath(req.body?.destDir, { allowRoot: true });
    assertRealIncludedPath(source.targetPath);
    assertRealIncludedPath(dest.targetPath);
    if (!fs.existsSync(source.targetPath)) {
      return res.status(404).json({ ok: false, error: "이동할 항목을 찾을 수 없습니다." });
    }
    if (!fs.existsSync(dest.targetPath) || !(await fs.promises.stat(dest.targetPath)).isDirectory()) {
      return res.status(400).json({ ok: false, error: "이동 대상 폴더가 유효하지 않습니다." });
    }

    const sourceRel = source.relPath.replace(/\//g, path.sep);
    const sourceFull = path.resolve(includedFilesRoot, sourceRel);
    const destFull = path.resolve(dest.targetPath);
    if (sourceFull === destFull || destFull.startsWith(sourceFull + path.sep)) {
      return res.status(400).json({ ok: false, error: "자기 자신 또는 하위 폴더로 이동할 수 없습니다." });
    }

    const sourceName = path.basename(source.targetPath);
    const destinationPath = path.join(dest.targetPath, sourceName);
    if (fs.existsSync(destinationPath) && destinationPath !== source.targetPath) {
      return res.status(409).json({ ok: false, error: "이동 대상에 같은 이름의 항목이 이미 있습니다." });
    }
    await fs.promises.rename(source.targetPath, destinationPath);
    const movedRel = dest.relPath ? `${dest.relPath}/${sourceName}` : sourceName;
    res.json({ ok: true, relPath: movedRel, srcPath: source.relPath, destDir: dest.relPath });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "항목을 이동할 수 없습니다." });
  }
}));

app.delete("/local/included-files", queueIncludedWrite(async (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const relPath = req.query?.relPath ?? req.body?.relPath;
    const target = normalizeIncludedPath(relPath);
    assertRealIncludedPath(target.targetPath);
    if (!fs.existsSync(target.targetPath)) {
      return res.status(404).json({ ok: false, error: "삭제할 항목을 찾을 수 없습니다." });
    }
    await fs.promises.rm(target.targetPath, { recursive: true, force: true });
    res.json({ ok: true, relPath: target.relPath });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "항목을 삭제할 수 없습니다." });
  }
}));

controllers.routes.get("/local/included-files/content", (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const target = normalizeIncludedPath(req.query?.path);
    assertRealIncludedPath(target.targetPath);
    if (!fs.existsSync(target.targetPath) || !fs.statSync(target.targetPath).isFile()) {
      return res.status(404).json({ ok: false, error: "텍스트 파일을 찾을 수 없습니다." });
    }
    if (!includedTextExtensions.has(path.extname(target.targetPath).toLowerCase())) {
      return res.status(415).json({ ok: false, error: "이 파일은 텍스트 편집 대상으로 지원되지 않습니다." });
    }
    const content = fs.readFileSync(target.targetPath, "utf8");
    res.json({ ok: true, path: target.relPath, content, size: fs.statSync(target.targetPath).size });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "파일 내용을 읽을 수 없습니다." });
  }
});

controllers.routes.put("/local/included-files/content", queueIncludedWrite((req, res) => {
  try {
    ensureIncludedFilesRoot();
    const target = normalizeIncludedPath(req.body?.path);
    const create = req.agent && req.body.create && !fs.existsSync(target.targetPath);
    if (!create) {
      assertRealIncludedPath(target.targetPath);
      if (!fs.existsSync(target.targetPath) || !fs.statSync(target.targetPath).isFile()) {
        return res.status(404).json({ ok: false, error: "텍스트 파일을 찾을 수 없습니다." });
      }
    }
    if (!includedTextExtensions.has(path.extname(target.targetPath).toLowerCase())) {
      return res.status(415).json({ ok: false, error: "이 파일은 텍스트 편집 대상으로 지원되지 않습니다." });
    }
    if (typeof req.body?.content !== "string") {
      return res.status(400).json({ ok: false, error: "content 문자열이 필요합니다." });
    }
    if (create) fs.mkdirSync(path.dirname(target.targetPath), { recursive: true });
    fs.writeFileSync(target.targetPath, req.body.content, { encoding: "utf8", flag: create ? "wx" : "w" });
    const stat = fs.statSync(target.targetPath);
    res.json({ ok: true, path: target.relPath, size: stat.size, mtimeMs: stat.mtimeMs });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "파일 내용을 저장할 수 없습니다." });
  }
}));

app.get("/local/included-files/raw", (req, res) => {
  try {
    ensureIncludedFilesRoot();
    const target = normalizeIncludedPath(req.query?.path);
    assertRealIncludedPath(target.targetPath);
    if (!fs.existsSync(target.targetPath) || !fs.statSync(target.targetPath).isFile()) {
      return res.status(404).json({ ok: false, error: "파일을 찾을 수 없습니다." });
    }
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(target.targetPath);
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || "파일을 제공할 수 없습니다." });
  }
});

function sendGeminiRouteError(res, error, fallbackMessage) {
  if (error?.code === "AI_AGENT_WEEKLY_LIMIT_EXCEEDED"
    || error?.code === "AI_AGENT_DAILY_LIMIT_EXCEEDED"
    || error?.code === "GEMINI_DAILY_LIMIT_EXCEEDED") {
    const weeklyLimit = Number(error.credits?.weeklyLimit || readAIAgentWeeklyCreditLimit(process.env));
    return res.status(429).json({
      ok: false,
      error: `주간 AI 에이전트 크레딧 한도(${weeklyLimit} 크레딧)를 초과했습니다.`,
      credits: error.credits || null
    });
  }
  return res.status(error?.status || 500).json({
    ok: false,
    error: error?.message || fallbackMessage,
    code: error?.code || null,
    upstreamStatus: error?.upstreamStatus ?? null
  });
}

app.get("/api/local/project", (_req, res) => {
  res.json({
    projectRoot,
    projectMap: manager.projectMap,
    availableLibraries: scanAvailableLibraries(),
    projectFunctions: scanProjectFunctions(),
    recentlyModified: manager.recentlyModified
  });
});

app.post(["/api/local/tools/execute", "/local/tools/execute"], (req, res) => {
  const name = String(req.body?.name || "");
  const args = req.body?.args && typeof req.body.args === "object" ? req.body.args : {};
  if (!["read_file", "get_room_info", "get_object_info", "search_gml"].includes(name)) {
    return res.status(400).json({ ok: false, error: `Unknown read tool: ${name}` });
  }
  res.json(executeLocalReadTool(name, args));
});

function resolveReadToolPath(relativePath) {
  if (typeof relativePath !== "string" || !relativePath.trim()) return null;
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) return null;
  return manager.resolveSafe(normalized);
}

function executeReadFile(args = {}) {
  const filePath = resolveReadToolPath(args.path);
  const requestedPath = String(args.path || "");
  if (!filePath) return { ok: false, error: `Invalid project path: ${requestedPath}`, hint: "project-relative 경로를 사용하고, search_gml 또는 get_object_info로 실제 경로를 확인하세요." };
  if (!fs.existsSync(filePath)) return { ok: false, error: `File not found: ${requestedPath}`, hint: "search_gml 또는 get_object_info로 실제 경로를 확인하세요." };
  if (!fs.statSync(filePath).isFile()) return { ok: false, error: `Path is not a file: ${requestedPath}`, hint: "파일 경로인지 확인하세요." };

  const allLines = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const startLine = Math.max(1, Number.parseInt(args.startLine, 10) || 1);
  const endLine = Math.max(startLine, Number.parseInt(args.endLine, 10) || Math.min(startLine + 199, allLines.length));
  const boundedEnd = Math.min(endLine, startLine + 199, allLines.length);
  const selected = allLines.slice(startLine - 1, boundedEnd);
  let text = selected.map((line, index) => `${startLine + index}: ${line}`).join("\n");
  let truncated = false;
  if (Buffer.byteLength(text, "utf8") > 8000) {
    text = text.slice(0, 8000);
    truncated = true;
  }
  if (boundedEnd < allLines.length) truncated = true;
  return {
    ok: true,
    path: String(args.path || "").replace(/\\/g, "/"),
    startLine,
    endLine: boundedEnd,
    truncated,
    notice: truncated ? "출력 제한으로 절단되었습니다. 필요한 범위를 줄여 다시 요청하세요." : "",
    content: text
  };
}

function executeGetRoomInfo(args = {}) {
  const roomName = String(args.roomName || "").trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(roomName) || roomName === "." || roomName === "..") {
    return { ok: false, error: `Invalid room name: ${roomName}`, hint: "사용 가능한 룸 목록에서 이름을 확인하세요." };
  }
  const relative = `rooms/${roomName}/${roomName}.yy`;
  const filePath = resolveReadToolPath(relative);
  if (!filePath || !fs.existsSync(filePath)) {
    const availableRooms = fs.existsSync(path.join(projectRoot, "rooms"))
      ? fs.readdirSync(path.join(projectRoot, "rooms"), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()
          .slice(0, 20)
      : [];
    return buildMissingRoomToolResult(roomName, availableRooms);
  }
  try {
    const room = JSON.parse(stripTrailingCommas(fs.readFileSync(filePath, "utf8")));
    const layers = [];
    const instances = [];
    let totalInstances = 0;
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      const isInstanceLayer = node["$GMRInstanceLayer"] !== undefined || node.resourceType === "GMRInstanceLayer";
      if (isInstanceLayer) {
        const name = node.name || node["%Name"];
        if (typeof name === "string" && name.trim()) {
          const layerInstances = Array.isArray(node.instances) ? node.instances : [];
          layers.push({
            name: name.trim(),
            depth: Number(node.depth || 0),
            instanceCount: layerInstances.length
          });
          totalInstances += layerInstances.length;
          for (const instance of layerInstances) {
            instances.push({
              name: String(instance.name || instance["%Name"] || ""),
              objectName: String(instance.objectId?.name || ""),
              layerName: name.trim(),
              x: Number(instance.x || 0),
              y: Number(instance.y || 0),
              hasCreationCode: instance.hasCreationCode === true
            });
          }
        }
      }
      if (Array.isArray(node.layers)) node.layers.forEach(visit);
    };
    (Array.isArray(room.layers) ? room.layers : []).forEach(visit);
    const limitedInstances = instances.slice(0, 50);
    return {
      ok: true,
      roomName: room["%Name"] || room.name || roomName,
      width: Number(room.width || 0),
      height: Number(room.height || 0),
      instanceLayers: [...new Map(layers.map((layer) => [layer.name, layer])).values()],
      instances: limitedInstances,
      totalInstances,
      truncated: totalInstances > limitedInstances.length
    };
  } catch (error) {
    return { ok: false, error: `Failed to parse room: ${roomName}`, hint: "파일 형식을 확인하거나 read_file로 원본을 확인하세요.", detail: error instanceof Error ? error.message : String(error) };
  }
}

function executeGetObjectInfo(args = {}) {
  return executeGetObjectInfoFromDisk({
    objectName: args.objectName,
    yypPath: findProjectYyp(),
    projectRoot,
    toRelative: (filePath) => manager.toRelative(filePath)
  });
}

function executeSearchGml(args = {}) {
  const query = String(args.query || "");
  if (!query.trim()) return { ok: false, error: "search_gml query is required", hint: "검색할 GML 식별자나 문자열을 입력하세요.", matches: [] };
  const maxResults = Math.min(100, Math.max(1, Number.parseInt(args.maxResults, 10) || 20));
  const matches = [];
  const keywords = query.includes("|")
    ? query.split("|").map((keyword) => keyword.trim()).filter(Boolean)
    : [query.trim()];
  if (!keywords.length) return { ok: false, error: "search_gml query is required", hint: "검색할 GML 식별자나 문자열을 입력하세요.", matches: [] };
  const visit = (directory) => {
    if (matches.length >= maxResults || !fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (matches.length >= maxResults) break;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".gml")) {
        const relative = manager.toRelative(fullPath);
        const text = fs.readFileSync(fullPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const lines = text.split("\n");
        for (let index = 0; index < lines.length && matches.length < maxResults; index += 1) {
          const foldedLine = lines[index].toLocaleLowerCase();
          if (keywords.some((keyword) => foldedLine.includes(keyword.toLocaleLowerCase()))) {
            matches.push({ path: relative, line: index + 1, code: lines[index].slice(0, 500) });
          }
        }
      }
    }
  };
  visit(path.join(projectRoot, "objects"));
  visit(path.join(projectRoot, "scripts"));
  return { ok: true, query, keywords, maxResults, matches };
}

const spriteMetadataCache = new Map();
let spriteScanProjectRoot = projectRoot;

function parseGmJson(text) {
  return parseGmJsonShared(text);
}

function updateYyNumericField(rawText, key, value) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`("${escapedKey}"\\s*:\\s*)[-+]?(?:\\d+\\.\\d*|\\.\\d+|\\d+)(?:e[+-]?\\d+)?`, "i");
  let found = false;
  const updated = String(rawText).replace(pattern, (_match, prefix) => {
    found = true;
    return `${prefix}${String(value)}`;
  });
  return found ? updated : rawText;
}

function resetSpriteCache(projectRootChanged = false) {
  if (projectRootChanged) spriteScanProjectRoot = projectRoot;
  spriteMetadataCache.clear();
}

function getSpriteFolder(metadata) {
  const parent = metadata?.parent?.path;
  if (typeof parent !== "string") return "";
  const normalized = parent.replace(/\\/g, "/");
  return /^folders\//i.test(normalized) ? normalized.slice(8).replace(/\.yy$/i, "") : "";
}

function getOriginPresetName(preset) {
  const presets = [
    "Top Left", "Top Center", "Top Right",
    "Middle Left", "Middle Center", "Middle Right",
    "Bottom Left", "Bottom Center", "Bottom Right",
    "Custom"
  ];
  return presets[Number(preset)] || `Preset ${preset}`;
}

function parseSpriteMetadata(yyPath, includeImageVersion = true) {
  const stat = fs.statSync(yyPath);
  const cached = spriteMetadataCache.get(yyPath);
  const metadata = cached?.mtimeMs === stat.mtimeMs
    ? cached.metadata
    : cacheSpriteMetadata(yyPath, stat, fs.readFileSync(yyPath, "utf8"));
  if (!includeImageVersion || !metadata.frameIds[0]) return metadata;
  const frame = path.join(path.dirname(yyPath), metadata.frameIds[0] + ".png");
  const image = fs.statSync(frame, { throwIfNoEntry: false });
  return { ...metadata, mtime: Math.max(stat.mtimeMs, image?.mtimeMs || 0) };
}

const SPRITE_TEXTURE_BOOL_KEYS = ["HTile", "VTile", "For3D", "preMultiplyAlpha", "edgeFiltering"];
const TEXTURE_GROUP_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function normalizeSpriteTextureGroupId(value) {
  if (value && typeof value === "object" && typeof value.name === "string" && value.name.trim()) {
    const groupName = value.name.trim();
    const groupPath = typeof value.path === "string" && value.path.trim()
      ? value.path.trim()
      : `texturegroups/${groupName}`;
    return { name: groupName, path: groupPath };
  }
  return { name: "Default", path: "texturegroups/Default" };
}

function getProjectTextureGroupNames() {
  try {
    const yypPath = requireProjectYyp();
    const parsed = parseGmJson(fs.readFileSync(yypPath, "utf8"));
    const names = (Array.isArray(parsed.TextureGroups) ? parsed.TextureGroups : [])
      .map((group) => typeof group?.name === "string" ? group.name.trim() : "")
      .filter(Boolean);
    return names.length ? [...new Set(names)] : ["Default"];
  } catch {
    return ["Default"];
  }
}

function replaceSpriteBooleanField(rawText, key, value) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*(?:true|false)`);
  if (pattern.test(rawText)) {
    return gmCli.replaceYyScalarProperty(rawText, key, value);
  }
  return gmCli.replaceYyProperty(rawText, key, value ? "true" : "false");
}

function replaceSpriteTextureGroupId(rawText, groupName) {
  const eol = rawText.includes("\r\n") ? "\r\n" : "\n";
  const formatted = `{${eol}    "name":"${groupName}",${eol}    "path":"texturegroups/${groupName}",${eol}  }`;
  const pattern = /"textureGroupId"\s*:\s*(?:null|\{[^{}]*\})/;
  if (pattern.test(rawText)) {
    return rawText.replace(pattern, `"textureGroupId":${formatted}`);
  }
  return gmCli.replaceYyProperty(rawText, "textureGroupId", formatted);
}

function cacheSpriteMetadata(yyPath, stat, raw) {
  const metadata = parseGmJson(raw);
  const folder = getSpriteFolder(metadata);
  const frameIds = (Array.isArray(metadata.frames) ? metadata.frames : [])
    .map((frame) => frame?.["%Name"] ?? frame?.name)
    .filter((name) => typeof name === "string" && name.length > 0);
  if (frameIds.some(id => /[\\/:\0]/.test(id))) throw new Error("Invalid sprite frame id");
  const name = metadata.name ?? metadata["%Name"] ?? path.basename(path.dirname(yyPath));
  const parsed = {
    name,
    folder,
    folderPath: folder,
    width: Number(metadata.width || 0),
    height: Number(metadata.height || 0),
    frameCount: frameIds.length,
    HTile: metadata.HTile === true,
    VTile: metadata.VTile === true,
    For3D: metadata.For3D === true,
    preMultiplyAlpha: metadata.preMultiplyAlpha === true,
    edgeFiltering: metadata.edgeFiltering === true,
    textureGroupId: normalizeSpriteTextureGroupId(metadata.textureGroupId),
    frameIds,
    playbackSpeed: Number(metadata.sequence?.playbackSpeed ?? 0),
    playbackSpeedType: Number(metadata.sequence?.playbackSpeedType ?? 0),
    origin: {
      preset: Number(metadata.origin ?? 0),
      presetName: getOriginPresetName(metadata.origin),
      x: Number(metadata.sequence?.xorigin ?? 0),
      y: Number(metadata.sequence?.yorigin ?? 0)
    },
    collision: {
      bboxMode: Number(metadata.bboxMode ?? 0),
      collisionKind: Number(metadata.collisionKind ?? 0),
      left: Number(metadata.bbox_left ?? 0),
      right: Number(metadata.bbox_right ?? 0),
      top: Number(metadata.bbox_top ?? 0),
      bottom: Number(metadata.bbox_bottom ?? 0),
      tolerance: Number(metadata.collisionTolerance ?? metadata.coltolerance ?? 0)
    },
    mtime: stat.mtimeMs
  };
  spriteMetadataCache.set(yyPath, { mtimeMs: stat.mtimeMs, metadata: parsed });
  return parsed;
}

async function scanLocalSprites() {
  if (spriteScanProjectRoot !== projectRoot) resetSpriteCache(true);
  const root = path.join(projectRoot, "sprites");
  const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const items = await mapProjectReads(entries.filter(entry => entry.isDirectory()), async entry => {
    const yyPath = path.join(root, entry.name, entry.name + ".yy");
    try {
      const stat = await fs.promises.stat(yyPath);
      const cached = spriteMetadataCache.get(yyPath);
      const metadata = cached?.mtimeMs === stat.mtimeMs
        ? cached.metadata
        : cacheSpriteMetadata(yyPath, stat, await fs.promises.readFile(yyPath, "utf8"));
      return { ...metadata, directory: path.dirname(yyPath) };
    } catch (error) {
      if (error.code !== "ENOENT") console.warn("Skipping invalid sprite metadata:", yyPath, error.message);
      return null;
    }
  });
  return items.filter(Boolean);
}

// Only stat the first frame of sprites actually included in this page.
async function spriteListItem(item) {
  let image;
  if (item.frameIds[0]) {
    const frame = path.join(item.directory, item.frameIds[0] + ".png");
    image = await fs.promises.stat(frame).catch(() => null);
  }
  return {
    name: item.name,
    folder: item.folder,
    folderPath: item.folderPath || "",
    width: item.width,
    height: item.height,
    frameCount: item.frameCount,
    For3D: item.For3D,
    textureGroupId: item.textureGroupId,
    playbackSpeed: item.playbackSpeed,
    playbackSpeedType: item.playbackSpeedType,
    collisionKind: item.collision.collisionKind,
    bboxMode: item.collision.bboxMode,
    hasPreview: Boolean(image),
    mtime: Math.max(item.mtime, image?.mtimeMs || 0)
  };
}

function normalizeVirtualFolderPath(folderPath) {
  if (folderPath === null || folderPath === undefined) return "";
  if (typeof folderPath !== "string") {
    throw Object.assign(new Error("Invalid folderPath"), { status: 400 });
  }
  let normalized = folderPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return "";
  if (/^folders\/.*\.yy$/i.test(normalized)) normalized = normalized.slice(8, -3);
  const segments = normalized.split("/").filter(Boolean);
  if (!segments.length) return "";
  if (segments.some((segment) =>
    segment === "." ||
    segment === ".." ||
    /[\0-\x1F\x7F/\\]/.test(segment)
  )) {
    const error = new Error("Invalid folderPath");
    error.status = 400;
    throw error;
  }
  return segments.join("/");
}

function getProjectVirtualFolders(yyp) {
  try {
    if (!yyp) {
      const yypPath = findProjectYyp();
      if (!yypPath) return [];
      yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
    }
    return (Array.isArray(yyp.Folders) ? yyp.Folders : [])
      .map((folder) => {
        const folderPath = normalizeVirtualFolderPath(folder.folderPath);
        if (!folderPath) return null;
        return {
          name: String(folder.name || folder["%Name"] || folderPath.split("/").pop()),
          folderPath
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.folderPath.localeCompare(b.folderPath, undefined, { numeric: true, sensitivity: "base" }));
  } catch {
    return [];
  }
}

function getProjectName() {
  const yypPath = findProjectYyp();
  if (!yypPath) return "Project";
  try {
    const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
    return String(yyp.name || yyp["%Name"] || path.basename(yypPath, path.extname(yypPath)));
  } catch {
    return path.basename(yypPath, path.extname(yypPath));
  }
}

function assertFolderName(name) {
  if (typeof name !== "string" || !name.trim()) {
    const error = new Error("Folder name is required");
    error.status = 400;
    throw error;
  }
  const value = name.trim();
  if (
    value === "." ||
    value === ".." ||
    /[\/\\\0-\x1F\x7F]/.test(value) ||
    /[*?:<>"|]/.test(value)
  ) {
    const error = new Error("Invalid folder name");
    error.status = 400;
    throw error;
  }
  return value;
}

function isFolderPathOrDescendant(folderPath, sourcePath) {
  return Boolean(sourcePath) &&
    (folderPath === sourcePath || folderPath.startsWith(`${sourcePath}/`));
}

function getParentVirtualFolder(folderPath) {
  const normalized = normalizeVirtualFolderPath(folderPath);
  if (!normalized) return null;
  const segments = normalized.split("/");
  segments.pop();
  return segments.length ? segments.join("/") : "";
}

function getProjectRootParent() {
  const yypPath = findProjectYyp();
  const projectName = getProjectName();
  return {
    name: projectName,
    path: yypPath ? path.basename(yypPath) : `${projectName}.yyp`
  };
}

function getVirtualFolderParent(folderPath) {
  const normalized = normalizeVirtualFolderPath(folderPath);
  if (!normalized) return getProjectRootParent();
  const yypPath = findProjectYyp();
  const exactPath = `folders/${normalized}.yy`;
  if (yypPath) {
    try {
      const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
      const folder = (Array.isArray(yyp.Folders) ? yyp.Folders : []).find((entry) =>
        String(entry.folderPath || "") === exactPath ||
        normalizeVirtualFolderPath(entry.folderPath) === normalized
      );
      if (folder) {
        return {
          name: String(folder.name || folder["%Name"] || normalized.split("/").pop()),
          path: exactPath
        };
      }
    } catch {}
  }
  return {
    name: normalized.split("/").pop(),
    path: exactPath
  };
}

function resolveResourceParentFolder(folderValue, defaultFolderPath) {
  let folderPath = "";
  if (folderValue && typeof folderValue === "object") {
    folderPath = normalizeVirtualFolderPath(folderValue.folderPath ?? folderValue.path);
  } else if (folderValue !== null && folderValue !== undefined && folderValue !== "") {
    folderPath = normalizeVirtualFolderPath(folderValue);
  }

  const virtualFolders = getProjectVirtualFolders();
  if (!folderPath && defaultFolderPath && !folderValue?.root) {
    const defaultFolder = virtualFolders.find((folder) => folder.folderPath === defaultFolderPath);
    if (defaultFolder) folderPath = defaultFolder.folderPath;
  }
  if (folderPath) {
    if (!virtualFolders.some((folder) => folder.folderPath === folderPath)) {
      throw Object.assign(new Error("Folder not found"), { status: 404 });
    }
    return { folderPath, parent: getVirtualFolderParent(folderPath) };
  }
  return { folderPath: "", parent: getProjectRootParent() };
}

function createBackupStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function backupProjectFiles(folderPaths = []) {
  const backupDir = assertSafeProjectPath(cachePath(projectRoot, "backup"));
  fs.mkdirSync(backupDir, { recursive: true });
  const backupRoot = fs.mkdtempSync(path.join(backupDir, `${createBackupStamp()}-`));

  const yypPath = findProjectYyp();
  if (yypPath && fs.existsSync(yypPath)) {
    assertSafeProjectPath(yypPath);
    const target = path.join(backupRoot, path.relative(projectRoot, yypPath));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(yypPath, target);
  }
  const resourceOrderPath = gmCli.findResourceOrderPath();
  if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
    assertSafeProjectPath(resourceOrderPath);
    const target = path.join(backupRoot, path.relative(projectRoot, resourceOrderPath));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(resourceOrderPath, target);
  }
  for (const yyPath of [...new Set(folderPaths.filter(Boolean))]) {
    const resolved = assertSafeProjectPath(yyPath);
    if (!fs.existsSync(resolved)) continue;
    const target = path.join(backupRoot, path.relative(projectRoot, resolved));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(resolved, target, { recursive: true, verbatimSymlinks: true });
  }
  return backupRoot;
}

function replaceJsonArrayText(text, keyPattern, entries) {
  const bounds = findJsonArrayBounds(text, keyPattern);
  if (!bounds) return text;
  const formatted = entries.map((entry) =>
    `    ${JSON.stringify(entry, null, 2).replace(/\n/g, "\n    ").replace(/,+\s*$/, "")},`
  ).join("\n");
  const replacement = entries.length ? `[\n${formatted}\n  ]` : "[]";
  return `${text.slice(0, bounds.openIndex)}${replacement}${text.slice(bounds.closeIndex + 1)}`;
}

function writeYyWithParent(yyPath, parent) {
  if (!fs.existsSync(yyPath)) return false;
  const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
  metadata.parent = parent;
  writeGmYy(yyPath, metadata);
  return true;
}

const RESOURCE_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertResourceIdentifier(name, fieldName = "name") {
  if (typeof name !== "string" || !RESOURCE_IDENTIFIER_RE.test(name)) {
    const error = new Error(`${fieldName} must be a valid GameMaker identifier`);
    error.status = 400;
    throw error;
  }
  return name;
}

const assertSpriteIdentifier = assertResourceIdentifier;

const explorerResourceDirs = new Map([
  ["sprite", "sprites"],
  ["shader", "shaders"],
  ["script", "scripts"],
  ["object", "objects"],
  ["sound", "sounds"],
  ["font", "fonts"],
  ["path", "paths"],
  ["animcurve", "animcurves"],
  ["tileset", "tilesets"],
  ["timeline", "timelines"],
  ["particle", "particles"],
  ["sequence", "sequences"],
  ["extension", "extensions"],
  ["room", "rooms"]
]);
app.use(studioExplorerMiddleware({
  projectRoot, dirs: explorerResourceDirs, entries: getRegisteredResourceEntries,
  resolveDir: resolveExplorerResourceDir, safe: assertSafeProjectPath, projectFile: requireProjectYyp,
  orderFile: getProjectResourceOrderPath, backup: withProjectBackup, roomMeta: name => roomMetaFile(name),
  register: ref => gmCli.ensureResourceInYyp(ref),
  refresh() { spriteMetadataCache.clear(); manager.initialize(); invalidateGmlIndex(); },
  changed() { liveProject.change(requireProjectYyp()); }
}));
const projectResourceDirs = [
  "sprites", "shaders", "objects", "rooms", "scripts", "sounds", "fonts",
  "animcurves", "sequences", "paths", "tilesets", "notes", "extensions", "particles", "timelines"
];

function assertSafeProjectPath(target) {
  const absolute = path.resolve(target);
  const relative = path.relative(path.resolve(projectRoot), absolute);
  const fail = () => { throw Object.assign(new Error("Unsafe project path"), { status: 400 }); };
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) fail();
  let current = path.resolve(projectRoot);
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) fail();
  }
  return absolute;
}

// Discovery walks installation directories and parses large XML files.
// Keep it off both the HTTP event loop and the interactive parser queue.
let gmlSpecRequest;
function loadGmlSpec(refresh = false) {
  if (!refresh && gmlSpecRequest) return gmlSpecRequest;
  const request = new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./project/gmlSpecWorker.js", import.meta.url));
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => {
      if (code !== 0) reject(new Error("GML specification worker exited (" + code + ")"));
    });
  });
  gmlSpecRequest = request;
  request.catch(() => { if (gmlSpecRequest === request) gmlSpecRequest = undefined; });
  return request;
}

function resolveExplorerResourceDir(resourceType, name) {
  const resourceDir = explorerResourceDirs.get(resourceType);
  if (!resourceDir) throw Object.assign(new Error("Invalid resourceType"), { status: 400 });
  return assertSafeProjectPath(path.resolve(projectRoot, resourceDir, assertResourceIdentifier(name)));
}

function getResourceVirtualFolder(metadata) {
  const parentPath = String(metadata.parent?.path || "").replace(/\\/g, "/");
  return /^folders\//i.test(parentPath) ? normalizeVirtualFolderPath(parentPath) : "";
}

function resolveSafeSpriteDir(name) {
  assertSpriteIdentifier(name);
  const spritesRoot = path.resolve(projectRoot, "sprites");
  const target = path.resolve(spritesRoot, name);
  if (!target.startsWith(`${spritesRoot}${path.sep}`)) {
    const error = new Error("Invalid sprite path");
    error.status = 400;
    throw error;
  }
  return assertSafeProjectPath(target);
}

function resolveExistingSpriteSource(sourceName) {
  assertSpriteIdentifier(sourceName, "sourceName");
  const spritesRoot = path.resolve(projectRoot, "sprites");
  if (!fs.existsSync(spritesRoot)) return null;

  let sourceDir = null;
  try {
    const directoryEntry = fs.readdirSync(spritesRoot, { withFileTypes: true }).find((entry) =>
      entry.isDirectory() && entry.name.toLocaleLowerCase() === sourceName.toLocaleLowerCase()
    );
    if (directoryEntry) sourceDir = path.resolve(spritesRoot, directoryEntry.name);
  } catch {}

  if (!sourceDir) return null;
  if (!sourceDir.startsWith(`${spritesRoot}${path.sep}`)) return null;

  let sourceYy = path.join(sourceDir, `${sourceName}.yy`);
  if (!fs.existsSync(sourceYy)) {
    const exactDirectoryName = path.basename(sourceDir);
    sourceYy = path.join(sourceDir, `${exactDirectoryName}.yy`);
  }
  if (!fs.existsSync(sourceYy)) {
    const yyEntry = fs.readdirSync(sourceDir, { withFileTypes: true }).find((entry) =>
      entry.isFile() && entry.name.toLocaleLowerCase().endsWith(".yy")
    );
    if (yyEntry) sourceYy = path.join(sourceDir, yyEntry.name);
  }
  if (!fs.existsSync(sourceYy)) return null;
  return { sourceDir, sourceYy, directoryName: path.basename(sourceDir) };
}

function normalizeSpriteFolder(folderPath) {
  if (typeof folderPath !== "string") return "";
  let normalized = folderPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized === "미분류") return "";
  if (/^folders\//i.test(normalized)) normalized = normalized.replace(/^folders\//i, "");
  if (/\.yy$/i.test(normalized)) normalized = normalized.replace(/\.yy$/i, "");
  const segments = normalized.split("/").filter(Boolean);
  if (!segments.length) return "";
  if (segments.some((segment) =>
    segment === "." ||
    segment === ".." ||
    /[:\0]/.test(segment)
  )) {
    const error = new Error("Invalid folderPath");
    error.status = 400;
    throw error;
  }
  return segments.join("/");
}

function findSpriteFolderParent(folderPath) {
  const normalized = normalizeSpriteFolder(folderPath);
  if (!normalized) {
    const yypPath = findProjectYyp();
    let projectName = yypPath ? path.basename(yypPath, path.extname(yypPath)) : "Project";
    if (yypPath) {
      try {
        const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
        projectName = String(yyp.name || yyp["%Name"] || projectName);
      } catch {}
    }
    return {
      name: projectName,
      path: yypPath ? path.basename(yypPath) : `${projectName}.yyp`
    };
  }
  const yypPath = findProjectYyp();
  if (yypPath) {
    try {
      const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
      const exactPath = `folders/${normalized}.yy`;
      const folder = (Array.isArray(yyp.Folders) ? yyp.Folders : []).find((entry) =>
        String(entry.folderPath || "") === exactPath ||
        String(entry.name || "") === normalized.split("/").pop()
      );
      if (folder) {
        return {
          name: String(folder.name || normalized.split("/").pop()),
          path: String(folder.folderPath || exactPath)
        };
      }
    } catch {}
  }
  return {
    name: normalized.split("/").pop() || "Sprites",
    path: `folders/${normalized}.yy`
  };
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  data.copy(chunk, 8);
  const checksum = crc32(Buffer.concat([
    chunk.subarray(4, 8),
    data
  ]));
  chunk.writeUInt32BE(checksum, 8 + data.length);
  return chunk;
}

function createTransparentPng(width, height) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const row = Buffer.alloc(width * 4 + 1);
  const pixels = Buffer.alloc((row.length) * height);
  for (let y = 0; y < height; y += 1) row.copy(pixels, y * row.length);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function spriteEditorIdList(entries, label) {
  return (Array.isArray(entries) ? entries : []).map((entry) => entry?.["%Name"] ?? entry?.name)
    .filter((id) => typeof id === "string" && id.length > 0);
}

function syncSpriteLayerFiles(spriteDir, metadata) {
  const width = Number.isInteger(metadata?.width) ? metadata.width : 32;
  const height = Number.isInteger(metadata?.height) ? metadata.height : 32;
  const frameIds = spriteEditorIdList(metadata?.frames, "frame");
  const layerIds = spriteEditorIdList(metadata?.layers, "layer");
  const frameIdSet = new Set(frameIds);
  const layerIdSet = new Set(layerIds);
  const transparentPng = createTransparentPng(width, height);
  const layersRoot = path.join(spriteDir, "layers");
  fs.mkdirSync(layersRoot, { recursive: true });

  for (const frameId of frameIds) {
    const frameDir = path.join(layersRoot, frameId);
    fs.mkdirSync(frameDir, { recursive: true });
    const compositePath = path.join(spriteDir, `${frameId}.png`);
    for (const [layerIndex, layerId] of layerIds.entries()) {
      const layerPath = path.join(frameDir, `${layerId}.png`);
      if (fs.existsSync(layerPath)) continue;
      if (layerIndex === 0 && fs.existsSync(compositePath)) {
        fs.copyFileSync(compositePath, layerPath);
      } else {
        fs.writeFileSync(layerPath, transparentPng);
      }
    }
  }

  for (const entry of fs.readdirSync(layersRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const frameDir = path.join(layersRoot, entry.name);
    if (!frameIdSet.has(entry.name)) {
      fs.rmSync(frameDir, { recursive: true, force: true });
      continue;
    }
    for (const file of fs.readdirSync(frameDir, { withFileTypes: true })) {
      if (!file.isFile() || path.extname(file.name).toLowerCase() !== ".png") continue;
      if (!layerIdSet.has(path.basename(file.name, ".png"))) fs.rmSync(path.join(frameDir, file.name), { force: true });
    }
  }

  return { frameIds, layerIds };
}

function findSpriteTemplate() {
  const spritesRoot = path.join(projectRoot, "sprites");
  if (!fs.existsSync(spritesRoot)) return null;
  for (const entry of fs.readdirSync(spritesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const yyPath = path.join(spritesRoot, entry.name, `${entry.name}.yy`);
    if (!fs.existsSync(yyPath)) continue;
    try {
      const template = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      if (template.resourceType === "GMSprite" || template["$GMSprite"]) return template;
    } catch {}
  }
  return null;
}

function createSpriteMetadata(name, width, height, folderPath) {
  const template = findSpriteTemplate();
  const frameId = randomUUID();
  const layerId = randomUUID();
  const parent = findSpriteFolderParent(folderPath);
  const base = template ? JSON.parse(JSON.stringify(template)) : {
    "$GMSprite": "v2",
    "%Name": name,
    name,
    bboxMode: 0,
    bbox_bottom: height - 1,
    bbox_left: 0,
    bbox_right: width - 1,
    bbox_top: 0,
    collisionKind: 0,
    collisionTolerance: 0,
    DynamicTexturePage: false,
    edgeFiltering: false,
    For3D: false,
    gridX: 0,
    gridY: 0,
    height,
    HTile: false,
    origin: 0,
    preMultiplyAlpha: false,
    resourceType: "GMSprite",
    resourceVersion: "2.0",
    nineSlice: null,
    swatchColours: [],
    swfPrecision: 0.0,
    textureGroupId: { name: "Default", path: "texturegroups/Default" },
    type: 0,
    VTile: false,
    width
  };

  base["%Name"] = name;
  base.name = name;
  base.width = width;
  base.height = height;
  base.bbox_bottom = Math.max(0, height - 1);
  base.bbox_left = 0;
  base.bbox_right = Math.max(0, width - 1);
  base.bbox_top = 0;
  base.parent = parent;

  base.frames = [{
    "$GMSpriteFrame": "v1",
    "%Name": frameId,
    name: frameId,
    resourceType: "GMSpriteFrame",
    resourceVersion: "2.0"
  }];
  base.layers = [{
    "$GMImageLayer": "",
    "%Name": layerId,
    blendMode: 0,
    displayName: "default",
    isLocked: false,
    name: layerId,
    opacity: 100.0,
    resourceType: "GMImageLayer",
    resourceVersion: "2.0",
    visible: true
  }];

  if (!base.sequence || missingSequenceVersion(base)) base.sequence = spriteSequence();
  base.sequence["%Name"] = "";
  base.sequence.name = "";
  base.sequence.length = 1.0;
  base.sequence.playbackSpeed = 15.0;
  base.sequence.playbackSpeedType = 0;
  base.sequence.xorigin = 0;
  base.sequence.yorigin = 0;
  base.sequence.tracks = base.sequence.tracks?.filter(t => t.resourceType === "GMSpriteFramesTrack").slice(0, 1) ?? [];
  syncSpriteTimeline(base, name, [frameId]);
  return { metadata: base, frameId, layerId };
}

function spriteExists(name) {
  if (fs.existsSync(resolveSafeSpriteDir(name))) return true;
  const yypPath = findProjectYyp();
  if (!yypPath) return false;
  try {
    const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
    return (Array.isArray(yyp.resources) ? yyp.resources : []).some((entry) =>
      String(entry.id?.name || "") === name ||
      String(entry.id?.path || "") === `sprites/${name}/${name}.yy`
    );
  } catch {
    return false;
  }
}

function replaceSpriteReferences(value, replacements, sourceName, newName) {
  if (typeof value === "string") {
    let result = value;
    if (replacements.has(result)) result = replacements.get(result);
    if (UUID_RE.test(result) && !replacements.has(result)) {
      replacements.set(result, randomUUID());
      result = replacements.get(result);
    }
    if (sourceName && result.includes(sourceName)) result = result.split(sourceName).join(newName);
    return result;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      value[index] = replaceSpriteReferences(value[index], replacements, sourceName, newName);
    }
    return value;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      value[key] = replaceSpriteReferences(value[key], replacements, sourceName, newName);
    }
  }
  return value;
}

function findSpriteReferences(name) {
  const objectsRoot = path.join(projectRoot, "objects");
  const referencedBy = [];
  if (!fs.existsSync(objectsRoot)) return referencedBy;
  for (const entry of fs.readdirSync(objectsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const yyPath = path.join(objectsRoot, entry.name, `${entry.name}.yy`);
    if (!fs.existsSync(yyPath)) continue;
    try {
      const objectMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      const spriteIdName = objectMetadata?.spriteId?.name;
      const spriteIdPath = objectMetadata?.spriteId?.path;
      if (spriteIdName === name || spriteIdPath === `sprites/${name}/${name}.yy`) {
        referencedBy.push(String(objectMetadata.name || objectMetadata["%Name"] || entry.name));
      }
    } catch {}
  }
  return [...new Set(referencedBy)].sort((a, b) => a.localeCompare(b));
}

function removeJsonArrayObjectsPreservingText(text, keyPattern, predicate) {
  const source = String(text || "");
  const keyRegex = typeof keyPattern === "string"
    ? new RegExp(`"${keyPattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:\\s*\\[`)
    : keyPattern;
  const match = keyRegex.exec(source);
  if (!match) return { text: source, removed: 0 };
  const openIndex = source.indexOf("[", match.index);
  if (openIndex < 0) return { text: source, removed: 0 };
  const closeIndex = matchingBracketIndex(source, openIndex);
  if (closeIndex < 0) return { text: source, removed: 0 };

  const arraySlice = source.slice(openIndex + 1, closeIndex);
  const entries = [];
  let cursor = 0;
  while (cursor < arraySlice.length) {
    while (cursor < arraySlice.length && /[\s,]/.test(arraySlice[cursor])) cursor += 1;
    if (cursor >= arraySlice.length) break;
    if (arraySlice[cursor] !== "{") {
      cursor += 1;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = cursor;
    for (; end < arraySlice.length; end += 1) {
      const char = arraySlice[end];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") inString = true;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (end >= arraySlice.length) break;
    const objectText = arraySlice.slice(cursor, end + 1);
    entries.push(objectText);
    cursor = end + 1;
  }

  const kept = [];
  let removed = 0;
  for (const entryText of entries) {
    try {
      const entry = JSON.parse(stripTrailingCommas(entryText));
      if (predicate(entry)) removed += 1;
      else kept.push(entryText);
    } catch {
      kept.push(entryText);
    }
  }
  if (!removed) return { text: source, removed: 0 };

  const closeLineStart = source.lastIndexOf("\n", closeIndex) + 1;
  const closeIndent = source.slice(closeLineStart, closeIndex).match(/^\s*/)?.[0] || "";
  const existingEntry = arraySlice.match(/\n([ \t]*)\{/);
  const entryIndent = existingEntry?.[1] || `${closeIndent}  `;
  const replacement = kept.length
    ? `\n${entryIndent}${kept.join(`,\n${entryIndent}`)},\n${closeIndent}`
    : `\n${closeIndent}`;
  return {
    text: `${source.slice(0, openIndex + 1)}${replacement}${source.slice(closeIndex)}`,
    removed
  };
}

function removeResourceRegistrations(resourcePaths) {
  const keys = new Set(resourcePaths.map((value) => value.replace(/\\/g, "/").toLowerCase()));
  const matches = (value) => keys.has(String(value || "").replace(/\\/g, "/").toLowerCase());
  const yypPath = findProjectYyp();
  if (yypPath && fs.existsSync(yypPath)) {
    const yypText = fs.readFileSync(yypPath, "utf8");
    const removed = removeJsonArrayObjectsPreservingText(yypText, "resources", (entry) =>
      matches(entry.id?.path)
    );
    let updatedText = removed.text;
    if ([...keys].some((value) => value.startsWith("rooms/"))) {
      updatedText = removeJsonArrayObjectsPreservingText(updatedText, "RoomOrderNodes", (entry) =>
        matches(entry.roomId?.path)
      ).text;
    }
    writeTextAtomicSync(yypPath, updatedText);
  }

  const resourceOrderPath = gmCli.findResourceOrderPath();
  if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
    const orderText = fs.readFileSync(resourceOrderPath, "utf8");
    const removed = removeJsonArrayObjectsPreservingText(orderText, "ResourceOrderSettings", (entry) =>
      matches(entry.path)
    );
    writeTextAtomicSync(resourceOrderPath, removed.text);
  }
}

function updateSpriteResourceOrderForDelete(name) {
  removeResourceRegistrations([`sprites/${name}/${name}.yy`]);
}

app.get("/local/sprites/references", (req, res) => {
  try {
    const name = assertSpriteIdentifier(String(req.query.name || ""), "name");
    res.json({ ok: true, name, referencedBy: findSpriteReferences(name) });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

function getRegisteredResourceEntries() {
  const yypPath = findProjectYyp();
  if (!yypPath) return [];
  try {
    const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
    return (Array.isArray(yyp.resources) ? yyp.resources : [])
      .map((entry) => ({
        name: String(entry.id?.name || ""),
        resourcePath: String(entry.id?.path || "")
      }))
      .filter((entry) => entry.name && entry.resourcePath);
  } catch {
    return [];
  }
}

// Cap open handles and preserve the order returned by the explorer scan.
async function mapProjectReads(entries, read) {
  const results = new Array(entries.length);
  let next = 0;
  async function worker() {
    while (next < entries.length) {
      const index = next++;
      results[index] = await read(entries[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, entries.length) }, worker));
  return results;
}

async function readCodeList(type, listItem) {
  const entries = scanExplorerResourceEntries(explorerResourceDirs.get(type));
  return mapProjectReads(entries, async ({ name }) => {
    const directory = resolveExplorerResourceDir(type, name);
    const yyPath = assertSafeProjectPath(path.join(directory, name + ".yy"));
    const metadata = parseGmJson(await fs.promises.readFile(yyPath, "utf8"));
    return listItem(name, metadata);
  });
}

async function readOptionalGml(filePath) {
  try {
    return await fs.promises.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function scanExplorerResourceEntries(resourceDir) {
  const root = assertSafeProjectPath(path.join(projectRoot, resourceDir));
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && RESOURCE_IDENTIFIER_RE.test(entry.name))
    .flatMap(({ name }) => {
      const resourcePath = `${resourceDir}/${name}/${name}.yy`;
      const yyPath = path.join(projectRoot, resourcePath);
      const stat = fs.lstatSync(yyPath, { throwIfNoEntry: false });
      return stat?.isFile() ? [{ name, resourcePath }] : [];
    });
}

function getFolderResourceEntries() {
  const entries = new Map();
  for (const entry of getRegisteredResourceEntries()) {
    const resourcePath = entry.resourcePath.replace(/\\/g, "/");
    entries.set(resourcePath.toLowerCase(), { ...entry, resourcePath });
  }
  for (const resourceDir of projectResourceDirs) {
    for (const entry of scanExplorerResourceEntries(resourceDir)) {
      entries.set(entry.resourcePath.toLowerCase(), entry);
    }
  }
  return [...entries.values()];
}

function getResourceTypeFolder(resourcePath) {
  const match = String(resourcePath).match(/^([^/]+)\//);
  return match ? match[1] : "";
}

function getFolderOfResourceEntry(entry) {
  const yyPath = assertSafeProjectPath(path.resolve(projectRoot, entry.resourcePath));
  if (!fs.existsSync(yyPath)) return "";
  try {
    const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    return getResourceVirtualFolder(metadata);
  } catch {}
  return "";
}

function getRequestedExplorerResourceType(value) {
  const resourceType = value ?? "sprite";
  if (!explorerResourceDirs.has(resourceType)) {
    throw Object.assign(new Error("Invalid resourceType"), { status: 400 });
  }
  return resourceType;
}

function isEntryInFolder(entry, folderPath) {
  const entryFolder = getFolderOfResourceEntry(entry);
  if (!folderPath) return entryFolder === "";
  return isFolderPathOrDescendant(entryFolder, folderPath);
}

app.get("/local/folders/contents", (req, res) => {
  try {
    const resourceType = getRequestedExplorerResourceType(req.query.resourceType);
    const resourceDir = explorerResourceDirs.get(resourceType);
    const folderPath = normalizeVirtualFolderPath(req.query.folderPath ?? "");
    if (folderPath) {
      const exists = getProjectVirtualFolders().some((folder) => folder.folderPath === folderPath);
      if (!exists) return res.status(404).json({ error: "Folder not found" });
    }

    const descendants = getProjectVirtualFolders().filter((folder) =>
      folderPath
        ? isFolderPathOrDescendant(folder.folderPath, folderPath) && folder.folderPath !== folderPath
        : false
    );
    const entries = getFolderResourceEntries().filter((entry) => isEntryInFolder(entry, folderPath));
    const resourceCount = entries.filter((entry) => getResourceTypeFolder(entry.resourcePath) === resourceDir).length;
    res.json({
      ok: true,
      folderPath,
      subFolderCount: descendants.length,
      resourceCount,
      spriteCount: entries.filter((entry) => getResourceTypeFolder(entry.resourcePath) === "sprites").length,
      otherResourceCount: entries.length - resourceCount
    });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.post("/local/folders/create", (req, res) => {
  try {
    const name = assertFolderName(req.body?.name);
    const parentFolderPath = normalizeVirtualFolderPath(req.body?.parentFolderPath ?? "");
    if (parentFolderPath) {
      const exists = getProjectVirtualFolders().some((folder) => folder.folderPath === parentFolderPath);
      if (!exists) return res.status(404).json({ error: "Parent folder not found" });
    }

    const folderPath = parentFolderPath ? `${parentFolderPath}/${name}` : name;
    const yypPath = findProjectYyp();
    if (!yypPath) return res.status(404).json({ error: "No .yyp project is available" });
    const yypText = fs.readFileSync(yypPath, "utf8");
    const yyp = parseGmJson(yypText);
    const exactYyPath = `folders/${folderPath}.yy`;
    const duplicate = (Array.isArray(yyp.Folders) ? yyp.Folders : []).some((folder) =>
      String(folder.folderPath || "").toLocaleLowerCase() === exactYyPath.toLocaleLowerCase() ||
      normalizeVirtualFolderPath(folder.folderPath).toLocaleLowerCase() === folderPath.toLocaleLowerCase()
    );
    if (duplicate) return res.status(409).json({ error: "Folder already exists" });

    const resourceOrderPath = getProjectResourceOrderPath(yypPath);
    const payload = withProjectBackup([resourceOrderPath], (backupRoot) => {
      const template = (Array.isArray(yyp.Folders) ? yyp.Folders : []).find((folder) => folder.resourceType === "GMFolder");
      const folderEntry = {
        "$GMFolder": template?.["$GMFolder"] ?? "",
        "%Name": name,
        "folderPath": exactYyPath,
        "name": name,
        "resourceType": "GMFolder",
        "resourceVersion": template?.resourceVersion || "2.0"
      };
      const updatedYyp = insertJsonArrayItem(
        yyp.Folders === undefined ? yypText.replace("{", '{"Folders":[],') : yypText,
        "Folders",
        JSON.stringify(folderEntry).replace(/,?\}$/, "},"),
        [
          new RegExp(`"folderPath"\\s*:\\s*"${exactYyPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "i")
        ]
      );
      writeTextAtomicSync(yypPath, updatedYyp);

      initializeResourceOrder(resourceOrderPath, yyp);
      if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
        const order = parseGmJson(fs.readFileSync(resourceOrderPath, "utf8"));
        if (!Array.isArray(order.FolderOrderSettings)) order.FolderOrderSettings = [];
        const already = order.FolderOrderSettings.some((entry) =>
          normalizeVirtualFolderPath(entry.path || entry.folderPath).toLocaleLowerCase() === folderPath.toLocaleLowerCase()
        );
        if (!already) {
          const siblingOrders = order.FolderOrderSettings
            .filter((entry) => (getParentVirtualFolder(normalizeVirtualFolderPath(entry.path || entry.folderPath)) || "") === parentFolderPath)
            .map((entry) => Number(entry.order))
            .filter(Number.isFinite);
          order.FolderOrderSettings.push({
            name,
            order: siblingOrders.length ? Math.max(...siblingOrders) + 1 : 0,
            path: exactYyPath
          });
          writeJsonAtomicSync(resourceOrderPath, order);
        }
      }

      manager.initialize();
      return {
        ok: true,
        folder: {
          name,
          folderPath,
          parentFolderPath
        },
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(payload);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to create folder" });
  }
});

app.post("/local/folders/delete", (req, res) => {
  try {
    const all = req.get("X-GMA-Studio-Explorer") === "1" && req.body?.resourceType === "all";
    const resourceType = all ? "all" : getRequestedExplorerResourceType(req.body?.resourceType);
    const resourceDir = explorerResourceDirs.get(resourceType);
    const folderPath = normalizeVirtualFolderPath(req.body?.folderPath ?? "");
    if (!folderPath) {
      return res.status(400).json({ error: "Project root folder cannot be deleted" });
    }
    const virtualFolders = getProjectVirtualFolders();
    const targetExists = virtualFolders.some((folder) => folder.folderPath === folderPath);
    if (!targetExists) return res.status(404).json({ error: "Folder not found" });

    const deleteContainedResources = (req.body?.deleteContainedResources ??
      (resourceType === "sprite" && req.body?.deleteContainedSprites)) === true;
    const affectedFolders = virtualFolders.filter((folder) =>
      isFolderPathOrDescendant(folder.folderPath, folderPath)
    );
    const affectedEntries = getFolderResourceEntries().filter((entry) =>
      isEntryInFolder(entry, folderPath)
    );
    if (all && req.body.expectedCount !== affectedEntries.length) {
      return res.status(409).json({ error: "폴더 내용이 변경되었습니다. 다시 확인해 주세요." });
    }
    const tabEntries = all ? affectedEntries : affectedEntries.filter((entry) => getResourceTypeFolder(entry.resourcePath) === resourceDir);
    const deletions = deleteContainedResources ? tabEntries : [];
    const deletedPaths = new Set(deletions.map((entry) => entry.resourcePath));
    if (all && deletions.length) {
      const registered = getRegisteredResourceEntries().map(entry => entry.resourcePath.replaceAll("\\", "/"));
      if (deletions.some(entry => !registered.includes(entry.resourcePath))) {
        return res.status(409).json({ error: "프로젝트에 등록되지 않은 파일이 포함되어 있습니다." });
      }
      if (!registered.some(file => file.startsWith("rooms/") && !deletedPaths.has(file))) {
        return res.status(409).json({ error: "마지막 룸은 제거할 수 없습니다." });
      }
    }
    const dirsToDelete = deletions.flatMap(({ name, resourcePath }) => {
      const kind = all ? [...explorerResourceDirs].find(([, dir]) => dir === getResourceTypeFolder(resourcePath))?.[0] : resourceType;
      const directory = resolveExplorerResourceDir(kind, name);
      if (path.resolve(projectRoot, resourcePath) !== path.join(directory, `${name}.yy`)) {
        throw Object.assign(new Error("Unexpected resource path"), { status: 400 });
      }
      if (kind === "room") return [directory, roomMetaFile(name)];
      return kind === "sprite"
        ? [directory, assertSafeProjectPath(cachePath(projectRoot, "sprite_layers", name))]
        : [directory];
    });
    const subFolderCount = Math.max(0, affectedFolders.length - 1);
    const yyPaths = affectedEntries.filter((entry) => !deletedPaths.has(entry.resourcePath))
      .map((entry) => path.join(projectRoot, entry.resourcePath));

    const payload = withProjectBackup([...yyPaths, ...dirsToDelete], (backupRoot) => {
      const parentFolderPath = getParentVirtualFolder(folderPath);
      const parent = parentFolderPath
        ? getVirtualFolderParent(parentFolderPath)
        : getProjectRootParent();

      for (const yyPath of yyPaths) writeYyWithParent(yyPath, parent);
      if (deletions.length) removeResourceRegistrations([...deletedPaths]);

      const yypPath = findProjectYyp();
      if (yypPath) {
        const yypText = fs.readFileSync(yypPath, "utf8");
        const removed = removeJsonArrayObjectsPreservingText(yypText, "Folders", (entry) => {
          const entryFolderPath = normalizeVirtualFolderPath(entry.folderPath);
          return isFolderPathOrDescendant(entryFolderPath, folderPath);
        });
        writeTextAtomicSync(yypPath, removed.text);
      }

      const resourceOrderPath = gmCli.findResourceOrderPath();
      if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
        const orderText = fs.readFileSync(resourceOrderPath, "utf8");
        const removed = removeJsonArrayObjectsPreservingText(orderText, "FolderOrderSettings", (entry) =>
          isFolderPathOrDescendant(normalizeVirtualFolderPath(entry.path || entry.folderPath), folderPath)
        );
        writeTextAtomicSync(resourceOrderPath, removed.text);
      }

      for (const directory of dirsToDelete) rmWithRetrySync(directory, { recursive: true, force: true });
      spriteMetadataCache.clear();
      manager.initialize();
      return {
        ok: true,
        folderPath,
        deletedContainedResources: deleteContainedResources,
        deletedContainedSprites: resourceType === "sprite" && deleteContainedResources,
        subFolderCount,
        resourceCount: tabEntries.length,
        spriteCount: affectedEntries.filter((entry) => getResourceTypeFolder(entry.resourcePath) === "sprites").length,
        otherResourceCount: affectedEntries.length - tabEntries.length,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(payload);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to delete folder" });
  }
});

app.post("/local/explorer/move", (req, res) => {
  try {
    const itemType = String(req.body?.itemType || "");
    const sourcePath = String(req.body?.sourcePath || "").trim();
    const targetFolderPath = normalizeVirtualFolderPath(req.body?.targetFolderPath ?? "");
    if (itemType !== "folder" && !explorerResourceDirs.has(itemType)) {
      return res.status(400).json({ error: "Unsupported explorer itemType" });
    }
    if (targetFolderPath) {
      const exists = getProjectVirtualFolders().some((folder) =>
        folder.folderPath === targetFolderPath
      );
      if (!exists) return res.status(404).json({ error: "Target folder not found" });
    }

    if (itemType !== "folder") {
      const name = assertResourceIdentifier(req.body?.sourcePath, "sourcePath");
      const directory = resolveExplorerResourceDir(itemType, name);
      const yyPath = assertSafeProjectPath(path.join(directory, `${name}.yy`));
      if (!fs.existsSync(yyPath)) return res.status(404).json({ error: "Resource not found" });

      const current = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      const currentFolder = getResourceVirtualFolder(current);
      if (currentFolder === targetFolderPath) {
        return res.json({
          ok: true,
          moved: false,
          itemType,
          sourcePath: name,
          targetFolderPath
        });
      }

      const parent = targetFolderPath
        ? getVirtualFolderParent(targetFolderPath)
        : getProjectRootParent();
      withProjectBackup([yyPath], () => writeYyWithParent(yyPath, parent));
      if (itemType === "sprite") spriteMetadataCache.delete(yyPath);
      invalidateGmlProjectSymbols();

      return res.json({
        ok: true,
        moved: true,
        itemType,
        sourcePath: name,
        targetFolderPath
      });
    }

    const sourceFolderPath = normalizeVirtualFolderPath(sourcePath);
    if (!sourceFolderPath) return res.status(400).json({ error: "Project root folder cannot be moved" });
    if (
      targetFolderPath === sourceFolderPath ||
      targetFolderPath.startsWith(`${sourceFolderPath}/`)
    ) {
      return res.status(400).json({ error: "A folder cannot be moved into itself or one of its descendants" });
    }
    const virtualFolders = getProjectVirtualFolders();
    const sourceFolder = virtualFolders.find((folder) => folder.folderPath === sourceFolderPath);
    if (!sourceFolder) return res.status(404).json({ error: "Source folder not found" });

    const sourceName = req.body?.newName === undefined ? sourceFolderPath.split("/").pop() : assertFolderName(req.body.newName);
    const targetBase = targetFolderPath ? `${targetFolderPath}/${sourceName}` : sourceName;
    if (targetBase === sourceFolderPath) {
      return res.json({ ok: true, moved: false, itemType, sourcePath, targetFolderPath, targetBase });
    }
    const duplicate = virtualFolders.some((folder) =>
      folder.folderPath !== sourceFolderPath &&
      folder.folderPath.toLocaleLowerCase() === targetBase.toLocaleLowerCase()
    );
    if (duplicate) return res.status(409).json({ error: "A folder with the same name already exists at the target" });

    const affectedFolders = virtualFolders.filter((folder) =>
      isFolderPathOrDescendant(folder.folderPath, sourceFolderPath)
    );
    const affectedResources = getFolderResourceEntries()
      .map((entry) => ({ entry, folderPath: getFolderOfResourceEntry(entry) }))
      .filter(({ folderPath }) => isFolderPathOrDescendant(folderPath, sourceFolderPath));

    const paths = affectedResources.map(({ entry }) => path.join(projectRoot, entry.resourcePath));
    const payload = withProjectBackup(paths, () => {

      const yypPath = findProjectYyp();
      if (yypPath) {
        let yypText = fs.readFileSync(yypPath, "utf8");
        const yyp = parseGmJson(yypText);
        const updatedFolders = (Array.isArray(yyp.Folders) ? yyp.Folders : []).map((folder) => {
          const folderPath = normalizeVirtualFolderPath(folder.folderPath);
          if (!isFolderPathOrDescendant(folderPath, sourceFolderPath)) return folder;
          const suffix = folderPath === sourceFolderPath
            ? ""
            : folderPath.slice(sourceFolderPath.length + 1);
          const nextFolderPath = suffix ? `${targetBase}/${suffix}` : targetBase;
          return {
            ...folder,
            "%Name": nextFolderPath.split("/").pop(),
            "folderPath": `folders/${nextFolderPath}.yy`,
            "name": nextFolderPath.split("/").pop()
          };
        });
        yypText = replaceJsonArrayText(yypText, "Folders", updatedFolders);
        writeTextAtomicSync(yypPath, yypText);
      }

      const resourceOrderPath = gmCli.findResourceOrderPath();
      if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
        const order = parseGmJson(fs.readFileSync(resourceOrderPath, "utf8"));
        if (Array.isArray(order.FolderOrderSettings)) {
          order.FolderOrderSettings = order.FolderOrderSettings.map((entry) => {
            const folderPath = normalizeVirtualFolderPath(entry.path || entry.folderPath);
            if (!isFolderPathOrDescendant(folderPath, sourceFolderPath)) return entry;
            const suffix = folderPath === sourceFolderPath
              ? ""
              : folderPath.slice(sourceFolderPath.length + 1);
            const nextFolderPath = suffix ? `${targetBase}/${suffix}` : targetBase;
            return {
              ...entry,
              name: nextFolderPath.split("/").pop(),
              path: `folders/${nextFolderPath}.yy`
            };
          });
          writeJsonAtomicSync(resourceOrderPath, order);
        }
      }

      for (const { entry, folderPath } of affectedResources) {
        const nextFolderPath = targetBase + folderPath.slice(sourceFolderPath.length);
        writeYyWithParent(path.join(projectRoot, entry.resourcePath), getVirtualFolderParent(nextFolderPath));
      }

      spriteMetadataCache.clear();
      manager.initialize();
      return {
        ok: true,
        moved: true,
        itemType,
        sourcePath: sourceFolderPath,
        targetFolderPath,
        targetBase,
        affectedFolderCount: affectedFolders.length
      };
    });
    res.json(payload);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to move folder" });
  }
});

function normalizeOrderFolderPath(rawPath) {
  return String(rawPath || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^folders\//i, "")
    .replace(/\.yy$/i, "")
    .split("/")
    .filter(Boolean)
    .join("/");
}

function normalizeOrderResourcePath(rawPath) {
  return String(rawPath || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
}

app.get("/local/explorer/order", (_req, res) => {
  try {
    const orderPath = gmCli.findResourceOrderPath();
    if (!orderPath || !fs.existsSync(orderPath)) {
      return res.json({ ok: true, exists: false, folders: {}, resources: {} });
    }
    const order = parseGmJson(fs.readFileSync(orderPath, "utf8"));
    const folders = {};
    for (const entry of Array.isArray(order?.FolderOrderSettings) ? order.FolderOrderSettings : []) {
      const value = Number(entry?.order);
      if (!Number.isFinite(value)) continue;
      const folderPath = normalizeOrderFolderPath(entry?.path || entry?.name);
      if (folderPath) folders[folderPath] = value;
    }
    const resources = {};
    for (const entry of Array.isArray(order?.ResourceOrderSettings) ? order.ResourceOrderSettings : []) {
      const value = Number(entry?.order);
      if (!Number.isFinite(value)) continue;
      const resourcePath = normalizeOrderResourcePath(entry?.path).toLowerCase();
      if (resourcePath) resources[resourcePath] = value;
    }
    res.json({ ok: true, exists: true, folders, resources });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to read .resource_order" });
  }
});

app.post("/local/explorer/order", (req, res) => {
  try {
    const resourceType = req.body?.resourceType ? String(req.body.resourceType) : "";
    if (resourceType && !explorerResourceDirs.has(resourceType)) {
      return res.status(400).json({ error: "Unsupported explorer resourceType" });
    }
    const folderOrders = Array.isArray(req.body?.folderOrders) ? req.body.folderOrders : [];
    const resourceOrders = Array.isArray(req.body?.resourceOrders) ? req.body.resourceOrders : [];
    if (!folderOrders.length && !resourceOrders.length) {
      return res.json({ ok: true, updated: 0 });
    }
    if (resourceOrders.length > 0 && !resourceType) {
      return res.status(400).json({ error: "resourceType is required for resourceOrders" });
    }
    const resourceDir = resourceType ? explorerResourceDirs.get(resourceType) : "";

    const validFolderOrders = folderOrders.map((item) => {
      const folderPath = normalizeVirtualFolderPath(item?.folderPath ?? "");
      const value = Number(item?.order);
      if (!folderPath || !Number.isInteger(value) || value < 0) {
        throw Object.assign(new Error("Invalid folder order entry"), { status: 400 });
      }
      return { folderPath, order: value, yyPath: `folders/${folderPath}.yy` };
    });

    const validResourceOrders = resourceOrders.map((item) => {
      const name = assertResourceIdentifier(item?.name, "name");
      const value = Number(item?.order);
      if (!Number.isInteger(value) || value < 0) {
        throw Object.assign(new Error("Invalid resource order entry"), { status: 400 });
      }
      return { name, order: value, yyPath: `${resourceDir}/${name}/${name}.yy` };
    });

    const yypPath = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(yypPath);
    const updated = withProjectBackup([orderPath], () => {
      const yyp = parseGmJson(fs.readFileSync(yypPath, "utf8"));
      initializeResourceOrder(orderPath, yyp);
      const order = parseGmJson(fs.readFileSync(orderPath, "utf8"));
      const folderSettings = Array.isArray(order.FolderOrderSettings) ? [...order.FolderOrderSettings] : [];
      const resourceSettings = Array.isArray(order.ResourceOrderSettings) ? [...order.ResourceOrderSettings] : [];
      let count = 0;

      for (const next of validFolderOrders) {
        const lowerPath = next.yyPath.toLowerCase();
        const index = folderSettings.findIndex((entry) =>
          normalizeOrderResourcePath(entry?.path).toLowerCase() === lowerPath
        );
        const leafName = next.folderPath.split("/").pop() || next.folderPath;
        if (index >= 0) {
          folderSettings[index] = { ...folderSettings[index], order: next.order };
        } else {
          folderSettings.push({ name: leafName, order: next.order, path: next.yyPath });
        }
        count += 1;
      }

      for (const next of validResourceOrders) {
        const lowerPath = next.yyPath.toLowerCase();
        const index = resourceSettings.findIndex((entry) =>
          normalizeOrderResourcePath(entry?.path).toLowerCase() === lowerPath
        );
        if (index >= 0) {
          resourceSettings[index] = { ...resourceSettings[index], order: next.order };
        } else {
          resourceSettings.push({ name: next.name, order: next.order, path: next.yyPath });
        }
        count += 1;
      }

      const nextDoc = {
        ...order,
        FolderOrderSettings: folderSettings,
        ResourceOrderSettings: resourceSettings
      };
      writeJsonAtomic(orderPath, nextDoc);
      return count;
    });

    res.json({ ok: true, updated });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to update .resource_order" });
  }
});

const shaderVertexSource = `//
// Simple passthrough vertex shader
//
attribute vec3 in_Position;                  // (x,y,z)
//attribute vec3 in_Normal;                  // (x,y,z)     unused in this shader.
attribute vec4 in_Colour;                    // (r,g,b,a)
attribute vec2 in_TextureCoord;              // (u,v)

varying vec2 v_vTexcoord;
varying vec4 v_vColour;

void main()
{
    vec4 object_space_pos = vec4( in_Position.x, in_Position.y, in_Position.z, 1.0);
    gl_Position = gm_Matrices[MATRIX_WORLD_VIEW_PROJECTION] * object_space_pos;

    v_vColour = in_Colour;
    v_vTexcoord = in_TextureCoord;
}
`;

const shaderFragmentSource = `//
// Simple passthrough fragment shader
//
varying vec2 v_vTexcoord;
varying vec4 v_vColour;

void main()
{
    gl_FragColor = v_vColour * texture2D( gm_BaseTexture, v_vTexcoord );
}
`;

function loadShader(name) {
  const directory = resolveExplorerResourceDir("shader", name);
  const yyPath = assertSafeProjectPath(path.join(directory, `${name}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Shader "${name}" not found`), { status: 404 });
  }
  return { directory, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function shaderListItem(name, metadata) {
  return { name, folderPath: getResourceVirtualFolder(metadata), shaderType: metadata.type ?? 1 };
}

function requireProjectYyp() {
  const yypPath = findProjectYyp();
  if (!yypPath) throw Object.assign(new Error("No .yyp project is available"), { status: 404 });
  return assertSafeProjectPath(yypPath);
}

function getProjectResourceOrderPath(yypPath) {
  return assertSafeProjectPath(gmCli.findResourceOrderPath() ??
    path.join(projectRoot, `${path.basename(yypPath, path.extname(yypPath))}.resource_order`));
}

function initializeResourceOrder(orderPath, yyp) {
  if (fs.existsSync(orderPath)) return;
  const FolderOrderSettings = (yyp.Folders ?? []).map((folder, order) => ({
    name: folder.name ?? folder["%Name"], order, path: folder.folderPath
  }));
  const ResourceOrderSettings = (yyp.resources ?? []).map(({ id }, order) => ({ ...id, order }));
  writeJsonAtomicSync(orderPath, { FolderOrderSettings, ResourceOrderSettings });
}

function withProjectBackup(paths, mutate) {
  const yypPath = requireProjectYyp();
  const orderPath = gmCli.findResourceOrderPath();
  const changedPaths = new Set([yypPath, orderPath, ...paths].filter(Boolean).map(assertSafeProjectPath));
  const backupRoot = backupProjectFiles(paths);
  try { pruneBackups(projectRoot); } catch { /* Best-effort retention pruning. */ }
  try {
    return mutate(backupRoot);
  } catch (error) {
    const rollbackErrors = [];
    for (const target of changedPaths) {
      try {
        const backup = path.join(backupRoot, path.relative(projectRoot, target));
        const backupStat = fs.lstatSync(backup, { throwIfNoEntry: false });
        if (backupStat?.isDirectory()) {
          // Remove newly created files inside the directory before restoring snapshot.
          if (fs.existsSync(target)) {
            rmWithRetrySync(target, { recursive: true, force: true });
          }
          fs.cpSync(backup, target, { recursive: true, verbatimSymlinks: true, force: true });
        } else if (backupStat?.isFile()) {
          writeFileAtomicSync(target, fs.readFileSync(backup));
        } else if (fs.existsSync(target)) {
          rmWithRetrySync(target, { recursive: true, force: true });
        }
      } catch (rollbackErr) {
        rollbackErrors.push(`${path.relative(projectRoot, target)}: ${rollbackErr?.message || rollbackErr}`);
      }
    }
    if (rollbackErrors.length) {
      error.rollbackErrors = rollbackErrors;
    }
    throw error;
  }
}

function writeNewShader(name, metadata, vertex, fragment) {
  const directory = resolveExplorerResourceDir("shader", name);
  const shadersRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(shadersRoot) ? fs.readdirSync(shadersRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `shaders/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Resource "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([orderPath], (backupRoot) => {
    fs.mkdirSync(shadersRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      fs.writeFileSync(path.join(directory, `${name}.vsh`), vertex);
      fs.writeFileSync(path.join(directory, `${name}.fsh`), fragment);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "shader" });
      manager.initialize();
      invalidateGmlProjectSymbols();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      shader: shaderListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

async function handleSystemFontsRequest(req, res) {
  const refresh = String(req.query.refresh || "") === "1";
  const result = await getSystemFonts(refresh);
  res.json({
    ok: true,
    fonts: result.fonts,
    ...(result.weightsByFamily ? { weightsByFamily: result.weightsByFamily } : {}),
    ...(result.error ? { error: result.error } : {})
  });
}

app.get(["/local/system-fonts", "/api/local/system-fonts"], handleSystemFontsRequest);

app.get(["/local/system-fonts/css", "/api/local/system-fonts/css"], async (req, res) => {
  const family = String(req.query.family || "").trim();
  if (!family) {
    res.type("text/css").send("");
    return;
  }
  if (!systemFontFacesCache.length) await getSystemFonts(false);
  const faces = systemFontFacesCache.filter((face) =>
    face.family.toLocaleLowerCase() === family.toLocaleLowerCase()
  );
  if (!faces.length) {
    res.type("text/css").send("");
    return;
  }

  const rules = [];
  for (const style of ["Normal", "Italic"]) {
    const styleFaces = faces.filter((face) =>
      style === "Normal" ? face.style !== "Italic" : face.style === "Italic"
    );
    if (!styleFaces.length) continue;
    const byPath = new Map();
    for (const face of styleFaces) {
      if (!byPath.has(face.path)) byPath.set(face.path, []);
      byPath.get(face.path).push(face);
    }

    for (const [fontPath, pathFaces] of byPath) {
      const uniqueFaces = new Map();
      for (const face of pathFaces) {
        if (!uniqueFaces.has(face.weight)) uniqueFaces.set(face.weight, face);
      }
      const sortedWeights = [...uniqueFaces.keys()].sort((a, b) => a - b);
      const representative = uniqueFaces.get(sortedWeights[0]);
      if (!representative) continue;
      if (!systemFontFileWhitelist.get(representative.id)) continue;
      const extension = path.extname(fontPath).toLowerCase();
      if (![".ttf", ".otf", ".woff", ".woff2"].includes(extension)) continue;
      const format = extension === ".woff2"
        ? "woff2"
        : extension === ".woff"
          ? "woff"
          : extension === ".otf"
            ? "opentype"
            : "truetype";
      const weightDeclaration = sortedWeights.length > 1
        ? "100 900"
        : String(sortedWeights[0]);
      const styleDeclaration = style === "Italic" ? "italic" : "normal";
      rules.push(`@font-face {
  font-family: "GMUserCodeFont";
  src: url("/local/system-fonts/file?id=${encodeURIComponent(representative.id)}") format("${format}");
  font-style: ${styleDeclaration};
  font-weight: ${weightDeclaration};
  font-display: swap;
}`);
    }
  }

  res.type("text/css").send(rules.join("\n\n"));
});

app.get(["/local/system-fonts/file", "/api/local/system-fonts/file"], (req, res) => {
  const id = String(req.query.id || "").trim();
  const fontPath = systemFontFileWhitelist.get(id);
  if (!id || !fontPath) {
    res.status(404).json({ error: "Unknown or expired font file id" });
    return;
  }
  if (!fs.existsSync(fontPath) || !fs.statSync(fontPath).isFile()) {
    res.status(404).json({ error: "Font file is unavailable" });
    return;
  }
  const extension = path.extname(fontPath).toLowerCase();
  const contentType = extension === ".woff2"
    ? "font/woff2"
    : extension === ".woff"
      ? "font/woff"
      : extension === ".otf"
        ? "font/otf"
        : "font/ttf";
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "public, max-age=86400");
  streamAsset(res, fontPath);
});

// Stream errors happen after Express has returned from the route handler.
function streamAsset(res, file, options) {
  const stream = fs.createReadStream(file, options);
  res.once("close", () => stream.destroy());
  stream.on("error", error => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.removeHeader("Content-Length");
    res.removeHeader("Content-Range");
    res.status(error.code === "ENOENT" ? 404 : 500).end();
  });
  stream.pipe(res);
}

app.get("/local/shaders", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("shaders").map(({ name }) => shaderListItem(name, loadShader(name).metadata));
    res.json({ items, folders: getProjectVirtualFolders(yyp), Folders: yyp.Folders ?? [] });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/shaders/detail", (req, res) => {
  try {
    const name = assertResourceIdentifier(String(req.query.name || ""), "name");
    const { directory, metadata } = loadShader(name);
    const vshPath = assertSafeProjectPath(path.join(directory, `${name}.vsh`));
    const fshPath = assertSafeProjectPath(path.join(directory, `${name}.fsh`));
    if (!fs.existsSync(vshPath) || !fs.existsSync(fshPath)) {
      throw Object.assign(new Error("Missing shader source"), { status: 404 });
    }
    res.json({
      ok: true,
      name,
      shaderType: Number(metadata.type ?? 1),
      vsh: fs.readFileSync(vshPath, "utf8"),
      fsh: fs.readFileSync(fshPath, "utf8")
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function readMainGeminiModel() {
  return readGeminiMainModel(process.env);
}

function extractJsonObject(text) {
  let cleaned = String(text || "").trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) cleaned = cleaned.slice(start, end + 1);
  return JSON.parse(cleaned);
}

function readInlineGeminiModel() {
  return readGeminiInlineModel(process.env);
}

function stripInlineCodeFence(text) {
  let cleaned = String(text || "").replace(/\r\n?/g, "\n");
  cleaned = cleaned.replace(/^```(?:gml|glsl|c[^\r\n]*)?[ \t]*(?:\n)?/i, "");
  cleaned = cleaned.replace(/\n?[ \t]*```[ \t]*$/i, "");
  cleaned = cleaned.replace(/[\t \r\n]+$/, "");
  return cleaned;
}

function removeSuggestionPrefixOverlap(suggestion, prefix) {
  let cleaned = stripInlineCodeFence(suggestion);
  if (/^(?:\r?\n|[ \t]+)/.test(cleaned)) return cleaned;
  const prefixTail = String(prefix || "").slice(-240);
  if (!cleaned || !prefixTail) return cleaned;
  const max = Math.min(cleaned.length, prefixTail.length);
  for (let size = max; size > 0; size -= 1) {
    if (prefixTail.endsWith(cleaned.slice(0, size))) {
      cleaned = cleaned.slice(size);
      break;
    }
  }
  return cleaned.replace(/^[ \t]+/, "");
}

function normalizeInlineObjectContext(value) {
  if (!value || typeof value !== "object") return null;
  const objectName = typeof value.objectName === "string" ? value.objectName.trim() : "";
  const eventFileName = typeof value.eventFileName === "string" ? value.eventFileName.trim() : "";
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(objectName)) return null;
  if (!/^[A-Za-z0-9_.-]+\.gml$/i.test(eventFileName)) return null;
  return {
    objectName,
    eventFileName,
    eventLabel: typeof value.eventLabel === "string" ? value.eventLabel.slice(0, 120) : undefined,
    eventType: Number.isInteger(Number(value.eventType)) ? Number(value.eventType) : undefined,
    eventNum: Number.isInteger(Number(value.eventNum)) ? Number(value.eventNum) : undefined,
    collisionObjectName: typeof value.collisionObjectName === "string"
      ? value.collisionObjectName.trim().slice(0, 120)
      : undefined
  };
}

async function buildInlineObjectContext(value) {
  const objectContext = normalizeInlineObjectContext(value);
  if (!objectContext) return { objectContext: null, contextBlock: "" };
  const symbols = await buildGmlProjectSymbols(false);
  const contextBlock = buildObjectAiContext({
    projectRoot,
    objectContext,
    gmlSymbols: symbols
  });
  return { objectContext, contextBlock };
}

function getObjectAiSystemRules() {
  return "Object event rules: respect the current event role. Do not call draw_* functions in Step events. " +
    "In Draw or Draw GUI events, minimize movement, collision, and game-state changes. " +
    "When spriteName is set and Draw_0.gml is edited, consider keeping draw_self() unless the code intentionally hides it. " +
    "For physicsObject=true, prefer phy_* and physics_* APIs instead of directly changing x or y. " +
    "Reuse instance variable names declared in Create or inherited parent events; do not invent replacements.";
}

app.post("/local/code/inline-suggest", async (req, res) => {
  try {
    const language = req.body?.language;
    if (language !== "gml" && language !== "glsl") {
      throw Object.assign(new Error("language must be gml or glsl"), { status: 400 });
    }
    const objectInlineContext = language === "gml"
      ? await buildInlineObjectContext(req.body?.objectContext)
      : { objectContext: null, contextBlock: "" };
    const connection = geminiConnection(req);

    const prefix = typeof req.body?.prefix === "string"
      ? req.body.prefix.split(/\r\n|\r|\n/).slice(-150).join("\n")
      : "";
    const suffix = typeof req.body?.suffix === "string"
      ? req.body.suffix.split(/\r\n|\r|\n/).slice(0, 60).join("\n")
      : "";
    const fileName = typeof req.body?.fileName === "string"
      ? req.body.fileName.trim().slice(0, 240)
      : "";
    const languageRules = language === "gml"
      ? "Language rules: GameMaker GML standard syntax only. Never use ===, !==, let, const, null, or =>."
      : "Language rules: GameMaker GLSL ES 1.00. Use texture2D and gm_BaseTexture where appropriate. Use explicit decimals such as 0.0 and 1.0.";
    const systemPrompt =
      "You are an IDE inline code completion engine. " +
      "Output only code to insert immediately at <CURSOR>. " +
      "Never output explanations, greetings, markdown code fences, or repeated prefix text. " +
      "If <CURSOR> is at the end of a completed statement/line, at a comment end, or immediately after a block-opening {, and the natural continuation starts on a new line, begin the suggestion with a newline (\\n) and the correct indentation. " +
      "If <CURSOR> is in the middle of a statement, function argument, or assignment right-hand side, continue directly on the same line without a leading newline. " +
      languageRules + " " +
      (objectInlineContext.contextBlock ? `${getObjectAiSystemRules()} ` : "") +
      "If no useful code should be inserted in this context, return an empty string.";
    const context = [
      `language: ${language}`,
      fileName ? `fileName: ${fileName}` : "",
      objectInlineContext.contextBlock,
      "PREFIX:",
      prefix,
      "<CURSOR>",
      "SUFFIX:",
      suffix
    ].filter(Boolean).join("\n");

    const data = await callGeminiGenerateContent({
      feature: "inline_suggest",
      ...connection,
      model: readInlineGeminiModel(),
      systemPrompt,
      userPrompt: context,
      generationConfig: { maxOutputTokens: 256 },
      timeoutMs: 30_000
    });
    const text = data.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text || "").join("") || "";
    res.json({
      ok: true,
      suggestion: removeSuggestionPrefixOverlap(text, prefix)
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "Inline completion failed");
  }
});

function stripFixCodeFence(text) {
  let cleaned = String(text || "");
  cleaned = cleaned.replace(/^```(?:gml|glsl|c)?[ \t]*\r?\n?/i, "");
  cleaned = cleaned.replace(/\r?\n?[ \t]*```[ \t]*$/i, "");
  return cleaned;
}

app.post("/local/code/inline-fix", async (req, res) => {
  try {
    const language = req.body?.language;
    if (language !== "gml" && language !== "glsl") {
      throw Object.assign(new Error("language must be gml or glsl"), { status: 400 });
    }
    if (typeof req.body?.selectedCode !== "string") {
      throw Object.assign(new Error("selectedCode must be a string"), { status: 400 });
    }
    const objectInlineContext = language === "gml"
      ? await buildInlineObjectContext(req.body?.objectContext)
      : { objectContext: null, contextBlock: "" };
    const connection = geminiConnection(req);

    const prefix = typeof req.body?.prefix === "string"
      ? req.body.prefix.split(/\r\n|\r|\n/).slice(-120).join("\n")
      : "";
    const selectedCode = req.body.selectedCode;
    const suffix = typeof req.body?.suffix === "string"
      ? req.body.suffix.split(/\r\n|\r|\n/).slice(0, 60).join("\n")
      : "";
    const fileName = typeof req.body?.fileName === "string"
      ? req.body.fileName.trim().slice(0, 240)
      : "";
    const diagnostics = Array.isArray(req.body?.diagnostics)
      ? req.body.diagnostics
          .filter((item) => item && ["error", "warning", "info"].includes(item.severity) && typeof item.message === "string")
          .slice(0, 100)
          .map((item) => ({
            severity: item.severity,
            message: item.message.slice(0, 1000),
            lineOffset: Number.isFinite(Number(item.lineOffset)) ? Number(item.lineOffset) : undefined
          }))
      : [];

    const languageRules = language === "gml"
      ? "Strict GML rules: use GameMaker 2.3+ GML, for example `function Foo(x, y) constructor { ... }`; constructor parameters must not use `var`; never use ===, !==, let, const, null, or =>."
      : "Strict GLSL rules: use GameMaker GLSL ES 1.00, texture2D, gm_BaseTexture, explicit float decimals such as 0.0 and 1.0, and no GLSL 3.00-only functions.";
    const diagnosticText = diagnostics.length
      ? diagnostics.map((item) => {
          const offset = item.lineOffset === undefined ? "" : ` (relative line ${item.lineOffset})`;
          return `- [${item.severity}]${offset} ${item.message}`;
        }).join("\n")
      : "(No diagnostics; improve the selected code safely.)";
    const systemPrompt =
      "You are an IDE code-fix engine. " +
      "Output only the final code that replaces SELECTED_CODE. " +
      "Do not output explanations, greetings, markdown code fences, or repeated PREFIX/SUFFIX content. " +
      "Preserve the original indentation level, surrounding names, and external behavior. " +
      languageRules + " " +
      (objectInlineContext.contextBlock ? `${getObjectAiSystemRules()} ` : "") +
      "If the listed diagnostics are present, fix every error and warning first. " +
      "If diagnostics are empty, refactor only for clarity and idiomatic language syntax without changing behavior.";
    const context = [
      `language: ${language}`,
      fileName ? `fileName: ${fileName}` : "",
      objectInlineContext.contextBlock,
      "PREFIX:",
      prefix,
      "SELECTED_CODE:",
      selectedCode,
      "SUFFIX:",
      suffix,
      "DIAGNOSTICS:",
      diagnosticText
    ].filter(Boolean).join("\n");

    const model = readInlineGeminiModel();
    const thinkingLevel = normalizeGeminiThinkingLevel(req.body?.thinkingLevel);
    const generationConfig = {
      maxOutputTokens: 1024,
      thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() }
    };
    const requestBody = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: context }] }],
      generationConfig
    };

    let geminiResult;
    try {
      geminiResult = await callGeminiGenerateContent({
        feature: "inline_fix",
        ...connection,
        model,
        systemPrompt,
        userPrompt: context,
        generationConfig,
        timeoutMs: 45_000
      });
    } catch (error) {
      throw error;
    }
    const data = geminiResult;
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    res.json({
      ok: true,
      replacement: stripFixCodeFence(text)
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "Inline fix failed");
  }
});

app.post("/local/scripts/ai-generate", async (req, res) => {
  try {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      throw Object.assign(new Error("prompt is required"), { status: 400 });
    }
    const scriptName = typeof req.body?.scriptName === "string"
      ? assertResourceIdentifier(req.body.scriptName, "scriptName")
      : "";
    if (!scriptName) {
      throw Object.assign(new Error("scriptName is required"), { status: 400 });
    }
    const mode = ["generate", "modify", "fix_error"].includes(req.body?.mode)
      ? req.body.mode
      : "modify";
    const connection = geminiConnection(req);

    const assets = req.body?.projectAssets && typeof req.body.projectAssets === "object"
      ? req.body.projectAssets
      : {};
    const scripts = Array.isArray(assets.scripts) ? assets.scripts.slice(0, 200).map(String) : [];
    const sprites = Array.isArray(assets.sprites) ? assets.sprites.slice(0, 200).map(String) : [];
    const shaders = Array.isArray(assets.shaders) ? assets.shaders.slice(0, 200).map(String) : [];
    const diagnostics = Array.isArray(req.body?.diagnostics)
      ? req.body.diagnostics
          .filter((item) => item && ["error", "warning", "info"].includes(item.severity) && typeof item.message === "string")
          .slice(0, 200)
          .map((item) => ({
            line: Number.isFinite(Number(item.line)) ? Number(item.line) : undefined,
            column: Number.isFinite(Number(item.column)) ? Number(item.column) : undefined,
            severity: item.severity,
            message: item.message.slice(0, 1000)
          }))
      : [];
    const focusSelection = req.body?.focusSelection && typeof req.body.focusSelection === "object"
      ? {
          selectedCode: typeof req.body.focusSelection.selectedCode === "string"
            ? req.body.focusSelection.selectedCode.slice(0, 50000)
            : "",
          startLine: Number.isFinite(Number(req.body.focusSelection.startLine))
            ? Number(req.body.focusSelection.startLine)
            : undefined,
          endLine: Number.isFinite(Number(req.body.focusSelection.endLine))
            ? Number(req.body.focusSelection.endLine)
            : undefined,
          surroundingBefore: typeof req.body.focusSelection.surroundingBefore === "string"
            ? req.body.focusSelection.surroundingBefore.slice(0, 12000)
            : "",
          surroundingAfter: typeof req.body.focusSelection.surroundingAfter === "string"
            ? req.body.focusSelection.surroundingAfter.slice(0, 12000)
            : ""
        }
      : null;
    if (focusSelection && !focusSelection.selectedCode) {
      throw Object.assign(new Error("focusSelection.selectedCode is required"), { status: 400 });
    }

    const systemPrompt = `You are a GameMaker 2.3+ GML script generator and editor.

Strict rules:
1. Use GameMaker 2.3+ GML syntax. Use named functions as \`function name(a, b)\` and constructors as \`function MyStruct(x, y) constructor { ... }\`.
2. Function parameters must not use \`var\`.
3. Never use ===, !==, let, const, null, arrow functions (=>), or class.
4. Use ==, !=, var/static, undefined/noone, and normal \`function() { ... }\` syntax.
5. Prefer local variables named with a \`_\` prefix.
6. Use concise JSDoc comments when useful: \`/// @description\`, \`/// @param\`, and \`/// @return\`.
7. When project assets are relevant, reference only the exact supplied asset names.
8. Preserve existing behavior and surrounding names unless the request clearly requires a change.
9. When FOCUS_SELECTION is present, do not rewrite or return the whole file. Treat it as the only replacement target and return the replacement code for exactly that selected block in "code". Preserve the block indentation level and only include code that belongs inside the selected range.
10. Return strict JSON only. No markdown fences, greetings, or explanations outside JSON.

Response shape:
{
  "summary": "1-2 Korean lines describing what changed",
  "code": "complete GML source, or the selected replacement block only when FOCUS_SELECTION is present"
}`;
    const contextParts = [
      `scriptName: ${scriptName}`,
      `mode: ${mode}`,
      `request: ${prompt}`,
      `projectScripts: ${scripts.length ? scripts.join(", ") : "(none)"}`,
      `projectSprites: ${sprites.length ? sprites.join(", ") : "(none)"}`,
      `projectShaders: ${shaders.length ? shaders.join(", ") : "(none)"}`
    ];
    if (focusSelection) {
      contextParts.push([
        "FOCUS_SELECTION (return replacement code for this block only; do not return the whole file)",
        `LINES: ${focusSelection.startLine || "?"}-${focusSelection.endLine || "?"}`,
        `SURROUNDING_BEFORE:\n${focusSelection.surroundingBefore || "(none)"}`,
        `SELECTED_CODE:\n${focusSelection.selectedCode}`,
        `SURROUNDING_AFTER:\n${focusSelection.surroundingAfter || "(none)"}`
      ].join("\n"));
    }
    if ((mode === "modify" || mode === "fix_error") && typeof req.body?.currentCode === "string") {
      contextParts.push(`CURRENT_CODE:\n${req.body.currentCode}`);
    }
    if (mode === "fix_error") {
      contextParts.push(
        diagnostics.length
          ? `DIAGNOSTICS:\n${diagnostics.map((item) => {
              const location = item.line ? `Ln ${item.line}${item.column ? `, Col ${item.column}` : ""}: ` : "";
              return `[${item.severity}] ${location}${item.message}`;
            }).join("\n")}`
          : "DIAGNOSTICS:\n(no diagnostics supplied)"
      );
    }

    const model = normalizeGeminiCodeModel(req.body?.model);
    const thinkingLevel = normalizeGeminiThinkingLevel(req.body?.thinkingLevel);
    const generationConfig = {
      responseMimeType: "application/json",
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() }
    };
    const requestBody = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: contextParts.join("\n\n") }] }],
      generationConfig
    };
    let geminiResult;
    try {
      geminiResult = await callGeminiGenerateContentWithUsage({
        env: process.env,

        userKey: getGeminiUsageUserKey(req),
        feature: "script_agent",
        ...connection,
        model,
        systemPrompt,
        userPrompt: contextParts.join("\n\n"),
        generationConfig,
        timeoutMs: 60_000
      });
    } catch (error) {
      throw error;
    }
    const data = geminiResult.data;
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    if (!text) throw Object.assign(new Error("Gemini returned an empty GML response"), { status: 502 });
    const generated = extractJsonObject(text);
    let generatedCode = typeof generated.code === "string" ? generated.code : "";
    generatedCode = generatedCode
      .replace(/^```(?:gml|json)?[ \t]*\r?\n?/i, "")
      .replace(/\r?\n?[ \t]*```[ \t]*$/i, "")
      .trim();
    if (focusSelection && generatedCode === String(req.body?.currentCode || "").trim()) {
      generatedCode = focusSelection.selectedCode;
    }
    res.json({
      ok: true,
      summary: typeof generated.summary === "string" ? generated.summary : "GML 스크립트를 생성했습니다.",
      code: generatedCode
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "AI GML generation failed");
  }
});

app.post("/local/particles/ai-generate", async (req, res) => {
  try {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      throw Object.assign(new Error("prompt is required"), { status: 400 });
    }
    const mode = req.body?.mode === "append" ? "append" : "replace";
    const availableSprites = Array.isArray(req.body?.availableSprites)
      ? req.body.availableSprites.filter((name) => typeof name === "string" && name.trim()).slice(0, 120)
      : [];
    const connection = geminiConnection(req);

    const systemPrompt = `You are a GameMaker 2024.x particle system designer.
Design visually compelling GameMaker particle emitters matching the user's request.

Built-in texture indices (0..13):
0: Pixel, 1: Disk, 2: Square, 3: Line, 4: Star, 5: Circle, 6: Ring, 7: Sphere,
8: Flare, 9: Spark, 10: Explosion, 11: Cloud, 12: Smoke, 13: Snow

Emitter modes: 0 = Stream (continuous), 1 = Burst (one-shot).
Shapes: 0 = Rectangle, 1 = Ellipse, 2 = Diamond, 3 = Line.
Distributions: 0 = Linear, 1 = Gaussian, 2 = InvGaussian.
Directions: degrees (0=right, 90=up, 180=left, 270=down).
Speed/lifetime are per-step at 60 FPS (e.g. lifetime 30..90 = 0.5..1.5s).
Colours MUST be hex strings "#RRGGBB" with separate alpha 0..255 (never uint32!).

Return strict JSON only:
{
  "summary": "1-2 concise Korean sentences explaining the particle effect",
  "drawOrder": 0,
  "emitters": [
    {
      "name": "FlameCore",
      "mode": 0,
      "shape": 1,
      "distribution": 1,
      "additiveBlend": true,
      "texture": 7,
      "spriteName": null,
      "emitCount": 3,
      "emitIntervalMin": 0.02,
      "emitIntervalMax": 0.05,
      "regionX": 0,
      "regionY": 0,
      "regionW": 28,
      "regionH": 12,
      "lifetimeMin": 25,
      "lifetimeMax": 50,
      "speedMin": 1.2,
      "speedMax": 2.8,
      "speedIncrease": -0.02,
      "speedWiggle": 0.2,
      "directionMin": 75,
      "directionMax": 105,
      "directionIncrease": 0,
      "directionWiggle": 8,
      "gravityDirection": 90,
      "gravityForce": 0.02,
      "sizeMin": 0.8,
      "sizeMax": 1.6,
      "sizeIncrease": -0.015,
      "sizeWiggle": 0.05,
      "scaleX": 1,
      "scaleY": 1,
      "orientationMin": 0,
      "orientationMax": 360,
      "orientationIncrease": 0,
      "orientationWiggle": 0,
      "orientationRelative": false,
      "startColor": "#FFF2A6",
      "startAlpha": 240,
      "midColor": "#FF6B1A",
      "midAlpha": 200,
      "endColor": "#6B1B0A",
      "endAlpha": 0
    }
  ]
}
Keep emitters count between 1 and 5. Keep emitCount realistic (1..80 for Stream, 10..200 for Burst).`;

    const contextParts = [`mode: ${mode}`, `request: ${prompt}`];
    if (availableSprites.length) {
      contextParts.push(`availableSprites (optional): ${availableSprites.slice(0, 40).join(", ")}`);
    }
    if (req.body?.currentSystem && Array.isArray(req.body.currentSystem.emitters)) {
      const brief = req.body.currentSystem.emitters.slice(0, 10).map((e) => ({
        name: e?.name,
        mode: e?.mode,
        shape: e?.shape,
        texture: e?.texture
      }));
      contextParts.push(`currentEmitters: ${JSON.stringify(brief)}`);
    }

    const model = readMainGeminiModel();
    const thinkingLevel = normalizeGeminiThinkingLevel(req.body?.thinkingLevel);
    const geminiResult = await callGeminiGenerateContentWithUsage({
      env: process.env,
      userKey: getGeminiUsageUserKey(req),
      feature: "particle_agent",
      ...connection,
      model,
      systemPrompt,
      userPrompt: contextParts.join("\n\n"),
      generationConfig: {
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() }
      },
      timeoutMs: 60_000
    });
    const text = geminiResult.data?.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    if (!text) throw Object.assign(new Error("Gemini returned an empty particle response"), { status: 502 });
    const generated = extractJsonObject(text);

    const clamp = (value, min, max, fallback) => {
      const num = Number(value);
      return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
    };
    const hexAlphaToAbgr = (hex, alpha, fallbackHex = "#FFFFFF", fallbackAlpha = 255) => {
      const raw = typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex.trim()) ? hex.trim() : fallbackHex;
      const r = Number.parseInt(raw.slice(1, 3), 16);
      const g = Number.parseInt(raw.slice(3, 5), 16);
      const b = Number.parseInt(raw.slice(5, 7), 16);
      const a = Math.round(clamp(alpha, 0, 255, fallbackAlpha));
      return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
    };
    const spriteSet = new Set(availableSprites);
    const rawEmitters = Array.isArray(generated.emitters) ? generated.emitters.slice(0, 5) : [];
    if (!rawEmitters.length) {
      throw Object.assign(new Error("AI가 유효한 파티클 에미터를 반환하지 않았습니다."), { status: 502 });
    }

    const emitters = rawEmitters.map((raw, index) => {
      const safeName = String(raw?.name || `AI_Emitter${index + 1}`)
        .replace(/[^_a-zA-Z0-9]/g, "_")
        .replace(/^(\d)/, "E_$1")
        .slice(0, 40) || `AI_Emitter${index + 1}`;
      const emitterMode = Math.round(clamp(raw?.mode, 0, 1, 0));
      const maxEmit = emitterMode === 1 ? 300 : 80;
      const lifetimeMin = Math.round(clamp(raw?.lifetimeMin, 1, 600, 40));
      const lifetimeMax = Math.max(lifetimeMin, Math.round(clamp(raw?.lifetimeMax, 1, 600, 80)));
      const speedMin = clamp(raw?.speedMin, 0, 60, 1);
      const speedMax = Math.max(speedMin, clamp(raw?.speedMax, 0, 60, 3));
      const sizeMin = clamp(raw?.sizeMin, 0.05, 16, 0.6);
      const sizeMax = Math.max(sizeMin, clamp(raw?.sizeMax, 0.05, 16, 1.4));
      const dirMin = clamp(raw?.directionMin, -360, 720, 0);
      const dirMax = Math.max(dirMin, clamp(raw?.directionMax, -360, 720, 360));
      const emitIntervalMin = clamp(raw?.emitIntervalMin, 0, 10, 0.03);
      const emitIntervalMax = Math.max(emitIntervalMin, clamp(raw?.emitIntervalMax, 0, 10, 0.06));
      const spriteName = typeof raw?.spriteName === "string" && spriteSet.has(raw.spriteName) ? raw.spriteName : null;
      const startColour = hexAlphaToAbgr(raw?.startColor, raw?.startAlpha, "#FFFFFF", 255);
      const midColour = hexAlphaToAbgr(raw?.midColor, raw?.midAlpha, "#FFD280", 200);
      const endColour = hexAlphaToAbgr(raw?.endColor, raw?.endAlpha, "#FF5500", 0);

      return {
        "$GMPSEmitter": "",
        "%Name": safeName,
        additiveBlend: raw?.additiveBlend === true,
        directionIncrease: clamp(raw?.directionIncrease, -30, 30, 0),
        directionMax: dirMax,
        directionMin: dirMin,
        directionWiggle: clamp(raw?.directionWiggle, 0, 90, 0),
        distribution: Math.round(clamp(raw?.distribution, 0, 2, 0)),
        editorColour: startColour,
        editorDrawShape: true,
        emitCount: Math.round(clamp(raw?.emitCount, 1, maxEmit, emitterMode === 1 ? 24 : 2)),
        emitDelayMax: clamp(raw?.emitDelayMax, 0, 10, 0),
        emitDelayMin: clamp(raw?.emitDelayMin, 0, 10, 0),
        emitDelayUnits: 0,
        emitIntervalMax,
        emitIntervalMin,
        emitIntervalUnits: 0,
        enabled: true,
        endColour,
        GMPresetName: null,
        gravityDirection: clamp(raw?.gravityDirection, 0, 360, 270),
        gravityForce: clamp(raw?.gravityForce, 0, 5, 0),
        headPosition: clamp(raw?.headPosition, 0, 1, 0),
        lifetimeMax,
        lifetimeMin,
        linkedEmitter: null,
        locked: false,
        midColour,
        mode: emitterMode,
        name: safeName,
        orientationIncrease: clamp(raw?.orientationIncrease, -30, 30, 0),
        orientationMax: clamp(raw?.orientationMax, -360, 720, 0),
        orientationMin: clamp(raw?.orientationMin, -360, 720, 0),
        orientationRelative: raw?.orientationRelative === true,
        orientationWiggle: clamp(raw?.orientationWiggle, 0, 90, 0),
        regionH: clamp(raw?.regionH, 0, 1024, 32),
        regionW: clamp(raw?.regionW, 0, 1024, 32),
        regionX: clamp(raw?.regionX, -1024, 1024, 0),
        regionY: clamp(raw?.regionY, -1024, 1024, 0),
        resourceType: "GMPSEmitter",
        resourceVersion: "2.0",
        scaleX: clamp(raw?.scaleX, 0.05, 16, 1),
        scaleY: clamp(raw?.scaleY, 0.05, 16, 1),
        shape: Math.round(clamp(raw?.shape, 0, 3, 1)),
        sizeIncrease: clamp(raw?.sizeIncrease, -1, 1, 0),
        sizeMax,
        sizeMin,
        sizeWiggle: clamp(raw?.sizeWiggle, 0, 2, 0),
        spawnOnDeathCount: 1,
        spawnOnDeathGMPreset: "",
        spawnOnUpdateCount: 1,
        spawnOnUpdateGMPreset: "",
        speedIncrease: clamp(raw?.speedIncrease, -5, 5, 0),
        speedMax,
        speedMin,
        speedWiggle: clamp(raw?.speedWiggle, 0, 10, 0),
        spriteAnimate: false,
        spriteId: spriteName ? { name: spriteName, path: `sprites/${spriteName}/${spriteName}.yy` } : null,
        spriteRandom: false,
        spriteStretch: true,
        startColour,
        texture: Math.round(clamp(raw?.texture, 0, 13, 7))
      };
    });

    res.json({
      ok: true,
      summary: typeof generated.summary === "string" ? generated.summary : "파티클 시스템을 생성했습니다.",
      drawOrder: generated.drawOrder === 1 ? 1 : 0,
      emitters
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "AI particle generation failed");
  }
});

app.post("/local/shaders/ai-generate", async (req, res) => {
  try {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      throw Object.assign(new Error("prompt is required"), { status: 400 });
    }
    const mode = ["generate", "modify", "fix_error"].includes(req.body?.mode)
      ? req.body.mode
      : "modify";
    const shaderName = typeof req.body?.shaderName === "string"
      ? assertResourceIdentifier(req.body.shaderName, "shaderName")
      : "";
    const connection = geminiConnection(req);

    const systemPrompt = `You are a GameMaker GLSL ES 1.00 shader generator. Write only WebGL1/GLES100-compatible GLSL.

Strict rules:
1. No #version, no top-level in/out qualifiers, no GLSL 3.00 syntax.
2. Use attribute/varying and gl_FragColor/gl_Position.
3. Forbidden functions: texture(), round(), trunc(), tanh(), sinh(), cosh(), inverse(), transpose(), texelFetch(), textureSize(), and texture2DLod() in fragment shaders.
4. Use texture2D(gm_BaseTexture, ...) in fragment shaders.
5. Vertex shaders must preserve in_Position (vec3), in_Colour (vec4), in_TextureCoord (vec2), gm_Matrices[MATRIX_WORLD_VIEW_PROJECTION], v_vTexcoord, v_vColour.
6. Fragment shaders must preserve gm_BaseTexture, v_vTexcoord, v_vColour and sprite alpha.
7. Never use implicit float/int conversions. Write 0.0, 1.0, 2.0 and integer for-loop bounds.
8. Prefer uniforms (one per line):
   uniform float u_time;
   uniform vec2 u_resolution;
   uniform vec2 u_texel;
   uniform vec4 u_mouse;
9. Color uniforms with Color/Tint/Glow in the name use vec4, for example u_outlineColor or u_flashColor.
10. Custom float uniforms should normally be in 0.0 to 1.0 range.
11. Formatting: NEVER output minified or single-line GLSL. Use real JSON newline escapes (\\n) so every declaration (varying, attribute, uniform), statement, and opening/closing brace is on its own line. Use 4-space indentation inside functions/blocks, add a blank line between declaration groups and functions, and keep comments on their own lines.

Return strict JSON only:
{
  "summary": "1-2 Korean lines summarizing the effect and uniforms",
  "vsh": "properly formatted multi-line .vsh code with \\n newlines and 4-space indentation, or null when unchanged",
  "fsh": "properly formatted multi-line .fsh code with \\n newlines and 4-space indentation, or null"
}`;

    const contextParts = [
      `shaderName: ${shaderName || "(none)"}`,
      `mode: ${mode}`,
      `request: ${prompt}`
    ];
    if (mode === "modify" || mode === "fix_error") {
      if (typeof req.body?.currentVsh === "string") contextParts.push(`CURRENT_VSH:\n${req.body.currentVsh}`);
      if (typeof req.body?.currentFsh === "string") contextParts.push(`CURRENT_FSH:\n${req.body.currentFsh}`);
    }
    if (mode === "fix_error" && typeof req.body?.compileError === "string") {
      contextParts.push(`WEBGL_COMPILE_ERROR:\n${req.body.compileError}`);
    }

    const model = normalizeGeminiCodeModel(req.body?.model);
    const thinkingLevel = normalizeGeminiThinkingLevel(req.body?.thinkingLevel);
    const geminiResult = await callGeminiGenerateContentWithUsage({
      env: process.env,

      userKey: getGeminiUsageUserKey(req),
      feature: "shader_agent",
      ...connection,
      model,
      systemPrompt,
      userPrompt: contextParts.join("\n\n"),
      generationConfig: {
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() }
      },
      timeoutMs: 60_000
    });
    const data = geminiResult.data;
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    if (!text) throw Object.assign(new Error("Gemini returned an empty shader response"), { status: 502 });
    const generated = extractJsonObject(text);
    res.json({
      ok: true,
      summary: typeof generated.summary === "string" ? generated.summary : "셰이더가 생성되었습니다.",
      vsh: typeof generated.vsh === "string" ? generated.vsh : null,
      fsh: typeof generated.fsh === "string" ? generated.fsh : null
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "AI shader generation failed");
  }
});

controllers.routes.post("/local/shaders/save", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    if (typeof req.body?.vsh !== "string" || typeof req.body?.fsh !== "string") {
      throw Object.assign(new Error("vsh and fsh must be strings"), { status: 400 });
    }
    const { directory } = loadShader(name);
    const vshPath = assertSafeProjectPath(path.join(directory, `${name}.vsh`));
    const fshPath = assertSafeProjectPath(path.join(directory, `${name}.fsh`));
    if (!fs.existsSync(vshPath) || !fs.existsSync(fshPath)) {
      throw Object.assign(new Error("Missing shader source"), { status: 404 });
    }
    checkSource(vshPath, req.body.expectedVsh, req.body.vsh);
    checkSource(fshPath, req.body.expectedFsh, req.body.fsh);
    const result = withProjectBackup([vshPath, fshPath], (backupRoot) => {
      fs.writeFileSync(vshPath, req.body.vsh, "utf8");
      fs.writeFileSync(fshPath, req.body.fsh, "utf8");
      return {
        ok: true,
        name,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/shaders/create", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name);
    const folderPath = normalizeVirtualFolderPath(req.body?.folderPath);
    if (folderPath && !getProjectVirtualFolders().some((folder) => folder.folderPath === folderPath)) {
      return res.status(404).json({ error: "Folder not found" });
    }
    const existingShader = scanExplorerResourceEntries("shaders")[0];
    const template = existingShader ? loadShader(existingShader.name).metadata : {};
    const metadata = {
      "$GMShader": template["$GMShader"] ?? "",
      "%Name": name,
      name,
      parent: getVirtualFolderParent(folderPath),
      resourceType: "GMShader",
      resourceVersion: template.resourceVersion ?? "2.0",
      type: 1
    };
    res.status(201).json(writeNewShader(name, metadata, shaderVertexSource, shaderFragmentSource));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/shaders/duplicate", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory, metadata } = loadShader(sourceName);
    const [vertex, fragment] = ["vsh", "fsh"].map((extension) => {
      const source = assertSafeProjectPath(path.join(directory, `${sourceName}.${extension}`));
      if (!fs.existsSync(source)) throw Object.assign(new Error(`Missing shader source: ${extension}`), { status: 404 });
      return fs.readFileSync(source);
    });
    res.status(201).json(writeNewShader(newName, { ...metadata, "%Name": newName, name: newName }, vertex, fragment));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/shaders/delete", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name);
    const { directory } = loadShader(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`shaders/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    invalidateGmlProjectSymbols();
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function loadScript(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("script", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Script "${nameValue}" not found`), { status: 404 });
  }
  return { directory, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function scriptListItem(name, metadata) {
  return {
    name,
    folderPath: getResourceVirtualFolder(metadata),
    isCompatibility: metadata.isCompatibility === true,
    isDnD: metadata.isDnD === true
  };
}

function writeNewScript(name, metadata) {
  const directory = resolveExplorerResourceDir("script", name);
  const scriptsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(scriptsRoot) ? fs.readdirSync(scriptsRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `scripts/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Script "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(scriptsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      fs.writeFileSync(path.join(directory, `${name}.gml`), `function ${name}() {\n\n}\n`, "utf8");
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "script" });
      manager.initialize();
      invalidateGmlProjectSymbols();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      script: scriptListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

function loadObject(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("object", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Object "${nameValue}" not found`), { status: 404 });
  }
  return { directory, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")), yyPath };
}

const SOUND_EXTENSIONS = new Set([".wav", ".ogg", ".oga", ".mp3", ".wma", ".m4a", ".aac", ".flac"]);
const SOUND_MIME_TYPES = {
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wma": "audio/x-ms-wma",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac"
};

const FONT_EXTENSIONS = new Set([".ttf", ".otf"]);

function loadFont(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("font", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Font "${nameValue}" not found`), { status: 404 });
  }
  return { directory, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")), yyPath };
}

function resolveFileStrictlyInsideDir(directory, fileName, allowedExtensions = null) {
  if (typeof fileName !== "string") return null;
  const base = path.basename(fileName.replace(/\\/g, "/"));
  if (!base || base === "." || base === ".." || base.includes("\0")) return null;
  if (allowedExtensions && !allowedExtensions.has(path.extname(base).toLocaleLowerCase())) return null;
  let realDir;
  try {
    realDir = fs.realpathSync.native(directory);
  } catch {
    return null;
  }
  const candidate = path.resolve(realDir, base);
  const rel = path.relative(realDir, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.includes(path.sep)) return null;
  try {
    assertSafeProjectPath(candidate);
    const lstat = fs.lstatSync(candidate);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    const realCandidate = fs.realpathSync.native(candidate);
    const realRel = path.relative(realDir, realCandidate);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel) || realRel.includes(path.sep)) return null;
    return realCandidate;
  } catch {
    return null;
  }
}

function resolveFontFile(directory, metadata) {
  if (!fs.existsSync(directory)) return null;
  const declared = typeof metadata?.TTFName === "string" ? metadata.TTFName.trim() : "";
  const candidates = [];
  if (declared) {
    const base = declared.replace(/\\/g, "/").split("/").pop();
    if (base) candidates.push(base);
  }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && !entry.isSymbolicLink() && FONT_EXTENSIONS.has(path.extname(entry.name).toLocaleLowerCase())) {
      candidates.push(entry.name);
    }
  }
  for (const fileName of [...new Set(candidates)]) {
    const safe = resolveFileStrictlyInsideDir(directory, fileName, FONT_EXTENSIONS);
    if (safe) return safe;
  }
  return null;
}

function normalizeFontRanges(ranges) {
  if (!Array.isArray(ranges)) throw Object.assign(new Error("ranges must be an array"), { status: 400 });
  const normalized = [];
  for (const range of ranges) {
    const lower = Number(range?.lower);
    const upper = Number(range?.upper);
    if (!Number.isInteger(lower) || !Number.isInteger(upper) ||
      lower < 0 || upper < lower || upper > 0x10FFFF) {
      throw Object.assign(new Error("Each range requires lower and upper Unicode code points"), { status: 400 });
    }
    normalized.push({ lower, upper });
  }
  normalized.sort((a, b) => a.lower - b.lower || a.upper - b.upper);
  const merged = [];
  for (const range of normalized) {
    const previous = merged[merged.length - 1];
    if (previous && range.lower <= previous.upper + 1) {
      previous.upper = Math.max(previous.upper, range.upper);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function fontListItem(name, metadata) {
  return {
    name,
    fontName: String(metadata.fontName ?? "Arial"),
    size: Number(metadata.size ?? 16),
    bold: metadata.bold === true,
    italic: metadata.italic === true,
    usesSDF: metadata.usesSDF === true,
    includeTTF: metadata.includeTTF === true,
    TTFName: typeof metadata.TTFName === "string" ? metadata.TTFName : "",
    rangesCount: Array.isArray(metadata.ranges) ? metadata.ranges.length : 0,
    parent: metadata.parent ?? null,
    folderPath: getResourceVirtualFolder(metadata)
  };
}

function writeNewFont(name, metadata) {
  const directory = resolveExplorerResourceDir("font", name);
  const fontsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(fontsRoot) ? fs.readdirSync(fontsRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `fonts/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Resource "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([orderPath], (backupRoot) => {
    fs.mkdirSync(fontsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "font" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      font: fontListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

function loadSound(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("sound", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Sound "${nameValue}" not found`), { status: 404 });
  }
  return { directory, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")), yyPath };
}

function resolveSoundAudioFile(directory, metadata) {
  if (!fs.existsSync(directory)) return null;
  const declared = typeof metadata?.soundFile === "string" ? metadata.soundFile.trim() : "";
  const candidates = [];
  if (declared) {
    const base = declared.replace(/\\/g, "/").split("/").pop();
    if (base) {
      candidates.push(base.includes(".") ? base : `${base}.wav`);
      candidates.push(base);
    }
  }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && !entry.isSymbolicLink() && SOUND_EXTENSIONS.has(path.extname(entry.name).toLocaleLowerCase())) {
      candidates.push(entry.name);
    }
  }
  for (const fileName of [...new Set(candidates)]) {
    const safe = resolveFileStrictlyInsideDir(directory, fileName);
    if (safe) return safe;
  }
  return null;
}

function detectSoundAudioFormat(filePath, declaredExt = "") {
  const ext = declaredExt.toLocaleLowerCase();
  if (SOUND_EXTENSIONS.has(ext)) return ext;
  try {
    const fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    fs.closeSync(fd);
    if (bytesRead >= 12 && header.subarray(0, 4).toString("ascii") === "RIFF" &&
      header.subarray(8, 12).toString("ascii") === "WAVE") return ".wav";
    if (bytesRead >= 4 && header.subarray(0, 4).toString("ascii") === "OggS") return ".ogg";
    if (bytesRead >= 3 && header.subarray(0, 3).toString("ascii") === "ID3") return ".mp3";
    if (bytesRead >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) return ".mp3";
  } catch {}
  return ext;
}

function readWavDuration(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(128);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    fs.closeSync(fd);
    if (bytesRead < 12 || header.subarray(0, 4).toString("ascii") !== "RIFF" ||
      header.subarray(8, 12).toString("ascii") !== "WAVE") return null;
    let offset = 12;
    let byteRate = null;
    let dataSize = null;
    while (offset + 8 <= bytesRead) {
      const chunkId = header.subarray(offset, offset + 4).toString("ascii");
      const chunkSize = header.readUInt32LE(offset + 4);
      if (chunkId === "fmt " && chunkSize >= 16) {
        byteRate = header.readUInt32LE(offset + 16);
      } else if (chunkId === "data") {
        dataSize = chunkSize;
        break;
      }
      offset += 8 + chunkSize;
    }
    if (!dataSize) dataSize = fs.statSync(filePath).size - Math.max(44, offset);
    if (byteRate && dataSize) return dataSize / byteRate;
  } catch {}
  return null;
}

function inspectWavBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return null;
  if (buffer.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buffer.subarray(8, 12).toString("ascii") !== "WAVE") return null;
  let fmt = null;
  let dataSize = null;
  let dataOffset = null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkId === "fmt " && chunkSize >= 16) {
      fmt = {
        audioFormat: buffer.readUInt16LE(offset + 8),
        numChannels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        byteRate: buffer.readUInt32LE(offset + 16),
        blockAlign: buffer.readUInt16LE(offset + 20),
        bitsPerSample: buffer.readUInt16LE(offset + 22)
      };
    } else if (chunkId === "data") {
      dataSize = chunkSize;
      dataOffset = offset + 8;
      break;
    }
    offset += 8 + chunkSize;
  }
  if (!fmt || fmt.audioFormat !== 1 || fmt.numChannels < 1 || fmt.sampleRate < 1 ||
    fmt.bitsPerSample !== 16 || dataSize <= 0 || dataOffset === null ||
    dataOffset + dataSize > buffer.length) return null;
  let pcmPeak = 0;
  let pcmSumSquares = 0;
  let pcmCount = 0;
  for (let offset = dataOffset; offset + 1 < dataOffset + dataSize && offset + 1 < buffer.length; offset += 2) {
    const sample = buffer.readInt16LE(offset);
    pcmPeak = Math.max(pcmPeak, Math.abs(sample));
    pcmSumSquares += sample * sample;
    pcmCount += 1;
  }
  return {
    ...fmt,
    dataSize,
    dataOffset,
    pcmPeak,
    pcmRms: pcmCount ? Math.sqrt(pcmSumSquares / pcmCount) : 0
  };
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function getSoundDuration(metadata, audioFile) {
  const declared = Number(metadata?.duration);
  if (Number.isFinite(declared) && declared > 0) return declared;
  if (audioFile && detectSoundAudioFormat(audioFile, path.extname(audioFile).toLocaleLowerCase()) === ".wav") {
    const wavDuration = readWavDuration(audioFile);
    if (wavDuration !== null) return wavDuration;
  }
  return Number.isFinite(declared) ? declared : 0;
}

function getAudioGroups() {
  const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
  return (Array.isArray(yyp.AudioGroups) ? yyp.AudioGroups : []).map((group) => ({
    name: String(group.name || group["%Name"] || ""),
    path: String(group.path || `audiogroups/${group.name || group["%Name"] || ""}`)
  })).filter((group) => group.name);
}

function soundListItem(name, metadata) {
  const directory = resolveExplorerResourceDir("sound", name);
  const audioFile = resolveSoundAudioFile(directory, metadata);
  return {
    name,
    folder: getResourceVirtualFolder(metadata),
    folderPath: getResourceVirtualFolder(metadata),
    soundFile: typeof metadata.soundFile === "string" ? metadata.soundFile : "",
    duration: getSoundDuration(metadata, audioFile),
    volume: Number(metadata.volume ?? 1),
    compression: Number(metadata.compression ?? 0),
    type: Number(metadata.channelFormat ?? metadata.type ?? 0),
    sampleRate: Number(metadata.sampleRate ?? 44100),
    bitDepth: Number(metadata.bitDepth ?? 1),
    bitRate: Number(metadata.bitRate ?? 0),
    preload: metadata.preload === true,
    audioGroupName: String(metadata.audioGroupId?.name || "audiogroup_default"),
    hasAudioFile: Boolean(audioFile)
  };
}

function getSoundAudioGroupName(metadata) {
  return String(metadata?.audioGroupId?.name || "audiogroup_default");
}

function writeNewSound(name, metadata) {
  const directory = resolveExplorerResourceDir("sound", name);
  const soundsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `sounds/${name}/${name}.yy`;
  const nameKey = name.toLowerCase();
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (fs.existsSync(directory) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Sound "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(soundsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "sound" });
      manager.initialize();
      invalidateGmlProjectSymbols();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      sound: soundListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

app.get("/local/sounds/ai/status", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    elevenLabsConfigured: Boolean(String(process.env.ELEVENLABS_API_KEY || "").trim()),
    defaultModel: "eleven_text_to_sound_v3"
  });
});

app.post("/local/sounds/ai/elevenlabs/generate", async (req, res) => {
  try {
    const originalPrompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!originalPrompt) throw Object.assign(new Error("prompt is required"), { status: 400 });

    const selectedModelId = ["eleven_text_to_sound_v3", "eleven_text_to_sound_v2"].includes(req.body?.modelId)
      ? req.body.modelId
      : "eleven_text_to_sound_v3";
    const durationSeconds = req.body?.durationSeconds == null
      ? null
      : clampNumber(req.body.durationSeconds, 0.5, 10, 0.5);
    const promptInfluence = clampNumber(req.body?.promptInfluence ?? 0.3, 0, 1, 0.3);
    const loop = req.body?.loop === true;
    const variations = Math.max(1, Math.min(3, Math.round(clampNumber(req.body?.variations, 1, 3, 2))));
    const modelId = loop ? "eleven_text_to_sound_v2" : selectedModelId;
    const generationMode = "sfx";
    const { perCall, estimatedCredits } = calculateElevenLabsEstimatedCredits(durationSeconds, variations);
    // Personal sound keys are local only. Do not look up or consume server credits.
    if (req.headers.authorization) return res.status(400).json({error:"개인 키와 서버 인증을 동시에 사용할 수 없습니다."});
    const personal = req.get("X-GMA-ElevenLabs-Key")?.trim();
    const apiKey = personal || process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) return res.status(400).json({error:"개인 ElevenLabs 키를 입력하세요."});
    if (originalPrompt.length>200) return res.status(400).json({error:"효과음 설명은 200자까지 입력하세요."});
    const optimization = !personal && process.env.GEMINI_API_KEY?.trim()
      ? await optimizeElevenLabsSfxPrompt(originalPrompt,{env:process.env})
      : {usedPrompt:originalPrompt,optimized:false};
    const usedPrompt = optimization.usedPrompt.trim();
    if (!usedPrompt || usedPrompt.length>200) throw Object.assign(new Error("효과음 설명을 확인하세요."),{status:400});
    const requestBody = {
      text: usedPrompt,
      model_id: modelId,
      prompt_influence: promptInfluence,
      loop,
      ...(durationSeconds != null ? { duration_seconds: durationSeconds } : {})
    };

    const results = await Promise.allSettled(Array.from({ length: variations }, async (_unused, index) => {
      const response = await fetch(
        "https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128",
        {
          method: "POST",
          signal: AbortSignal.timeout(60_000), redirect: "error",
          headers: {
            "xi-api-key": apiKey,
            "Content-Type": "application/json",
            "Accept": "audio/mpeg"
          },
          body: JSON.stringify(requestBody)
        }
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw Object.assign(
          new Error(`ElevenLabs 요청이 실패했습니다 (${response.status}).`),
          { status: response.status }
        );
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length) throw Object.assign(new Error("ElevenLabs가 빈 오디오 응답을 반환했습니다."), { status: 502 });
      const characterCostHeader = response.headers.get("character-cost");
      const parsedCharacterCost = characterCostHeader?.trim() ? Number(characterCostHeader) : NaN;
      const characterCost = Number.isFinite(parsedCharacterCost) && parsedCharacterCost >= 0
        ? Math.floor(parsedCharacterCost)
        : perCall;
      return {
        id: `candidate-${Date.now()}-${index + 1}`,
        mimeType: "audio/mpeg",
        base64: buffer.toString("base64"),
        sizeBytes: buffer.length,
        loop,
        durationSeconds,
        promptInfluence,
        characterCost
      };
    }));

    const candidates = results
      .filter((result) => result.status === "fulfilled")
      .map((result) => result.value);
    const actualCredits = candidates.reduce(
      (sum, candidate) => sum + (Number.isFinite(Number(candidate.characterCost))
        ? Math.max(0, Math.floor(Number(candidate.characterCost)))
        : perCall),
      0
    );
    const soundCredits = {
      usedCredits: actualCredits, weeklyLimit: -1, remainingCredits: -1
    };
    if (!candidates.length) {
      const failures = results
        .filter((result) => result.status === "rejected")
        .map((result) => result.reason);
      const first = failures[0];
      const upstreamStatus = Number(first?.status || 502);
      let message = "ElevenLabs 효과음 생성에 실패했습니다.";
      if (upstreamStatus === 401 || upstreamStatus === 403) {
        message = "ElevenLabs 인증에 실패했습니다. ELEVENLABS_API_KEY를 확인하세요.";
      } else if (upstreamStatus === 429) {
        message = "ElevenLabs 요청 한도를 초과했습니다. 잠시 후 다시 시도하세요.";
      } else if (typeof first?.message === "string" && first.message.trim()) {
        message = `ElevenLabs 오류: ${first.message.trim()}`;
      }
      return res.status(upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === 429 ? 502 : upstreamStatus).json({
        ok: false,
        error: message
      });
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      generationMode,
      originalPrompt,
      usedPrompt,
      optimized: optimization.optimized,
      modelId,
      loop,
      durationSeconds,
      promptInfluence,
      candidates,
      credits: {
        estimatedCredits,
        actualCredits,
        usedCredits: soundCredits.usedCredits,
        weeklyLimit: soundCredits.weeklyLimit,
        remainingCredits: soundCredits.remainingCredits
      }
    });
  } catch (error) {
    const payload = {
      ok: false,
      error: error.message,
      code: error.code || null,
      reason: error.reason || null,
      model: error.model || null,
      upstreamStatus: error.upstreamStatus ?? null
    };
    if (error.code === "SFX_PROMPT_OPTIMIZATION_FAILED") {
      console.error("[ElevenLabs generate] English prompt conversion failed", {
        model: error.model || null,
        endpoint: error.endpoint || null,
        upstreamStatus: error.upstreamStatus ?? null,
        reason: error.reason || null,
        message: error.message,
        rawResponseText: error.rawResponseText || null
      });
    }
    res.status(error.status || 500).json(payload);
  }
});

function loadAnimCurve(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("animcurve", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Animation curve "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function normalizeAnimCurveChannels(channels) {
  if (!Array.isArray(channels) || channels.length < 1) {
    throw Object.assign(new Error("channels must contain at least one channel"), { status: 400 });
  }

  return channels.map((channel, channelIndex) => {
    if (!channel || typeof channel !== "object") {
      throw Object.assign(new Error(`channels[${channelIndex}] must be an object`), { status: 400 });
    }
    if (channel.points !== undefined && (!Array.isArray(channel.points) || channel.points.length < 2)) {
      throw Object.assign(new Error(`channels[${channelIndex}].points must contain at least two points`), { status: 400 });
    }
    if (channel.points === undefined) return channel;

    const pointWithIndex = channel.points.map((point, pointIndex) => {
      if (!point || typeof point !== "object") {
        throw Object.assign(new Error(`channels[${channelIndex}].points[${pointIndex}] must be an object`), { status: 400 });
      }
      const x = Number(point.x);
      const y = Number(point.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw Object.assign(new Error(`channels[${channelIndex}].points[${pointIndex}] must contain finite x and y values`), { status: 400 });
      }
      return { point, originalIndex: pointIndex, normalized: {
        ...point,
        x: Math.max(0, Math.min(1, x)),
        y
      } };
    }).sort((a, b) => a.normalized.x - b.normalized.x || a.originalIndex - b.originalIndex);

    return {
      ...channel,
      points: pointWithIndex.map(({ normalized }) => normalized)
    };
  });
}

function mergeAnimCurveChannels(existingChannels, incomingChannels) {
  if (!Array.isArray(existingChannels)) existingChannels = [];
  const incoming = normalizeAnimCurveChannels(incomingChannels);

  return incoming.map((channel, channelIndex) => {
    const existing = existingChannels[channelIndex] && typeof existingChannels[channelIndex] === "object"
      ? existingChannels[channelIndex]
      : {};
    const defaults = normalizeGmYy("GMAnimCurve", { channels: [channel] }).channels[0];
    const mergedChannel = {
      ...(Object.keys(existing).length ? existing : defaults),
      "%Name": channel.name ?? existing["%Name"] ?? defaults.name,
      name: typeof channel.name === "string" ? channel.name : (typeof existing.name === "string" ? existing.name : `curve${channelIndex + 1}`),
      visible: typeof channel.visible === "boolean" ? channel.visible : (typeof existing.visible === "boolean" ? existing.visible : true)
    };

    if (Object.hasOwn(channel, "colour")) {
      const colour = Number(channel.colour);
      if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffffff) {
        throw Object.assign(new Error(`channels[${channelIndex}].colour must be an unsigned 32-bit integer`), { status: 400 });
      }
      mergedChannel.colour = colour >>> 0;
    } else if (Object.hasOwn(existing, "colour")) {
      const existingColour = Number(existing.colour);
      if (Number.isInteger(existingColour) && existingColour >= 0 && existingColour <= 0xffffffff) {
        mergedChannel.colour = existingColour >>> 0;
      }
    } else {
      mergedChannel.colour = 4290799884;
    }

    if (Array.isArray(channel.points)) {
      const existingPoints = Array.isArray(existing.points) ? existing.points : [];
      mergedChannel.points = channel.points.map((point, pointIndex) => {
        const existingPoint = existingPoints[pointIndex] && typeof existingPoints[pointIndex] === "object"
          ? existingPoints[pointIndex]
          : {};
        return {
          ...(Object.keys(existingPoint).length ? existingPoint : defaults.points[pointIndex]),
          x: Math.max(0, Math.min(1, Number(point.x))),
          y: Number(point.y),
          th0: Number.isFinite(Number(point.th0)) ? Number(point.th0) : Number(existingPoint.th0 ?? 0),
          tv0: Number.isFinite(Number(point.tv0)) ? Number(point.tv0) : Number(existingPoint.tv0 ?? 0),
          th1: Number.isFinite(Number(point.th1)) ? Number(point.th1) : Number(existingPoint.th1 ?? 0),
          tv1: Number.isFinite(Number(point.tv1)) ? Number(point.tv1) : Number(existingPoint.tv1 ?? 0)
        };
      });
    }
    return mergedChannel;
  });
}

function animCurveListItem(name, metadata) {
  const channels = Array.isArray(metadata.channels) ? metadata.channels : [];
  return {
    name,
    function: Number(metadata.function) === 1 || Number(metadata.function) === 2 ? Number(metadata.function) : 0,
    channelsCount: channels.length,
    parent: metadata.parent ?? null,
    folderPath: getResourceVirtualFolder(metadata)
  };
}

function animCurveDetail(metadata, name) {
  const channels = Array.isArray(metadata.channels) ? metadata.channels : [];
  return {
    ok: true,
    name,
    function: Number(metadata.function) === 1 || Number(metadata.function) === 2 ? Number(metadata.function) : 0,
    channels,
    parent: metadata.parent ?? null,
    folderPath: getResourceVirtualFolder(metadata),
    resourceType: metadata.resourceType ?? "GMAnimCurve",
    resourceVersion: metadata.resourceVersion
  };
}

function writeNewAnimCurve(name, metadata) {
  const directory = resolveExplorerResourceDir("animcurve", name);
  const animCurvesRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(animCurvesRoot) ? fs.readdirSync(animCurvesRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `animcurves/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Resource "${name}" already exists`), { status: 409 });
  }

  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(animCurvesRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "animcurve" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      path: animCurveListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

app.get("/local/animcurves", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("animcurves").map(({ name }) =>
      animCurveListItem(name, loadAnimCurve(name).metadata)
    ).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    res.json({ items, folders: getProjectVirtualFolders(yyp), Folders: yyp.Folders ?? [] });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/animcurves/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { metadata } = loadAnimCurve(name);
    res.json(animCurveDetail(metadata, name));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/animcurves", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const { folderPath, parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      ""
    );
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const metadata = {
      "$GMAnimCurve": "",
      "%Name": name,
      function: 0,
      name,
      parent,
      channels: [{
        name: "curve1",
        colour: 4290799884,
        visible: true,
        points: [
          { x: 0, y: 0, th0: 0, tv0: 0, th1: 0, tv1: 0 },
          { x: 1, y: 1, th0: 0, tv0: 0, th1: 0, tv1: 0 }
        ]
      }],
      resourceType: "GMAnimCurve",
      resourceVersion: yyp.resourceVersion ?? "2.0"
    };
    res.status(201).json(writeNewAnimCurve(name, normalizeGmYy("GMAnimCurve", metadata, { template: true })));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/animcurves/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadAnimCurve(name);
    const { parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      ""
    );
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        path: animCurveListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/animcurves/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadAnimCurve(name);
    const patch = req.body && typeof req.body === "object" ? req.body : {};

    if (Object.hasOwn(patch, "function")) {
      const functionValue = Number(patch.function);
      if (!Number.isInteger(functionValue) || functionValue < 0 || functionValue > 2) {
        throw Object.assign(new Error("function must be 0 (Linear), 1 (Smooth), or 2 (Bezier)"), { status: 400 });
      }
      metadata.function = functionValue;
    }
    if (Object.hasOwn(patch, "channels")) {
      metadata.channels = mergeAnimCurveChannels(metadata.channels, patch.channels);
    }

    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, metadata);
      manager.initialize();
      return {
        ok: true,
        name,
        path: animCurveListItem(name, metadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/animcurves/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadAnimCurve(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`animcurves/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function loadPath(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("path", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Path "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function normalizePathPoints(points) {
  if (!Array.isArray(points)) {
    throw Object.assign(new Error("points must be an array"), { status: 400 });
  }
  return points.map((point, index) => {
    if (!point || typeof point !== "object") {
      throw Object.assign(new Error(`points[${index}] must be an object`), { status: 400 });
    }
    const x = Number(point.x);
    const y = Number(point.y);
    const speed = Object.hasOwn(point, "speed") ? Number(point.speed) : 100;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(speed)) {
      throw Object.assign(new Error(`points[${index}] must contain finite x, y, and speed values`), { status: 400 });
    }
    return { x, y, speed };
  });
}

function pathListItem(name, metadata) {
  const points = Array.isArray(metadata.points) ? metadata.points : [];
  return {
    name,
    kind: Number(metadata.kind ?? 0) === 1 ? 1 : 0,
    closed: metadata.closed === true,
    precision: Math.min(8, Math.max(1, Number(metadata.precision ?? 4) || 4)),
    pointsCount: points.length,
    parent: metadata.parent ?? null,
    folderPath: getResourceVirtualFolder(metadata)
  };
}

function writeNewPath(name, metadata) {
  const directory = resolveExplorerResourceDir("path", name);
  const pathsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(pathsRoot) ? fs.readdirSync(pathsRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `paths/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Resource "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(pathsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "path" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      path: pathListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

app.get("/local/paths", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("paths").map(({ name }) =>
      pathListItem(name, loadPath(name).metadata)
    ).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    res.json({
      items,
      folders: getProjectVirtualFolders(yyp),
      Folders: yyp.Folders ?? []
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/paths/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { metadata } = loadPath(name);
    res.json({
      ok: true,
      name,
      kind: Number(metadata.kind ?? 0) === 1 ? 1 : 0,
      closed: metadata.closed === true,
      precision: Math.min(8, Math.max(1, Number(metadata.precision ?? 4) || 4)),
      points: normalizePathPoints(Array.isArray(metadata.points) ? metadata.points : []),
      hsnap: Number(metadata.hsnap ?? 0),
      vsnap: Number(metadata.vsnap ?? 0),
      parent: metadata.parent ?? null,
      folderPath: getResourceVirtualFolder(metadata)
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/paths", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const { folderPath, parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      "Paths"
    );
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const metadata = {
      "$GMPath": "",
      "%Name": name,
      closed: false,
      kind: 0,
      name,
      parent: parent,
      points: [],
      precision: 4,
      resourceType: "GMPath",
      resourceVersion: yyp.resourceVersion ?? "2.0"
    };
    res.status(201).json(writeNewPath(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/paths/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadPath(name);
    const { parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      ""
    );
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        path: pathListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/paths/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadPath(name);
    const patch = req.body && typeof req.body === "object" ? req.body : {};

    if (Object.hasOwn(patch, "kind")) {
      const kind = Number(patch.kind);
      if (kind !== 0 && kind !== 1) {
        throw Object.assign(new Error("kind must be 0 or 1"), { status: 400 });
      }
      metadata.kind = kind;
    }
    if (Object.hasOwn(patch, "closed")) {
      if (typeof patch.closed !== "boolean") {
        throw Object.assign(new Error("closed must be a boolean"), { status: 400 });
      }
      metadata.closed = patch.closed;
    }
    if (Object.hasOwn(patch, "precision")) {
      const precision = Number(patch.precision);
      if (!Number.isInteger(precision) || precision < 1 || precision > 8) {
        throw Object.assign(new Error("precision must be an integer between 1 and 8"), { status: 400 });
      }
      metadata.precision = precision;
    }
    if (Object.hasOwn(patch, "points")) {
      metadata.points = normalizePathPoints(patch.points).map(({ speed, x, y }, index) => ({
        ...metadata.points?.[index], speed, x, y
      }));
    }
    if (Object.hasOwn(patch, "hsnap") || Object.hasOwn(patch, "hSnap")) {
      const hsnap = Number(Object.hasOwn(patch, "hsnap") ? patch.hsnap : patch.hSnap);
      if (!Number.isInteger(hsnap) || hsnap < 4 || hsnap > 512) {
        throw Object.assign(new Error("hsnap must be an integer between 4 and 512"), { status: 400 });
      }
    }
    if (Object.hasOwn(patch, "vsnap") || Object.hasOwn(patch, "vSnap")) {
      const vsnap = Number(Object.hasOwn(patch, "vsnap") ? patch.vsnap : patch.vSnap);
      if (!Number.isInteger(vsnap) || vsnap < 4 || vsnap > 512) {
        throw Object.assign(new Error("vsnap must be an integer between 4 and 512"), { status: 400 });
      }
    }

    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, metadata);
      manager.initialize();
      return {
        ok: true,
        name,
        path: pathListItem(name, metadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/paths/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadPath(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`paths/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function roomFiles(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("room", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Room "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath };
}

function loadRoom(name) {
  const { directory, yyPath } = roomFiles(name);
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function getRoomInstances(metadata) {
  const instances = [];
  function visit(layers) {
    for (const layer of layers ?? []) {
      if (layer?.resourceType === "GMRInstanceLayer" && Array.isArray(layer.instances)) instances.push(...layer.instances);
      if (Array.isArray(layer?.layers)) visit(layer.layers);
    }
  }
  visit(metadata?.layers);
  return instances;
}

function findRoomInstance(metadata, instanceName) {
  return getRoomInstances(metadata).find((instance) => instance?.name === instanceName) || null;
}

function cleanupRoomInstanceCreationCode(directory, metadata) {
  if (!fs.existsSync(directory)) return;
  const remainingNames = new Set(
    getRoomInstances(metadata)
      .map((instance) => String(instance?.name || "").trim())
      .filter(Boolean)
  );
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/^InstanceCreationCode_.+\.gml$/i.test(entry.name)) continue;
    const instanceName = entry.name.replace(/^InstanceCreationCode_/i, "").replace(/\.gml$/i, "");
    if (!remainingNames.has(instanceName)) fs.rmSync(path.join(directory, entry.name), { force: true });
  }
}

function roomListItem(name, metadata) {
  const roomSettings = metadata.roomSettings && typeof metadata.roomSettings === "object"
    ? metadata.roomSettings
    : {};
  const layers = Array.isArray(metadata.layers) ? metadata.layers : [];
  return {
    name,
    width: Math.max(1, Math.round(Number(roomSettings.Width ?? roomSettings.width) || 1366)),
    height: Math.max(1, Math.round(Number(roomSettings.Height ?? roomSettings.height) || 768)),
    layersCount: layers.length,
    parent: metadata.parent ?? null,
    folderPath: getResourceVirtualFolder(metadata)
  };
}

function normalizeRoomSettings(value) {
  if (!value || typeof value !== "object") {
    throw Object.assign(new Error("roomSettings must be an object"), { status: 400 });
  }
  const width = Number(value.Width ?? value.width);
  const height = Number(value.Height ?? value.height);
  if (!Number.isInteger(width) || width < 1 || width > 65535) {
    throw Object.assign(new Error("Width must be an integer between 1 and 65535"), { status: 400 });
  }
  if (!Number.isInteger(height) || height < 1 || height > 65535) {
    throw Object.assign(new Error("Height must be an integer between 1 and 65535"), { status: 400 });
  }
  if (Object.hasOwn(value, "persistent") && typeof value.persistent !== "boolean") {
    throw Object.assign(new Error("persistent must be a boolean"), { status: 400 });
  }
  return {
    Width: width,
    Height: height,
    persistent: Object.hasOwn(value, "persistent") ? value.persistent : false
  };
}

function normalizeColour(value, fallback = 4278190080) {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 4294967295) {
    throw Object.assign(new Error("colour must be a uint32 between 0 and 4294967295"), { status: 400 });
  }
  return Math.round(number);
}

function mergeRoomInstance(existing, incoming, roomName) {
  const name = typeof incoming.name === "string" && incoming.name
    ? incoming.name
    : (typeof existing?.name === "string" ? existing.name : "");
  if (!name) throw Object.assign(new Error("Instance name is required"), { status: 400 });
  const merged = existing && typeof existing === "object" ? { ...existing } : {
    "$GMRInstance": "v4",
    "%Name": name,
    colour: 4294967295,
    frozen: false,
    hasCreationCode: false,
    ignore: false,
    imageIndex: 0,
    imageSpeed: 1,
    inheritCode: false,
    inheritedItemId: null,
    inheritItemSettings: false,
    isDnd: false,
    name,
    objectId: null,
    properties: [],
    resourceType: "GMRInstance",
    resourceVersion: "2.0",
    rotation: 0, scaleX: 1, scaleY: 1, x: 0, y: 0
  };
  Object.assign(merged, incoming);
  merged.name = name;
  for (const key of ["x", "y", "scaleX", "scaleY", "rotation", "imageIndex", "colour"]) {
    if (Object.hasOwn(incoming, key)) {
      const number = Number(incoming[key]);
      if (!Number.isFinite(number)) throw Object.assign(new Error(`${key} must be a finite number`), { status: 400 });
      merged[key] = number;
    }
  }
  if (Object.hasOwn(incoming, "objectId")) {
    if (!incoming.objectId || typeof incoming.objectId !== "object" || !incoming.objectId.name) {
      throw Object.assign(new Error("objectId must contain name"), { status: 400 });
    }
    merged.objectId = {
      ...incoming.objectId,
      name: String(incoming.objectId.name),
      path: typeof incoming.objectId.path === "string"
        ? incoming.objectId.path
        : `objects/${incoming.objectId.name}/${incoming.objectId.name}.yy`
    };
  }
  return merged;
}

function mergeRoomAsset(existing, incoming, roomName) {
  if (!incoming || typeof incoming !== "object") {
    throw Object.assign(new Error("Each asset must be an object"), { status: 400 });
  }
  const name = typeof incoming.name === "string" && incoming.name
    ? incoming.name
    : (typeof existing?.name === "string" ? existing.name : "");
  if (!name) throw Object.assign(new Error("Asset name is required"), { status: 400 });

  const merged = { ...existing, ...incoming };
  merged.name = name;
  merged["%Name"] = Object.hasOwn(incoming, "%Name")
    ? incoming["%Name"]
    : (typeof existing?.["%Name"] === "string" ? existing["%Name"] : name);

  const graphic = incoming.resourceType ?? existing?.resourceType;
  if (!existing && !Object.hasOwn(merged, "$" + graphic)) merged["$" + graphic] = "v1";
  const sequence = graphic === "GMRSequenceGraphic";
  const field = sequence ? "sequenceId" : "spriteId";
  const directory = sequence ? "sequences" : "sprites";
  const ref = incoming[field];
  if (ref != null) {
    if (typeof ref.name !== "string" || !ref.name) {
      throw Object.assign(new Error(field + " must contain name"), { status: 400 });
    }
    if (typeof ref.path !== "string") merged[field] = { ...ref, path: directory + "/" + ref.name + "/" + ref.name + ".yy" };
  }

  for (const key of [
    "x", "y", "scaleX", "scaleY", "rotation", "colour",
    "headPosition", "animationSpeed"
  ]) {
    if (!Object.hasOwn(incoming, key)) continue;
    const number = Number(incoming[key]);
    if (!Number.isFinite(number)) throw Object.assign(new Error(`${key} must be a finite number`), { status: 400 });
    merged[key] = number;
  }

  for (const key of ["frozen", "ignore", "inheritItemSettings"]) {
    if (Object.hasOwn(incoming, key) && typeof incoming[key] !== "boolean") {
      throw Object.assign(new Error(`${key} must be a boolean`), { status: 400 });
    }
  }

  return merged;
}

function mergeRoomLayers(existingLayers, incomingLayers, roomName) {
  if (!Array.isArray(incomingLayers)) {
    throw Object.assign(new Error("layers must be an array"), { status: 400 });
  }
  const existing = Array.isArray(existingLayers) ? existingLayers : [];
  const editableTypes = new Set([
    "GMRInstanceLayer",
    "GMRBackgroundLayer",
    "GMRTileLayer",
    "GMRAssetLayer",
    "GMRPathLayer",
    "GMREffectLayer"
  ]);
  const existingByName = new Map();
  for (const layer of existing) {
    if (!layer || typeof layer !== "object") continue;
    const name = typeof layer.name === "string" ? layer.name.trim()
      : (typeof layer["%Name"] === "string" ? layer["%Name"].trim() : "");
    if (name && !existingByName.has(name)) existingByName.set(name, layer);
  }
  const processedNames = new Set();
  const output = [];

  for (const incoming of incomingLayers) {
    if (!incoming || typeof incoming !== "object") {
      throw Object.assign(new Error("Each layer must be an object"), { status: 400 });
    }
    const type = incoming.resourceType;
    const name = typeof incoming.name === "string" ? incoming.name.trim()
      : (typeof incoming["%Name"] === "string" ? incoming["%Name"].trim() : "");
    if (!editableTypes.has(type)) {
      // Opaque layers may have no name, or share a name. Never normalize them.
      output.push(incoming);
      continue;
    }
    if (!name || processedNames.has(name)) {
      throw Object.assign(new Error("Missing or duplicate room layer name: " + name), { status: 400 });
    }
    processedNames.add(name);
    const candidate = existingByName.get(name);
    const old = candidate?.resourceType === type ? candidate : null;
    const unchangedTiles = type === "GMRTileLayer" && old?.tiles &&
      isDeepStrictEqual(decodeTileLayer(old.tiles), incoming.tiles);
    if (old && isDeepStrictEqual(old, unchangedTiles ? { ...incoming, tiles: old.tiles } : incoming)) {
      output.push(old);
      continue;
    }
    const merged = { ...old, ...incoming };
    if (!old) {
      merged["$" + type] ??= "";
      merged.resourceVersion ??= "2.0";
      merged.name = name;
      merged["%Name"] ??= name;
    }
    // Editor-only identities are stripped before transport. Preserve original
    // fields with these names if the source document actually contained them.
    for (const key of ["_uid", "uid"]) {
      if (!Object.hasOwn(old ?? {}, key)) delete merged[key];
    }
    if (Object.hasOwn(incoming, "depth")) {
      const depth = Number(incoming.depth);
      if (!Number.isFinite(depth)) throw Object.assign(new Error("Layer depth must be finite"), { status: 400 });
      merged.depth = depth;
    }
    if (Object.hasOwn(incoming, "visible") && typeof incoming.visible !== "boolean") {
      throw Object.assign(new Error("Layer visible must be a boolean"), { status: 400 });
    }
    if (Object.hasOwn(incoming, "hierarchyFrozen") && typeof incoming.hierarchyFrozen !== "boolean") {
      throw Object.assign(new Error("Layer hierarchyFrozen must be a boolean"), { status: 400 });
    }

    if (type === "GMRInstanceLayer") {
      if (Object.hasOwn(incoming, "instances") && !Array.isArray(incoming.instances)) {
        throw Object.assign(new Error("Invalid room instances"), { status: 400 });
      }
      const incomingInstances = incoming.instances ?? old?.instances ?? [];
      const oldInstances = Array.isArray(old?.instances) ? old.instances : [];
      const byName = new Map(oldInstances.filter(Boolean).map(instance => [instance.name, instance]));
      merged.instances = incomingInstances.map((instance) => {
        if (!instance || typeof instance !== "object") {
          throw Object.assign(new Error("Each instance must be an object"), { status: 400 });
        }
        const instanceName = typeof instance.name === "string" ? instance.name : "";
        const existingInstance = byName.get(instanceName);
        if (existingInstance && isDeepStrictEqual(existingInstance, instance)) return existingInstance;
        return mergeRoomInstance(existingInstance, instance, roomName);
      });
    } else if (type === "GMRBackgroundLayer") {
      if (Object.hasOwn(incoming, "colour")) merged.colour = normalizeColour(incoming.colour);
      if (Object.hasOwn(incoming, "spriteId")) {
        merged.spriteId = incoming.spriteId && typeof incoming.spriteId === "object" && incoming.spriteId.name
          ? { ...incoming.spriteId, name: String(incoming.spriteId.name), path: typeof incoming.spriteId.path === "string"
              ? incoming.spriteId.path
              : `sprites/${incoming.spriteId.name}/${incoming.spriteId.name}.yy` }
          : null;
      }
      for (const key of ["htiled", "vtiled", "stretch"]) {
        if (Object.hasOwn(incoming, key)) {
          if (typeof incoming[key] !== "boolean") throw Object.assign(new Error(`${key} must be a boolean`), { status: 400 });
          merged[key] = incoming[key];
        }
      }
    } else if (type === "GMRTileLayer") {
      if (Object.hasOwn(incoming, "tilesetId")) {
        merged.tilesetId = incoming.tilesetId && typeof incoming.tilesetId === "object" && incoming.tilesetId.name
          ? { ...incoming.tilesetId, name: String(incoming.tilesetId.name), path: typeof incoming.tilesetId.path === "string"
              ? incoming.tilesetId.path
              : `tilesets/${incoming.tilesetId.name}/${incoming.tilesetId.name}.yy` }
          : null;
      }
      if (Object.hasOwn(incoming, "tiles") && incoming.tiles && typeof incoming.tiles === "object") {
        merged.tiles = unchangedTiles ? old.tiles : reencodeTileLayer(
          old?.tiles,
          incoming.tiles,
          Array.isArray(old?.tiles?.TileCompressedData) ? "TileCompressedData" : "TileSerialiseData"
        );
      }
      if (!Object.hasOwn(merged, "tiles")) {
        merged.tiles = {
          SerialiseHeight: 0,
          SerialiseWidth: 0,
          TileSerialiseData: []
        };
      }
      if (!Object.hasOwn(merged, "tilesetId")) merged.tilesetId = null;
      if (!Object.hasOwn(merged, "x")) merged.x = 0;
      if (!Object.hasOwn(merged, "y")) merged.y = 0;
    } else if (type === "GMRAssetLayer") {
      if (Object.hasOwn(incoming, "assets")) {
        if (!Array.isArray(incoming.assets)) throw Object.assign(new Error("Invalid assets"), { status: 400 });
        const oldAssets = new Map((old?.assets ?? []).map(asset => [asset.name, asset]));
        merged.assets = incoming.assets.map((asset) => {
          if (!["GMRSpriteGraphic", "GMRSequenceGraphic"].includes(asset?.resourceType)) return asset;
          const previous = oldAssets.get(asset.name);
          const original = previous?.resourceType === asset.resourceType ? previous : null;
          return original && isDeepStrictEqual(original, asset) ? original : mergeRoomAsset(original, asset, roomName);
        });
      } else if (!Array.isArray(merged.assets)) {
        merged.assets = [];
      }
    } else if (type === "GMRPathLayer") {
      if (Object.hasOwn(incoming, "pathId")) {
        merged.pathId = incoming.pathId && typeof incoming.pathId === "object" && incoming.pathId.name
          ? { ...incoming.pathId, name: String(incoming.pathId.name), path: typeof incoming.pathId.path === "string"
              ? incoming.pathId.path
              : `paths/${incoming.pathId.name}/${incoming.pathId.name}.yy` }
          : null;
      }
      if (!Object.hasOwn(merged, "pathId")) merged.pathId = null;
      if (Object.hasOwn(incoming, "colour")) {
        merged.colour = normalizeColour(incoming.colour);
      } else if (!Object.hasOwn(merged, "colour")) {
        merged.colour = 4278190335;
      }
    } else if (type === "GMREffectLayer") {
      if (Object.hasOwn(incoming, "effectType")) merged.effectType = incoming.effectType ?? null;
      else if (!Object.hasOwn(merged, "effectType")) merged.effectType = null;
      if (Object.hasOwn(incoming, "effectEnabled")) {
        if (typeof incoming.effectEnabled !== "boolean") {
          throw Object.assign(new Error("effectEnabled must be a boolean"), { status: 400 });
        }
        merged.effectEnabled = incoming.effectEnabled;
      } else if (!Object.hasOwn(merged, "effectEnabled")) {
        merged.effectEnabled = true;
      }
      if (Object.hasOwn(incoming, "properties")) {
        if (!Array.isArray(incoming.properties)) throw Object.assign(new Error("Invalid effect properties"), { status: 400 });
        // Consecutive entries with equal names are vector components.
        merged.properties = incoming.properties;
      } else if (!Array.isArray(merged.properties)) {
        merged.properties = [];
      }
    }
    output.push(merged);
  }

  return output;
}

function writeNewRoom(name, metadata) {
  const directory = resolveExplorerResourceDir("room", name);
  const roomsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(roomsRoot) ? fs.readdirSync(roomsRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `rooms/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Resource "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(roomsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "room" });
      const yypPath = requireProjectYyp();
      let yypText = fs.readFileSync(yypPath, "utf8");
      yypText = insertJsonArrayItem(
        yypText,
        "RoomOrderNodes",
        `{"roomId":{"name":"${name}","path":"${resourcePath}",},},`,
        [new RegExp(`"name"\\s*:\\s*"${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`)]
      );
      fs.writeFileSync(yypPath, yypText, "utf8");
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      path: roomListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

function loadTileSet(name) {
  const directory = resolveExplorerResourceDir("tileset", name);
  const yyPath = assertSafeProjectPath(path.join(directory, `${name}.yy`));
  if (!fs.existsSync(yyPath)) throw Object.assign(new Error("Tile set not found"), { status: 404 });
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function getTileSetSpriteInfo(spriteId) {
  const spriteName = typeof spriteId?.name === "string" ? spriteId.name : "";
  if (!spriteName) return { width: 0, height: 0, frameCount: 0, frameIds: [], mtime: 0 };
  const yyPath = assertSafeProjectPath(path.join(projectRoot, "sprites", spriteName, `${spriteName}.yy`));
  if (!fs.existsSync(yyPath)) return { width: 0, height: 0, frameCount: 0, frameIds: [], mtime: 0 };
  try {
    const metadata = parseSpriteMetadata(yyPath);
    const frameId = Array.isArray(metadata.frameIds) ? metadata.frameIds[0] : "";
    if (!frameId) return metadata;
    const framePath = assertSafeProjectPath(path.join(projectRoot, "sprites", spriteName, `${frameId}.png`));
    if (!fs.existsSync(framePath)) return metadata;
    const source = PNG.sync.read(fs.readFileSync(framePath));
    return { ...metadata, width: source.width, height: source.height };
  } catch {
    return { width: 0, height: 0, frameCount: 0, frameIds: [], mtime: 0 };
  }
}

function generateOutputTilesetPng(name, metadata) {
  const spriteName = typeof metadata?.spriteId?.name === "string" ? metadata.spriteId.name : "";
  if (!spriteName) return { generated: false, reason: "spriteId is null" };

  const spriteDirectory = assertSafeProjectPath(path.join(projectRoot, "sprites", spriteName));
  const spriteYyPath = assertSafeProjectPath(path.join(spriteDirectory, `${spriteName}.yy`));
  if (!fs.existsSync(spriteYyPath)) return { generated: false, reason: "sprite metadata not found" };

  const sprite = getTileSetSpriteInfo(metadata.spriteId);
  const frameId = Array.isArray(sprite.frameIds) ? sprite.frameIds[0] : "";
  if (!frameId) return { generated: false, reason: "sprite has no frame" };

  const sourcePath = assertSafeProjectPath(path.join(spriteDirectory, `${frameId}.png`));
  if (!fs.existsSync(sourcePath)) return { generated: false, reason: "sprite frame not found" };

  let source;
  try {
    source = PNG.sync.read(fs.readFileSync(sourcePath));
  } catch (error) {
    return { generated: false, reason: `could not read sprite PNG: ${error.message}` };
  }

  const tileWidth = Math.max(0, Number(metadata.tileWidth) || 0);
  const tileHeight = Math.max(0, Number(metadata.tileHeight) || 0);
  if (tileWidth <= 0 || tileHeight <= 0) return { generated: false, reason: "invalid tile dimensions" };

  const tilexoff = Math.max(0, Number(metadata.tilexoff) || 0);
  const tileyoff = Math.max(0, Number(metadata.tileyoff) || 0);
  const tilehsep = Math.max(0, Number(metadata.tilehsep) || 0);
  const tilevsep = Math.max(0, Number(metadata.tilevsep) || 0);
  const sheetCols = tileWidth > 0 && source.width >= tilexoff + tileWidth
    ? Math.floor((source.width - tilexoff + tilehsep) / (tileWidth + tilehsep))
    : 0;
  const sheetRows = tileHeight > 0 && source.height >= tileyoff + tileHeight
    ? Math.floor((source.height - tileyoff + tilevsep) / (tileHeight + tilevsep))
    : 0;
  const tileCount = sheetCols * sheetRows;
  if (tileCount <= 0) return { generated: false, reason: "tile count is zero" };

  const requestedOutColumns = Number(metadata.out_columns);
  const outColumns = Number.isInteger(requestedOutColumns) && requestedOutColumns > 0
    ? requestedOutColumns
    : Math.max(1, Math.floor(Math.sqrt(tileCount)));
  const outRows = Math.ceil(tileCount / outColumns);
  const outTileHBorder = Math.max(0, Number(metadata.out_tilehborder ?? metadata.tilehborder) || 0);
  const outTileVBorder = Math.max(0, Number(metadata.out_tilevborder ?? metadata.tilevborder) || 0);
  const cellWidth = tileWidth + outTileHBorder * 2;
  const cellHeight = tileHeight + outTileVBorder * 2;
  const outWidth = outColumns * cellWidth;
  const outHeight = outRows * cellHeight;
  const output = new PNG({ width: outWidth, height: outHeight });

  const copyPixel = (srcX, srcY, dstX, dstY) => {
    if (srcX < 0 || srcY < 0 || srcX >= source.width || srcY >= source.height ||
        dstX < 0 || dstY < 0 || dstX >= outWidth || dstY >= outHeight) return;
    const sourceOffset = (srcY * source.width + srcX) * 4;
    const outputOffset = (dstY * outWidth + dstX) * 4;
    output.data[outputOffset] = source.data[sourceOffset];
    output.data[outputOffset + 1] = source.data[sourceOffset + 1];
    output.data[outputOffset + 2] = source.data[sourceOffset + 2];
    output.data[outputOffset + 3] = source.data[sourceOffset + 3];
  };

  for (let i = 1; i < tileCount; i += 1) {
    const col = i % sheetCols;
    const row = Math.floor(i / sheetCols);
    const sx = tilexoff + col * (tileWidth + tilehsep);
    const sy = tileyoff + row * (tileHeight + tilevsep);
    const dstCellX = (i % outColumns) * cellWidth;
    const dstCellY = Math.floor(i / outColumns) * cellHeight;
    const dx = dstCellX + outTileHBorder;
    const dy = dstCellY + outTileVBorder;

    for (let y = 0; y < tileHeight; y += 1) {
      for (let x = 0; x < tileWidth; x += 1) {
        copyPixel(sx + x, sy + y, dx + x, dy + y);
      }
    }

    for (let y = 0; y < tileHeight; y += 1) {
      for (let border = 0; border < outTileHBorder; border += 1) {
        copyPixel(sx, sy + y, dx - 1 - border, dy + y);
        copyPixel(sx + tileWidth - 1, sy + y, dx + tileWidth + border, dy + y);
      }
    }
    for (let x = 0; x < tileWidth; x += 1) {
      for (let border = 0; border < outTileVBorder; border += 1) {
        copyPixel(sx + x, sy, dx + x, dy - 1 - border);
        copyPixel(sx + x, sy + tileHeight - 1, dx + x, dy + tileHeight + border);
      }
    }

    for (let y = 0; y < outTileVBorder; y += 1) {
      for (let x = 0; x < outTileHBorder; x += 1) {
        copyPixel(sx, sy, dx - 1 - x, dy - 1 - y);
        copyPixel(sx + tileWidth - 1, sy, dx + tileWidth + x, dy - 1 - y);
        copyPixel(sx, sy + tileHeight - 1, dx - 1 - x, dy + tileHeight + y);
        copyPixel(sx + tileWidth - 1, sy + tileHeight - 1, dx + tileWidth + x, dy + tileHeight + y);
      }
    }
  }

  const directory = resolveExplorerResourceDir("tileset", name);
  fs.mkdirSync(directory, { recursive: true });
  const outputPath = assertSafeProjectPath(path.join(directory, "output_tileset.png"));
  writeFileAtomicSync(outputPath, PNG.sync.write(output));
  return {
    generated: true,
    path: outputPath,
    width: outWidth,
    height: outHeight,
    sheetCols,
    sheetRows,
    tileCount,
    outColumns,
    outRows
  };
}

function refreshReferencedOutputTilesets(spriteName, collectOnly = false) {
  const tilesetsRoot = path.join(projectRoot, "tilesets");
  if (!fs.existsSync(tilesetsRoot)) return [];
  const refreshed = [];
  for (const entry of fs.readdirSync(tilesetsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const yyPath = path.join(tilesetsRoot, entry.name, `${entry.name}.yy`);
    if (!fs.existsSync(yyPath)) continue;
    try {
      const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      if (metadata.spriteId?.name !== spriteName) continue;
      if (collectOnly) refreshed.push("tilesets/" + entry.name + "/output_tileset.png");
      else if (generateOutputTilesetPng(entry.name, metadata).generated) refreshed.push(entry.name);
    } catch (error) {
      console.warn(`Failed to refresh output_tileset.png for ${entry.name}: ${error.message}`);
    }
  }
  return refreshed;
}

function normalizeAutoTileSets(value) {
  if (!Array.isArray(value)) {
    throw Object.assign(new Error("autoTileSets must be an array"), { status: 400 });
  }
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw Object.assign(new Error(`autoTileSets[${index}] must be an object`), { status: 400 });
    }
    if (!Array.isArray(entry.tiles) || (entry.tiles.length !== 47 && entry.tiles.length !== 16)) {
      throw Object.assign(new Error(`autoTileSets[${index}].tiles must contain 47 or 16 entries`), { status: 400 });
    }
    const tiles = entry.tiles.map((tile, tileIndex) => {
      const number = Number(tile);
      if (!Number.isInteger(number) || number < 0) {
        throw Object.assign(new Error(`autoTileSets[${index}].tiles[${tileIndex}] must be a non-negative integer`), { status: 400 });
      }
      return number;
    });
    const name = typeof entry.name === "string" && entry.name.trim()
      ? entry.name.trim()
      : typeof entry["%Name"] === "string" && entry["%Name"].trim()
        ? entry["%Name"].trim()
        : `Auto Tile ${index + 1}`;
    return {
      "$GMAutoTileSet": "",
      "%Name": name,
      closed_edge: entry.closed_edge === true,
      name,
      resourceType: "GMAutoTileSet",
      resourceVersion: "2.0",
      tiles
    };
  });
}

const autoTileMetaDir = cachePath(projectRoot, "autotile_meta");

function readAutoTileMeta(name) {
  const safeName = assertResourceIdentifier(name, "name");
  const metaPath = path.join(autoTileMetaDir, `${safeName}.json`);
  if (!fs.existsSync(metaPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    for (const [metaName, rawMeta] of Object.entries(parsed)) {
      if (rawMeta && typeof rawMeta === "object" && rawMeta.mode === "3") {
        parsed[metaName] = {
          ...rawMeta,
          capEndsWithOther: rawMeta.capEndsWithOther !== false
        };
      }
    }
    return parsed;
  } catch (error) {
    console.warn(`Failed to read auto tile metadata ${safeName}: ${error.message}`);
    return {};
  }
}

function normalizeAutoTileMeta(value, autoTileNames) {
  if (value === null || value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Object.assign(new Error("autoTileMeta must be an object"), { status: 400 });
  }
  const names = new Set((Array.isArray(autoTileNames) ? autoTileNames : []).filter(Boolean));
  const normalized = {};
  for (const [rawName, rawMeta] of Object.entries(value)) {
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (!name || !names.has(name) || !rawMeta || typeof rawMeta !== "object") continue;
    const mode = ["9", "3", "47", "16"].includes(String(rawMeta.mode))
      ? String(rawMeta.mode)
      : null;
    if (!mode) continue;
    if (mode === "9" || mode === "3") {
      const expectedLength = mode === "9" ? 9 : 3;
      if (!Array.isArray(rawMeta.slots) || rawMeta.slots.length !== expectedLength) {
        throw Object.assign(new Error(`autoTileMeta.${name}.slots must contain ${expectedLength} entries`), { status: 400 });
      }
      const slots = rawMeta.slots.map((slot, slotIndex) => {
        const number = Number(slot);
        if (!Number.isInteger(number) || number < 0) {
          throw Object.assign(new Error(`autoTileMeta.${name}.slots[${slotIndex}] must be a non-negative integer`), { status: 400 });
        }
        return number;
      });
      if (mode === "3") {
        const capEndsWithOther = rawMeta.capEndsWithOther !== false;
        normalized[name] = { mode, slots, capEndsWithOther };
      } else {
        normalized[name] = { mode, slots };
      }
    } else {
      normalized[name] = { mode };
    }
  }
  return normalized;
}

function writeAutoTileMeta(name, value) {
  const safeName = assertResourceIdentifier(name, "name");
  fs.mkdirSync(autoTileMetaDir, { recursive: true });
  const metaPath = path.join(autoTileMetaDir, `${safeName}.json`);
  if (!value || Object.keys(value).length === 0) {
    rmWithRetrySync(metaPath, { force: true });
    return;
  }
  writeJsonAtomicSync(metaPath, value);
}

function deleteAutoTileMeta(name) {
  const safeName = assertResourceIdentifier(name, "name");
  fs.rmSync(path.join(autoTileMetaDir, `${safeName}.json`), { force: true });
}

const brushBuilderDir = cachePath(projectRoot, "brush_builder");

function normalizeBrushBuilder(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const grid = source.grid && typeof source.grid === "object" ? source.grid : {};
  const cols = Math.max(1, Math.min(64, Number.isInteger(Number(grid.cols)) ? Number(grid.cols) : 8));
  const rows = Math.max(1, Math.min(64, Number.isInteger(Number(grid.rows)) ? Number(grid.rows) : 8));
  const sparseCells = new Map();
  if (Array.isArray(source.cells)) {
    for (const rawCell of source.cells.slice(0, 100000)) {
      if (!rawCell || typeof rawCell !== "object") continue;
      const x = Number.isSafeInteger(Number(rawCell.x)) ? Number(rawCell.x) : null;
      const y = Number.isSafeInteger(Number(rawCell.y)) ? Number(rawCell.y) : null;
      const tile = Number.isInteger(Number(rawCell.tile ?? rawCell.index)) ? (Number(rawCell.tile ?? rawCell.index) >>> 0) : 0;
      if (x !== null && y !== null && tile !== 0) sparseCells.set(`${x},${y}`, tile);
    }
  }
  const brushes = Array.isArray(source.brushes) ? source.brushes : [];
  const normalizedBrushes = brushes.slice(0, 256).map((rawBrush, brushIndex) => {
    const brush = rawBrush && typeof rawBrush === "object" ? rawBrush : {};
    const id = typeof brush.id === "string" && brush.id.trim()
      ? brush.id.trim()
      : `brush_${brushIndex + 1}`;
    const name = typeof brush.name === "string" && brush.name.trim()
      ? brush.name.trim()
      : `Brush ${brushIndex + 1}`;
    const sparseBrushCells = [];
    if (Array.isArray(brush.cells) && brush.cells.some((value) => value && typeof value === "object" && !Array.isArray(value))) {
      for (const rawCell of brush.cells.slice(0, 4096)) {
        if (!rawCell || typeof rawCell !== "object") continue;
        const x = Number.isSafeInteger(Number(rawCell.x)) ? Number(rawCell.x) : null;
        const y = Number.isSafeInteger(Number(rawCell.y)) ? Number(rawCell.y) : null;
        const tile = Number.isInteger(Number(rawCell.tile ?? rawCell.index)) ? (Number(rawCell.tile ?? rawCell.index) >>> 0) : 0;
        if (x !== null && y !== null && tile !== 0) sparseBrushCells.push({ x, y, tile });
      }
    } else if (Array.isArray(brush.cells)) {
      const brushX = Number.isSafeInteger(Number(brush.x)) ? Number(brush.x) : 0;
      const brushY = Number.isSafeInteger(Number(brush.y)) ? Number(brush.y) : 0;
      brush.cells.forEach((row, rowIndex) => {
        if (!Array.isArray(row)) return;
        row.slice(0, 64).forEach((value, colIndex) => {
          const tile = Number.isInteger(Number(value)) ? (Number(value) >>> 0) : 0;
          if (tile !== 0) sparseBrushCells.push({ x: brushX + colIndex, y: brushY + rowIndex, tile });
          sparseCells.set(`${brushX + colIndex},${brushY + rowIndex}`, tile);
        });
      });
    }
    let minX = sparseBrushCells.length ? sparseBrushCells[0].x : (Number.isSafeInteger(Number(brush.x)) ? Number(brush.x) : 0);
    let minY = sparseBrushCells.length ? sparseBrushCells[0].y : (Number.isSafeInteger(Number(brush.y)) ? Number(brush.y) : 0);
    let maxX = minX;
    let maxY = minY;
    for (const cell of sparseBrushCells) {
      minX = Math.min(minX, cell.x);
      minY = Math.min(minY, cell.y);
      maxX = Math.max(maxX, cell.x);
      maxY = Math.max(maxY, cell.y);
    }
    const width = Math.max(1, maxX - minX + 1);
    const height = Math.max(1, maxY - minY + 1);
    const normalizedCells = sparseBrushCells.length ? sparseBrushCells : [{ x: minX, y: minY, tile: 0 }];
    for (const cell of normalizedCells) {
      if (cell.tile !== 0) sparseCells.set(`${cell.x},${cell.y}`, cell.tile);
    }
    return {
      id,
      name,
      x: minX,
      y: minY,
      width,
      height,
      cells: normalizedCells,
      mirror: brush.mirror === true,
      flip: brush.flip === true,
      rotate: brush.rotate === true
    };
  });
  const selectedBrushId = typeof source.selectedBrushId === "string" &&
    normalizedBrushes.some((brush) => brush.id === source.selectedBrushId)
    ? source.selectedBrushId
    : (normalizedBrushes[0]?.id || null);
  return {
    grid: { cols, rows },
    cells: Array.from(sparseCells.entries()).map(([key, tile]) => {
      const separator = key.indexOf(",");
      const x = Number(key.slice(0, separator));
      const y = Number(key.slice(separator + 1));
      return { x, y, tile: tile >>> 0 };
    }).filter((cell) => cell.tile !== 0),
    brushes: normalizedBrushes,
    selectedBrushId
  };
}

function readBrushBuilder(name) {
  const safeName = assertResourceIdentifier(name, "name");
  const metaPath = path.join(brushBuilderDir, `${safeName}.json`);
  if (!fs.existsSync(metaPath)) return normalizeBrushBuilder({});
  try {
    return normalizeBrushBuilder(JSON.parse(fs.readFileSync(metaPath, "utf8")));
  } catch (error) {
    console.warn(`Failed to read brush builder metadata ${safeName}: ${error.message}`);
    return normalizeBrushBuilder({});
  }
}

function writeBrushBuilder(name, value) {
  const safeName = assertResourceIdentifier(name, "name");
  fs.mkdirSync(brushBuilderDir, { recursive: true });
  writeJsonAtomicSync(path.join(brushBuilderDir, `${safeName}.json`), normalizeBrushBuilder(value));
}

function deleteBrushBuilder(name) {
  const safeName = assertResourceIdentifier(name, "name");
  fs.rmSync(path.join(brushBuilderDir, `${safeName}.json`), { force: true });
}

function recalculateTileSetDerived(metadata, options = {}) {
  const sprite = getTileSetSpriteInfo(metadata.spriteId);
  const grid = calculateTileGrid(metadata, sprite.width, sprite.height);
  metadata.tile_count = grid.tileCount;
  const requestedOutColumns = Number(metadata.out_columns);
  if (options.preserveOutColumns !== true ||
      !Number.isInteger(requestedOutColumns) || requestedOutColumns <= 0) {
    metadata.out_columns = grid.tileCount > 0
      ? Math.max(1, Math.floor(Math.sqrt(grid.tileCount)))
      : 0;
  }
  metadata.out_tilehborder = Math.max(0, Number(metadata.out_tilehborder ?? metadata.tilehborder ?? 2));
  metadata.out_tilevborder = Math.max(0, Number(metadata.out_tilevborder ?? metadata.tilevborder ?? 2));
  metadata.spriteNoExport = typeof metadata.spriteNoExport === "boolean"
    ? metadata.spriteNoExport
    : false;
  if (!metadata.textureGroupId || typeof metadata.textureGroupId !== "object") {
    metadata.textureGroupId = {
      name: "Default",
      path: "texturegroups/Default"
    };
  }
  if (!metadata.macroPageTiles || typeof metadata.macroPageTiles !== "object") {
    metadata.macroPageTiles = {
      SerialiseHeight: 0,
      SerialiseWidth: 0,
      TileSerialiseData: []
    };
  } else {
    metadata.macroPageTiles.SerialiseHeight = Math.max(0, Number(metadata.macroPageTiles.SerialiseHeight) || 0);
    metadata.macroPageTiles.SerialiseWidth = Math.max(0, Number(metadata.macroPageTiles.SerialiseWidth) || 0);
    if (!Array.isArray(metadata.macroPageTiles.TileSerialiseData)) {
      metadata.macroPageTiles.TileSerialiseData = [];
    }
  }
  if (!Array.isArray(metadata.tileAnimationFrames)) metadata.tileAnimationFrames = [];
  if (!Number.isFinite(Number(metadata.tileAnimationSpeed))) metadata.tileAnimationSpeed = 15;
  return {
    ...metadata,
    cols: grid.sheetCols,
    rows: grid.sheetRows,
    sheetCols: grid.sheetCols,
    sheetRows: grid.sheetRows,
    sprite
  };
}

function tileSetListItem(name, metadata) {
  const sprite = getTileSetSpriteInfo(metadata.spriteId);
  const grid = calculateTileGrid(metadata, sprite.width, sprite.height);
  const cols = grid.sheetCols;
  const rows = grid.sheetRows;
  const tileCount = grid.tileCount;
  const brushBuilder = readBrushBuilder(name);
  const requestedOutColumns = Number(metadata.out_columns);
  const outColumns = Number.isInteger(requestedOutColumns) && requestedOutColumns > 0
    ? requestedOutColumns
    : tileCount > 0 ? Math.max(1, Math.floor(Math.sqrt(tileCount))) : 0;
  return {
    name,
    spriteId: metadata.spriteId && typeof metadata.spriteId === "object" ? metadata.spriteId : null,
    autoTileSets: Array.isArray(metadata.autoTileSets) ? metadata.autoTileSets : [],
    autoTileCount: Array.isArray(metadata.autoTileSets) ? metadata.autoTileSets.length : 0,
    autoTileMeta: readAutoTileMeta(name),
    brushes: brushBuilder.brushes,
    brushGrid: brushBuilder.grid,
    brushCount: brushBuilder.brushes.length,
    selectedBrushId: brushBuilder.selectedBrushId,
    tileWidth: Number(metadata.tileWidth) || 0,
    tileHeight: Number(metadata.tileHeight) || 0,
    tilexoff: Number(metadata.tilexoff) || 0,
    tileyoff: Number(metadata.tileyoff) || 0,
    tilehsep: Number(metadata.tilehsep) || 0,
    tilevsep: Number(metadata.tilevsep) || 0,
    tilehborder: Number(metadata.tilehborder ?? metadata.out_tilehborder) || 0,
    tilevborder: Number(metadata.tilevborder ?? metadata.out_tilevborder) || 0,
    tile_count: tileCount,
    out_columns: outColumns,
    cols,
    rows,
    parent: metadata.parent ?? null,
    folderPath: getResourceVirtualFolder(metadata),
    animationsCount: Array.isArray(metadata.tileAnimationFrames) ? metadata.tileAnimationFrames.length : 0,
    autoTileCount: Array.isArray(metadata.autoTileSets) ? metadata.autoTileSets.length : 0,
    spriteWidth: sprite.width,
    spriteHeight: sprite.height
  };
}

function tileSetDetail(name, metadata) {
  const sprite = getTileSetSpriteInfo(metadata.spriteId);
  const derived = recalculateTileSetDerived(metadata, { preserveOutColumns: true });
  const brushBuilder = readBrushBuilder(name);
  return {
    ok: true,
    name,
    ...derived,
    cols: derived.cols,
    rows: derived.rows,
    spriteWidth: sprite.width,
    spriteHeight: sprite.height,
    frameCount: sprite.frameCount,
    frameIds: sprite.frameIds,
    imageUrl: metadata.spriteId?.name
      ? `/local/sprites/${encodeURIComponent(metadata.spriteId.name)}/frame/0?v=${encodeURIComponent(String(sprite.mtime || 0))}`
      : null,
    folderPath: getResourceVirtualFolder(metadata),
    tileAnimationFrames: Array.isArray(metadata.tileAnimationFrames) ? metadata.tileAnimationFrames : [],
    tileAnimationSpeed: Number(metadata.tileAnimationSpeed ?? 15),
    tileAnimation: metadata.tileAnimation ?? null,
    autoTileSets: Array.isArray(metadata.autoTileSets) ? metadata.autoTileSets : [],
    autoTileMeta: readAutoTileMeta(name),
    brushBuilder,
    brushes: brushBuilder.brushes,
    brushGrid: brushBuilder.grid,
    brushCount: brushBuilder.brushes.length,
    selectedBrushId: brushBuilder.selectedBrushId,
    spriteNoExport: metadata.spriteNoExport === true,
    textureGroupId: metadata.textureGroupId ?? null,
    parent: metadata.parent ?? null,
    resourceType: metadata.resourceType ?? "GMTileSet",
    resourceVersion: metadata.resourceVersion,
    raw: metadata
  };
}

function writeNewTileSet(name, metadata) {
  const directory = resolveExplorerResourceDir("tileset", name);
  const tileSetsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(tileSetsRoot) ? fs.readdirSync(tileSetsRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `tilesets/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Resource "${name}" already exists`), { status: 409 });
  }

  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(tileSetsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      generateOutputTilesetPng(name, metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "tileset" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      path: tileSetListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

app.get("/local/tilesets", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("tilesets").map(({ name }) =>
      tileSetListItem(name, loadTileSet(name).metadata)
    ).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folders = getProjectVirtualFolders(yyp);
    res.json({
      items,
      folders,
      Folders: yyp.Folders ?? [],
      virtualFolders: folders
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/tilesets/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { metadata } = loadTileSet(name);
    res.json(tileSetDetail(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/tilesets/:name/brushes", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    loadTileSet(name);
    res.json(readBrushBuilder(name));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/tilesets/:name/brushes", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    loadTileSet(name);
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      throw Object.assign(new Error("brush builder payload must be an object"), { status: 400 });
    }
    const normalized = normalizeBrushBuilder(req.body);
    writeBrushBuilder(name, normalized);
    res.json(normalized);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/tilesets", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const { folderPath, parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      "Tile Sets"
    );
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    let spriteId = null;
    if (req.body?.spriteId && typeof req.body.spriteId === "object" && req.body.spriteId.name) {
      const spriteName = assertResourceIdentifier(req.body.spriteId.name, "spriteId.name");
      spriteId = {
        name: spriteName,
        path: typeof req.body.spriteId.path === "string"
          ? req.body.spriteId.path
          : `sprites/${spriteName}/${spriteName}.yy`
      };
    }
    const metadata = {
      "$GMTileSet": "v1",
      "%Name": name,
      autoTileSets: [],
      macroPageTiles: {
        SerialiseHeight: 0,
        SerialiseWidth: 0,
        TileSerialiseData: []
      },
      name,
      out_columns: 0,
      out_tilehborder: 2,
      out_tilevborder: 2,
      parent,
      resourceType: "GMTileSet",
      resourceVersion: yyp.resourceVersion ?? "2.0",
      spriteId,
      spriteNoExport: false,
      textureGroupId: {
        name: "Default",
        path: "texturegroups/Default"
      },
      tileAnimationFrames: [],
      tileAnimationSpeed: 15,
      tileHeight: 32,
      tilehsep: 0,
      tilevsep: 0,
      tileWidth: 32,
      tilexoff: 0,
      tileyoff: 0,
      tile_count: 0
    };
    if (folderPath) metadata.parent = parent;
    if (Object.hasOwn(req.body || {}, "autoTileSets")) {
      metadata.autoTileSets = normalizeAutoTileSets(req.body.autoTileSets);
    }
    recalculateTileSetDerived(metadata);
    const result = writeNewTileSet(name, metadata);
    if (Object.hasOwn(req.body || {}, "autoTileMeta")) {
      const names = metadata.autoTileSets.map((entry) => entry.name);
      writeAutoTileMeta(name, normalizeAutoTileMeta(req.body.autoTileMeta, names));
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/tilesets/duplicate", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, yyPath: sourceYyPath, metadata: sourceMetadata } = loadTileSet(sourceName);
    const targetDirectory = resolveExplorerResourceDir("tileset", newName);
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
    const resourcePath = `tilesets/${newName}/${newName}.yy`;
    const nameKey = newName.toLowerCase();
    const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
      String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
    if (fs.existsSync(targetDirectory) ||
        yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
        order.ResourceOrderSettings?.some(isDuplicate)) {
      throw Object.assign(new Error(`Tileset "${newName}" already exists`), { status: 409 });
    }
    if (!fs.existsSync(sourceYyPath)) {
      throw Object.assign(new Error(`Missing tileset file: tilesets/${sourceName}/${sourceName}.yy`), { status: 404 });
    }
    const duplicateMetadata = {
      ...sourceMetadata,
      "%Name": newName,
      name: newName
    };
    const sourceMeta = readAutoTileMeta(sourceName);
    const sourceBrushes = readBrushBuilder(sourceName);
    const result = withProjectBackup([targetDirectory, orderPath, projectFile], (backupRoot) => {
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true });
      const sourceCopyYy = path.join(targetDirectory, `${sourceName}.yy`);
      const targetYy = path.join(targetDirectory, `${newName}.yy`);
      if (sourceCopyYy !== targetYy) {
        if (fs.existsSync(sourceCopyYy)) fs.renameSync(sourceCopyYy, targetYy);
      }
      writeGmYy(targetYy, duplicateMetadata);
      generateOutputTilesetPng(newName, duplicateMetadata);
      if (Object.keys(sourceMeta).length) {
        writeAutoTileMeta(newName, sourceMeta);
      } else {
        deleteAutoTileMeta(newName);
      }
      if (sourceBrushes.brushes.length) {
        writeBrushBuilder(newName, sourceBrushes);
      } else {
        deleteBrushBuilder(newName);
      }
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name: newName, path: resourcePath, resourceType: "tileset" });
      manager.initialize();
      return {
        ok: true,
        name: newName,
        path: tileSetListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/tilesets/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadTileSet(name);
    const { parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      ""
    );
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        path: tileSetListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/tilesets/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadTileSet(name);
    const patch = req.body && typeof req.body === "object" ? req.body : {};

    if (Object.hasOwn(patch, "spriteId")) {
      if (patch.spriteId === null) {
        metadata.spriteId = null;
      } else if (patch.spriteId && typeof patch.spriteId === "object" && patch.spriteId.name) {
        const spriteName = assertResourceIdentifier(patch.spriteId.name, "spriteId.name");
        metadata.spriteId = {
          name: spriteName,
          path: typeof patch.spriteId.path === "string"
            ? patch.spriteId.path
            : `sprites/${spriteName}/${spriteName}.yy`
        };
      } else {
        throw Object.assign(new Error("spriteId must be an object or null"), { status: 400 });
      }
    }

    const integerFields = [
      ["tileWidth", 1, null],
      ["tileHeight", 1, null],
      ["tilexoff", 0, null],
      ["tileyoff", 0, null],
      ["tilehsep", 0, null],
      ["tilevsep", 0, null],
      ["tilehborder", 0, null],
      ["tilevborder", 0, null]
    ];
    for (const [field, minimum] of integerFields) {
      if (!Object.hasOwn(patch, field)) continue;
      const value = Number(patch[field]);
      if (!Number.isFinite(value) || !Number.isInteger(value) || value < minimum) {
        throw Object.assign(new Error(`${field} must be an integer >= ${minimum}`), { status: 400 });
      }
      if (field === "tilehborder") metadata.out_tilehborder = value;
      else if (field === "tilevborder") metadata.out_tilevborder = value;
      else metadata[field] = value;
    }
    for (const field of ["out_tilehborder", "out_tilevborder"]) {
      if (!Object.hasOwn(patch, field)) continue;
      const value = Number(patch[field]);
      if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        throw Object.assign(new Error(`${field} must be an integer >= 0`), { status: 400 });
      }
      metadata[field] = value;
    }
    if (Object.hasOwn(patch, "spriteNoExport")) {
      if (typeof patch.spriteNoExport !== "boolean") {
        throw Object.assign(new Error("spriteNoExport must be a boolean"), { status: 400 });
      }
      metadata.spriteNoExport = patch.spriteNoExport;
    }
    if (Object.hasOwn(patch, "tileAnimationFrames")) {
      if (!Array.isArray(patch.tileAnimationFrames)) {
        throw Object.assign(new Error("tileAnimationFrames must be an array"), { status: 400 });
      }
      metadata.tileAnimationFrames = patch.tileAnimationFrames;
    }
    if (Object.hasOwn(patch, "tileAnimationSpeed")) {
      const speed = Number(patch.tileAnimationSpeed);
      if (!Number.isFinite(speed) || speed < 0) {
        throw Object.assign(new Error("tileAnimationSpeed must be a non-negative number"), { status: 400 });
      }
      metadata.tileAnimationSpeed = speed;
    }
    if (Object.hasOwn(patch, "tileAnimation")) {
      if (patch.tileAnimation !== null && typeof patch.tileAnimation !== "object") {
        throw Object.assign(new Error("tileAnimation must be an object or null"), { status: 400 });
      }
      if (Object.hasOwn(metadata, "tileAnimation")) metadata.tileAnimation = patch.tileAnimation;
    }
    if (Object.hasOwn(patch, "autoTileSets")) {
      const existing = new Map((metadata.autoTileSets ?? []).map(entry => [entry.name, entry]));
      metadata.autoTileSets = normalizeAutoTileSets(patch.autoTileSets).map(entry => ({
        ...existing.get(entry.name), ...entry
      }));
    }
    if (Object.hasOwn(patch, "out_columns")) {
      const outColumns = Number(patch.out_columns);
      if (!Number.isFinite(outColumns) || !Number.isInteger(outColumns) || outColumns < 1) {
        throw Object.assign(new Error("out_columns must be an integer >= 1"), { status: 400 });
      }
      metadata.out_columns = outColumns;
    }

    recalculateTileSetDerived(metadata, {
      preserveOutColumns: true
    });

    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, metadata);
      generateOutputTilesetPng(name, metadata);
      const names = Array.isArray(metadata.autoTileSets)
        ? metadata.autoTileSets.map((entry) => entry.name)
        : [];
      if (Object.hasOwn(patch, "autoTileMeta")) {
        writeAutoTileMeta(name, normalizeAutoTileMeta(patch.autoTileMeta, names));
      } else {
        const existingMeta = readAutoTileMeta(name);
        const nameSet = new Set(names);
        const cleanedMeta = Object.fromEntries(
          Object.entries(existingMeta).filter(([metaName]) => nameSet.has(metaName))
        );
        writeAutoTileMeta(name, cleanedMeta);
      }
      manager.initialize();
      return {
        ok: true,
        name,
        path: tileSetListItem(name, metadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/tilesets/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadTileSet(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`tilesets/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      deleteAutoTileMeta(name);
      deleteBrushBuilder(name);
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/resource-palette", async (_req, res) => {
  try {
    const registered = getRegisteredResourceEntries();
    const collect = async directory => {
      const entries = registered.filter(entry => entry.resourcePath.replace(/\\/g, "/").startsWith(directory + "/"));
      const items = await mapProjectReads(entries, async entry => {
        let folderPath = "";
        try {
          const yyPath = assertSafeProjectPath(path.join(projectRoot, entry.resourcePath));
          const metadata = parseGmJson(await fs.promises.readFile(yyPath, "utf8"));
          folderPath = getResourceVirtualFolder(metadata);
          if (directory === "tilesets") {
            const spriteId = metadata.spriteId && typeof metadata.spriteId === "object"
              ? metadata.spriteId
              : null;
            return {
              name: entry.name,
              path: entry.resourcePath,
              folderPath,
              spriteId,
              imageUrl: spriteId?.name
                ? `/local/sprites/${encodeURIComponent(spriteId.name)}/frame/0`
                : null,
              tileWidth: Number(metadata.tileWidth) || 0,
              tileHeight: Number(metadata.tileHeight) || 0,
              tilexoff: Number(metadata.tilexoff) || 0,
              tileyoff: Number(metadata.tileyoff) || 0,
              tilehsep: Number(metadata.tilehsep) || 0,
              tilevsep: Number(metadata.tilevsep) || 0,
              tilehborder: Number(metadata.tilehborder ?? metadata.out_tilehborder) || 0,
              tilevborder: Number(metadata.tilevborder ?? metadata.out_tilevborder) || 0,
              tile_count: Number(metadata.tile_count) || 0,
              out_columns: Number(metadata.out_columns) || 0,
              animationsCount: Array.isArray(metadata.tileAnimationFrames) ? metadata.tileAnimationFrames.length : 0,
              autoTileCount: Array.isArray(metadata.autoTileSets) ? metadata.autoTileSets.length : 0,
              autoTileSets: Array.isArray(metadata.autoTileSets) ? metadata.autoTileSets : []
            };
          }
        } catch {}
        return directory === "tilesets" ? null : {
          name: entry.name,
          path: entry.resourcePath,
          folderPath
        };
      });
      return items.filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    };
    const folders = getProjectVirtualFolders();
    const [tilesets, sequences, particles] = await Promise.all(["tilesets", "sequences", "particles"].map(collect));
    res.json({
      tilesets, sequences, particles, folders, virtualFolders: folders
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/rooms", async (_req, res) => {
  try {
    const yyp = parseGmJson(await fs.promises.readFile(requireProjectYyp(), "utf8"));
    const items = (await readCodeList("room", roomListItem))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folderCounts = Object.create(null);
    for (const item of items) {
      const folderPath = item.folderPath || "";
      folderCounts[folderPath] = (folderCounts[folderPath] || 0) + 1;
    }
    res.json({
      items,
      folders: getProjectVirtualFolders(yyp),
      Folders: yyp.Folders ?? [],
      folderCounts
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

const roomMetaFile = registerRoom3d(controllers.routes, { projectRoot, assertSafeProjectPath, assertResourceIdentifier, roomFiles });

app.get("/local/rooms/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { metadata } = loadRoom(name);
    const clientMetadata = {
      ...metadata,
      layers: (Array.isArray(metadata.layers) ? metadata.layers : []).map((layer) => {
        if (layer?.resourceType === "GMRTileLayer" && layer.tiles) {
          const decoded = decodeTileLayer(layer.tiles);
          return {
            ...layer,
            tiles: {
              format: decoded.format,
              width: decoded.width,
              height: decoded.height,
              data: decoded.data
            }
          };
        }
        return layer;
      })
    };
    res.json({
      ok: true,
      ...clientMetadata,
      studioRevision: studio.version("rooms", name),
      name,
      folderPath: getResourceVirtualFolder(metadata)
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/rooms", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const { folderPath, parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      "Rooms"
    );
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const settings = normalizeRoomSettings({
      Width: req.body?.roomSettings?.Width ?? req.body?.Width ?? 1366,
      Height: req.body?.roomSettings?.Height ?? req.body?.Height ?? 768,
      persistent: req.body?.roomSettings?.persistent ?? false
    });
    const metadata = emptyRoom(name, parent, settings, yyp.resourceVersion ?? "2.0");
    res.status(201).json(writeNewRoom(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/rooms/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadRoom(name);
    const { parent } = resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "");
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        path: roomListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/rooms/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadRoom(name);
    const originalNames = new Set(getRoomInstances(metadata).map(instance => instance.name));
    studio.check("rooms", name, req.get("X-GMA-Studio-Revision"));
    const patch = req.body && typeof req.body === "object" ? req.body : {};

    if (Object.hasOwn(patch, "roomSettings")) {
      const current = metadata.roomSettings && typeof metadata.roomSettings === "object"
        ? metadata.roomSettings
        : {};
      const incoming = patch.roomSettings;
      const normalized = normalizeRoomSettings({
        Width: incoming?.Width ?? incoming?.width ?? current.Width,
        Height: incoming?.Height ?? incoming?.height ?? current.Height,
        persistent: incoming?.persistent ?? current.persistent ?? false
      });
      metadata.roomSettings = {
        ...current,
        Height: normalized.Height,
        persistent: normalized.persistent,
        Width: normalized.Width
      };
    }
    if (Object.hasOwn(patch, "views")) {
      if (!Array.isArray(patch.views)) {
        throw Object.assign(new Error("views must be an array"), { status: 400 });
      }
      metadata.views = patch.views;
    }
    if (Object.hasOwn(patch, "layers")) {
      metadata.layers = mergeRoomLayers(metadata.layers, patch.layers, name);
    }

    const result = withProjectBackup([yyPath], (backupRoot) => {
      const remainingInstanceNames = new Set(
        getRoomInstances(metadata).map((instance) => String(instance?.name || "").trim()).filter(Boolean)
      );
      const removed = new Set([...originalNames].filter(id => !remainingInstanceNames.has(id)));
      const added = [...remainingInstanceNames].filter(id => !originalNames.has(id));
      if (removed.size || added.length) {
        const order = (metadata.instanceCreationOrder ?? []).filter(entry => !removed.has(entry?.name));
        const ordered = new Set(order.map(entry => entry?.name));
        for (const id of added) {
          if (!ordered.has(id)) order.push({ name: id, path: "rooms/" + name + "/" + name + ".yy" });
        }
        metadata.instanceCreationOrder = order;
      }
      writeGmYy(yyPath, metadata);
      if (removed.size) cleanupRoomInstanceCreationCode(path.dirname(yyPath), metadata);
      manager.initialize();
      return {
        ok: true,
        name,
        path: roomListItem(name, metadata),
        studioRevision: studio.version("rooms", name),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/rooms/:name/creation-code", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadRoom(name);
    const codePath = path.join(directory, "RoomCreationCode.gml");
    if (!fs.existsSync(codePath)) {
      return res.json({ exists: false, code: "" });
    }
    return res.json({ exists: true, code: fs.readFileSync(codePath, "utf8") });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/rooms/:name/creation-code", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, yyPath, metadata } = loadRoom(name);
    const code = typeof req.body?.code === "string" ? req.body.code : "";
    const codePath = path.join(directory, "RoomCreationCode.gml");
    checkSource(codePath, req.body.expected, code);
    const result = withProjectBackup([directory, yyPath], (backupRoot) => {
      if (code.trim()) {
        fs.writeFileSync(codePath, code, "utf8");
        metadata.creationCodeFile = `rooms/${name}/RoomCreationCode.gml`;
      } else {
        fs.rmSync(codePath, { force: true });
        metadata.creationCodeFile = "";
      }
      writeGmYy(yyPath, metadata);
      manager.initialize();
      return {
        ok: true,
        exists: Boolean(code.trim()),
        code,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/rooms/:name/instances/:instName/creation-code", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const instName = assertResourceIdentifier(req.params.instName, "instName");
    const { directory, metadata } = loadRoom(name);
    if (!findRoomInstance(metadata, instName)) {
      throw Object.assign(new Error(`Instance "${instName}" not found`), { status: 404 });
    }
    const codePath = path.join(directory, `InstanceCreationCode_${instName}.gml`);
    if (!fs.existsSync(codePath)) {
      return res.json({ exists: false, code: "" });
    }
    return res.json({ exists: true, code: fs.readFileSync(codePath, "utf8") });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/rooms/:name/instances/:instName/creation-code", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const instName = assertResourceIdentifier(req.params.instName, "instName");
    const { directory, yyPath, metadata } = loadRoom(name);
    const instance = findRoomInstance(metadata, instName);
    if (!instance) {
      throw Object.assign(new Error(`Instance "${instName}" not found`), { status: 404 });
    }
    const code = typeof req.body?.code === "string" ? req.body.code : "";
    const codePath = path.join(directory, `InstanceCreationCode_${instName}.gml`);
    checkSource(codePath, req.body.expected, code);
    const result = withProjectBackup([directory, yyPath], (backupRoot) => {
      if (code.trim()) {
        fs.writeFileSync(codePath, code, "utf8");
        instance.creationCode = `InstanceCreationCode_${instName}.gml`;
        instance.hasCreationCode = true;
      } else {
        fs.rmSync(codePath, { force: true });
        instance.creationCode = "";
        instance.hasCreationCode = false;
      }
      writeGmYy(yyPath, metadata);
      manager.initialize();
      return {
        ok: true,
        exists: Boolean(code.trim()),
        code,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/rooms/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadRoom(name);
    const meta = roomMetaFile(name);
    const result = withProjectBackup([directory, meta], (backupRoot) => {
      removeResourceRegistrations([`rooms/${name}/${name}.yy`]);
      fs.rmSync(meta, { force: true });
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/fonts", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("fonts").map(({ name }) => {
      const { metadata } = loadFont(name);
      return fontListItem(name, metadata);
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    res.json({
      items,
      folders: getProjectVirtualFolders(yyp),
      Folders: yyp.Folders ?? []
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/fonts/system-list", (req, res) => {
  try {
    const refresh = String(req.query.refresh || "") === "1";
    const items = getSystemFileFonts(refresh).map((item) => ({
      id: item.id,
      displayName: item.displayName,
      familyName: item.familyName,
      fullName: item.fullName,
      fileName: item.fileName,
      ext: item.ext,
      sizeBytes: item.sizeBytes,
      source: item.source
    }));
    res.json({ ok: true, items, count: items.length });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/fonts/system-file/:fontId", (req, res) => {
  try {
    const fontId = typeof req.params.fontId === "string" ? req.params.fontId.trim() : "";
    if (!fontId) throw Object.assign(new Error("fontId is required"), { status: 400 });
    getSystemFileFonts(false);
    const sourcePath = systemFileFontWhitelist.get(fontId);
    if (!sourcePath) throw Object.assign(new Error("Unknown or expired system font id"), { status: 404 });
    if (!fs.existsSync(sourcePath)) {
      systemFileFontWhitelist.delete(fontId);
      throw Object.assign(new Error("System font file is unavailable"), { status: 404 });
    }
    let stat;
    try {
      stat = fs.lstatSync(sourcePath);
    } catch {
      throw Object.assign(new Error("System font file is unavailable"), { status: 404 });
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      systemFileFontWhitelist.delete(fontId);
      throw Object.assign(new Error("System font file is unavailable"), { status: 404 });
    }
    const ext = path.extname(sourcePath).toLocaleLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") {
      throw Object.assign(new Error("Invalid system font file"), { status: 400 });
    }
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("Content-Type", ext === ".otf" ? "font/otf" : "font/ttf");
    res.setHeader("Content-Length", String(stat.size));
    streamAsset(res, sourcePath);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/fonts/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata } = loadFont(name);
    const fontFile = resolveFontFile(directory, metadata);
    res.json({
      ok: true,
      name,
      folderPath: getResourceVirtualFolder(metadata),
      fontName: String(metadata.fontName ?? "Arial"),
      size: Number(metadata.size ?? 16),
      bold: metadata.bold === true,
      italic: metadata.italic === true,
      AntiAlias: Number(metadata.AntiAlias ?? metadata.antiAlias ?? 1),
      antiAlias: Number(metadata.AntiAlias ?? metadata.antiAlias ?? 1),
      usesSDF: metadata.usesSDF === true,
      sdfSpread: Number(metadata.sdfSpread ?? 8),
      includeTTF: metadata.includeTTF === true,
      TTFName: typeof metadata.TTFName === "string" ? metadata.TTFName : "",
      sampleText: typeof metadata.sampleText === "string" ? metadata.sampleText : "",
      ranges: Array.isArray(metadata.ranges) ? metadata.ranges : [],
      textureGroupId: metadata.textureGroupId ?? null,
      parent: metadata.parent ?? null,
      ttfUrl: fontFile ? `/local/fonts/${encodeURIComponent(name)}/ttf?v=${encodeURIComponent(path.basename(fontFile))}` : null,
      ttfFile: fontFile ? {
        exists: true,
        fileName: path.basename(fontFile),
        ext: path.extname(fontFile).toLocaleLowerCase(),
        sizeBytes: fs.statSync(fontFile).size,
        mimeType: path.extname(fontFile).toLocaleLowerCase() === ".otf" ? "font/otf" : "font/ttf"
      } : null
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/fonts", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const { parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      "Fonts"
    );
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const metadata = {
      "$GMFont": "",
      "%Name": name,
      AntiAlias: 1,
      applyKerning: 0,
      ascender: 0,
      ascenderOffset: 0,
      bold: false,
      canGenerateBitmap: true,
      charset: 0,
      first: 0,
      fontName: "Arial",
      glyphOperations: 0,
      glyphs: {},
      hinting: 0,
      includeTTF: false,
      interpreter: 0,
      italic: false,
      kerningPairs: [],
      last: 0,
      lineHeight: 0,
      maintainGms1Font: false,
      name,
      parent,
      pointRounding: 0,
      ranges: [{ lower: 32, upper: 127 }],
      regenerateBitmap: false,
      resourceType: "GMFont",
      resourceVersion: yyp.resourceVersion ?? "2.0",
      sampleText: "abcdef ABCDEF\n0123456789 .,<>\"'&!?\n가나다라마바사",
      sdfSpread: 8,
      size: 16,
      styleName: "Normal",
      textureGroupId: {
        name: "Default",
        path: "texturegroups/Default"
      },
      TTFName: "",
      usesSDF: false
    };
    res.status(201).json(writeNewFont(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/fonts/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadFont(name);
    const patch = req.body && typeof req.body === "object" ? req.body : {};

    if (Object.hasOwn(patch, "fontName")) {
      if (typeof patch.fontName !== "string" || !patch.fontName.trim()) {
        throw Object.assign(new Error("fontName must be a non-empty string"), { status: 400 });
      }
      metadata.fontName = patch.fontName.trim();
    }
    if (Object.hasOwn(patch, "size")) {
      const size = Number(patch.size);
      if (!Number.isFinite(size) || size < 1 || size > 1000) {
        throw Object.assign(new Error("size must be between 1 and 1000"), { status: 400 });
      }
      metadata.size = size;
    }
    if (Object.hasOwn(patch, "bold") && typeof patch.bold === "boolean") metadata.bold = patch.bold;
    if (Object.hasOwn(patch, "italic") && typeof patch.italic === "boolean") metadata.italic = patch.italic;
    if (Object.hasOwn(patch, "antiAlias") || Object.hasOwn(patch, "AntiAlias")) {
      const antiAlias = Number(Object.hasOwn(patch, "antiAlias") ? patch.antiAlias : patch.AntiAlias);
      if (![0, 1, 2].includes(antiAlias)) throw Object.assign(new Error("antiAlias must be 0, 1, or 2"), { status: 400 });
      metadata.AntiAlias = antiAlias;
    }
    if (Object.hasOwn(patch, "usesSDF") && typeof patch.usesSDF === "boolean") metadata.usesSDF = patch.usesSDF;
    if (Object.hasOwn(patch, "sdfSpread")) {
      const sdfSpread = Number(patch.sdfSpread);
      if (!Number.isInteger(sdfSpread) || sdfSpread < 0 || sdfSpread > 64) {
        throw Object.assign(new Error("sdfSpread must be between 0 and 64"), { status: 400 });
      }
      metadata.sdfSpread = sdfSpread;
    }
    if (Object.hasOwn(patch, "includeTTF") && typeof patch.includeTTF === "boolean") {
      metadata.includeTTF = patch.includeTTF;
    }
    if (Object.hasOwn(patch, "sampleText")) {
      if (typeof patch.sampleText !== "string") throw Object.assign(new Error("sampleText must be a string"), { status: 400 });
      metadata.sampleText = patch.sampleText;
    }
    if (Object.hasOwn(patch, "ranges")) metadata.ranges = normalizeFontRanges(patch.ranges);

    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, metadata);
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json({ ...result, font: fontListItem(name, metadata) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/fonts/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath } = loadFont(name);
    const { parent } = resolveResourceParentFolder(
      req.body?.folderPath ?? req.body?.parent,
      ""
    );
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        font: fontListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/fonts/:name/ttf", express.raw({
  limit: "32mb",
  type: "application/octet-stream"
}), (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata, yyPath } = loadFont(name);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw Object.assign(new Error("Uploaded font payload is empty"), { status: 400 });
    }
    const headerFileName = typeof req.headers["x-file-name"] === "string"
      ? path.basename(req.headers["x-file-name"])
      : `${name}.ttf`;
    const safeFileName = headerFileName.replace(/[^a-zA-Z0-9_.-]/g, "_");
    const ext = path.extname(safeFileName).toLocaleLowerCase();
    if (!FONT_EXTENSIONS.has(ext)) {
      throw Object.assign(new Error("Unsupported font extension. Use ttf or otf."), { status: 400 });
    }

    const result = withProjectBackup([directory, yyPath], (backupRoot) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isFile() && FONT_EXTENSIONS.has(path.extname(entry.name).toLocaleLowerCase())) {
          fs.rmSync(path.join(directory, entry.name), { force: true });
        }
      }
      const targetPath = path.join(directory, safeFileName);
      fs.writeFileSync(targetPath, req.body);
      metadata.includeTTF = true;
      metadata.TTFName = `fonts/${name}/${safeFileName}`;
      writeGmYy(yyPath, metadata);
      return {
        ok: true,
        name,
        fileName: safeFileName,
        sizeBytes: req.body.length,
        mimeType: ext === ".otf" ? "font/otf" : "font/ttf",
        ttfUrl: `/local/fonts/${encodeURIComponent(name)}/ttf?v=${encodeURIComponent(safeFileName)}`,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/fonts/:name/ttf", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata } = loadFont(name);
    const fontFile = resolveFontFile(directory, metadata);
    if (!fontFile) return res.status(404).json({ error: "Font file not found" });
    const ext = path.extname(fontFile).toLocaleLowerCase();
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", ext === ".otf" ? "font/otf" : "font/ttf");
    res.setHeader("Content-Length", String(fs.statSync(fontFile).size));
    streamAsset(res, fontFile);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/fonts/:name/import-system", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const fontId = typeof req.body?.fontId === "string" ? req.body.fontId.trim() : "";
    if (!fontId) throw Object.assign(new Error("fontId is required"), { status: 400 });
    getSystemFileFonts(false);
    const sourcePath = systemFileFontWhitelist.get(fontId);
    if (!sourcePath) throw Object.assign(new Error("Unknown or expired system font id"), { status: 404 });
    if (!fs.existsSync(sourcePath)) {
      systemFileFontWhitelist.delete(fontId);
      throw Object.assign(new Error("System font file is unavailable"), { status: 404 });
    }
    const sourceStat = fs.lstatSync(sourcePath);
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
      systemFileFontWhitelist.delete(fontId);
      throw Object.assign(new Error("System font file is unavailable"), { status: 404 });
    }
    const ext = path.extname(sourcePath).toLocaleLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") {
      throw Object.assign(new Error("Invalid system font file"), { status: 400 });
    }

    const { directory, metadata, yyPath } = loadFont(name);
    const parsed = parseOpenTypeNames(sourcePath);
    const familyName = parsed.familyName || parsed.fullName || path.basename(sourcePath, ext);
    const safeFileName = path.basename(sourcePath).replace(/[^a-zA-Z0-9_.-]/g, "_");
    const targetPath = path.join(directory, safeFileName);

    const result = withProjectBackup([directory, yyPath], (backupRoot) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isFile() && [".ttf", ".otf"].includes(path.extname(entry.name).toLocaleLowerCase())) {
          fs.rmSync(path.join(directory, entry.name), { force: true });
        }
      }
      fs.copyFileSync(sourcePath, targetPath);
      metadata.fontName = familyName;
      metadata.includeTTF = true;
      metadata.TTFName = `fonts/${name}/${safeFileName}`;
      writeGmYy(yyPath, metadata);
      return {
        ok: true,
        name,
        fontName: familyName,
        fileName: safeFileName,
        sizeBytes: fs.statSync(targetPath).size,
        mimeType: ext === ".otf" ? "font/otf" : "font/ttf",
        ttfUrl: `/local/fonts/${encodeURIComponent(name)}/ttf?v=${encodeURIComponent(safeFileName)}`,
        font: fontListItem(name, metadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/fonts/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadFont(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`fonts/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/sounds", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("sounds").map(({ name }) => {
      const { metadata } = loadSound(name);
      return soundListItem(name, metadata);
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folderCounts = Object.create(null);
    for (const item of items) {
      const folderPath = item.folderPath || "";
      folderCounts[folderPath] = (folderCounts[folderPath] || 0) + 1;
    }
    res.json({
      items,
      folders: getProjectVirtualFolders(yyp),
      Folders: yyp.Folders ?? [],
      folderCounts
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/sounds/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata } = loadSound(name);
    const audioFile = resolveSoundAudioFile(directory, metadata);
    const audioMeta = audioFile ? (() => {
      const detectedExt = detectSoundAudioFormat(audioFile, path.extname(audioFile).toLocaleLowerCase());
      return {
        exists: true,
        fileName: path.basename(audioFile),
        ext: detectedExt,
        sizeBytes: fs.statSync(audioFile).size,
        mimeType: SOUND_MIME_TYPES[detectedExt] || "application/octet-stream"
      };
    })() : {
      exists: false,
      fileName: typeof metadata.soundFile === "string" ? metadata.soundFile : "",
      ext: "",
      sizeBytes: 0,
      mimeType: null
    };
    res.json({
      ok: true,
      name,
      folder: getResourceVirtualFolder(metadata),
      folderPath: getResourceVirtualFolder(metadata),
      properties: metadata,
      volume: Number(metadata.volume ?? 1),
      preload: metadata.preload === true,
      compression: Number(metadata.compression ?? 0),
      type: Number(metadata.channelFormat ?? metadata.type ?? 0),
      sampleRate: Number(metadata.sampleRate ?? 44100),
      bitDepth: Number(metadata.bitDepth ?? 1),
      bitRate: Number(metadata.bitRate ?? 0),
      audioGroupName: getSoundAudioGroupName(metadata),
      duration: getSoundDuration(metadata, audioFile),
      soundFile: typeof metadata.soundFile === "string" ? metadata.soundFile : "",
      audioFile: audioMeta,
      audioGroups: getAudioGroups()
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/sounds/:name/audio", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata } = loadSound(name);
    const audioFile = resolveSoundAudioFile(directory, metadata);
    if (!audioFile) return res.status(404).json({ error: "Sound audio file not found" });
    const stat = fs.statSync(audioFile);
    const ext = detectSoundAudioFormat(audioFile, path.extname(audioFile).toLocaleLowerCase());
    const contentType = SOUND_MIME_TYPES[ext] || "application/octet-stream";
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", contentType);
    const range = typeof req.headers.range === "string" ? req.headers.range : "";
    if (range) {
      const match = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!match) {
        res.setHeader("Content-Range", `bytes */${stat.size}`);
        return res.status(416).end();
      }
      let start;
      let end;
      if (match[1] === "" && match[2]) {
        const suffixLength = Number(match[2]);
        if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
          res.setHeader("Content-Range", `bytes */${stat.size}`);
          return res.status(416).end();
        }
        start = Math.max(0, stat.size - suffixLength);
        end = stat.size - 1;
      } else {
        start = Number(match[1]);
        end = match[2] ? Number(match[2]) : stat.size - 1;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= stat.size) {
          res.setHeader("Content-Range", `bytes */${stat.size}`);
          return res.status(416).end();
        }
        end = Math.min(end, stat.size - 1);
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
      res.setHeader("Content-Length", String(end - start + 1));
      streamAsset(res, audioFile, { start, end });
      return;
    }
    res.setHeader("Content-Length", String(stat.size));
    streamAsset(res, audioFile);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/sounds/create", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const folderPath = normalizeVirtualFolderPath(req.body?.folderPath);
    if (folderPath && !getProjectVirtualFolders().some((folder) => folder.folderPath === folderPath)) {
      throw Object.assign(new Error("Folder not found"), { status: 404 });
    }
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const template = scanExplorerResourceEntries("sounds").map(({ name: existingName }) => loadSound(existingName).metadata)[0] || {};
    const audioGroup = (getAudioGroups()[0] || { name: "audiogroup_default", path: "audiogroups/audiogroup_default" });
    const metadata = {
      "$GMSound": template["$GMSound"] ?? "v2",
      "%Name": name,
      audioGroupId: {
        name: audioGroup.name,
        path: audioGroup.path
      },
      bitDepth: 1,
      channelFormat: 0,
      compression: 0,
      compressionQuality: 4,
      conversionMode: 0,
      duration: 0,
      exportDir: "",
      name,
      parent: folderPath ? getVirtualFolderParent(folderPath) : getProjectRootParent(),
      preload: false,
      resourceType: "GMSound",
      resourceVersion: template.resourceVersion ?? yyp.resourceVersion ?? "2.0",
      sampleRate: 44100,
      soundFile: name,
      volume: 1
    };
    res.status(201).json(writeNewSound(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sounds/duplicate", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory, metadata } = loadSound(sourceName);
    const targetDir = resolveExplorerResourceDir("sound", newName);
    if (fs.existsSync(targetDir)) throw Object.assign(new Error(`Sound "${newName}" already exists`), { status: 409 });
    const duplicateMetadata = { ...metadata, "%Name": newName, name: newName };
    const sourceAudio = resolveSoundAudioFile(directory, metadata);
    if (sourceAudio && typeof duplicateMetadata.soundFile === "string" &&
      (duplicateMetadata.soundFile === sourceName || !duplicateMetadata.soundFile.includes("."))) {
      duplicateMetadata.soundFile = newName;
    }
    const result = withProjectBackup([targetDir], (backupRoot) => {
      fs.cpSync(directory, targetDir, { recursive: true, errorOnExist: true });
      const copiedYy = path.join(targetDir, `${sourceName}.yy`);
      const targetYy = path.join(targetDir, `${newName}.yy`);
      if (fs.existsSync(copiedYy)) fs.rmSync(copiedYy, { force: true });
      fs.writeFileSync(targetYy, `${JSON.stringify(duplicateMetadata, null, 2)}\n`, "utf8");
      if (sourceAudio) {
        const ext = path.extname(sourceAudio).toLocaleLowerCase();
        const oldCopied = path.join(targetDir, path.basename(sourceAudio));
        const newAudio = path.join(targetDir, `${newName}${ext}`);
        if (fs.existsSync(oldCopied) && oldCopied !== newAudio) fs.renameSync(oldCopied, newAudio);
      }
      gmCli.ensureResourceInYyp({ name: newName, path: `sounds/${newName}/${newName}.yy`, resourceType: "sound" });
      manager.initialize();
      return {
        ok: true,
        sound: soundListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    invalidateGmlProjectSymbols();
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sounds/rename", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    if (sourceName === newName) {
      return res.json({ ok: true, moved: false, sound: soundListItem(sourceName, loadSound(sourceName).metadata) });
    }
    const { directory, metadata } = loadSound(sourceName);
    const targetDir = resolveExplorerResourceDir("sound", newName);
    if (fs.existsSync(targetDir)) throw Object.assign(new Error(`Sound "${newName}" already exists`), { status: 409 });
    const yypPath = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(yypPath);
    const sourceAudio = resolveSoundAudioFile(directory, metadata);
    const result = withProjectBackup([directory, targetDir, orderPath], (backupRoot) => {
      fs.renameSync(directory, targetDir);
      const oldYy = path.join(targetDir, `${sourceName}.yy`);
      const newYy = path.join(targetDir, `${newName}.yy`);
      if (!fs.existsSync(oldYy)) throw new Error(`Sound file not found after rename: ${sourceName}.yy`);
      const renamedMetadata = parseGmJson(fs.readFileSync(oldYy, "utf8"));
      renamedMetadata["%Name"] = newName;
      renamedMetadata.name = newName;
      if (typeof renamedMetadata.soundFile === "string" &&
        (renamedMetadata.soundFile === sourceName || renamedMetadata.soundFile === metadata.soundFile)) {
        renamedMetadata.soundFile = newName;
      }
      fs.writeFileSync(newYy, `${JSON.stringify(renamedMetadata, null, 2)}\n`, "utf8");
      fs.rmSync(oldYy, { force: true });
      if (sourceAudio) {
        const ext = path.extname(sourceAudio).toLocaleLowerCase();
        const oldAudio = path.join(targetDir, path.basename(sourceAudio));
        const newAudio = path.join(targetDir, `${newName}${ext}`);
        if (fs.existsSync(oldAudio) && oldAudio !== newAudio) fs.renameSync(oldAudio, newAudio);
      }
      let yypText = fs.readFileSync(yypPath, "utf8");
      yypText = removeJsonArrayObjectsPreservingText(yypText, "resources", (entry) =>
        String(entry.id?.path || "") === `sounds/${sourceName}/${sourceName}.yy`
      ).text;
      fs.writeFileSync(yypPath, yypText, "utf8");
      gmCli.ensureResourceInYyp({ name: newName, path: `sounds/${newName}/${newName}.yy`, resourceType: "sound" });
      if (fs.existsSync(orderPath)) {
        const removed = removeJsonArrayObjectsPreservingText(fs.readFileSync(orderPath, "utf8"), "ResourceOrderSettings", (entry) =>
          String(entry.path || "") === `sounds/${sourceName}/${sourceName}.yy`
        );
        fs.writeFileSync(orderPath, removed.text, "utf8");
      }
      manager.initialize();
      return { ok: true, moved: true, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    invalidateGmlProjectSymbols();
    res.json({ ...result, sound: soundListItem(newName, parseGmJson(fs.readFileSync(path.join(targetDir, `${newName}.yy`), "utf8"))) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/sounds/delete", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const { directory } = loadSound(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`sounds/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    invalidateGmlProjectSymbols();
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/sounds/:name/properties", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath } = loadSound(name);
    const metadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const patch = req.body && typeof req.body === "object" ? req.body : {};
    if (Object.hasOwn(patch, "volume")) {
      const volume = Number(patch.volume);
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
        throw Object.assign(new Error("volume must be between 0 and 1"), { status: 400 });
      }
    }
    if (Object.hasOwn(patch, "compression")) {
      const compression = Number(patch.compression);
      if (![0, 1, 2, 3].includes(compression)) throw Object.assign(new Error("Invalid compression value"), { status: 400 });
    }
    if (Object.hasOwn(patch, "type") || Object.hasOwn(patch, "channelFormat")) {
      const type = Number(Object.hasOwn(patch, "type") ? patch.type : patch.channelFormat);
      if (![0, 1, 2].includes(type)) throw Object.assign(new Error("Invalid sound type value"), { status: 400 });
    }
    if (Object.hasOwn(patch, "sampleRate")) {
      const sampleRate = Number(patch.sampleRate);
      if (![5512, 11025, 22050, 32000, 44100, 48000].includes(sampleRate)) {
        throw Object.assign(new Error("Invalid sampleRate value"), { status: 400 });
      }
    }
    if (Object.hasOwn(patch, "bitDepth")) {
      const bitDepth = Number(patch.bitDepth);
      if (![0, 1].includes(bitDepth)) throw Object.assign(new Error("Invalid bitDepth value"), { status: 400 });
    }
    if (Object.hasOwn(patch, "bitRate")) {
      const bitRate = Number(patch.bitRate);
      if (!Number.isFinite(bitRate) || bitRate < 8 || bitRate > 512) {
        throw Object.assign(new Error("bitRate must be between 8 and 512"), { status: 400 });
      }
    }
    for (const key of ["volume", "preload", "compression", "channelFormat", "type", "sampleRate", "bitRate", "bitDepth", "duration"]) {
      if (!Object.hasOwn(patch, key)) continue;
      if (key === "preload" && typeof patch[key] === "boolean") metadata.preload = patch[key];
      if (key === "type") metadata.channelFormat = Number(patch[key]);
      if (key === "channelFormat") metadata.channelFormat = Number(patch[key]);
      if (["volume", "compression", "sampleRate", "bitRate", "bitDepth", "duration"].includes(key)) {
        if (typeof patch[key] !== "number" && typeof patch[key] !== "string") continue;
        metadata[key] = Number(patch[key]);
      }
    }
    if (Object.hasOwn(patch, "audioGroupName") || Object.hasOwn(patch, "audioGroupId")) {
      const requestedName = String(patch.audioGroupName || patch.audioGroupId?.name || patch.audioGroupId || "").trim();
      if (requestedName) {
        const group = getAudioGroups().find((entry) => entry.name === requestedName);
        if (!group) throw Object.assign(new Error(`Audio group not found: ${requestedName}`), { status: 404 });
        metadata.audioGroupId = { name: group.name, path: group.path };
      }
    }
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, metadata);
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json({ ...result, sound: soundListItem(name, metadata) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sounds/:name/upload", express.raw({
  limit: "64mb",
  type: "application/octet-stream"
}), (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata, yyPath } = loadSound(name);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw Object.assign(new Error("Uploaded audio payload is empty"), { status: 400 });
    }

    const headerFileName = typeof req.headers["x-file-name"] === "string"
      ? path.basename(req.headers["x-file-name"])
      : `${name}.wav`;
    const ext = path.extname(headerFileName).toLocaleLowerCase();
    if (!SOUND_EXTENSIONS.has(ext)) {
      throw Object.assign(new Error("Unsupported audio extension. Use wav, ogg, mp3, wma, m4a, aac, or flac."), { status: 400 });
    }

    let wavInfo = null;
    if (ext === ".wav") {
      wavInfo = inspectWavBuffer(req.body);
      if (!wavInfo) {
        throw Object.assign(new Error("Invalid WAV header or empty PCM data"), { status: 400 });
      }
      if (wavInfo.pcmPeak === 0) {
        throw Object.assign(new Error("Uploaded WAV PCM data is silent"), { status: 400 });
      }
    }

    const soundFile = `${name}${ext}`;
    const targetFile = path.join(directory, soundFile);
    const result = withProjectBackup([directory, yyPath], (backupRoot) => {
      fs.mkdirSync(directory, { recursive: true });
      writeFileAtomicSync(targetFile, req.body);

      const writtenBuffer = fs.readFileSync(targetFile);
      if (!writtenBuffer.equals(req.body)) {
        throw new Error("Uploaded audio file verification failed after disk write");
      }
      if (ext === ".wav" && !inspectWavBuffer(writtenBuffer)) {
        throw new Error("Uploaded WAV verification failed after disk write");
      }

      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (path.extname(entry.name).toLowerCase() === ".yy") continue;
        const entryPath = path.join(directory, entry.name);
        const isOldSoundFile = entry.name === name || entry.name.startsWith(`${name}.`);
        if (isOldSoundFile && entryPath !== targetFile) {
          rmWithRetrySync(entryPath, { force: true });
        }
      }

      metadata.soundFile = soundFile;
      if (wavInfo) {
        metadata.channelFormat = wavInfo.numChannels >= 2 ? 1 : 0;
        metadata.bitDepth = wavInfo.bitsPerSample === 16 ? 1 : 0;
        metadata.sampleRate = wavInfo.sampleRate;
        metadata.duration = wavInfo.dataSize / wavInfo.byteRate;
      } else {
        const durationHeader = Number(req.headers["x-duration"]);
        const sampleRateHeader = Number(req.headers["x-sample-rate"]);
        if (Number.isFinite(durationHeader) && durationHeader >= 0) metadata.duration = durationHeader;
        if (Number.isFinite(sampleRateHeader) && sampleRateHeader > 0) metadata.sampleRate = sampleRateHeader;
        const bitDepthHeader = Number(req.headers["x-bit-depth"]);
        if ([0, 1].includes(bitDepthHeader)) metadata.bitDepth = bitDepthHeader;
      }

      writeGmYy(yyPath, metadata);
      return {
        ok: true,
        soundFile,
        duration: Number(metadata.duration ?? 0),
        sampleRate: Number(metadata.sampleRate ?? 44100),
        sizeBytes: fs.statSync(targetFile).size
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function normalizeObjectReference(reference) {
  if (!reference || typeof reference !== "object") return null;
  const name = typeof reference.name === "string" ? reference.name : null;
  const resourcePath = typeof reference.path === "string" ? reference.path : null;
  return name ? { name, path: resourcePath } : null;
}

function objectListItem(name, metadata) {
  const meta3d = projectRoot ? extractObject3dMeta(projectRoot, name, assertSafeProjectPath) : { is3dProp: false, modelName: "", model3dDefaults: null };
  return {
    name,
    folderPath: getResourceVirtualFolder(metadata),
    spriteName: normalizeObjectReference(metadata.spriteId)?.name || null,
    parentName: normalizeObjectReference(metadata.parentObjectId)?.name || null,
    eventCount: Array.isArray(metadata.eventList) ? metadata.eventList.length : 0,
    is3dProp: meta3d.is3dProp,
    modelName: meta3d.modelName || null,
    model3dDefaults: meta3d.model3dDefaults
  };
}

function replaceObjectYyReference(text, key, resourceName, resourceFolder) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*(?:null|\\{[^{}]*\\})`);
  if (!pattern.test(text)) throw Object.assign(new Error(`Object property not found: ${key}`), { status: 400 });
  if (!resourceName) return text.replace(pattern, `"${key}":null`);
  if (!RESOURCE_IDENTIFIER_RE.test(resourceName)) {
    throw Object.assign(new Error(`Invalid ${key} resource name: ${resourceName}`), { status: 400 });
  }
  const resourcePath = `${resourceFolder}/${resourceName}/${resourceName}.yy`;
  return text.replace(pattern, `"${key}":{"name":"${resourceName}","path":"${resourcePath}",}`);
}

function replaceObjectYyBoolean(text, key, value) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*(?:true|false)`);
  if (!pattern.test(text)) throw Object.assign(new Error(`Object property not found: ${key}`), { status: 400 });
  return text.replace(pattern, `"${key}":${value ? "true" : "false"}`);
}

function replaceObjectYyNumber(text, key, value) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`("${escapedKey}"\\s*:\\s*)[-+]?(?:\\d+\\.\\d*|\\.\\d+|\\d+)`);
  if (!pattern.test(text)) throw Object.assign(new Error(`Object property not found: ${key}`), { status: 400 });
  return text.replace(pattern, (_match, prefix) => `${prefix}${String(value)}`);
}

function objectEventHeader(label) {
  return `/// ${label}\n`;
}

function objectEventDetail(metadata) {
  const events = Array.isArray(metadata.eventList) ? metadata.eventList : [];
  const sortedEvents = sortGmObjectEvents(events);
  return sortedEvents.map((event) => {
    const mapped = mapGmObjectEvent({
      eventType: event.eventType,
      eventNum: event.eventNum,
      collisionObjectId: event.collisionObjectId
    });
    return {
      fileName: mapped.fileName,
      label: mapped.label,
      category: mapped.category,
      eventType: Number(event.eventType),
      eventNum: Number(event.eventNum),
      collisionObjectName: normalizeObjectReference(event.collisionObjectId)?.name || null
    };
  });
}

const objectAiSnapshots = new Map();

function summarizeGmlProjectSymbols(symbols) {
  const functions = Array.isArray(symbols?.functions)
    ? symbols.functions.slice(0, 120).map((item) => item.name).filter(Boolean)
    : [];
  const macros = Array.isArray(symbols?.macros)
    ? symbols.macros.slice(0, 80).map((item) => item.name).filter(Boolean)
    : [];
  const enums = Array.isArray(symbols?.enums)
    ? symbols.enums.slice(0, 80).map((item) => item.name).filter(Boolean)
    : [];
  const objects = symbols?.objects && typeof symbols.objects === "object"
    ? Object.keys(symbols.objects).slice(0, 120)
    : [];
  const assets = Array.isArray(symbols?.assets)
    ? symbols.assets.slice(0, 200).map((item) => item.name).filter(Boolean)
    : [];
  return {
    functions,
    macros,
    enums,
    objects,
    assets
  };
}

function parseObjectAiGeneratedResponse(text) {
  const cleaned = String(text || "").trim();
  const parsed = extractJsonObject(cleaned);
  if (!parsed || typeof parsed !== "object") throw new Error("AI returned invalid JSON");
  return parsed;
}

function extractCreateBatchVariables(rawChanges) {
  const names = new Set();
  for (const raw of Array.isArray(rawChanges) ? rawChanges : []) {
    if (raw?.action !== "create" && raw?.action !== "update") continue;
    if (Number(raw.eventType) !== 0) continue;
    const code = typeof raw.code === "string" ? raw.code : "";

    const varDeclarationPattern = /\bvar\s+([^;]+);/gi;
    for (const match of code.matchAll(varDeclarationPattern)) {
      for (const declaration of String(match[1] || "").split(",")) {
        const nameMatch = declaration.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)/);
        if (nameMatch) names.add(nameMatch[1]);
      }
    }

    const assignmentPattern = /(?:^|[;\n{])\s*(?!global\.|self\.|other\.|var\b|if\b|for\b|while\b|switch\b|repeat\b|with\b|return\b|exit\b|break\b|continue\b)([A-Za-z_][A-Za-z0-9_]*)\s*(?::=|=)/gm;
    for (const match of code.matchAll(assignmentPattern)) {
      names.add(match[1]);
    }
  }
  return names;
}

function filterBatchVariableFalsePositives(diagnostics, batchVariableNames) {
  if (!(batchVariableNames instanceof Set) || batchVariableNames.size === 0) return diagnostics;
  return (Array.isArray(diagnostics) ? diagnostics : []).filter((diagnostic) => {
    const message = String(diagnostic?.message || "");
    const lowerMessage = message.toLocaleLowerCase();
    const looksUndefined = /undefined|undeclared|unknown (?:variable|symbol)|not (?:defined|declared)|cannot find|unresolved|미정의|정의되지/i.test(lowerMessage);
    if (!looksUndefined) return true;
    return ![...batchVariableNames].some((name) =>
      lowerMessage.includes(name.toLocaleLowerCase())
    );
  });
}

app.get("/local/objects", async (_req, res) => {
  try {
    const yyp = parseGmJson(await fs.promises.readFile(requireProjectYyp(), "utf8"));
    const items = (await readCodeList("object", objectListItem)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    res.json({
      items,
      folders: getProjectVirtualFolders(yyp),
      Folders: yyp.Folders ?? []
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/objects/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { metadata } = loadObject(name);
    res.json({
      ok: true,
      studioRevision: studio.version("objects", name),
      name: metadata.name || metadata["%Name"] || name,
      folderPath: getResourceVirtualFolder(metadata),
      spriteId: normalizeObjectReference(metadata.spriteId),
      spriteMaskId: normalizeObjectReference(metadata.spriteMaskId),
      parentObjectId: normalizeObjectReference(metadata.parentObjectId),
      visible: metadata.visible === true,
      solid: metadata.solid === true,
      persistent: metadata.persistent === true,
      managed: metadata.managed === true,
      physicsObject: metadata.physicsObject === true,
      physicsAngularDamping: metadata.physicsAngularDamping,
      physicsDensity: metadata.physicsDensity,
      physicsFriction: metadata.physicsFriction,
      physicsGroup: metadata.physicsGroup,
      physicsKinematic: metadata.physicsKinematic === true,
      physicsLinearDamping: metadata.physicsLinearDamping,
      physicsObjectShape: metadata.physicsShape,
      physicsShape: metadata.physicsShape,
      physicsShapePoints: Array.isArray(metadata.physicsShapePoints) ? metadata.physicsShapePoints : [],
      physicsRestitution: metadata.physicsRestitution,
      physicsSensor: metadata.physicsSensor === true,
      physicsStartAwake: metadata.physicsStartAwake === true,
      variableCount: Array.isArray(metadata.properties) ? metadata.properties.length : 0,
      ...extractObject3dMeta(projectRoot, name, assertSafeProjectPath),
      eventList: objectEventDetail(metadata)
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/create", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const folderPath = normalizeVirtualFolderPath(req.body?.folderPath);
    if (folderPath && !getProjectVirtualFolders().some((folder) => folder.folderPath === folderPath)) {
      throw Object.assign(new Error("Folder not found"), { status: 404 });
    }
    const result = await gmCli.createObject({ name, createGml: "", onConflict: "error" });
    const { yyPath } = loadObject(name);
    if (folderPath || req.get("X-GMA-Studio-Explorer") === "1") {
      withProjectBackup([yyPath], () => writeYyWithParent(yyPath, getVirtualFolderParent(folderPath)));
    }
    manager.initialize();
    invalidateGmlIndex();
    res.status(201).json({
      ok: true,
      object: objectListItem(name, parseGmJson(fs.readFileSync(yyPath, "utf8"))),
      backupPath: result.backup
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/objects/duplicate", async (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const result = await gmCli.duplicateResource({
      resourceType: "object",
      sourceName,
      targetName: newName,
      onConflict: "error"
    });
    manager.initialize();
    invalidateGmlIndex();
    const { metadata } = loadObject(newName);
    res.status(201).json({ ok: true, object: objectListItem(newName, metadata), backupPath: result.backup });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/objects/rename", async (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    if (sourceName === newName) return res.json({ ok: true, object: objectListItem(sourceName, loadObject(sourceName).metadata), moved: false });
    const { directory, yyPath } = loadObject(sourceName);
    const targetDir = resolveExplorerResourceDir("object", newName);
    if (fs.existsSync(targetDir)) throw Object.assign(new Error(`Object "${newName}" already exists`), { status: 409 });
    const yypPath = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(yypPath);
    const result = withProjectBackup([directory, targetDir, orderPath], (backupRoot) => {
      renameWithRetrySync(directory, targetDir);
      const oldYy = path.join(targetDir, `${sourceName}.yy`);
      const newYy = path.join(targetDir, `${newName}.yy`);
      if (!fs.existsSync(oldYy)) throw new Error(`Object file not found after rename: ${sourceName}.yy`);
      const renamedDoc = parseGmJson(fs.readFileSync(oldYy, "utf8"));
      renamedDoc.name = newName;
      renamedDoc["%Name"] = newName;
      const oldObjPath = `objects/${sourceName}/${sourceName}.yy`;
      const newObjPath = `objects/${newName}/${newName}.yy`;
      const rewriteObjRefs = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { node.forEach(rewriteObjRefs); return; }
        if (typeof node.path === "string" && node.path.replace(/\\/g, "/") === oldObjPath) {
          node.path = newObjPath;
          if (node.name === sourceName) node.name = newName;
        }
        for (const child of Object.values(node)) {
          if (child && typeof child === "object") rewriteObjRefs(child);
        }
      };
      rewriteObjRefs(renamedDoc);
      writeGmYy(newYy, renamedDoc);
      rmWithRetrySync(oldYy, { force: true });
      for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^Collision_.+\.gml$/i.test(entry.name)) continue;
        if (entry.name === `Collision_${sourceName}.gml`) {
          renameWithRetrySync(path.join(targetDir, entry.name), path.join(targetDir, `Collision_${newName}.gml`));
        }
      }

      for (const entry of fs.readdirSync(path.join(projectRoot, "objects"), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(projectRoot, "objects", entry.name, `${entry.name}.yy`);
        if (!fs.existsSync(candidate)) continue;
        try {
          const candidateText = fs.readFileSync(candidate, "utf8");
          if (!candidateText.includes(oldObjPath)) continue;
          const candidateDoc = parseGmJson(candidateText);
          let mutated = false;
          const visitRef = (node) => {
            if (!node || typeof node !== "object") return;
            if (Array.isArray(node)) { node.forEach(visitRef); return; }
            if (typeof node.path === "string" && node.path.replace(/\\/g, "/") === oldObjPath) {
              node.path = newObjPath;
              if (node.name === sourceName) node.name = newName;
              mutated = true;
            }
            for (const child of Object.values(node)) {
              if (child && typeof child === "object") visitRef(child);
            }
          };
          visitRef(candidateDoc);
          if (mutated) writeGmYy(candidate, candidateDoc);
        } catch {}
      }

      let yypText = fs.readFileSync(yypPath, "utf8");
      yypText = removeJsonArrayObjectsPreservingText(yypText, "resources", (entry) =>
        String(entry.id?.path || "") === oldObjPath
      ).text;
      writeTextAtomicSync(yypPath, yypText);
      gmCli.ensureResourceInYyp({ name: newName, path: newObjPath, resourceType: "object" });

      if (fs.existsSync(orderPath)) {
        const orderText = fs.readFileSync(orderPath, "utf8");
        const removed = removeJsonArrayObjectsPreservingText(orderText, "ResourceOrderSettings", (entry) =>
          String(entry.path || "") === oldObjPath
        );
        writeTextAtomicSync(orderPath, removed.text);
        if (!new RegExp(`"path"\\s*:\\s*"objects/${newName}/${newName}\\.yy"`).test(removed.text)) {
          const order = parseGmJson(removed.text);
          order.ResourceOrderSettings = Array.isArray(order.ResourceOrderSettings) ? order.ResourceOrderSettings : [];
          order.ResourceOrderSettings.push({ name: newName, path: newObjPath, order: order.ResourceOrderSettings.length });
          writeJsonAtomicSync(orderPath, order);
        }
      }
      manager.initialize();
      return { ok: true, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    invalidateGmlIndex();
    const { metadata } = loadObject(newName);
    res.json({ ...result, object: objectListItem(newName, metadata) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/delete", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    loadObject(name);
    const result = gmCli.deleteResource({ resourceType: "object", name });
    manager.initialize();
    invalidateGmlIndex();
    res.json({ ok: true, name, backup: result.backup, method: result.method });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/:name/properties", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    studio.check("objects", name, req.body?.studioRevision);
    const { yyPath, metadata: before } = loadObject(name);
    // Compare only fields being patched. Other editors may have updated
    // unrelated fields or added events since the inspector was opened.
    const references = { spriteName: "spriteId", spriteMaskName: "spriteMaskId", parentObjectName: "parentObjectId" };
    for (const [key, expected] of Object.entries(req.body?.expectedProperties ?? {})) {
      if (!Object.hasOwn(req.body, key)) continue;
      const current = Object.hasOwn(references, key)
        ? normalizeObjectReference(before[references[key]])?.name ?? null : before[key] === true;
      if (current !== expected && current !== req.body[key]) {
        throw Object.assign(new Error("다른 편집기에서 오브젝트 속성을 변경했습니다. " + key), { status: 409 });
      }
    }
    let text = fs.readFileSync(yyPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (Object.hasOwn(req.body || {}, "spriteName")) {
      text = replaceObjectYyReference(text, "spriteId", req.body.spriteName || null, "sprites");
    }
    if (Object.hasOwn(req.body || {}, "spriteMaskName")) {
      text = replaceObjectYyReference(text, "spriteMaskId", req.body.spriteMaskName || null, "sprites");
    }
    if (Object.hasOwn(req.body || {}, "parentObjectName")) {
      text = replaceObjectYyReference(text, "parentObjectId", req.body.parentObjectName || null, "objects");
    }
    for (const key of ["visible", "solid", "persistent", "managed", "physicsObject", "physicsKinematic", "physicsSensor", "physicsStartAwake"]) {
      if (Object.hasOwn(req.body || {}, key) && typeof req.body[key] === "boolean") {
        text = replaceObjectYyBoolean(text, key, req.body[key]);
      }
    }
    for (const key of [
      "physicsAngularDamping", "physicsDensity", "physicsFriction", "physicsGroup",
      "physicsLinearDamping", "physicsRestitution", "physicsShape"
    ]) {
      if (Object.hasOwn(req.body || {}, key)) {
        const value = Number(req.body[key]);
        if (Number.isFinite(value)) text = replaceObjectYyNumber(text, key, value);
      }
    }
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYyText(yyPath, text);
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    manager.initialize();
    if (!(req.agent === true && req.body?.skipParserReload === true)) {
      invalidateGmlIndex();
    }
    const { metadata } = loadObject(name);
    res.json({ ok: true, object: objectListItem(name, metadata), detail: objectEventDetail(metadata).length, ...result });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/:name/convert-3d", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    loadObject(name);
    const result = convertObjectTo3d({
      projectRoot,
      objectName: name,
      modelName: req.body?.modelName ?? "",
      collider: req.body?.collider ?? "aabb",
      requireProjectYyp,
      getProjectResourceOrderPath,
      assertSafeProjectPath
    });
    manager.initialize();
    invalidateGmlIndex();
    const { metadata } = loadObject(name);
    res.json({
      ok: true,
      ...result,
      object: objectListItem(name, metadata),
      variableCount: Array.isArray(metadata.properties) ? metadata.properties.length : 0,
      eventList: objectEventDetail(metadata)
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/objects/:name/model3d", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    loadObject(name);
    const meta = updateObject3dModel({
      projectRoot,
      objectName: name,
      modelName: req.body?.modelName,
      collider: req.body?.collider,
      assertSafeProjectPath
    });
    manager.initialize();
    invalidateGmlProjectSymbols();
    const { metadata } = loadObject(name);
    res.json({
      ok: true,
      ...meta,
      object: objectListItem(name, metadata),
      variableCount: Array.isArray(metadata.properties) ? metadata.properties.length : 0
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/objects/:name/event", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadObject(name);
    const fileName = String(req.query.fileName || "");
    if (!/^[A-Za-z0-9_.-]+\.gml$/i.test(fileName) || fileName.includes("/") || fileName.includes("\\") || fileName === "..") {
      throw Object.assign(new Error("Invalid event fileName"), { status: 400 });
    }
    const gmlPath = assertSafeProjectPath(path.join(directory, fileName));
    const code = await readOptionalGml(gmlPath);
    res.json({ ok: true, name, fileName, code, relativePath: `objects/${name}/${fileName}` });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/:name/event/save", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, metadata } = loadObject(name);
    const fileName = String(req.body?.fileName || "");
    if (!/^[A-Za-z0-9_.-]+\.gml$/i.test(fileName) || fileName.includes("/") || fileName.includes("\\") || fileName === "..") {
      throw Object.assign(new Error("Invalid event fileName"), { status: 400 });
    }
    if (typeof req.body?.code !== "string") throw Object.assign(new Error("code must be a string"), { status: 400 });
    const gmlPath = assertSafeProjectPath(path.join(directory, fileName));
    const relativePath = `objects/${name}/${fileName}`;
    checkSource(gmlPath, req.body.expected, req.body.code);
    const result = withProjectBackup([gmlPath], (backupRoot) => {
      writeTextAtomicSync(gmlPath, req.body.code);
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    if (!(req.agent === true && req.body?.skipParserReload === true)) {
      invalidateGmlIndex([relativePath]);
    }
    manager.updateFileCache(relativePath);
    scheduleProjectBroadcast();
    res.json({
      ok: true,
      name,
      fileName,
      relativePath,
      code: req.body.code,
      eventList: objectEventDetail(metadata),
      ...result
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/:name/event/add", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const eventType = Number(req.body?.eventType);
    const eventNum = Number(req.body?.eventNum);
    const collisionObjectName = req.body?.collisionObjectName ? assertResourceIdentifier(String(req.body.collisionObjectName), "collisionObjectName") : null;
    if (!Number.isInteger(eventType) || !Number.isInteger(eventNum)) {
      throw Object.assign(new Error("eventType and eventNum must be integers"), { status: 400 });
    }
    const spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
    const { directory, yyPath } = loadObject(name);
    const text = fs.readFileSync(yyPath, "utf8");
    const bounds = findJsonArrayBounds(text, "eventList");
    if (!bounds) throw Object.assign(new Error("Could not locate eventList"), { status: 500 });
    const existing = parseGmJson(text).eventList || [];
    const duplicate = existing.some((event) =>
      Number(event.eventType) === spec.eventType &&
      Number(event.eventNum) === spec.eventNum &&
      (spec.eventType !== 4 || normalizeObjectReference(event.collisionObjectId)?.name === collisionObjectName)
    );
    if (duplicate) throw Object.assign(new Error(`Event already exists: ${spec.label}`), { status: 409 });
    const collisionJson = spec.collisionObjectId
      ? `{"name":"${spec.collisionObjectId.name}","path":"${spec.collisionObjectId.path}",}`
      : "null";
    const eventJson = `{"$GMEvent":"v1","%Name":"","collisionObjectId":${collisionJson},"eventNum":${spec.eventNum},"eventType":${spec.eventType},"isDnD":false,"name":"","resourceType":"GMEvent","resourceVersion":"2.0",}`;
    const gmlPath = assertSafeProjectPath(path.join(directory, spec.fileName));
    const initialCode = objectEventHeader(spec.label);
    const result = withProjectBackup([yyPath, gmlPath], (backupRoot) => {
      const appendedText = insertJsonArrayItem(text, "eventList", eventJson, []);
      const appendedMetadata = parseGmJson(appendedText);
      const sortedEvents = sortGmObjectEvents(appendedMetadata.eventList || []);
      writeGmYyText(yyPath, replaceJsonArrayText(appendedText, "eventList", sortedEvents));
      fs.writeFileSync(gmlPath, initialCode, "utf8");
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    const latestMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const eventList = objectEventDetail(latestMetadata);
    const addedEvent = eventList.find((event) => event.fileName === spec.fileName) || {
      fileName: spec.fileName,
      label: spec.label,
      category: spec.category,
      eventType: spec.eventType,
      eventNum: spec.eventNum,
      collisionObjectName
    };
    if (!(req.agent === true && req.body?.skipParserReload === true)) {
      invalidateGmlIndex();
    }
    manager.initialize();
    res.status(201).json({
      ok: true,
      addedEvent,
      event: addedEvent,
      code: initialCode,
      eventList,
      relativePath: `objects/${name}/${spec.fileName}`,
      ...result
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/:name/event/change", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { fileName, eventType, eventNum, collisionObjectName, expected } = req.body ?? {};
    if (!Number.isInteger(eventType) || !Number.isInteger(eventNum) ||
        ![0,1,2,3,4,5,6,7,8,9,10,12].includes(eventType) ||
        ([0,1,4,12].includes(eventType) && eventNum !== 0)) {
      return res.status(400).json({ error: "이벤트 종류와 번호를 확인하세요." });
    }
    let spec;
    try {
      spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const { directory, yyPath } = loadObject(name);
    const text = fs.readFileSync(yyPath, "utf8");
    const events = parseGmJson(text).eventList ?? [];
    const matches = events.filter(event => mapGmObjectEvent(event).fileName === fileName);
    if (matches.length !== 1 || matches[0].isDnD || !/^[A-Za-z0-9_]+\.gml$/.test(fileName)) {
      return res.status(409).json({ error: "변경할 GML 이벤트를 확인하세요." });
    }
    const from = assertSafeProjectPath(path.join(directory, fileName));
    const to = assertSafeProjectPath(path.join(directory, spec.fileName));
    if (events.some(event => mapGmObjectEvent(event).fileName.toLowerCase() === spec.fileName.toLowerCase()) ||
        fs.existsSync(to)) {
      return res.status(409).json({ error: spec.label + " 이벤트 또는 코드 파일이 이미 있습니다." });
    }
    if (eventType === 4) loadObject(spec.collisionObjectId.name);
    if (!fs.existsSync(from)) return res.status(409).json({ error: "원본 이벤트 코드 파일이 없습니다." });
    checkSource(from, expected);
    // Keep unknown properties and the original event's position. A change is
    // one backup transaction, including both paths and the object metadata.
    Object.assign(matches[0], { eventType, eventNum, collisionObjectId: spec.collisionObjectId });
    const updated = replaceJsonArrayText(text, "eventList", events);
    const eventList = objectEventDetail(parseGmJson(updated));
    const result = withProjectBackup([yyPath, from, to], backupRoot => {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      writeGmYyText(yyPath, updated);
      fs.unlinkSync(from);
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    invalidateGmlIndex();
    manager.initialize();
    res.json({ ok: true, name, eventList, event: eventList.find(e => e.fileName === spec.fileName), ...result });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/objects/:name/event/delete", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const eventType = Number(req.body?.eventType);
    const eventNum = Number(req.body?.eventNum);
    const collisionObjectName = req.body?.collisionObjectName ? assertResourceIdentifier(String(req.body.collisionObjectName), "collisionObjectName") : null;
    if (!Number.isInteger(eventType) || !Number.isInteger(eventNum)) {
      throw Object.assign(new Error("eventType and eventNum must be integers"), { status: 400 });
    }
    const spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
    const { directory, yyPath } = loadObject(name);
    const text = fs.readFileSync(yyPath, "utf8");
    const removed = removeJsonArrayObjectsPreservingText(text, "eventList", (event) =>
      Number(event.eventType) === spec.eventType &&
      Number(event.eventNum) === spec.eventNum &&
      (spec.eventType !== 4 || normalizeObjectReference(event.collisionObjectId)?.name === collisionObjectName)
    );
    if (!removed.removed) throw Object.assign(new Error(`Event not found: ${spec.label}`), { status: 404 });
    const gmlPath = assertSafeProjectPath(path.join(directory, spec.fileName));
    const relativePath = `objects/${name}/${spec.fileName}`;
    const removedMetadata = parseGmJson(removed.text);
    const sortedRemainingEvents = sortGmObjectEvents(removedMetadata.eventList || []);
    const sortedRemovedText = replaceJsonArrayText(removed.text, "eventList", sortedRemainingEvents);
    const result = withProjectBackup([yyPath, gmlPath], (backupRoot) => {
      writeGmYyText(yyPath, sortedRemovedText);
      if (fs.existsSync(gmlPath)) fs.rmSync(gmlPath, { force: true });
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    const eventList = objectEventDetail({ eventList: sortedRemainingEvents });
    if (!(req.agent === true && req.body?.skipParserReload === true)) {
      invalidateGmlIndex();
    }
    manager.initialize();
    res.json({ ok: true, name, fileName: spec.fileName, relativePath, eventList, ...result });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/objects/:name/ai/generate", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) throw Object.assign(new Error("prompt is required"), { status: 400 });
    const connection = geminiConnection(req);

    const { directory, metadata } = loadObject(name);
    const activeEventFileName = typeof req.body?.activeEventFileName === "string"
      ? req.body.activeEventFileName.trim()
      : "";
    const activeEvent = (Array.isArray(metadata.eventList) ? metadata.eventList : [])
      .map((event) => ({
        eventType: Number(event.eventType),
        eventNum: Number(event.eventNum),
        collisionObjectName: normalizeObjectReference(event.collisionObjectId)?.name || null
      }))
      .map((event) => ({
        ...event,
        mapped: mapGmObjectEvent({
          eventType: event.eventType,
          eventNum: event.eventNum,
          collisionObjectId: event.collisionObjectName
            ? { name: event.collisionObjectName, path: `objects/${event.collisionObjectName}/${event.collisionObjectName}.yy` }
            : null
        })
      }))
      .find((event) => event.mapped.fileName === activeEventFileName);

    const attachedFiles = Array.isArray(req.body?.attachedFiles)
      ? req.body.attachedFiles
          .filter((item) => item && typeof item.name === "string")
          .slice(0, 20)
          .map((item) => ({
            type: typeof item.type === "string" ? item.type.slice(0, 40) : "resource",
            name: item.name.slice(0, 120),
            path: typeof item.path === "string" ? item.path.slice(0, 240) : undefined
          }))
      : [];
    const history = Array.isArray(req.body?.history)
      ? req.body.history
          .filter((item) => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string")
          .slice(-12)
          .map((item) => ({ role: item.role, content: item.content.slice(0, 8000) }))
      : [];

    const symbols = await buildGmlProjectSymbols(false);
    const objectContextBlock = buildObjectAiContext({
      projectRoot,
      objectContext: {
        objectName: name,
        eventFileName: activeEventFileName || "",
        eventLabel: activeEvent?.mapped?.label || "",
        eventType: activeEvent?.eventType,
        eventNum: activeEvent?.eventNum,
        collisionObjectName: activeEvent?.collisionObjectName || undefined
      },
      gmlSymbols: symbols,
      attachedFiles,
      includeAllEvents: true
    });
    const symbolSummary = summarizeGmlProjectSymbols(symbols);

    const systemPrompt = `You are a GameMaker 2.3+ multi-event object code generator and editor.
Return strict JSON only. No markdown fences or explanations outside JSON.
Response shape:
{"summary":"Korean summary","changes":[{"action":"create|update|delete","eventType":0,"eventNum":0,"collisionObjectName":null,"reason":"reason","code":"complete GML code"}]}

GameMaker rules:
1. create missing events as create actions; do not leave needed events implicit.
2. when Create or another event creates ds_*_create, surface_create, buffer_create, or part_system_create resources, include a Clean Up event (12,0) delete action or update action that frees them.
3. for a spriteName object, preserve draw_self() in Draw 8,0 unless the request intentionally hides or replaces drawing.
4. if parentObjectName exists and the parent has the same event, preserve or call event_inherited() where appropriate.
5. update/delete code must target the exact event. update code must be the complete GML file, never a partial snippet.
6. delete code must be an empty string.
7. Use standard GML syntax and reuse existing instance variable names.`;

    const historyText = history.length
      ? `HISTORY:\n${history.map((item) => `${item.role.toUpperCase()}:\n${item.content}`).join("\n\n")}`
      : "";
    const contextParts = [
      `objectName: ${name}`,
      `activeEventFileName: ${activeEventFileName || "(none)"}`,
      `request: ${prompt}`,
      objectContextBlock,
      `PROJECT SYMBOL SUMMARY:\nfunctions: ${symbolSummary.functions.join(", ") || "(none)"}\nmacros: ${symbolSummary.macros.join(", ") || "(none)"}\nenums: ${symbolSummary.enums.join(", ") || "(none)"}\nobjects: ${symbolSummary.objects.join(", ") || "(none)"}\nassets: ${symbolSummary.assets.join(", ") || "(none)"}`,
      historyText
    ].filter(Boolean);

    const model = normalizeGeminiCodeModel(req.body?.model);
    const thinkingLevel = normalizeGeminiThinkingLevel(req.body?.thinkingLevel);
    const generationConfig = {
      responseMimeType: "application/json",
      maxOutputTokens: 8192,
      thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() }
    };

    const requestBody = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: contextParts.join("\n\n") }] }],
      generationConfig
    };
    let geminiResult;
    try {
      geminiResult = await callGeminiGenerateContentWithUsage({
        env: process.env,

        userKey: getGeminiUsageUserKey(req),
        feature: "object_agent",
        ...connection,
        model,
        systemPrompt,
        userPrompt: contextParts.join("\n\n"),
        generationConfig,
        timeoutMs: 60_000
      });
    } catch (error) {
      throw error;
    }
    const data = geminiResult.data;
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    if (!text) throw Object.assign(new Error("Gemini returned an empty object generation response"), { status: 502 });

    let generated;
    try {
      generated = parseObjectAiGeneratedResponse(text);
    } catch {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      if (start < 0 || end <= start) throw Object.assign(new Error("Gemini returned invalid object change JSON"), { status: 502 });
      generated = parseObjectAiGeneratedResponse(text.slice(start, end + 1));
    }

    const rawChanges = Array.isArray(generated.changes) ? generated.changes : [];
    const batchCreateVariables = extractCreateBatchVariables(rawChanges);
    const changes = [];
    for (const raw of rawChanges.slice(0, 30)) {
      const action = ["create", "update", "delete"].includes(raw.action) ? raw.action : null;
      const eventType = Number(raw.eventType);
      const eventNum = Number(raw.eventNum);
      if (!action || !Number.isInteger(eventType) || !Number.isInteger(eventNum)) continue;
      const collisionObjectName = typeof raw.collisionObjectName === "string" && raw.collisionObjectName.trim()
        ? raw.collisionObjectName.trim()
        : null;
      let spec;
      try {
        spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
      } catch {
        continue;
      }
      const gmlPath = assertSafeProjectPath(path.join(directory, spec.fileName));
      const previousCode = fs.existsSync(gmlPath) ? fs.readFileSync(gmlPath, "utf8") : "";
      const code = action === "delete"
        ? ""
        : typeof raw.code === "string"
          ? raw.code.replace(/^```(?:gml)?[ \t]*\r?\n?/i, "").replace(/\r?\n?[ \t]*```[ \t]*$/i, "")
          : "";

      let diagnostics = [];
      if (action !== "delete" && code) {
        try {
          const rawDiagnostics = await gmlParserManager.diagnose({
            scriptName: name,
            relativePath: `objects/${name}/${spec.fileName}`,
            code
          });
          diagnostics = filterBatchVariableFalsePositives(rawDiagnostics, batchCreateVariables);
        } catch {}
      }
      changes.push({
        action,
        eventType,
        eventNum,
        collisionObjectName,
        reason: typeof raw.reason === "string" ? raw.reason.slice(0, 1000) : "",
        code,
        fileName: spec.fileName,
        label: spec.label,
        previousCode,
        diagnosticCount: diagnostics.length,
        diagnostics: diagnostics.slice(0, 20)
      });
    }
    const sortedChangeKeys = sortGmObjectEvents(changes.map((change) => ({
      eventType: change.eventType,
      eventNum: change.eventNum,
      collisionObjectName: change.collisionObjectName
    })));
    const sortedChanges = [];
    for (const key of sortedChangeKeys) {
      const match = changes.find((change) =>
        change.eventType === key.eventType &&
        change.eventNum === key.eventNum &&
        (key.eventType !== 4 || change.collisionObjectName === key.collisionObjectName)
      );
      if (match && !sortedChanges.includes(match)) sortedChanges.push(match);
    }

    res.json({
      ok: true,
      summary: typeof generated.summary === "string" ? generated.summary : "오브젝트 이벤트 변경안을 생성했습니다.",
      changes: sortedChanges
    });
    setImmediate(() => {
      gmlParserManager.refresh().catch(() => {});
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "Object AI generation failed");
  }
});

app.post("/local/objects/:name/ai/apply", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const changes = Array.isArray(req.body?.changes) ? req.body.changes.slice(0, 30) : [];
    if (!changes.length) throw Object.assign(new Error("changes must contain at least one change"), { status: 400 });

    const { directory, yyPath } = loadObject(name);
    const yyText = fs.readFileSync(yyPath, "utf8");
    const snapshotFiles = [];
    const snapshotId = randomUUID();
    const affectedFileNames = new Set();

    for (const rawChange of changes) {
      const action = ["create", "update", "delete"].includes(rawChange.action) ? rawChange.action : null;
      const eventType = Number(rawChange.eventType);
      const eventNum = Number(rawChange.eventNum);
      if (!action || !Number.isInteger(eventType) || !Number.isInteger(eventNum)) {
        throw Object.assign(new Error("Invalid AI change"), { status: 400 });
      }
      const collisionObjectName = typeof rawChange.collisionObjectName === "string" && rawChange.collisionObjectName.trim()
        ? rawChange.collisionObjectName.trim()
        : null;
      const spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
      affectedFileNames.add(spec.fileName);
    }
    for (const fileName of affectedFileNames) {
      const gmlPath = assertSafeProjectPath(path.join(directory, fileName));
      snapshotFiles.push({
        fileName,
        relativePath: `objects/${name}/${fileName}`,
        existed: fs.existsSync(gmlPath),
        code: fs.existsSync(gmlPath) ? fs.readFileSync(gmlPath, "utf8") : ""
      });
    }

    let latestMetadata = parseGmJson(yyText);
    let rawEvents = Array.isArray(latestMetadata.eventList) ? latestMetadata.eventList : [];
    let nextYyText = yyText;

    for (const rawChange of changes) {
      const action = rawChange.action;
      const eventType = Number(rawChange.eventType);
      const eventNum = Number(rawChange.eventNum);
      const collisionObjectName = typeof rawChange.collisionObjectName === "string" && rawChange.collisionObjectName.trim()
        ? rawChange.collisionObjectName.trim()
        : null;
      const spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
      const gmlPath = assertSafeProjectPath(path.join(directory, spec.fileName));

      if (action === "delete") {
        rawEvents = rawEvents.filter((event) =>
          !(Number(event.eventType) === eventType &&
            Number(event.eventNum) === eventNum &&
            (eventType !== 4 ||
              normalizeObjectReference(event.collisionObjectId)?.name === collisionObjectName))
        );
      } else {
        const exists = rawEvents.some((event) =>
          Number(event.eventType) === eventType &&
          Number(event.eventNum) === eventNum &&
          (eventType !== 4 ||
            normalizeObjectReference(event.collisionObjectId)?.name === collisionObjectName)
        );
        if (action === "create" && !exists) {
          rawEvents.push({
            "$GMEvent": "v1",
            "%Name": "",
            collisionObjectId: spec.collisionObjectId,
            eventNum,
            eventType,
            isDnD: false,
            name: "",
            resourceType: "GMEvent",
            resourceVersion: "2.0"
          });
        } else if (action === "update" && !exists) {
          rawEvents.push({
            "$GMEvent": "v1",
            "%Name": "",
            collisionObjectId: spec.collisionObjectId,
            eventNum,
            eventType,
            isDnD: false,
            name: "",
            resourceType: "GMEvent",
            resourceVersion: "2.0"
          });
        }
      }
    }

    rawEvents = sortGmObjectEvents(rawEvents);
    nextYyText = replaceJsonArrayText(nextYyText, "eventList", rawEvents);
    const affectedPaths = [yyPath];
    for (const fileName of affectedFileNames) affectedPaths.push(assertSafeProjectPath(path.join(directory, fileName)));

    const rollbackSnapshot = {
      snapshotId,
      yyText,
      yyRelativePath: `objects/${name}/${name}.yy`,
      files: snapshotFiles
    };
    objectAiSnapshots.set(snapshotId, rollbackSnapshot);
    if (objectAiSnapshots.size > 20) {
      const oldest = objectAiSnapshots.keys().next().value;
      if (oldest) objectAiSnapshots.delete(oldest);
    }

    const result = withProjectBackup(affectedPaths, (backupRoot) => {
      fs.writeFileSync(yyPath, nextYyText, "utf8");
      for (const rawChange of changes) {
        const action = rawChange.action;
        const eventType = Number(rawChange.eventType);
        const eventNum = Number(rawChange.eventNum);
        const collisionObjectName = typeof rawChange.collisionObjectName === "string" && rawChange.collisionObjectName.trim()
          ? rawChange.collisionObjectName.trim()
          : null;
        const spec = resolveGmObjectEvent(eventType, eventNum, collisionObjectName);
        const gmlPath = assertSafeProjectPath(path.join(directory, spec.fileName));
        if (action === "delete") {
          fs.rmSync(gmlPath, { force: true });
        } else {
          const code = typeof rawChange.code === "string" ? rawChange.code : "";
          fs.writeFileSync(gmlPath, code, "utf8");
        }
      }
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });

    latestMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const eventList = objectEventDetail(latestMetadata);
    const parserSyncStartedAt = Date.now();
    const parserSync = await gmlParserManager.reloadObjectInParser(name).catch(async () => {
      await gmlParserManager.refresh().catch(() => {});
      return null;
    });
    invalidateGmlProjectSymbols();
    manager.initialize();
    const parserSyncMs = parserSync?.reloadMs ?? (Date.now() - parserSyncStartedAt);
    res.json({
      ok: true,
      snapshotId,
      rollbackSnapshot,
      eventList,
      parserSyncMs,
      ...result
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Object AI apply failed" });
  }
});

app.post("/local/objects/:name/ai/rollback", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const snapshotId = typeof req.body?.snapshotId === "string"
      ? req.body.snapshotId
      : typeof req.body?.rollbackSnapshot?.snapshotId === "string"
        ? req.body.rollbackSnapshot.snapshotId
        : "";
    const snapshot = snapshotId ? objectAiSnapshots.get(snapshotId) : null;
    if (!snapshot || typeof snapshot.yyText !== "string" || !Array.isArray(snapshot.files)) {
      throw Object.assign(new Error("Rollback snapshot not found"), { status: 404 });
    }
    if (snapshot.objectName && snapshot.objectName !== name) {
      throw Object.assign(new Error("Rollback snapshot does not match object"), { status: 400 });
    }

    const { directory, yyPath } = loadObject(name);
    const restorationPaths = [yyPath];
    const validatedFiles = [];
    for (const file of snapshot.files) {
      if (typeof file?.fileName !== "string") continue;
      const fn = file.fileName;
      if (!/^[A-Za-z0-9_.-]+\.gml$/i.test(fn) || fn.includes("/") || fn.includes("\\") || fn === "..") {
        throw Object.assign(new Error(`Invalid event fileName in snapshot: ${fn}`), { status: 400 });
      }
      const gmlPath = assertSafeProjectPath(path.join(directory, fn));
      const rel = path.relative(directory, gmlPath);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.includes(path.sep)) {
        throw Object.assign(new Error(`Snapshot path escapes object directory: ${fn}`), { status: 400 });
      }
      restorationPaths.push(gmlPath);
      validatedFiles.push({ ...file, gmlPath });
    }
    const result = withProjectBackup(restorationPaths, (backupRoot) => {
      writeFileAtomicSync(yyPath, snapshot.yyText);
      for (const file of validatedFiles) {
        if (file.existed) {
          writeFileAtomicSync(file.gmlPath, typeof file.code === "string" ? file.code : "");
        } else {
          fs.rmSync(file.gmlPath, { force: true });
        }
      }
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });

    const latestMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const eventList = objectEventDetail(latestMetadata);
    if (snapshotId) objectAiSnapshots.delete(snapshotId);
    const parserSyncStartedAt = Date.now();
    const parserSync = await gmlParserManager.reloadObjectInParser(name).catch(async () => {
      await gmlParserManager.refresh().catch(() => {});
      return null;
    });
    invalidateGmlProjectSymbols();
    manager.initialize();
    res.json({
      ok: true,
      snapshotId: snapshotId || snapshot.snapshotId || null,
      eventList,
      parserSyncMs: parserSync?.reloadMs ?? (Date.now() - parserSyncStartedAt),
      ...result
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Object AI rollback failed" });
  }
});

const EXTENSION_TARGET_MASK = (1n << 14n) - 1n;

function normalizeExtensionCopyTargets(value) {
  let mask;
  try {
    if (typeof value === "bigint") mask = value;
    else if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) throw new Error("copyToTargets is not a safe integer");
      mask = BigInt(value);
    } else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) mask = BigInt(value.trim());
    else throw new Error("copyToTargets must be an integer");
  } catch (error) {
    throw Object.assign(new Error(error.message || "Invalid copyToTargets"), { status: 400 });
  }
  if (mask === -1n) return "-1";
  if (mask >= 0n && (mask & EXTENSION_TARGET_MASK) === EXTENSION_TARGET_MASK
      && (mask & ~EXTENSION_TARGET_MASK) === 0n) return "-1";
  return mask.toString();
}

function inferExtensionFileKind(filename) {
  const extension = path.extname(String(filename || "")).toLowerCase();
  if ([".dll", ".dylib", ".so"].includes(extension)) return 1;
  if (extension === ".gml") return 2;
  if (extension === ".js") return 5;
  return 4;
}

function normalizeExtensionFileEntry(source, filenameFallback = "") {
  const sourceValue = source && typeof source === "object" && !Array.isArray(source) ? { ...source } : {};
  delete sourceValue.exists;
  delete sourceValue.sizeBytes;
  delete sourceValue.isTextEditable;
  const filename = typeof sourceValue.filename === "string" && sourceValue.filename
    ? sourceValue.filename
    : filenameFallback;
  const normalized = {};
  const emittedKeys = new Set();
  for (const [key, value] of Object.entries(sourceValue)) {
    if (emittedKeys.has(key)) continue;
    emittedKeys.add(key);
    normalized[key] = value;
  }
  normalized["$GMExtensionFile"] = "v1";
  if (!Object.hasOwn(normalized, "%Name")) normalized["%Name"] = "";
  normalized.constants = (Array.isArray(normalized.constants) ? normalized.constants : []).map((constant) => {
    const value = constant && typeof constant === "object" && !Array.isArray(constant) ? { ...constant } : {};
    value["$GMExtensionConstant"] = "";
    if (!Object.hasOwn(value, "%Name")) value["%Name"] = "";
    if (!Object.hasOwn(value, "hidden")) value.hidden = false;
    if (!Object.hasOwn(value, "name")) value.name = "";
    if (!Object.hasOwn(value, "value")) value.value = "";
    return value;
  });
  normalized.copyToTargets = normalizeExtensionCopyTargets(normalized.copyToTargets ?? "-1");
  normalized.filename = filename;
  if (!Object.hasOwn(normalized, "final")) normalized.final = "";
  normalized.functions = (Array.isArray(normalized.functions) ? normalized.functions : []).map((fn) => {
    const value = fn && typeof fn === "object" && !Array.isArray(fn) ? { ...fn } : {};
    value["$GMExtensionFunction"] = "";
    if (!Object.hasOwn(value, "%Name")) value["%Name"] = "";
    if (!Object.hasOwn(value, "argCount")) value.argCount = Array.isArray(value.args) ? value.args.length : 0;
    if (!Object.hasOwn(value, "args")) value.args = [];
    if (!Object.hasOwn(value, "externalName")) value.externalName = "";
    if (!Object.hasOwn(value, "help")) value.help = "";
    if (!Object.hasOwn(value, "hidden")) value.hidden = false;
    if (!Object.hasOwn(value, "name")) value.name = "";
    if (!Object.hasOwn(value, "returnType")) value.returnType = 1;
    if (!Object.hasOwn(value, "argCount")) value.argCount = value.args.length;
    return value;
  });
  if (!Object.hasOwn(normalized, "init")) normalized.init = "";
  normalized.kind = [1, 2, 4, 5].includes(Number(normalized.kind))
    ? Number(normalized.kind)
    : inferExtensionFileKind(filename);
  if (!Object.hasOwn(normalized, "name")) normalized.name = "";
  if (!Object.hasOwn(normalized, "origname")) normalized.origname = "";
  normalized.ProxyFiles = (Array.isArray(normalized.ProxyFiles) ? normalized.ProxyFiles : []).map((proxy) => {
    const value = proxy && typeof proxy === "object" && !Array.isArray(proxy) ? { ...proxy } : {};
    value["$GMProxyFile"] = "";
    return value;
  });
  normalized.resourceType = "GMExtensionFile";
  normalized.resourceVersion = "2.0";
  normalized.uncompress = typeof normalized.uncompress === "boolean" ? normalized.uncompress : false;
  normalized.usesRunnerInterface = typeof normalized.usesRunnerInterface === "boolean"
    ? normalized.usesRunnerInterface
    : false;
  return normalized;
}

function normalizeExtensionOptionEntry(source) {
  const cleaned = source && typeof source === "object" && !Array.isArray(source) ? { ...source } : {};
  const optionName = typeof cleaned.name === "string" && cleaned.name
    ? cleaned.name
    : (typeof cleaned["%Name"] === "string" ? cleaned["%Name"] : "");
  const guid = typeof cleaned.guid === "string" && cleaned.guid
    ? cleaned.guid
    : randomUUID();
  return {
    "$GMExtensionOption": "",
    "%Name": optionName,
    defaultValue: typeof cleaned.defaultValue === "string"
      ? cleaned.defaultValue
      : (typeof cleaned.value === "string" ? cleaned.value : ""),
    description: typeof cleaned.description === "string" ? cleaned.description : "",
    displayName: typeof cleaned.displayName === "string" ? cleaned.displayName : "",
    exportToINI: typeof cleaned.exportToINI === "boolean" ? cleaned.exportToINI : false,
    extensionId: cleaned.extensionId ?? null,
    guid,
    hidden: typeof cleaned.hidden === "boolean" ? cleaned.hidden : false,
    listItems: Array.isArray(cleaned.listItems) ? [...cleaned.listItems] : [],
    name: optionName,
    optType: Number.isInteger(cleaned.optType) ? cleaned.optType : 0,
    resourceType: "GMExtensionOption",
    resourceVersion: "2.0"
  };
}

function buildExtensionMetadata(name, parent) {
  return {
    "$GMExtension": "v1",
    "%Name": name,
    androidactivityinject: null,
    androidclassname: "",
    androidcodeinjection: "",
    androidinject: null,
    androidmanifestinject: null,
    androidPermissions: [],
    androidProps: false,
    androidsourcedir: "",
    author: "",
    classname: "",
    copyToTargets: -1,
    description: "",
    exportToGame: true,
    extensionVersion: "0.0.1",
    files: [],
    gradleinject: null,
    hasConvertedCodeInjection: false,
    helpfile: "",
    HTML5CodeInjection: "",
    html5Props: false,
    IncludedResources: [],
    installdir: "",
    iosCocoaPodDependencies: "",
    iosCocoaPods: "",
    ioscodeinjection: "",
    iosdelegatename: "",
    iosplistinject: null,
    iosProps: false,
    iosSystemFrameworkEntries: [],
    iosThirdPartyFrameworkEntries: [],
    license: "",
    maccodeinjection: "",
    maccompilerflags: "",
    maclinkerflags: "",
    macProps: false,
    macsourcedir: "",
    name,
    options: [],
    optionsFile: "options.json",
    packageId: "",
    parent,
    productId: "",
    resourceType: "GMExtension",
    resourceVersion: "2.0",
    sourcedir: "",
    supportedTargets: -1,
    tvosclassname: null,
    tvosCocoaPodDependencies: "",
    tvosCocoaPods: "",
    tvoscodeinjection: "",
    tvosdelegatename: null,
    tvosmaccompilerflags: "",
    tvosmaclinkerflags: "",
    tvosplistinject: null,
    tvosProps: false,
    tvosSystemFrameworkEntries: [],
    tvosThirdPartyFrameworkEntries: []
  };
}

function loadExtension(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("extension", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Extension "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function extensionListItem(name, metadata) {
  const files = Array.isArray(metadata?.files) ? metadata.files : [];
  return {
    name,
    path: `extensions/${name}/${name}.yy`,
    folderPath: getResourceVirtualFolder(metadata),
    parent: metadata?.parent ?? null,
    extensionVersion: typeof metadata?.extensionVersion === "string" ? metadata.extensionVersion : "0.0.1",
    fileCount: files.length
  };
}

function assertExtensionFilename(filename) {
  if (typeof filename !== "string" || !filename.trim()) {
    throw Object.assign(new Error("filename is required"), { status: 400 });
  }
  if (filename.includes("/") || filename.includes("\\") || filename === "." || filename === ".."
      || path.basename(filename) !== filename) {
    throw Object.assign(new Error("Invalid extension filename"), { status: 400 });
  }
  return filename;
}

const TEXT_EXTENSION_FILES = new Set([
  ".gml", ".js", ".txt", ".json", ".md", ".xml", ".plist", ".ini",
  ".csv", ".c", ".h", ".cpp", ".hpp", ".m", ".mm", ".java", ".kt",
  ".cs", ".py", ".yml", ".yaml"
]);

function isTextEditableExtensionFile(filename) {
  return TEXT_EXTENSION_FILES.has(path.extname(String(filename || "")).toLowerCase());
}

function writeNewExtension(name, metadata) {
  const directory = resolveExplorerResourceDir("extension", name);
  const extensionsRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(extensionsRoot) ? fs.readdirSync(extensionsRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `extensions/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey)
      || yyp.resources?.some((entry) => isDuplicate(entry.id))
      || order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Extension "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(extensionsRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "extension" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      extension: extensionListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

function parseMultipartExtensionUpload(buffer, contentType) {
  const boundaryMatch = /^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!boundaryMatch) throw Object.assign(new Error("Invalid multipart boundary"), { status: 400 });
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let offset = 0;
  while (offset < buffer.length) {
    let start = buffer.indexOf(delimiter, offset);
    if (start < 0) break;
    start += delimiter.length;
    if (buffer.subarray(start, start + 2).equals(Buffer.from("--"))) break;
    if (buffer.subarray(start, start + 2).equals(Buffer.from("\r\n"))) start += 2;
    const next = buffer.indexOf(delimiter, start);
    if (next < 0) break;
    const rawPart = buffer.subarray(start, next - 2);
    const headerEnd = rawPart.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd >= 0) {
      const headerText = rawPart.subarray(0, headerEnd).toString("utf8");
      const body = rawPart.subarray(headerEnd + 4);
      const disposition = /name="([^"]*)"[^;]*(?:;\s*filename="([^"]*)")?/i.exec(headerText);
      if (disposition) parts.push({
        name: disposition[1],
        filename: disposition[2] || "",
        body
      });
    }
    offset = next;
  }
  const fields = {};
  let file = null;
  for (const part of parts) {
    if (part.filename) file = part;
    else fields[part.name] = part.body.toString("utf8");
  }
  return { fields, file };
}

app.get("/local/extensions", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("extensions").map(({ name }) => {
      const { metadata } = loadExtension(name);
      return extensionListItem(name, metadata);
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folders = getProjectVirtualFolders(yyp);
    res.json({ items, folders, Folders: yyp.Folders ?? [], virtualFolders: folders });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/extensions/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, yyPath, metadata } = loadExtension(name);
    const files = (Array.isArray(metadata.files) ? metadata.files : []).map((entry) => {
      const filename = typeof entry?.filename === "string" ? entry.filename : "";
      if (!filename) return { ...entry, filename: "", exists: false, sizeBytes: 0, isTextEditable: false };
      let safeFilePath;
      try { safeFilePath = assertExtensionFilename(filename); } catch { safeFilePath = ""; }
      const filePath = safeFilePath ? assertSafeProjectPath(path.join(directory, safeFilePath)) : "";
      const stat = filePath && fs.existsSync(filePath) ? fs.statSync(filePath) : null;
      return {
        ...entry,
        filename,
        exists: Boolean(stat?.isFile()),
        sizeBytes: stat?.isFile() ? stat.size : 0,
        isTextEditable: isTextEditableExtensionFile(filename)
      };
    });
    res.json({
      ok: true,
      name,
      path: `extensions/${name}/${name}.yy`,
      yyPath,
      parent: metadata.parent ?? null,
      extensionVersion: metadata.extensionVersion ?? "0.0.1",
      files,
      raw: metadata
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/extensions", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    let parent;
    if (req.body?.folderPath !== undefined || req.body?.parent !== undefined) {
      parent = resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "Extensions").parent;
    } else {
      const virtualFolders = getProjectVirtualFolders();
      const extensionsFolder = virtualFolders.find((folder) => folder.folderPath === "Extensions");
      parent = extensionsFolder
        ? getVirtualFolderParent("Extensions")
        : { name: "Extensions", path: "folders/Extensions.yy" };
    }
    const metadata = buildExtensionMetadata(name, parent);
    const result = writeNewExtension(name, metadata);
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/extensions/rename", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, yyPath: sourceYyPath, metadata } = loadExtension(sourceName);
    const targetDirectory = resolveExplorerResourceDir("extension", newName);
    const targetYyPath = assertSafeProjectPath(path.join(targetDirectory, `${newName}.yy`));
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
    const resourcePath = `extensions/${newName}/${newName}.yy`;
    const nameKey = newName.toLowerCase();
    const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
      String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
    if (fs.existsSync(targetDirectory)
        || yyp.resources?.some((entry) => isDuplicate(entry.id))
        || order.ResourceOrderSettings?.some(isDuplicate)) {
      throw Object.assign(new Error(`Extension "${newName}" already exists`), { status: 409 });
    }
    const result = withProjectBackup([sourceDirectory, targetDirectory], (backupRoot) => {
      fs.renameSync(sourceDirectory, targetDirectory);
      const renamedYyPath = path.join(targetDirectory, `${newName}.yy`);
      if (sourceYyPath !== targetYyPath && fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) {
        fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), renamedYyPath);
      }
      const renamedMetadata = { ...metadata, "%Name": newName, name: newName };
      writeGmYy(renamedYyPath, renamedMetadata);
      removeResourceRegistrations([`extensions/${sourceName}/${sourceName}.yy`]);
      gmCli.ensureResourceInYyp({ name: newName, path: resourcePath, resourceType: "extension" });
      manager.initialize();
      return {
        ok: true,
        extension: extensionListItem(newName, renamedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/extensions/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, yyPath, metadata } = loadExtension(name);
    const next = { ...metadata };
    const extensionFields = buildExtensionMetadata(name, metadata.parent);
    const controlKeys = new Set([
      "name", "parent", "folderPath", "raw", "major", "minor", "patch"
    ]);
    for (const [key, value] of Object.entries(req.body || {})) {
      if (controlKeys.has(key) || key === "files" || key === "options") continue;
      const canonicalKey = ({
        androidcodeinject: "androidcodeinjection",
        ioscodeinject: "ioscodeinjection",
        tvoscodeinject: "tvoscodeinjection",
        tvoscompilerflags: "tvosmaccompilerflags",
        tvoslinkerflags: "tvosmaclinkerflags"
      })[key] || key;
      if (Object.hasOwn(extensionFields, canonicalKey)) {
        if (canonicalKey === "copyToTargets") next[canonicalKey] = normalizeExtensionCopyTargets(value);
        else if (canonicalKey === "supportedTargets" && value !== undefined) next[canonicalKey] = normalizeExtensionCopyTargets(value);
        else next[canonicalKey] = value;
      }
    }
    next["$GMExtension"] = "v1";
    next["%Name"] = name;
    next.name = name;
    next.resourceType = "GMExtension";
    next.resourceVersion = "2.0";
    if (typeof req.body?.extensionVersion === "string") next.extensionVersion = req.body.extensionVersion;
    next.copyToTargets = normalizeExtensionCopyTargets(req.body?.copyToTargets ?? next.copyToTargets ?? "-1");
    if (typeof req.body?.author === "string") next.author = req.body.author;
    if (typeof req.body?.license === "string") next.license = req.body.license;
    if (typeof req.body?.description === "string") next.description = req.body.description;
    if (typeof req.body?.exportToGame === "boolean") next.exportToGame = req.body.exportToGame;
    if (req.body?.options !== undefined) {
      if (!Array.isArray(req.body.options)) throw Object.assign(new Error("options must be an array"), { status: 400 });
      const options = new Map((metadata.options ?? []).map(option => [option.guid, option]));
      next.options = req.body.options.map(option => ({
        ...options.get(option?.guid), ...normalizeExtensionOptionEntry(option)
      }));
    }
    if (req.body?.files !== undefined) {
      if (!Array.isArray(req.body.files)) throw Object.assign(new Error("files must be an array"), { status: 400 });
      next.files = req.body.files.map((entry) => normalizeExtensionFileEntry(entry));
    } else {
      next.files = (Array.isArray(next.files) ? next.files : []).map((entry) => normalizeExtensionFileEntry(entry));
    }
    for (const key of ["androidProps", "iosProps", "html5Props", "macProps", "tvosProps"]) {
      if (Object.hasOwn(req.body || {}, key)) {
        if (typeof req.body[key] === "boolean") next[key] = req.body[key];
        else if (req.body[key] && typeof req.body[key] === "object") next[key] = true;
        else next[key] = false;
      }
    }
    if (Object.hasOwn(req.body || {}, "IncludedResources")) {
      if (Array.isArray(req.body.IncludedResources)) {
        next.IncludedResources = req.body.IncludedResources.filter((item) => typeof item === "string");
      } else if (typeof req.body.IncludedResources === "string" && req.body.IncludedResources) {
        next.IncludedResources = [req.body.IncludedResources];
      } else {
        next.IncludedResources = [];
      }
    }
    for (const key of [
      "androidactivityinject", "androidinject", "androidmanifestinject", "gradleinject",
      "iosplistinject", "tvosclassname", "tvosdelegatename", "tvosplistinject"
    ]) {
      if (Object.hasOwn(req.body || {}, key)) {
        next[key] = typeof req.body[key] === "string" ? req.body[key] : null;
      }
    }
    const result = withProjectBackup([directory], (backupRoot) => {
      writeGmYy(yyPath, next);
      manager.initialize();
      return {
        ok: true,
        name,
        extension: extensionListItem(name, parseGmJson(fs.readFileSync(yyPath, "utf8"))),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/extensions/duplicate", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, metadata: sourceMetadata } = loadExtension(sourceName);
    const targetDirectory = resolveExplorerResourceDir("extension", newName);
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
    const resourcePath = `extensions/${newName}/${newName}.yy`;
    const nameKey = newName.toLowerCase();
    const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
      String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
    if (fs.existsSync(targetDirectory)
        || yyp.resources?.some((entry) => isDuplicate(entry.id))
        || order.ResourceOrderSettings?.some(isDuplicate)) {
      throw Object.assign(new Error(`Extension "${newName}" already exists`), { status: 409 });
    }
    const duplicateMetadata = {
      ...sourceMetadata,
      "$GMExtension": "v1",
      "%Name": newName,
      name: newName
    };
    const result = withProjectBackup([targetDirectory, orderPath, projectFile], (backupRoot) => {
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true });
      const sourceCopyYy = path.join(targetDirectory, `${sourceName}.yy`);
      const targetYy = path.join(targetDirectory, `${newName}.yy`);
      if (sourceCopyYy !== targetYy && fs.existsSync(sourceCopyYy)) {
        fs.renameSync(sourceCopyYy, targetYy);
      }
      writeGmYy(targetYy, duplicateMetadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name: newName, path: resourcePath, resourceType: "extension" });
      manager.initialize();
      return {
        ok: true,
        extension: extensionListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/extensions/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadExtension(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`extensions/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return {
        ok: true,
        name,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post(
  "/local/extensions/:name/files",
  express.raw({ type: "multipart/form-data", limit: "96mb" }),
  (req, res) => {
    try {
      const name = assertResourceIdentifier(req.params.name, "name");
      const { directory, yyPath, metadata } = loadExtension(name);
      let filename;
      let kind;
      let contentBuffer = null;
      if (req.is("multipart/form-data")) {
        const parsed = parseMultipartExtensionUpload(req.body, req.headers["content-type"]);
        filename = assertExtensionFilename(parsed.fields.filename || parsed.file?.filename || "");
        kind = parsed.fields.kind ? Number(parsed.fields.kind) : inferExtensionFileKind(filename);
        contentBuffer = parsed.file?.body ?? null;
      } else {
        filename = assertExtensionFilename(req.body?.filename);
        kind = req.body?.kind !== undefined ? Number(req.body.kind) : inferExtensionFileKind(filename);
        if (typeof req.body?.base64 === "string") contentBuffer = Buffer.from(req.body.base64, "base64");
        else if (typeof req.body?.contentBase64 === "string") contentBuffer = Buffer.from(req.body.contentBase64, "base64");
        else if (typeof req.body?.content === "string") contentBuffer = Buffer.from(req.body.content, "utf8");
      }
      if (![1, 2, 4, 5].includes(kind)) {
        throw Object.assign(new Error("kind must be 1, 2, 4, or 5"), { status: 400 });
      }
      const filePath = assertSafeProjectPath(path.join(directory, filename));
      if (fs.existsSync(filePath)) throw Object.assign(new Error(`File "${filename}" already exists`), { status: 409 });
      if (Array.isArray(metadata.files) && metadata.files.some((entry) =>
        String(entry?.filename || "").toLowerCase() === filename.toLowerCase())) {
        throw Object.assign(new Error(`File "${filename}" is already registered`), { status: 409 });
      }
      const placeholderKind = kind;
      let placeholderFilename = filename;
      if (placeholderKind === 2 && path.extname(placeholderFilename).toLowerCase() !== ".gml") {
        placeholderFilename += ".gml";
        filename = placeholderFilename;
      } else if (placeholderKind === 5 && path.extname(placeholderFilename).toLowerCase() !== ".js") {
        placeholderFilename += ".js";
        filename = placeholderFilename;
      } else if (placeholderKind === 1 && !path.extname(placeholderFilename)) {
        placeholderFilename += ".dll";
        filename = placeholderFilename;
      }
      if (fs.existsSync(path.join(directory, filename))) {
        throw Object.assign(new Error(`File "${filename}" already exists`), { status: 409 });
      }
      if (metadata.files?.some((entry) => String(entry?.filename || "").toLowerCase() === filename.toLowerCase())) {
        throw Object.assign(new Error(`File "${filename}" is already registered`), { status: 409 });
      }
      const nextFiles = [...(Array.isArray(metadata.files) ? metadata.files : [])];
      nextFiles.push(normalizeExtensionFileEntry({
        "$GMExtensionFile": "v1",
        "%Name": "",
        constants: [],
        copyToTargets: "-1",
        filename,
        final: "",
        functions: [],
        init: "",
        kind: placeholderKind,
        name: "",
        origname: "",
        ProxyFiles: [],
        resourceType: "GMExtensionFile",
        resourceVersion: "2.0",
        uncompress: false,
        usesRunnerInterface: false
      }));
      const nextMetadata = { ...metadata, files: nextFiles };
      const result = withProjectBackup([directory], (backupRoot) => {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(
          assertSafeProjectPath(path.join(directory, filename)),
          contentBuffer ?? Buffer.alloc(0),
          contentBuffer ? undefined : "utf8"
        );
        writeGmYy(yyPath, nextMetadata);
        manager.initialize();
        return {
          ok: true,
          name,
          filename,
          file: nextFiles[nextFiles.length - 1],
          backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
        };
      });
      res.status(201).json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  }
);

app.delete("/local/extensions/:name/files/:filename", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const filename = assertExtensionFilename(req.params.filename);
    const { directory, yyPath, metadata } = loadExtension(name);
    const filePath = assertSafeProjectPath(path.join(directory, filename));
    if (!Array.isArray(metadata.files) || !metadata.files.some((entry) =>
      String(entry?.filename || "") === filename)) {
      throw Object.assign(new Error(`File "${filename}" is not registered`), { status: 404 });
    }
    const nextFiles = metadata.files.filter((entry) => String(entry?.filename || "") !== filename);
    const result = withProjectBackup([directory], (backupRoot) => {
      fs.rmSync(filePath, { force: true });
      writeGmYy(yyPath, { ...metadata, files: nextFiles });
      manager.initialize();
      return {
        ok: true,
        name,
        filename,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/extensions/:name/files/:filename/content", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const filename = assertExtensionFilename(req.params.filename);
    if (!isTextEditableExtensionFile(filename)) {
      throw Object.assign(new Error("This file type is not text editable"), { status: 415 });
    }
    const { directory } = loadExtension(name);
    const filePath = assertSafeProjectPath(path.join(directory, filename));
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw Object.assign(new Error(`File "${filename}" not found`), { status: 404 });
    }
    res.json({ ok: true, name, filename, content: fs.readFileSync(filePath, "utf8") });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/extensions/:name/files/:filename/content", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const filename = assertExtensionFilename(req.params.filename);
    if (!isTextEditableExtensionFile(filename)) {
      throw Object.assign(new Error("This file type is not text editable"), { status: 415 });
    }
    if (typeof req.body?.content !== "string") {
      throw Object.assign(new Error("content must be a string"), { status: 400 });
    }
    const { directory, yyPath, metadata } = loadExtension(name);
    const filePath = assertSafeProjectPath(path.join(directory, filename));
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw Object.assign(new Error(`File "${filename}" not found`), { status: 404 });
    }
    const result = withProjectBackup([directory], (backupRoot) => {
      fs.writeFileSync(filePath, req.body.content, "utf8");
      writeGmYy(yyPath, metadata);
      return {
        ok: true,
        name,
        filename,
        sizeBytes: fs.statSync(filePath).size,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/scripts", async (_req, res) => {
  try {
    const yyp = parseGmJson(await fs.promises.readFile(requireProjectYyp(), "utf8"));
    const items = await readCodeList("script", scriptListItem);
    res.json({ items, folders: getProjectVirtualFolders(yyp), Folders: yyp.Folders ?? [] });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/gml-spec", (req, res) => {
  try {
    const refresh = String(req.query.refresh || "") === "1";
    loadGmlSpec(refresh).then((spec) => res.json(spec)).catch(() => res.json({
      ok: false,
      source: "fallback",
      sourcePath: null,
      counts: { functions: 0, variables: 0, constants: 0 },
      functions: [],
      variables: [],
      constants: []
    }));
  } catch {
    res.json({
      ok: false,
      source: "fallback",
      sourcePath: null,
      counts: { functions: 0, variables: 0, constants: 0 },
      functions: [],
      variables: [],
      constants: []
    });
  }
});

let gmlProjectSymbolsCache = null;
let gmlProjectSymbolsVersion = 0;

function invalidateGmlProjectSymbols() {
  gmlProjectSymbolsVersion++;
  gmlProjectSymbolsCache = null;
}

// A committed write must never wait for diagnostics or project-wide inference.
// Omit paths for structural changes that require re-reading the project metadata.
function invalidateGmlIndex(paths) {
  invalidateGmlProjectSymbols();
  gmlParserManager.invalidate(paths);
}

async function buildGmlProjectSymbols(refresh = false, cancelled) {
  if (!refresh && gmlProjectSymbolsCache) {
    return { ...gmlProjectSymbolsCache, version: gmlProjectSymbolsVersion };
  }
  const version = gmlProjectSymbolsVersion;
  let result;
  try {
    const extracted = await gmlParserManager.symbols(refresh, cancelled);
    if (cancelled?.()) return;
    result = {
      ok: true,
      functions: Array.isArray(extracted.functions) ? extracted.functions : [],
      structs: Array.isArray(extracted.structs) ? extracted.structs : [],
      macros: Array.isArray(extracted.macros) ? extracted.macros : [],
      enums: Array.isArray(extracted.enums) ? extracted.enums : [],
      memberMap: extracted.memberMap && typeof extracted.memberMap === "object" ? extracted.memberMap : {},
      objects: extracted.objects && typeof extracted.objects === "object" ? extracted.objects : {},
      builtinInstanceMembers: Array.isArray(extracted.builtinInstanceMembers) ? extracted.builtinInstanceMembers : [],
      builtinStructMembers: extracted.builtinStructMembers && typeof extracted.builtinStructMembers === "object" ? extracted.builtinStructMembers : {},
      assets: Array.isArray(extracted.assets) ? extracted.assets : [],
      objectMetadata: extracted.objectMetadata && typeof extracted.objectMetadata === "object" ? extracted.objectMetadata : {}
    };
  } catch (error) {
    result = {
      ok: false,
      functions: [],
      structs: [],
      macros: [],
      enums: [],
      memberMap: {},
      objects: {},
      builtinInstanceMembers: [],
      builtinStructMembers: {},
      assets: [],
      objectMetadata: {}
    };
  }
  if (result.ok && version === gmlProjectSymbolsVersion) gmlProjectSymbolsCache = result;
  return { ...result, version };
}

app.get("/local/gml/symbols", async (req, res) => {
  const refresh = String(req.query.refresh || "") === "1";
  if (refresh) invalidateGmlProjectSymbols();
  const symbols = await buildGmlProjectSymbols(refresh, () => res.destroyed);
  if (!res.destroyed) res.json(symbols);
});

app.post("/local/gml/completions", async (req, res) => {
  try {
    if (typeof req.body?.code !== "string") {
      throw Object.assign(new Error("code must be a string"), { status: 400 });
    }
    const scriptName = typeof req.body?.scriptName === "string"
      ? req.body.scriptName
      : undefined;
    const relativePath = typeof req.body?.relativePath === "string"
      ? req.body.relativePath
      : undefined;
    if (!scriptName && !relativePath) {
      throw Object.assign(new Error("scriptName or relativePath is required"), { status: 400 });
    }
    const items = await gmlParserManager.completions({
      scriptName,
      relativePath,
      code: req.body.code,
      offset: Number.isFinite(Number(req.body.offset)) ? Number(req.body.offset) : req.body.code.length
    }, () => res.destroyed);
    res.json({ ok: true, items: Array.isArray(items) ? items : [] });
  } catch (error) {
    res.json({
      ok: true,
      items: [],
      error: error?.message || "GML completion inference failed"
    });
  }
});

app.post("/local/gml/diagnostics", async (req, res) => {
  try {
    if (typeof req.body?.code !== "string") {
      throw Object.assign(new Error("code must be a string"), { status: 400 });
    }
    const scriptName = typeof req.body?.scriptName === "string"
      ? req.body.scriptName
      : undefined;
    const relativePath = typeof req.body?.relativePath === "string"
      ? req.body.relativePath
      : undefined;
    const diagnostics = await gmlParserManager.diagnose({
      scriptName,
      relativePath,
      code: req.body.code
    }, () => res.destroyed);
    res.json({
      ok: true,
      engine: "bscotch-gml-parser",
      diagnostics
    });
  } catch (error) {
    res.json({
      ok: false,
      engine: "fallback",
      diagnostics: [],
      error: error?.message || "GML parser initialization failed"
    });
  }
});

const PARTICLE_SYSTEM_FIELDS = new Set([
  "backdropHeight", "backdropImageOpacity", "backdropImagePath", "backdropWidth",
  "backdropXOffset", "backdropYOffset", "drawOrder", "showBackdrop",
  "showBackdropImage", "xorigin", "yorigin"
]);

const PARTICLE_EMITTER_FIELDS = new Set([
  "additiveBlend", "directionIncrease", "directionMax", "directionMin", "directionWiggle",
  "distribution", "editorColour", "editorDrawShape", "emitCount", "emitDelayMax",
  "emitDelayMin", "emitDelayUnits", "emitIntervalMax", "emitIntervalMin",
  "emitIntervalUnits", "enabled", "endColour", "GMPresetName", "gravityDirection",
  "gravityForce", "headPosition", "lifetimeMax", "lifetimeMin", "linkedEmitter",
  "locked", "midColour", "mode", "name", "orientationIncrease", "orientationMax",
  "orientationMin", "orientationRelative", "orientationWiggle", "regionH", "regionW",
  "regionX", "regionY", "scaleX", "scaleY", "shape", "sizeIncrease", "sizeMax",
  "sizeMin", "sizeWiggle", "spawnOnDeathCount", "spawnOnDeathGMPreset",
  "spawnOnUpdateCount", "spawnOnUpdateGMPreset", "speedIncrease", "speedMax",
  "speedMin", "speedWiggle", "spriteAnimate", "spriteId", "spriteRandom",
  "spriteStretch", "startColour", "texture"
]);

function particleNumber(value, fieldName, minimum = null, maximum = null) {
  const number = Number(value);
  if (!Number.isFinite(number) || (minimum !== null && number < minimum) ||
      (maximum !== null && number > maximum)) {
    throw Object.assign(new Error(`${fieldName} must be a finite number${minimum !== null ? ` >= ${minimum}` : ""}${maximum !== null ? ` <= ${maximum}` : ""}`), { status: 400 });
  }
  return number;
}

function particleInteger(value, fieldName, minimum, maximum = null) {
  const number = particleNumber(value, fieldName, minimum, maximum);
  if (!Number.isInteger(number)) {
    throw Object.assign(new Error(`${fieldName} must be an integer`), { status: 400 });
  }
  return number;
}

function particleUint32(value, fieldName) {
  const number = particleInteger(value, fieldName, 0, 4294967295);
  return number >>> 0;
}

function buildParticleSystemMetadata(name, parent) {
  return normalizeGmYy("GMParticleSystem", {
    "$GMParticleSystem": "",
    "%Name": name,
    backdropHeight: 768,
    backdropImageOpacity: 0.5,
    backdropImagePath: "",
    backdropWidth: 1366,
    backdropXOffset: 0.0,
    backdropYOffset: 0.0,
    drawOrder: 0,
    emitters: [buildParticleEmitterMetadata("Emitter")],
    name,
    parent,
    resourceType: "GMParticleSystem",
    resourceVersion: "2.0",
    showBackdrop: true,
    showBackdropImage: false,
    xorigin: 0,
    yorigin: 0
  });
}

function buildParticleEmitterMetadata(name = "Emitter") {
  return normalizeGmYy("GMPSEmitter", {
    "$GMPSEmitter": "",
    "%Name": name,
    additiveBlend: false,
    directionIncrease: 0.0,
    directionMax: 100.0,
    directionMin: 80.0,
    directionWiggle: 0.0,
    distribution: 0,
    editorColour: 1090519039,
    editorDrawShape: true,
    emitCount: 1,
    emitDelayMax: 0.0,
    emitDelayMin: 0.0,
    emitDelayUnits: 0,
    emitIntervalMax: 0.0,
    emitIntervalMin: 0.0,
    emitIntervalUnits: 0,
    enabled: true,
    endColour: 4294967295,
    GMPresetName: null,
    gravityDirection: 270.0,
    gravityForce: 0.0,
    headPosition: 0.0,
    lifetimeMax: 80.0,
    lifetimeMin: 80.0,
    linkedEmitter: null,
    locked: false,
    midColour: 4294967295,
    mode: 0,
    name,
    orientationIncrease: 0.0,
    orientationMax: 0.0,
    orientationMin: 0.0,
    orientationRelative: false,
    orientationWiggle: 0.0,
    regionH: 64.0,
    regionW: 64.0,
    regionX: 0.0,
    regionY: 0.0,
    resourceType: "GMPSEmitter",
    resourceVersion: "2.0",
    scaleX: 1.0,
    scaleY: 1.0,
    shape: 0,
    sizeIncrease: 0.0,
    sizeMax: 1.0,
    sizeMin: 1.0,
    sizeWiggle: 0.0,
    spawnOnDeathCount: 1,
    spawnOnDeathGMPreset: "",
    spawnOnUpdateCount: 1,
    spawnOnUpdateGMPreset: "",
    speedIncrease: 0.0,
    speedMax: 5.0,
    speedMin: 5.0,
    speedWiggle: 0.0,
    spriteAnimate: false,
    spriteId: null,
    spriteRandom: false,
    spriteStretch: true,
    startColour: 4294967295,
    texture: 7
  });
}

function loadParticleSystem(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("particle", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Particle system "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function particleSystemListItem(name, metadata) {
  const emitters = Array.isArray(metadata?.emitters) ? metadata.emitters : [];
  return {
    name,
    path: `particles/${name}/${name}.yy`,
    folderPath: getResourceVirtualFolder(metadata),
    parent: metadata?.parent ?? null,
    emitterCount: emitters.length,
    drawOrder: metadata?.drawOrder === 1 ? 1 : 0
  };
}

function writeNewParticleSystem(name, metadata) {
  const directory = resolveExplorerResourceDir("particle", name);
  const particlesRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `particles/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  const existingDirs = fs.existsSync(particlesRoot) ? fs.readdirSync(particlesRoot) : [];
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Particle system "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(particlesRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "particle" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      particle: particleSystemListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

function applyParticleSystemPatch(metadata, patch) {
  const next = { ...metadata };
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw Object.assign(new Error("Particle system payload must be an object"), { status: 400 });
  }

  for (const field of PARTICLE_SYSTEM_FIELDS) {
    if (!Object.hasOwn(patch, field)) continue;
    if (["showBackdrop", "showBackdropImage"].includes(field)) {
      if (typeof patch[field] !== "boolean") throw Object.assign(new Error(`${field} must be a boolean`), { status: 400 });
      next[field] = patch[field];
    } else if (field === "backdropImagePath") {
      if (typeof patch[field] !== "string") throw Object.assign(new Error("backdropImagePath must be a string"), { status: 400 });
      next[field] = patch[field];
    } else if (field === "drawOrder") {
      next[field] = particleInteger(patch[field], "drawOrder", 0, 1);
    } else {
      next[field] = particleNumber(patch[field], field);
    }
  }

  if (Object.hasOwn(patch, "emitters")) {
    if (!Array.isArray(patch.emitters)) throw Object.assign(new Error("emitters must be an array"), { status: 400 });
    const existing = Array.isArray(metadata.emitters) ? metadata.emitters : [];
    const emitterName = item => item?.name ?? item?.["%Name"];
    const byName = new Map(existing.map(item => [emitterName(item), item]));
    const retainedNames = new Set(patch.emitters.map(emitterName));
    next.emitters = patch.emitters.map((emitter, index) => {
      if (!emitter || typeof emitter !== "object" || Array.isArray(emitter)) {
        throw Object.assign(new Error(`emitters[${index}] must be an object`), { status: 400 });
      }
      // Keep unknown fields attached to their emitter when reordering or
      // deleting. An in-place rename may fall back to its original slot.
      const previous = existing[index];
      const source = emitterName(previous) === emitterName(emitter) ? previous :
        byName.get(emitterName(emitter)) ?? (!retainedNames.has(emitterName(previous)) ? previous : null);
      if (source && isDeepStrictEqual(source, emitter)) return source;
      const nextEmitter = source ? { ...source } : buildParticleEmitterMetadata(`Emitter${index + 1}`);
      for (const field of PARTICLE_EMITTER_FIELDS) {
        if (!Object.hasOwn(emitter, field)) continue;
        nextEmitter[field] = emitter[field];
      }
      return normalizeParticleEmitterPatch(nextEmitter, index);
    });
  }
  return normalizeGmYy("GMParticleSystem", next);
}

function normalizeParticleEmitterPatch(emitter, index) {
  const next = { ...emitter };
  for (const [field, fallback] of [
    ["directionIncrease", 0], ["directionMax", 100], ["directionMin", 80], ["directionWiggle", 0],
    ["emitDelayMax", 0], ["emitDelayMin", 0], ["emitIntervalMax", 0], ["emitIntervalMin", 0],
    ["gravityDirection", 270], ["gravityForce", 0], ["headPosition", 0],
    ["lifetimeMax", 80], ["lifetimeMin", 80], ["orientationIncrease", 0], ["orientationMax", 0],
    ["orientationMin", 0], ["orientationWiggle", 0], ["regionH", 64], ["regionW", 64],
    ["regionX", 0], ["regionY", 0], ["scaleX", 1], ["scaleY", 1], ["sizeIncrease", 0],
    ["sizeMax", 1], ["sizeMin", 1], ["sizeWiggle", 0], ["speedIncrease", 0],
    ["speedMax", 5], ["speedMin", 5], ["speedWiggle", 0]
  ]) next[field] = particleNumber(next[field] ?? fallback, field);

  next.distribution = particleInteger(next.distribution ?? 0, "distribution", 0, 2);
  next.emitDelayUnits = particleInteger(next.emitDelayUnits ?? 0, "emitDelayUnits", 0, 1);
  next.emitIntervalUnits = particleInteger(next.emitIntervalUnits ?? 0, "emitIntervalUnits", 0, 1);
  next.mode = particleInteger(next.mode ?? 0, "mode", 0, 1);
  next.shape = particleInteger(next.shape ?? 0, "shape", 0, 3);
  next.texture = particleInteger(next.texture ?? 7, "texture", 0, 13);
  next.emitCount = particleInteger(next.emitCount ?? 1, "emitCount", 0);
  next.spawnOnDeathCount = particleInteger(next.spawnOnDeathCount ?? 1, "spawnOnDeathCount", 0);
  next.spawnOnUpdateCount = particleInteger(next.spawnOnUpdateCount ?? 1, "spawnOnUpdateCount", 0);
  next.editorColour = particleUint32(next.editorColour ?? 1090519039, "editorColour");
  next.startColour = particleUint32(next.startColour ?? 4294967295, "startColour");
  next.midColour = particleUint32(next.midColour ?? 4294967295, "midColour");
  next.endColour = particleUint32(next.endColour ?? 4294967295, "endColour");

  for (const [field, fallback] of [
    ["additiveBlend", false], ["editorDrawShape", true], ["enabled", true], ["locked", false],
    ["orientationRelative", false], ["spriteAnimate", false], ["spriteRandom", false],
    ["spriteStretch", true]
  ]) {
    if (typeof next[field] !== "boolean") {
      if (Object.hasOwn(next, field)) throw Object.assign(new Error(`${field} must be a boolean`), { status: 400 });
      next[field] = fallback;
    }
  }
  if (Object.hasOwn(next, "GMPresetName") && next.GMPresetName !== null && typeof next.GMPresetName !== "string") {
    throw Object.assign(new Error("GMPresetName must be a string or null"), { status: 400 });
  }
  if (Object.hasOwn(next, "linkedEmitter") && next.linkedEmitter !== null && typeof next.linkedEmitter !== "string") {
    throw Object.assign(new Error("linkedEmitter must be a string or null"), { status: 400 });
  }
  for (const field of ["spawnOnDeathGMPreset", "spawnOnUpdateGMPreset"]) {
    if (Object.hasOwn(next, field) && typeof next[field] !== "string") {
      throw Object.assign(new Error(`${field} must be a string`), { status: 400 });
    }
  }
  if (next.spriteId !== null && next.spriteId !== undefined) {
    if (!next.spriteId || typeof next.spriteId !== "object" ||
        typeof next.spriteId.name !== "string") {
      throw Object.assign(new Error("spriteId must be null or a sprite reference"), { status: 400 });
    }
    next.spriteId = { ...next.spriteId, name: assertResourceIdentifier(next.spriteId.name, "spriteId.name"), path: typeof next.spriteId.path === "string" ? next.spriteId.path : `sprites/${next.spriteId.name}/${next.spriteId.name}.yy` };
  } else {
    next.spriteId = null;
  }
  if (typeof next.name !== "string" || !next.name.trim()) next.name = `Emitter${index + 1}`;
  next["%Name"] = next.name;
  return normalizeGmYy("GMPSEmitter", next);
}

app.get("/local/particles", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("particles").map(({ name }) => {
      const { metadata } = loadParticleSystem(name);
      return particleSystemListItem(name, metadata);
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folders = getProjectVirtualFolders(yyp);
    res.json({
      items,
      folders,
      Folders: yyp.Folders ?? [],
      virtualFolders: folders
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/particles/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadParticleSystem(name);
    res.json({
      ok: true,
      name,
      path: `particles/${name}/${name}.yy`,
      yyPath,
      parent: metadata.parent ?? null,
      raw: metadata
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/particles", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const resolved = req.body?.folderPath !== undefined || req.body?.parent !== undefined
      ? resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "Particle Systems")
      : resolveResourceParentFolder("", "Particle Systems");
    const metadata = buildParticleSystemMetadata(name, resolved.parent);
    res.status(201).json(writeNewParticleSystem(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function renameParticleHandler(req, res) {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, yyPath: sourceYyPath, metadata } = loadParticleSystem(sourceName);
    const targetDirectory = resolveExplorerResourceDir("particle", newName);
    const targetYyPath = assertSafeProjectPath(path.join(targetDirectory, `${newName}.yy`));
    if (fs.existsSync(targetDirectory)) throw Object.assign(new Error(`Particle system "${newName}" already exists`), { status: 409 });
    const renamedMetadata = { ...metadata, "%Name": newName, name: newName };
    const result = withProjectBackup([sourceDirectory, targetDirectory], (backupRoot) => {
      fs.renameSync(sourceDirectory, targetDirectory);
      if (sourceYyPath !== targetYyPath && fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) {
        fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), targetYyPath);
      }
      writeGmYy(targetYyPath, renamedMetadata);
      removeResourceRegistrations([`particles/${sourceName}/${sourceName}.yy`]);
      gmCli.ensureResourceInYyp({ name: newName, path: `particles/${newName}/${newName}.yy`, resourceType: "particle" });
      manager.initialize();
      return {
        ok: true,
        particle: particleSystemListItem(newName, renamedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

app.post("/local/particles/rename", renameParticleHandler);
app.post("/local/particles/:name/rename", (req, res) => renameParticleHandler({
  ...req,
  body: { sourceName: req.params.name, newName: req.body?.newName }
}, res));

function duplicateParticleHandler(req, res) {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, metadata: sourceMetadata } = loadParticleSystem(sourceName);
    const targetDirectory = resolveExplorerResourceDir("particle", newName);
    if (fs.existsSync(targetDirectory)) throw Object.assign(new Error(`Particle system "${newName}" already exists`), { status: 409 });
    const duplicateMetadata = { ...sourceMetadata, "%Name": newName, name: newName };
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const result = withProjectBackup([targetDirectory, orderPath, projectFile], (backupRoot) => {
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true });
      const sourceCopyYy = path.join(targetDirectory, `${sourceName}.yy`);
      const targetYy = path.join(targetDirectory, `${newName}.yy`);
      if (sourceCopyYy !== targetYy && fs.existsSync(sourceCopyYy)) fs.renameSync(sourceCopyYy, targetYy);
      writeGmYy(targetYy, duplicateMetadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name: newName, path: `particles/${newName}/${newName}.yy`, resourceType: "particle" });
      manager.initialize();
      return {
        ok: true,
        particle: particleSystemListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });

    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

app.post("/local/particles/duplicate", duplicateParticleHandler);
app.post("/local/particles/:name/duplicate", (req, res) => duplicateParticleHandler({
  ...req,
  body: { sourceName: req.params.name, newName: req.body?.newName }
}, res));

app.put("/local/particles/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath } = loadParticleSystem(name);
    const { parent } = resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "");
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        particle: particleSystemListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/particles/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadParticleSystem(name);
    const next = applyParticleSystemPatch(metadata, req.body);
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, next);
      manager.initialize();
      return {
        ok: true,
        name,
        particle: particleSystemListItem(name, next),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/particles/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadParticleSystem(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`particles/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function buildSequenceMetadata(name, parent) {
  return {
    "$GMSequence": "v1",
    "%Name": name,
    autoRecord: true,
    backdropHeight: 768,
    backdropImageOpacity: 0.5,
    backdropImagePath: "",
    backdropWidth: 1366,
    backdropXOffset: 0.0,
    backdropYOffset: 0.0,
    events: keyframeStore("MessageEventKeyframe"),
    eventStubScript: null,
    eventToFunction: {},
    length: 60.0,
    lockOrigin: false,
    moments: keyframeStore("MomentsEventKeyframe"),
    name,
    parent,
    playback: 0,
    playbackSpeed: 60.0,
    playbackSpeedType: 0,
    resourceType: "GMSequence",
    resourceVersion: "2.0",
    seqHeight: 32.0,
    seqWidth: 32.0,
    showBackdrop: true,
    showBackdropImage: false,
    spriteId: null,
    timeUnits: 1,
    tracks: [],
    visibleRange: null,
    volume: 1.0,
    xorigin: 0,
    yorigin: 0
  };
}

function loadSequence(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("sequence", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Sequence "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function sequenceListItem(name, metadata) {
  return {
    name,
    path: `sequences/${name}/${name}.yy`,
    folderPath: getResourceVirtualFolder(metadata),
    parent: metadata?.parent ?? null,
    length: Number(metadata?.length ?? 60),
    playback: Number(metadata?.playback ?? 0),
    trackCount: Array.isArray(metadata?.tracks) ? metadata.tracks.length : 0
  };
}

function writeNewSequence(name, metadata) {
  const directory = resolveExplorerResourceDir("sequence", name);
  const sequencesRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `sequences/${name}/${name}.yy`;
  const nameKey = name.toLowerCase();
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  const existingDirs = fs.existsSync(sequencesRoot) ? fs.readdirSync(sequencesRoot) : [];
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Sequence "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(sequencesRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "sequence" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      sequence: sequenceListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

function validateSequenceTracks(tracks) {
  const invalid = () => { throw Object.assign(new Error("Invalid sequence tracks"), { status: 400 }); };
  if (!Array.isArray(tracks)) invalid();
  for (const track of tracks) {
    if (!track || typeof track !== "object" || Array.isArray(track)) invalid();
    if (track.resourceVersion !== "2.0" || !["GMGraphicTrack", "GMRealTrack", "GMColourTrack",
        "GMAudioTrack", "GMGroupTrack", "GMClipMaskTrack"].includes(track.resourceType)) continue;
    if (track.tracks != null) validateSequenceTracks(track.tracks);
    if (track.keyframes != null && (!Array.isArray(track.keyframes.Keyframes) ||
        track.keyframes.Keyframes.some(key => !key || typeof key !== "object"))) invalid();
  }
}

function applySequencePatch(metadata, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw Object.assign(new Error("Sequence payload must be an object"), { status: 400 });
  }
  if (metadata.$GMSequence && metadata.$GMSequence !== "v1") {
    throw Object.assign(new Error("이 시퀀스 버전을 무손실 편집할 수 없습니다."), { status: 409 });
  }
  const next = clonePlainGmValue(metadata);
  // The editor posts a snapshot. Never replay a stale parent or UI-only fields.
  const editable = ["length", "playback", "playbackSpeed", "playbackSpeedType", "xorigin", "yorigin",
    "backdropWidth", "backdropHeight", "showBackdrop", "tracks", "events", "moments", "volume"];
  for (const source of [patch, patch.raw]) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    for (const key of editable) {
      if (!Object.hasOwn(source, key)) continue;
      if (key === "events" || key === "moments") {
        const kind = key === "events" ? "MessageEventKeyframe" : "MomentsEventKeyframe";
        const store = source[key];
        if (store?.resourceType !== "KeyframeStore<" + kind + ">" || !Array.isArray(store.Keyframes)) {
          throw Object.assign(new Error("Invalid sequence " + key), { status: 400 });
        }
      }
      if (key === "tracks") {
        validateSequenceTracks(source.tracks);
      } else if (key === "showBackdrop") {
        if (typeof source[key] !== "boolean") throw Object.assign(new Error("Invalid showBackdrop"), { status: 400 });
      } else if (key !== "events" && key !== "moments" && !Number.isFinite(source[key])) {
        throw Object.assign(new Error("Invalid sequence " + key), { status: 400 });
      }
      next[key] = clonePlainGmValue(source[key]);
    }
  }
  next["$GMSequence"] = "v1";
  next.resourceType = "GMSequence";
  next.resourceVersion = next.resourceVersion ?? "2.0";
  if (typeof next.name === "string") next["%Name"] = next.name;
  else if (typeof next["%Name"] === "string") next.name = next["%Name"];
  return next;
}

function clonePlainGmValue(value) {
  return structuredClone(value);
}

app.get("/local/sequences", (_req, res) => {
  try {
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const items = scanExplorerResourceEntries("sequences").map(({ name }) => {
      const { metadata } = loadSequence(name);
      return sequenceListItem(name, metadata);
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folders = getProjectVirtualFolders(yyp);
    res.json({
      items,
      folders,
      Folders: yyp.Folders ?? [],
      virtualFolders: folders
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/sequences/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadSequence(name);
    res.json({
      ok: true,
      name,
      path: `sequences/${name}/${name}.yy`,
      yyPath,
      parent: metadata.parent ?? null,
      raw: metadata
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/sequences", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    const resolved = req.body?.folderPath !== undefined || req.body?.parent !== undefined
      ? resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "Sequences")
      : resolveResourceParentFolder("", "Sequences");
    const metadata = buildSequenceMetadata(name, resolved.parent);
    res.status(201).json(writeNewSequence(name, metadata));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/sequences/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath, metadata } = loadSequence(name);
    const next = applySequencePatch(metadata, req.body);
    next.name = name;
    next["%Name"] = name;
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeGmYy(yyPath, next);
      manager.initialize();
      return {
        ok: true,
        name,
        sequence: sequenceListItem(name, next),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sequences/rename", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, metadata } = loadSequence(sourceName);
    const targetDirectory = resolveExplorerResourceDir("sequence", newName);
    const targetYyPath = assertSafeProjectPath(path.join(targetDirectory, `${newName}.yy`));
    if (fs.existsSync(targetDirectory)) throw Object.assign(new Error(`Sequence "${newName}" already exists`), { status: 409 });
    const renamedMetadata = clonePlainGmValue(metadata);
    renamedMetadata["%Name"] = newName;
    renamedMetadata.name = newName;
    renamedMetadata["$GMSequence"] = "v1";
    const result = withProjectBackup([sourceDirectory, targetDirectory], (backupRoot) => {
      fs.renameSync(sourceDirectory, targetDirectory);
      if (fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) {
        fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), targetYyPath);
      }
      writeGmYy(targetYyPath, renamedMetadata);
      removeResourceRegistrations([`sequences/${sourceName}/${sourceName}.yy`]);
      gmCli.ensureResourceInYyp({ name: newName, path: `sequences/${newName}/${newName}.yy`, resourceType: "sequence" });
      manager.initialize();
      return {
        ok: true,
        sequence: sequenceListItem(newName, renamedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sequences/:name/rename", (req, res) => {
  req.body = { sourceName: req.params.name, newName: req.body?.newName };
  const sourceName = assertResourceIdentifier(req.body.sourceName, "sourceName");
  const newName = assertResourceIdentifier(req.body.newName, "newName");
  try {
    const { directory: sourceDirectory, metadata } = loadSequence(sourceName);
    const targetDirectory = resolveExplorerResourceDir("sequence", newName);
    const targetYyPath = assertSafeProjectPath(path.join(targetDirectory, `${newName}.yy`));
    if (fs.existsSync(targetDirectory)) throw Object.assign(new Error(`Sequence "${newName}" already exists`), { status: 409 });
    const renamedMetadata = clonePlainGmValue(metadata);
    renamedMetadata["%Name"] = newName;
    renamedMetadata.name = newName;
    renamedMetadata["$GMSequence"] = "v1";
    const result = withProjectBackup([sourceDirectory, targetDirectory], (backupRoot) => {
      fs.renameSync(sourceDirectory, targetDirectory);
      if (fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) {
        fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), targetYyPath);
      }
      writeGmYy(targetYyPath, renamedMetadata);
      removeResourceRegistrations([`sequences/${sourceName}/${sourceName}.yy`]);
      gmCli.ensureResourceInYyp({ name: newName, path: `sequences/${newName}/${newName}.yy`, resourceType: "sequence" });
      manager.initialize();
      return { ok: true, sequence: sequenceListItem(newName, renamedMetadata), backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sequences/duplicate", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, metadata: sourceMetadata } = loadSequence(sourceName);
    const targetDirectory = resolveExplorerResourceDir("sequence", newName);
    if (fs.existsSync(targetDirectory)) throw Object.assign(new Error(`Sequence "${newName}" already exists`), { status: 409 });
    const duplicateMetadata = clonePlainGmValue(sourceMetadata);
    duplicateMetadata["%Name"] = newName;
    duplicateMetadata.name = newName;
    duplicateMetadata["$GMSequence"] = "v1";
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const result = withProjectBackup([targetDirectory, orderPath, projectFile], (backupRoot) => {
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true });
      const targetYy = path.join(targetDirectory, `${newName}.yy`);
      if (fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) {
        fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), targetYy);
      }
      writeGmYy(targetYy, duplicateMetadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name: newName, path: `sequences/${newName}/${newName}.yy`, resourceType: "sequence" });
      manager.initialize();
      return {
        ok: true,
        sequence: sequenceListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/sequences/:name/duplicate", (req, res) => {
  try {
    req.body = { sourceName: req.params.name, newName: req.body?.newName };
    const sourceName = assertResourceIdentifier(req.body.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body.newName, "newName");
    const { directory: sourceDirectory, metadata: sourceMetadata } = loadSequence(sourceName);
    const targetDirectory = resolveExplorerResourceDir("sequence", newName);
    if (fs.existsSync(targetDirectory)) throw Object.assign(new Error(`Sequence "${newName}" already exists`), { status: 409 });
    const duplicateMetadata = clonePlainGmValue(sourceMetadata);
    duplicateMetadata["%Name"] = newName;
    duplicateMetadata.name = newName;
    duplicateMetadata["$GMSequence"] = "v1";
    const result = withProjectBackup([targetDirectory], (backupRoot) => {
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true });
      const targetYy = path.join(targetDirectory, `${newName}.yy`);
      if (fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), targetYy);
      writeGmYy(targetYy, duplicateMetadata);
      gmCli.ensureResourceInYyp({ name: newName, path: `sequences/${newName}/${newName}.yy`, resourceType: "sequence" });
      manager.initialize();
      return { ok: true, sequence: sequenceListItem(newName, duplicateMetadata), backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/sequences/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath } = loadSequence(name);
    const { parent } = resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "");
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return { ok: true, name, sequence: sequenceListItem(name, movedMetadata), backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/sequences/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadSequence(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`sequences/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function loadTimeline(name) {
  const nameValue = assertResourceIdentifier(name, "name");
  const directory = resolveExplorerResourceDir("timeline", nameValue);
  const yyPath = assertSafeProjectPath(path.join(directory, `${nameValue}.yy`));
  if (!fs.existsSync(yyPath)) {
    throw Object.assign(new Error(`Timeline "${nameValue}" not found`), { status: 404 });
  }
  return { directory, yyPath, metadata: parseGmJson(fs.readFileSync(yyPath, "utf8")) };
}

function timelineListItem(name, metadata) {
  const momentList = Array.isArray(metadata?.momentList) ? metadata.momentList : [];
  return {
    name,
    path: `timelines/${name}/${name}.yy`,
    folderPath: getResourceVirtualFolder(metadata),
    parent: metadata?.parent ?? null,
    momentCount: momentList.length
  };
}

function timelineDescription(code) {
  const firstLine = String(code || "").split(/\r?\n/, 1)[0]?.trim() || "";
  if (firstLine.startsWith("/// @description")) {
    return firstLine.slice("/// @description".length).trim();
  }
  if (firstLine.startsWith("///")) {
    return firstLine.slice(3).trim();
  }
  return "";
}

function buildTimelineMetadata(name, momentList, parent) {
  return {
    "$GMTimeline": "",
    "%Name": name,
    momentList: momentList.map((moment) => ({
      "$GMMoment": "",
      "%Name": "",
      evnt: {
        "$GMEvent": "v1",
        "%Name": "",
        collisionObjectId: null,
        eventNum: moment,
        eventType: 0,
        isDnD: false,
        name: "",
        resourceType: "GMEvent",
        resourceVersion: "2.0"
      },
      moment,
      name: "",
      resourceType: "GMMoment",
      resourceVersion: "2.0"
    })),
    name,
    parent,
    resourceType: "GMTimeline",
    resourceVersion: "2.0"
  };
}

function editTimelineMoments(metadata, name, moments, moves = []) {
  const existing = new Map((metadata.momentList ?? []).map(entry => [entry.moment, entry]));
  if (existing.size !== (metadata.momentList ?? []).length) throw new Error("중복된 타임라인 모멘트가 있어 저장할 수 없습니다.");
  if (!Array.isArray(moves)) throw Object.assign(new Error("Invalid moment moves"), { status: 400 });
  if (!moves.length && moments.length === existing.size && moments.every(entry => existing.has(entry.moment))) return metadata;
  const destinations = new Set(moments.map(entry => entry.moment));
  const moved = new Map();
  const sources = new Set();
  for (const move of moves) {
    if (!existing.has(move?.from) || !destinations.has(move.to) || sources.has(move.from) || moved.has(move.to)) {
      throw Object.assign(new Error("유효하지 않은 모멘트 번호 변경입니다."), { status: 409 });
    }
    moved.set(move.to, existing.get(move.from));
    sources.add(move.from);
  }
  const numbers = moments.map(entry => entry.moment);
  const added = buildTimelineMetadata(name, numbers, metadata.parent);
  const momentList = added.momentList.map(entry => {
    const previous = moved.get(entry.moment);
    if (!previous) return sources.has(entry.moment) ? entry : existing.get(entry.moment) ?? entry;
    return { ...previous, moment: entry.moment,
      evnt: { ...(previous.evnt ?? entry.evnt), eventNum: entry.moment } };
  });
  return { ...metadata, momentList };
}

function validateTimelineMoments(value) {
  if (!Array.isArray(value)) {
    throw Object.assign(new Error("moments must be an array"), { status: 400 });
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw Object.assign(new Error("Each moment must be an object"), { status: 400 });
    }
    const moment = Number(entry.moment);
    if (!Number.isInteger(moment) || moment < 0) {
      throw Object.assign(new Error("moment must be a non-negative integer"), { status: 400 });
    }
    if (seen.has(moment)) {
      throw Object.assign(new Error(`Duplicate moment number: ${moment}`), { status: 409 });
    }
    if (typeof entry.code !== "string") {
      throw Object.assign(new Error(`code must be a string for moment ${moment}`), { status: 400 });
    }
    seen.add(moment);
    normalized.push({ moment, code: entry.code });
  }
  normalized.sort((a, b) => a.moment - b.moment);
  return normalized;
}

app.get("/local/timelines", async (_req, res) => {
  try {
    const yyp = parseGmJson(await fs.promises.readFile(requireProjectYyp(), "utf8"));
    const items = (await readCodeList("timeline", timelineListItem)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const folders = getProjectVirtualFolders(yyp);
    res.json({
      items,
      folders,
      Folders: yyp.Folders ?? [],
      virtualFolders: folders
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.get("/local/timelines/:name", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, yyPath, metadata } = loadTimeline(name);
    const momentNumbers = (Array.isArray(metadata.momentList) ? metadata.momentList : [])
      .map((entry) => Number(entry?.moment))
      .filter((moment) => Number.isInteger(moment) && moment >= 0);
    const moments = await mapProjectReads([...new Set(momentNumbers)].sort((a, b) => a - b), async (moment) => {
      const gmlPath = assertSafeProjectPath(path.join(directory, `moment_${moment}.gml`));
      const code = await readOptionalGml(gmlPath);
      return { moment, code, description: timelineDescription(code) };
    });
    res.json({
      ok: true,
      name,
      path: `timelines/${name}/${name}.yy`,
      yyPath,
      parent: metadata.parent ?? null,
      moments,
      raw: metadata
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/timelines", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    let parent;
    if (req.body?.folderPath !== undefined || req.body?.parent !== undefined) {
      parent = resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "Timelines").parent;
    } else {
      const virtualFolders = getProjectVirtualFolders();
      const timelinesFolder = virtualFolders.find((folder) => folder.folderPath === "Timelines");
      parent = timelinesFolder
        ? getVirtualFolderParent("Timelines")
        : { name: "Timelines", path: "folders/Timelines.yy" };
    }
    const metadata = buildTimelineMetadata(name, [], parent);
    const result = writeNewTimeline(name, metadata);
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/timelines/rename", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, yyPath: sourceYyPath, metadata } = loadTimeline(sourceName);
    const targetDirectory = resolveExplorerResourceDir("timeline", newName);
    const targetYyPath = assertSafeProjectPath(path.join(targetDirectory, `${newName}.yy`));
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
    const resourcePath = `timelines/${newName}/${newName}.yy`;
    const nameKey = newName.toLowerCase();
    const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
      String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
    if (fs.existsSync(targetDirectory) ||
        yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
        order.ResourceOrderSettings?.some(isDuplicate)) {
      throw Object.assign(new Error(`Timeline "${newName}" already exists`), { status: 409 });
    }
    const result = withProjectBackup([sourceDirectory, targetDirectory], (backupRoot) => {
      fs.renameSync(sourceDirectory, targetDirectory);
      const renamedYyPath = path.join(targetDirectory, `${newName}.yy`);
      if (sourceYyPath !== targetYyPath && fs.existsSync(path.join(targetDirectory, `${sourceName}.yy`))) {
        fs.renameSync(path.join(targetDirectory, `${sourceName}.yy`), renamedYyPath);
      }
      const renamedMetadata = {
        ...metadata,
        "%Name": newName,
        name: newName
      };
      writeGmYy(renamedYyPath, renamedMetadata);
      removeResourceRegistrations([`timelines/${sourceName}/${sourceName}.yy`]);
      gmCli.ensureResourceInYyp({ name: newName, path: resourcePath, resourceType: "timeline" });
      manager.initialize();
      return {
        ok: true,
        timeline: timelineListItem(newName, renamedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/timelines/duplicate", (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory: sourceDirectory, metadata: sourceMetadata } = loadTimeline(sourceName);
    const targetDirectory = resolveExplorerResourceDir("timeline", newName);
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
    const resourcePath = `timelines/${newName}/${newName}.yy`;
    const nameKey = newName.toLowerCase();
    const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
      String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
    if (fs.existsSync(targetDirectory) ||
        yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
        order.ResourceOrderSettings?.some(isDuplicate)) {
      throw Object.assign(new Error(`Timeline "${newName}" already exists`), { status: 409 });
    }
    const duplicateMetadata = {
      ...sourceMetadata,
      "%Name": newName,
      name: newName
    };
    const result = withProjectBackup([targetDirectory, orderPath, projectFile], (backupRoot) => {
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true });
      const sourceCopyYy = path.join(targetDirectory, `${sourceName}.yy`);
      const targetYy = path.join(targetDirectory, `${newName}.yy`);
      if (sourceCopyYy !== targetYy && fs.existsSync(sourceCopyYy)) {
        fs.renameSync(sourceCopyYy, targetYy);
      }
      writeGmYy(targetYy, duplicateMetadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name: newName, path: resourcePath, resourceType: "timeline" });
      manager.initialize();
      return {
        ok: true,
        timeline: timelineListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.put("/local/timelines/:name/parent", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { yyPath } = loadTimeline(name);
    const { parent } = resolveResourceParentFolder(req.body?.folderPath ?? req.body?.parent, "");
    const result = withProjectBackup([yyPath], (backupRoot) => {
      writeYyWithParent(yyPath, parent);
      manager.initialize();
      const movedMetadata = parseGmJson(fs.readFileSync(yyPath, "utf8"));
      return {
        ok: true,
        name,
        timeline: timelineListItem(name, movedMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.put("/local/timelines/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory, yyPath, metadata } = loadTimeline(name);
    const moments = validateTimelineMoments(req.body?.moments);
    if (req.body?.expectedMoments !== undefined &&
        JSON.stringify(validateTimelineMoments(req.body.expectedMoments)) !== JSON.stringify(readTimelineMoments(name))) {
      throw Object.assign(new Error("다른 편집기에서 타임라인을 변경했습니다. 초안을 확인해 주세요."), { status: 409 });
    }
    const momentNumbers = new Set(moments.map((entry) => entry.moment));
    const momentMetadata = editTimelineMoments(metadata, name, moments, req.body?.moves);
    const result = withProjectBackup([directory], (backupRoot) => {
      writeGmYy(yyPath, momentMetadata);
      for (const entry of moments) {
        fs.writeFileSync(
          assertSafeProjectPath(path.join(directory, `moment_${entry.moment}.gml`)),
          entry.code,
          "utf8"
        );
      }
      for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        const match = /^moment_(\d+)\.gml$/.exec(file.name);
        if (!match) continue;
        const moment = Number(match[1]);
        if (!momentNumbers.has(moment)) {
          fs.rmSync(assertSafeProjectPath(path.join(directory, file.name)), { force: true });
        }
      }
      manager.initialize();
      const detailMoments = moments.map((entry) => ({
        moment: entry.moment,
        code: entry.code,
        description: timelineDescription(entry.code)
      }));
      return {
        ok: true,
        name,
        moments: detailMoments,
        timeline: timelineListItem(name, momentMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.delete("/local/timelines/:name", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const { directory } = loadTimeline(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`timelines/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return {
        ok: true,
        name,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

const timelineAiSnapshots = new Map();
const timelineSymbolCaches = new Map();

function readTimelineMoments(name) {
  const { directory, metadata } = loadTimeline(name);
  const numbers = (Array.isArray(metadata?.momentList) ? metadata.momentList : [])
    .map((entry) => Number(entry?.moment))
    .filter((moment) => Number.isInteger(moment) && moment >= 0);
  return [...new Set(numbers)].sort((a, b) => a - b).map((moment) => {
    const gmlPath = assertSafeProjectPath(path.join(directory, `moment_${moment}.gml`));
    return {
      moment,
      code: fs.existsSync(gmlPath) ? fs.readFileSync(gmlPath, "utf8") : ""
    };
  });
}

function withTimelineDescription(code, description) {
  const source = String(code || "");
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const firstLine = String(lines[0] || "").trim();
  const nextDescription = String(description || "").trim();
  if (firstLine.startsWith("///")) {
    if (!nextDescription) return lines.slice(1).join(newline);
    lines[0] = `/// @description ${nextDescription}`;
    return lines.join(newline);
  }
  if (!nextDescription) return source;
  return `/// @description ${nextDescription}${newline}${source}`;
}

function validateTimelineAiChanges(existingMoments, rawChanges) {
  if (!Array.isArray(rawChanges) || rawChanges.length > 30) {
    throw Object.assign(new Error("changes must contain 1-30 items"), { status: 400 });
  }
  if (!rawChanges.length) throw Object.assign(new Error("changes must contain at least one change"), { status: 400 });

  let merged = existingMoments.map((entry) => ({
    moment: entry.moment,
    code: typeof entry.code === "string" ? entry.code : ""
  }));
  const origins = new Map(existingMoments.map(entry => [entry.moment, entry.moment]));
  const normalized = [];
  for (const raw of rawChanges) {
    const action = ["create", "update", "delete", "move"].includes(raw?.action) ? raw.action : null;
    const moment = Number(raw?.moment);
    if (!action || !Number.isInteger(moment) || moment < 0) {
      throw Object.assign(new Error("Invalid AI timeline change"), { status: 400 });
    }

    if (action === "move") {
      const newMoment = Number(raw?.newMoment);
      if (!Number.isInteger(newMoment) || newMoment < 0) {
        throw Object.assign(new Error("move requires a non-negative integer newMoment"), { status: 400 });
      }
      const sourceIndex = merged.findIndex((entry) => entry.moment === moment);
      if (sourceIndex < 0) throw Object.assign(new Error(`Moment ${moment} not found`), { status: 404 });
      if (newMoment !== moment && merged.some((entry) => entry.moment === newMoment)) {
        throw Object.assign(new Error(`Duplicate moment number: ${newMoment}`), { status: 409 });
      }
      const source = merged[sourceIndex];
      let code = typeof raw.code === "string" ? raw.code : source.code;
      if (typeof raw.description === "string") code = withTimelineDescription(code, raw.description);
      merged.splice(sourceIndex, 1);
      merged.push({ moment: newMoment, code });
      if (origins.has(moment) && moment !== newMoment) {
        origins.set(newMoment, origins.get(moment));
        origins.delete(moment);
      }
    } else if (action === "delete") {
      origins.delete(moment);
      const sourceIndex = merged.findIndex((entry) => entry.moment === moment);
      if (sourceIndex >= 0) merged.splice(sourceIndex, 1);
    } else if (action === "create") {
      if (merged.some((entry) => entry.moment === moment)) {
        throw Object.assign(new Error(`Duplicate moment number: ${moment}`), { status: 409 });
      }
      let code = typeof raw.code === "string" ? raw.code : "";
      if (typeof raw.description === "string") code = withTimelineDescription(code, raw.description);
      merged.push({ moment, code });
    } else {
      const sourceIndex = merged.findIndex((entry) => entry.moment === moment);
      if (sourceIndex < 0) throw Object.assign(new Error(`Moment ${moment} not found`), { status: 404 });
      let code = typeof raw.code === "string" ? raw.code : merged[sourceIndex].code;
      if (typeof raw.description === "string") code = withTimelineDescription(code, raw.description);
      merged[sourceIndex] = { moment, code };
    }
    normalized.push({
      action,
      moment,
      newMoment: action === "move" ? Number(raw.newMoment) : undefined,
      description: typeof raw.description === "string" ? raw.description : undefined,
      code: typeof raw.code === "string" ? raw.code : undefined,
      summary: typeof raw.summary === "string" ? raw.summary.slice(0, 1000)
        : typeof raw.reason === "string" ? raw.reason.slice(0, 1000) : "",
      reason: typeof raw.reason === "string" ? raw.reason.slice(0, 1000)
        : typeof raw.summary === "string" ? raw.summary.slice(0, 1000) : ""
    });
  }

  merged = merged.sort((left, right) => left.moment - right.moment);
  const seen = new Set();
  for (const entry of merged) {
    if (seen.has(entry.moment)) throw Object.assign(new Error(`Duplicate moment number: ${entry.moment}`), { status: 409 });
    seen.add(entry.moment);
  }
  const moves = [...origins].filter(([to, from]) => to !== from).map(([to, from]) => ({ from, to }));
  return { normalized, merged, moves };
}

function snapshotTimelineFiles(directory) {
  const files = [];
  if (!fs.existsSync(directory)) return files;
  for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!file.isFile() || !/^moment_(\d+)\.gml$/.test(file.name)) continue;
    const gmlPath = assertSafeProjectPath(path.join(directory, file.name));
    files.push({
      fileName: file.name,
      relativePath: path.relative(projectRoot, gmlPath).replace(/\\/g, "/"),
      existed: true,
      code: fs.readFileSync(gmlPath, "utf8")
    });
  }
  return files;
}

app.post("/local/timelines/:name/analyze-order", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const supplied = Array.isArray(req.body?.moments) ? req.body.moments : null;
    const moments = supplied
      ? supplied.map((entry) => ({
          moment: Number(entry?.moment),
          code: typeof entry?.code === "string" ? entry.code : ""
        }))
      : readTimelineMoments(name);
    let cache = timelineSymbolCaches.get(name);
    if (!(cache instanceof Map)) {
      cache = createTimelineSymbolCache();
      timelineSymbolCaches.set(name, cache);
    }
    res.json({
      ok: true,
      warnings: analyzeTimelineOrder(moments, cache)
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/timelines/:name/ai/generate", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) throw Object.assign(new Error("prompt is required"), { status: 400 });
    const connection = geminiConnection(req);

    const { directory } = loadTimeline(name);
    const moments = readTimelineMoments(name);
    let cache = timelineSymbolCaches.get(name);
    if (!(cache instanceof Map)) {
      cache = createTimelineSymbolCache();
      timelineSymbolCaches.set(name, cache);
    }
    const activeMoment = Number(req.body?.activeMoment);
    const sortedIndex = Number.isInteger(activeMoment)
      ? moments.findIndex((entry) => entry.moment === activeMoment)
      : -1;
    const totalCodeLength = moments.reduce((total, entry) => total + String(entry.code || "").length, 0);
    const includeAllCode = moments.length <= 25 && totalCodeLength <= 16000;

    const outline = moments.map((entry) => {
      const symbols = extractMomentSymbols(entry.code, cache, entry.moment);
      return {
        moment: entry.moment,
        description: timelineDescription(entry.code),
        defines: symbols.defines.map((item) => item.name),
        reads: symbols.reads.map((item) => item.name),
        lineCount: String(entry.code || "").split(/\r\n|\r|\n/).length
      };
    });

    const promptMomentNumbers = new Set();
    const promptPatterns = [
      /\b(?:moment|m)\s*[:#]?\s*(\d+)\b/gi,
      /\b스텝\s*[:#]?\s*(\d+)\b/g,
      /\b(\d+)\s*(?:스텝|step)\b/gi
    ];
    for (const pattern of promptPatterns) {
      for (const match of prompt.matchAll(pattern)) {
        const number = Number(match[1]);
        if (Number.isInteger(number) && number >= 0) promptMomentNumbers.add(number);
      }
    }

    const activeSymbols = sortedIndex >= 0
      ? extractMomentSymbols(moments[sortedIndex]?.code || "", cache, moments[sortedIndex]?.moment)
      : null;
    const activeSharedNames = new Set([
      ...(activeSymbols?.defines || []).map((item) => item.name),
      ...(activeSymbols?.reads || []).map((item) => item.name)
    ]);

    const codeMoments = includeAllCode
      ? moments
      : moments.filter((entry, index) => {
          if (sortedIndex >= 0 && index >= sortedIndex - 3 && index <= sortedIndex + 3) return true;
          if (promptMomentNumbers.has(entry.moment)) return true;
          if (activeSharedNames.size === 0) return false;
          const symbols = extractMomentSymbols(entry.code, cache, entry.moment);
          return [...symbols.defines, ...symbols.reads].some((item) => activeSharedNames.has(item.name));
        });
    const codeContext = codeMoments.map((entry) =>
      `Moment ${entry.moment} (${timelineDescription(entry.code) || "description 없음"}):\n${entry.code || "(empty)"}`
    ).join("\n\n");

    const symbols = await buildGmlProjectSymbols(false);
    const symbolSummary = summarizeGmlProjectSymbols(symbols);
    const projectResourceSummary = [
      `objects: ${symbolSummary.objects.join(", ") || "(none)"}`,
      `sprites/assets: ${symbolSummary.assets.join(", ") || "(none)"}`,
      `scripts/functions: ${symbolSummary.functions.join(", ") || "(none)"}`
    ].join("\n");

    const systemPrompt = `You are a GameMaker 2024.x timeline GML editor.
Return strict JSON only. No markdown fences.
Response shape:
{"explanation":"Korean explanation","changes":[{"action":"create|update|delete|move","moment":0,"newMoment":10,"description":"short description","code":"complete GML code","reason":"one-line reason"}]}

Rules:
1. Use create/update/delete/move only.
2. move requires newMoment and may omit code to preserve existing code.
3. update/delete/code must target the exact moment.
4. update and create code must be complete GML files.
5. Keep GameMaker 2024.x GML syntax and preserve existing variable names.
6. Initialize variables before using them in earlier moments.
7. Return at most 30 focused changes.
8. Only include a description field when it should visibly update the moment description.`;

    const contextParts = [
      `timelineName: ${name}`,
      `activeMoment: ${Number.isInteger(activeMoment) ? activeMoment : "(none)"}`,
      `request: ${prompt}`,
      `TIMELINE OUTLINE:\n${JSON.stringify(outline)}`,
      `ADJACENT OR FULL GML CONTEXT:\n${codeContext || "(no moments)"}`,
      `PROJECT RESOURCE SUMMARY:\n${projectResourceSummary}`,
      ...(Array.isArray(req.body?.history)
        ? [`HISTORY:\n${req.body.history.filter((item) => item && typeof item.content === "string")
            .slice(-12).map((item) => `${String(item.role || "user").toUpperCase()}:\n${item.content.slice(0, 8000)}`).join("\n\n")}`]
        : []),
      "Return only JSON."
    ];
    const model = normalizeGeminiCodeModel(req.body?.model);
    const thinkingLevel = normalizeGeminiThinkingLevel(req.body?.thinkingLevel);
    const generationConfig = {
      responseMimeType: "application/json",
      maxOutputTokens: 8192,
      thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() }
    };

    let geminiResult;
    try {
      geminiResult = await callGeminiGenerateContentWithUsage({
        env: process.env,

        userKey: getGeminiUsageUserKey(req),
        feature: "timeline_agent",
        ...connection,
        model,
        systemPrompt,
        userPrompt: contextParts.join("\n\n"),
        generationConfig,
        timeoutMs: 60_000
      });
    } catch (error) {
      throw error;
    }

    const data = geminiResult.data;
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    if (!text) throw Object.assign(new Error("Gemini returned an empty timeline generation response"), { status: 502 });
    let generated;
    try {
      generated = extractJsonObject(text);
    } catch {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      if (start < 0 || end <= start) throw Object.assign(new Error("Gemini returned invalid timeline change JSON"), { status: 502 });
      generated = extractJsonObject(text.slice(start, end + 1));
    }

    const generatedRawChanges = (Array.isArray(generated.changes) ? generated.changes : [])
      .slice(0, 30)
      .filter((raw) => {
        const action = raw?.action;
        const moment = Number(raw?.moment);
        if (!["create", "update", "delete", "move"].includes(action)) return false;
        if (!Number.isInteger(moment) || moment < 0) return false;
        if (action === "move" && (!Number.isInteger(Number(raw?.newMoment)) || Number(raw?.newMoment) < 0)) return false;
        return true;
      });
    const { normalized, merged } = validateTimelineAiChanges(moments, generatedRawChanges);

    const changes = [];
    for (const change of normalized) {
      const existing = moments.find((entry) => entry.moment === change.moment);
      const targetMoment = change.action === "move" ? change.newMoment : change.moment;
      const mergedEntry = merged.find((entry) => entry.moment === targetMoment);
      const code = change.action === "delete"
        ? ""
        : typeof change.code === "string"
          ? change.code
          : mergedEntry?.code ?? existing?.code ?? "";
      let diagnostics = [];
      if (change.action !== "delete" && code) {
        try {
          diagnostics = await gmlParserManager.diagnose({
            scriptName: name,
            relativePath: `timelines/${name}/moment_${targetMoment}.gml`,
            code
          });
        } catch {}
      }
      changes.push({
        ...change,
        code,
        previousCode: existing?.code || "",
        diagnostics: Array.isArray(diagnostics)
          ? diagnostics.slice(0, 20).map((diagnostic) => ({ ...diagnostic, moment: targetMoment }))
          : [],
        diagnosticCount: Array.isArray(diagnostics) ? diagnostics.length : 0
      });
    }

    const virtualDiagnostics = [];
    for (const entry of merged) {
      if (!entry.code) continue;
      try {
        const diagnostics = await gmlParserManager.diagnose({
          scriptName: name,
          relativePath: `timelines/${name}/moment_${entry.moment}.gml`,
          code: entry.code
        });
        for (const diagnostic of diagnostics) {
          virtualDiagnostics.push({ ...diagnostic, moment: entry.moment });
        }
      } catch {}
    }

    const orderWarnings = analyzeTimelineOrder(merged, cache);
    res.json({
      ok: true,
      summary: typeof generated.summary === "string"
        ? generated.summary
        : typeof generated.explanation === "string"
          ? generated.explanation
          : "타임라인 변경안을 생성했습니다.",
      explanation: typeof generated.explanation === "string" ? generated.explanation
        : typeof generated.summary === "string" ? generated.summary : "타임라인 변경안을 생성했습니다.",
      changes,
      diagnostics: virtualDiagnostics.length
        ? virtualDiagnostics.slice(0, 100)
        : changes.flatMap((change) => (change.diagnostics || []).map((diagnostic) => ({
            ...diagnostic,
            moment: change.action === "move" ? change.newMoment ?? change.moment : change.moment
          }))),
      orderWarnings
    });
  } catch (error) {
    sendGeminiRouteError(res, error, "Timeline AI generation failed");
  }
});

app.post("/local/timelines/:name/ai/apply", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const existingMoments = readTimelineMoments(name);
    const { normalized, merged, moves } = validateTimelineAiChanges(
      existingMoments,
      Array.isArray(req.body?.changes) ? req.body.changes : []
    );
    const { directory, yyPath, metadata } = loadTimeline(name);
    const snapshotId = randomUUID();
    const yyText = fs.readFileSync(yyPath, "utf8");
    const files = snapshotTimelineFiles(directory);
    const rollbackSnapshot = {
      snapshotId,
      yyText,
      yyRelativePath: `timelines/${name}/${name}.yy`,
      files
    };
    timelineAiSnapshots.set(snapshotId, rollbackSnapshot);
    if (timelineAiSnapshots.size > 20) {
      const oldest = timelineAiSnapshots.keys().next().value;
      if (oldest) timelineAiSnapshots.delete(oldest);
    }

    const momentMetadata = editTimelineMoments(metadata, name, merged, moves);
    const affectedPaths = [directory, yyPath];
    const result = withProjectBackup(affectedPaths, (backupRoot) => {
      writeGmYy(yyPath, momentMetadata);
      for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
        if (file.isFile() && /^moment_\d+\.gml$/.test(file.name)) {
          fs.rmSync(assertSafeProjectPath(path.join(directory, file.name)), { force: true });
        }
      }
      for (const entry of merged) {
        fs.writeFileSync(
          assertSafeProjectPath(path.join(directory, `moment_${entry.moment}.gml`)),
          entry.code,
          "utf8"
        );
      }
      manager.initialize();
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });

    const detailMoments = merged.map((entry) => ({
      moment: entry.moment,
      code: entry.code,
      description: timelineDescription(entry.code)
    }));
    timelineSymbolCaches.delete(name);
    const orderWarnings = analyzeTimelineOrder(detailMoments, createTimelineSymbolCache());
    res.json({
      ok: true,
      snapshotId,
      rollbackSnapshot,
      moments: detailMoments,
      timeline: timelineListItem(name, momentMetadata),
      orderWarnings,
      ...result
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Timeline AI apply failed" });
  }
});

app.post("/local/timelines/:name/ai/rollback", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.params.name, "name");
    const snapshotId = typeof req.body?.snapshotId === "string"
      ? req.body.snapshotId
      : typeof req.body?.rollbackSnapshot?.snapshotId === "string"
        ? req.body.rollbackSnapshot.snapshotId
        : "";
    const snapshot = snapshotId ? timelineAiSnapshots.get(snapshotId) : null;
    if (!snapshot || typeof snapshot.yyText !== "string" || !Array.isArray(snapshot.files)) {
      throw Object.assign(new Error("Rollback snapshot not found"), { status: 404 });
    }
    if (snapshot.timelineName && snapshot.timelineName !== name) {
      throw Object.assign(new Error("Rollback snapshot does not match timeline"), { status: 400 });
    }
    const { directory, yyPath } = loadTimeline(name);
    const validatedFiles = [];
    for (const file of snapshot.files) {
      if (typeof file?.fileName !== "string") continue;
      if (!/^moment_\d+\.gml$/.test(file.fileName)) {
        throw Object.assign(new Error(`Invalid timeline moment fileName in snapshot: ${file.fileName}`), { status: 400 });
      }
      const momentPath = assertSafeProjectPath(path.join(directory, file.fileName));
      validatedFiles.push({ ...file, momentPath });
    }
    const restorationPaths = [directory, yyPath];
    const result = withProjectBackup(restorationPaths, (backupRoot) => {
      writeFileAtomicSync(yyPath, snapshot.yyText);
      for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
        if (file.isFile() && /^moment_\d+\.gml$/.test(file.name)) {
          fs.rmSync(assertSafeProjectPath(path.join(directory, file.name)), { force: true });
        }
      }
      for (const file of validatedFiles) {
        writeFileAtomicSync(file.momentPath, typeof file.code === "string" ? file.code : "");
      }
      manager.initialize();
      return { backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    timelineSymbolCaches.delete(name);
    if (snapshotId) timelineAiSnapshots.delete(snapshotId);
    const restoredMoments = readTimelineMoments(name);
    const orderWarnings = analyzeTimelineOrder(restoredMoments, createTimelineSymbolCache());
    res.json({
      ok: true,
      snapshotId: snapshotId || snapshot.snapshotId || null,
      moments: restoredMoments,
      timeline: timelineListItem(name, parseGmJson(fs.readFileSync(yyPath, "utf8"))),
      orderWarnings,
      ...result
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Timeline AI rollback failed" });
  }
});

function writeNewTimeline(name, metadata) {
  const directory = resolveExplorerResourceDir("timeline", name);
  const timelinesRoot = path.dirname(directory);
  const projectFile = requireProjectYyp();
  const orderPath = getProjectResourceOrderPath(projectFile);
  const nameKey = name.toLowerCase();
  const existingDirs = fs.existsSync(timelinesRoot) ? fs.readdirSync(timelinesRoot) : [];
  const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
  const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
  const resourcePath = `timelines/${name}/${name}.yy`;
  const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
    String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
  if (existingDirs.some((entry) => entry.toLowerCase() === nameKey) ||
      yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
      order.ResourceOrderSettings?.some(isDuplicate)) {
    throw Object.assign(new Error(`Timeline "${name}" already exists`), { status: 409 });
  }
  return withProjectBackup([directory, orderPath], (backupRoot) => {
    fs.mkdirSync(timelinesRoot, { recursive: true });
    fs.mkdirSync(directory);
    try {
      writeGmYy(path.join(directory, `${name}.yy`), metadata);
      initializeResourceOrder(orderPath, yyp);
      gmCli.ensureResourceInYyp({ name, path: resourcePath, resourceType: "timeline" });
      manager.initialize();
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      timeline: timelineListItem(name, metadata),
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

controllers.routes.post("/local/scripts/create", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name);
    const folderPath = normalizeVirtualFolderPath(req.body?.folderPath);
    if (folderPath && !getProjectVirtualFolders().some((folder) => folder.folderPath === folderPath)) {
      return res.status(404).json({ error: "Folder not found" });
    }
    const existingScript = scanExplorerResourceEntries("scripts")[0];
    const template = existingScript ? loadScript(existingScript.name).metadata : {};
    const yyp = parseGmJson(fs.readFileSync(requireProjectYyp(), "utf8"));
    const metadata = {
      "$GMScript": template["$GMScript"] ?? "v1",
      "%Name": name,
      isCompatibility: false,
      isDnD: false,
      name,
      parent: folderPath ? getVirtualFolderParent(folderPath) : getProjectRootParent(),
      resourceType: "GMScript",
      resourceVersion: template.resourceVersion ?? yyp.resourceVersion ?? yyp["$GMProject"] ?? "2.0"
    };
    const result = writeNewScript(name, metadata);
    invalidateGmlIndex();
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.post("/local/scripts/duplicate", async (req, res) => {
  try {
    const sourceName = assertResourceIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertResourceIdentifier(req.body?.newName, "newName");
    const { directory, metadata } = loadScript(sourceName);
    const sourceYy = assertSafeProjectPath(path.join(directory, `${sourceName}.yy`));
    const sourceGml = assertSafeProjectPath(path.join(directory, `${sourceName}.gml`));
    if (!fs.existsSync(sourceGml)) {
      throw Object.assign(new Error(`Missing script source: ${sourceName}.gml`), { status: 404 });
    }
    const targetDir = resolveExplorerResourceDir("script", newName);
    const projectFile = requireProjectYyp();
    const orderPath = getProjectResourceOrderPath(projectFile);
    const yyp = parseGmJson(fs.readFileSync(projectFile, "utf8"));
    const order = fs.existsSync(orderPath) ? parseGmJson(fs.readFileSync(orderPath, "utf8")) : {};
    const resourcePath = `scripts/${newName}/${newName}.yy`;
    const nameKey = newName.toLowerCase();
    const isDuplicate = (entry) => String(entry?.name || "").toLowerCase() === nameKey ||
      String(entry?.path || "").replace(/\\/g, "/").toLowerCase() === resourcePath.toLowerCase();
    if (fs.existsSync(targetDir) ||
        yyp.resources?.some((entry) => isDuplicate(entry.id)) ||
        order.ResourceOrderSettings?.some(isDuplicate)) {
      throw Object.assign(new Error(`Script "${newName}" already exists`), { status: 409 });
    }
    const duplicateMetadata = { ...metadata, "%Name": newName, name: newName };
    const result = withProjectBackup([targetDir, orderPath], (backupRoot) => {
      fs.mkdirSync(targetDir);
      try {
        fs.copyFileSync(sourceYy, path.join(targetDir, `${newName}.yy`));
        fs.writeFileSync(path.join(targetDir, `${newName}.yy`), `${JSON.stringify(duplicateMetadata, null, 2)}\n`, "utf8");
        fs.copyFileSync(sourceGml, path.join(targetDir, `${newName}.gml`));
        initializeResourceOrder(orderPath, yyp);
        gmCli.ensureResourceInYyp({ name: newName, path: resourcePath, resourceType: "script" });
        manager.initialize();
      } catch (error) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        throw error;
      }
      return {
        ok: true,
        script: scriptListItem(newName, duplicateMetadata),
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    invalidateGmlIndex();
    res.status(201).json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/scripts/delete", async (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name);
    const { directory } = loadScript(name);
    const result = withProjectBackup([directory], (backupRoot) => {
      removeResourceRegistrations([`scripts/${name}/${name}.yy`]);
      fs.rmSync(directory, { recursive: true, force: true });
      manager.initialize();
      return { ok: true, name, backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/") };
    });
    invalidateGmlIndex();
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get("/local/scripts/detail", async (req, res) => {
  try {
    const name = assertResourceIdentifier(String(req.query.name || ""), "name");
    const { directory, metadata } = loadScript(name);
    const gmlPath = assertSafeProjectPath(path.join(directory, `${name}.gml`));
    const yyPath = assertSafeProjectPath(path.join(directory, `${name}.yy`));
    if (!fs.existsSync(gmlPath) || !fs.existsSync(yyPath)) {
      throw Object.assign(new Error("Missing script source"), { status: 404 });
    }
    res.json({
      ok: true,
      name,
      code: await fs.promises.readFile(gmlPath, "utf8"),
      isCompatibility: metadata.isCompatibility === true,
      isDnD: metadata.isDnD === true
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/scripts/save", (req, res) => {
  try {
    const name = assertResourceIdentifier(req.body?.name, "name");
    if (typeof req.body?.code !== "string") {
      throw Object.assign(new Error("code must be a string"), { status: 400 });
    }
    const { directory } = loadScript(name);
    const gmlPath = assertSafeProjectPath(path.join(directory, `${name}.gml`));
    if (!fs.existsSync(gmlPath)) {
      throw Object.assign(new Error("Missing script source"), { status: 404 });
    }
    checkSource(gmlPath, req.body.expected, req.body.code);
    const result = withProjectBackup([gmlPath], (backupRoot) => {
      writeTextAtomicSync(gmlPath, req.body.code);
      return {
        ok: true,
        name,
        backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
      };
    });
    const relativePath = `scripts/${name}/${name}.gml`;
    invalidateGmlIndex([relativePath]);
    manager.updateFileCache(relativePath);
    scheduleProjectBroadcast();
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

controllers.routes.post("/local/sprites/create", (req, res) => {
  try {
    const name = assertSpriteIdentifier(req.body?.name, "name");
    const width = req.body?.width === undefined ? 32 : Number(req.body.width);
    const height = req.body?.height === undefined ? 32 : Number(req.body.height);
    if (!Number.isInteger(width) || width < 1 || width > 2048 ||
      !Number.isInteger(height) || height < 1 || height > 2048) {
      return res.status(400).json({ error: "width and height must be integers from 1 to 2048" });
    }
    if (spriteExists(name)) {
      return res.status(409).json({ error: `Sprite "${name}" already exists` });
    }

    const folderPath = normalizeSpriteFolder(req.body?.folderPath);
    const spriteDir = resolveSafeSpriteDir(name);
    fs.mkdirSync(path.join(spriteDir, "layers"), { recursive: true });

    const created = createSpriteMetadata(name, width, height, folderPath);
    fs.writeFileSync(path.join(spriteDir, `${created.frameId}.png`), createTransparentPng(width, height));
    writeGmYy(path.join(spriteDir, `${name}.yy`), created.metadata);
    syncSpriteLayerFiles(spriteDir, created.metadata);

    gmCli.ensureResourceInYyp({
      name,
      path: `sprites/${name}/${name}.yy`,
      resourceType: "sprite"
    });
    spriteMetadataCache.delete(path.resolve(spriteDir, `${name}.yy`));
    invalidateGmlProjectSymbols();

    res.status(201).json({
      ok: true,
      sprite: {
        name,
        path: `sprites/${name}/${name}.yy`,
        width,
        height,
        folderPath
      }
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to create sprite" });
  }
});

app.post("/local/sprites/duplicate", (req, res) => {
  try {
    const sourceName = assertSpriteIdentifier(req.body?.sourceName, "sourceName");
    const newName = assertSpriteIdentifier(req.body?.newName, "newName");
    const resolvedSource = resolveExistingSpriteSource(sourceName);
    if (!resolvedSource) {
      return res.status(404).json({
        error: `원본 스프라이트를 찾을 수 없습니다: sprites/${sourceName}/${sourceName}.yy`
      });
    }
    const sourceDir = resolvedSource.sourceDir;
    const sourceYy = resolvedSource.sourceYy;
    const sourceDirectoryName = resolvedSource.directoryName;
    if (spriteExists(newName)) {
      return res.status(409).json({ error: `Sprite "${newName}" already exists` });
    }

    const targetDir = resolveSafeSpriteDir(newName);
    fs.cpSync(sourceDir, targetDir, { recursive: true, errorOnExist: true });

    const sourceMetadata = parseGmJson(fs.readFileSync(sourceYy, "utf8"));
    const frameIds = (Array.isArray(sourceMetadata.frames) ? sourceMetadata.frames : [])
      .map((frame) => frame?.["%Name"] ?? frame?.name)
      .filter((id) => typeof id === "string" && id.length > 0);
    const layerIds = (Array.isArray(sourceMetadata.layers) ? sourceMetadata.layers : [])
      .map((layer) => layer?.["%Name"] ?? layer?.name)
      .filter((id) => typeof id === "string" && id.length > 0);
    const replacements = new Map();
    for (const frameId of [...new Set(frameIds)]) replacements.set(frameId, randomUUID());
    for (const layerId of [...new Set(layerIds)]) replacements.set(layerId, randomUUID());

    for (const [oldFrameId, newFrameId] of replacements) {
      if (!frameIds.includes(oldFrameId)) continue;
      const oldPng = path.join(targetDir, `${oldFrameId}.png`);
      const newPng = path.join(targetDir, `${newFrameId}.png`);
      if (fs.existsSync(oldPng)) fs.renameSync(oldPng, newPng);

      const oldLayerDir = path.join(targetDir, "layers", oldFrameId);
      const newLayerDir = path.join(targetDir, "layers", newFrameId);
      if (fs.existsSync(oldLayerDir)) {
        fs.renameSync(oldLayerDir, newLayerDir);
        for (const layerId of [...new Set(layerIds)]) {
          const newLayerId = replacements.get(layerId);
          if (!newLayerId) continue;
          const oldLayerPng = path.join(newLayerDir, `${layerId}.png`);
          const newLayerPng = path.join(newLayerDir, `${newLayerId}.png`);
          if (fs.existsSync(oldLayerPng)) fs.renameSync(oldLayerPng, newLayerPng);
        }
      }
    }

    const copiedYy = path.join(targetDir, path.basename(sourceYy));
    const targetYy = path.join(targetDir, `${newName}.yy`);
    let duplicateMetadata = replaceSpriteReferences(
      parseGmJson(fs.readFileSync(copiedYy, "utf8")),
      replacements,
      sourceName,
      newName
    );
    if (sourceDirectoryName !== sourceName) {
      duplicateMetadata = replaceSpriteReferences(
        duplicateMetadata,
        replacements,
        sourceDirectoryName,
        newName
      );
    }
    duplicateMetadata["%Name"] = newName;
    duplicateMetadata.name = newName;
    if (duplicateMetadata.sequence) {
      duplicateMetadata.sequence["%Name"] = newName;
      duplicateMetadata.sequence.name = newName;
    }
    fs.writeFileSync(targetYy, `${JSON.stringify(duplicateMetadata, null, 2)}\n`, "utf8");
    fs.rmSync(copiedYy, { force: true });
    syncSpriteLayerFiles(targetDir, duplicateMetadata);

    const visitCopiedFiles = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          visitCopiedFiles(entryPath);
        } else if (
          entry.isFile() &&
          !entry.name.toLowerCase().endsWith(".png") &&
          !entry.name.toLowerCase().endsWith(".yy")
        ) {
          try {
            const text = fs.readFileSync(entryPath, "utf8");
            let updated = text.split(sourceName).join(newName);
            if (sourceDirectoryName !== sourceName) {
              updated = updated.split(sourceDirectoryName).join(newName);
            }
            for (const [oldId, newId] of replacements) {
              updated = updated.split(oldId).join(newId);
            }
            if (updated !== text) fs.writeFileSync(entryPath, updated, "utf8");
          } catch {}
        }
      }
    };
    visitCopiedFiles(targetDir);

    const sourceAssistantRoot = cachePath(projectRoot, "sprite_layers", sourceName);
    const targetAssistantRoot = cachePath(projectRoot, "sprite_layers", newName);
    if (fs.existsSync(sourceAssistantRoot)) {
      fs.cpSync(sourceAssistantRoot, targetAssistantRoot, { recursive: true, errorOnExist: true });
      for (const entry of fs.readdirSync(targetAssistantRoot, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const oldPath = path.join(targetAssistantRoot, entry.name);
        let newFileName = entry.name;
        for (const [oldId, newId] of replacements) newFileName = newFileName.split(oldId).join(newId);
        if (newFileName !== entry.name) fs.renameSync(oldPath, path.join(targetAssistantRoot, newFileName));
        const renamedPath = path.join(targetAssistantRoot, newFileName);
        if (entry.name.toLowerCase().endsWith(".json") && fs.existsSync(renamedPath)) {
          try {
            let text = fs.readFileSync(renamedPath, "utf8").split(sourceName).join(newName);
            for (const [oldId, newId] of replacements) text = text.split(oldId).join(newId);
            fs.writeFileSync(renamedPath, text, "utf8");
          } catch {}
        }
      }
    }

    gmCli.ensureResourceInYyp({
      name: newName,
      path: `sprites/${newName}/${newName}.yy`,
      resourceType: "sprite"
    });
    spriteMetadataCache.delete(path.resolve(targetYy));
    invalidateGmlProjectSymbols();

    res.status(201).json({
      ok: true,
      sprite: {
        name: newName,
        sourceName
      }
    });
  } catch (error) {
    if (error?.code === "EEXIST") {
      return res.status(409).json({ error: "Duplicate sprite target already exists" });
    }
    res.status(error.status || 500).json({ error: error.message || "Failed to duplicate sprite" });
  }
});

controllers.routes.post("/local/sprites/delete", (req, res) => {
  try {
    const name = assertSpriteIdentifier(req.body?.name, "name");
    const spriteDir = resolveSafeSpriteDir(name);
    const yyPath = path.join(spriteDir, `${name}.yy`);
    if (!fs.existsSync(spriteDir) || !fs.existsSync(yyPath)) {
      return res.status(404).json({ error: `Sprite "${name}" not found` });
    }
    if (spriteFrameSaves.has(spriteSaveKey(yyPath))) {
      return res.status(409).json({ error: "스프라이트 저장 중에는 삭제할 수 없습니다." });
    }

    const referencedBy = findSpriteReferences(name);
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const backupRoot = cachePath(projectRoot, "backup", stamp);
    fs.mkdirSync(backupRoot, { recursive: true });

    const yypPath = findProjectYyp();
    if (yypPath) {
      const backupYyp = path.join(backupRoot, path.basename(yypPath));
      fs.copyFileSync(yypPath, backupYyp);
    }
    const resourceOrderPath = gmCli.findResourceOrderPath();
    if (resourceOrderPath && fs.existsSync(resourceOrderPath)) {
      const backupOrder = path.join(backupRoot, path.basename(resourceOrderPath));
      fs.copyFileSync(resourceOrderPath, backupOrder);
    }
    fs.cpSync(spriteDir, path.join(backupRoot, "sprites", name), {
      recursive: true,
      errorOnExist: true
    });
    const spriteLayerDir = cachePath(projectRoot, "sprite_layers", name);
    if (fs.existsSync(spriteLayerDir)) {
      fs.cpSync(spriteLayerDir, path.join(backupRoot, "sprite_layers", name), { recursive: true });
    }

    updateSpriteResourceOrderForDelete(name);
    rmWithRetrySync(spriteDir, { recursive: true, force: true });
    rmWithRetrySync(spriteLayerDir, { recursive: true, force: true });
    spriteMetadataCache.delete(path.resolve(yyPath));
    manager.initialize();
    invalidateGmlProjectSymbols();
    try { pruneBackups(projectRoot); } catch { /* Best-effort retention pruning. */ }

    res.json({
      ok: true,
      name,
      referencedBy,
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to delete sprite" });
  }
});

app.get("/local/sprites", async (req, res) => {
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const limit = Math.min(120, Math.max(1, Number.parseInt(req.query.limit, 10) || 60));
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLocaleLowerCase() : "";
  const folder = typeof req.query.folder === "string" ? req.query.folder.trim() : "";

  const all = await scanLocalSprites();
  if (res.destroyed) return;
  const filtered = all.filter((item) => {
    const matchesQuery = !q || item.name.toLocaleLowerCase().includes(q) || item.folder.toLocaleLowerCase().includes(q);
    const matchesFolder = !folder
      || (folder === "미분류"
        ? !item.folder || item.folder === "미분류"
        : item.folder === folder || item.folder.startsWith(`${folder}/`));
    return matchesQuery && matchesFolder;
  });
  const sorted = [...filtered].sort((a, b) => {
    const folderComparison = a.folder.localeCompare(b.folder, undefined, { sensitivity: "base" });
    if (folderComparison !== 0) return folderComparison;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
  const virtualFolders = getProjectVirtualFolders();
  const folders = [...new Set([
    ...virtualFolders.map((folder) => folder.folderPath),
    ...all.map((item) => item.folderPath || item.folder).filter(Boolean)
  ])].sort((a, b) => a.localeCompare(b));
  const folderCounts = Object.create(null);
  for (const item of all) folderCounts[item.folder] = (folderCounts[item.folder] || 0) + 1;
  const items = await mapProjectReads(sorted.slice(offset, offset + limit), spriteListItem);
  res.json({
    total: sorted.length,
    offset,
    limit,
    hasMore: offset + items.length < sorted.length,
    folders,
    virtualFolders,
    folderCounts,
    textureGroups: getProjectTextureGroupNames(),
    items
  });
});

app.get("/local/sprites/:name", (req, res) => {
  const name = req.params.name;
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === ".." || name === ".") {
    return res.status(400).json({ error: "Invalid sprite name" });
  }
  const yyPath = path.join(projectRoot, "sprites", name, `${name}.yy`);
  if (!fs.existsSync(yyPath)) return res.status(404).json({ error: "Sprite not found" });
  try {
    res.json(parseSpriteMetadata(yyPath));
  } catch (error) {
    res.status(500).json({ error: "Failed to parse sprite metadata" });
  }
});

function spriteEditorError(status, message) {
  return Object.assign(new Error(message), { status });
}

function spriteEditorIds(entries, label) {
  const ids = (Array.isArray(entries) ? entries : []).map((entry) => entry?.["%Name"] ?? entry?.name);
  if (!ids.length || new Set(ids).size !== ids.length || ids.some((id) =>
    typeof id !== "string" || !/^[\w .-]+$/.test(id) || /^\.+$/.test(id) || id.trim() !== id)) {
    throw spriteEditorError(409, `Invalid or duplicate ${label} GUID in sprite .yy`);
  }
  return ids;
}

function spriteSidecarManifest(manifestPath) {
  try {
    const parsed = JSON.parse(stripTrailingCommas(fs.readFileSync(manifestPath, "utf8")));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === "ENOENT") return {};
    if (error instanceof SyntaxError) {
      console.warn(`[Sprites] Corrupted sidecar manifest ignored: ${manifestPath} (${error.message})`);
      return {};
    }
    throw error;
  }
}

function spriteSidecarPng(layerRoot, frameId, layer) {
  const legacyKey = String(layer.id).replace(/[^\w.-]/g, "_");
  const key = /^[a-f0-9]{64}$/.test(layer.fileKey) ? layer.fileKey : legacyKey;
  return path.join(layerRoot, `${frameId}_${key}.png`);
}

function readSpritePng(filePath) {
  try {
    return `data:image/png;base64,${fs.readFileSync(filePath).toString("base64")}`;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

app.get("/local/sprites/:name/editor-layers", (req, res) => {
  res.set("Cache-Control", "no-store");
  const name = req.params.name;
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === ".." || name === ".") {
    return res.status(400).json({ error: "Invalid sprite name" });
  }
  const spriteDir = path.join(projectRoot, "sprites", name);
  const yyPath = path.join(spriteDir, `${name}.yy`);
  if (!fs.existsSync(yyPath)) return res.status(404).json({ error: "Sprite not found" });
  try {
    const parsed = parseGmJson(fs.readFileSync(yyPath, "utf8"));
    const frameIds = spriteEditorIds(parsed.frames, "frame");
    const layerIds = spriteEditorIds(parsed.layers, "layer");
    const metadata = parseSpriteMetadata(yyPath);
    // GameMaker stores the top layer first. The editor composites from bottom to top.
    const nativeLayers = parsed.layers.map((layer, index) => ({
      id: layerIds[index],
      name: layer.displayName || `Layer ${index + 1}`,
      visible: layer.visible !== false,
      opacity: Math.min(1, Math.max(0, Number(layer.opacity ?? 100) / 100))
    })).reverse().map((layer, order) => ({ ...layer, order }));
    const layerRoot = cachePath(projectRoot, "sprite_layers", name);
    const manifest = spriteSidecarManifest(path.join(layerRoot, "layers.json"));
    const frames = frameIds.map((frameId) => {
      const layout = manifest.frames?.[frameId] ?? manifest.layers;
      if (Array.isArray(layout) && layout.length) {
        const storedLayers = layout.map(({ fileKey, ...layer }) => ({
          ...layer,
          base64: readSpritePng(spriteSidecarPng(layerRoot, frameId, { ...layer, fileKey }))
        }));
        if (storedLayers.some((layer) => layer.base64)) return { frameId, layers: storedLayers };
      }
      const layers = nativeLayers.map((layer) => ({
        ...layer,
        base64: readSpritePng(path.join(spriteDir, "layers", frameId, `${layer.id}.png`))
      }));
      if (!layers.some((layer) => layer.base64)) {
        layers[0] = { ...layers[0], visible: true, opacity: 1, runtimeFallback: true };
      }
      return { frameId, layers };
    });
    res.json({ metadata, nativeLayers, frames });
  } catch (error) {
    res.status(error.status || 500).json({ error: `Failed to load editor layers: ${error.message}` });
  }
});

function decodeSpritePng(encoded, width, height, label) {
  const base64 = typeof encoded === "string" ? encoded.replace(/^data:image\/png;base64,/, "") : "";
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw spriteEditorError(400, `Missing or invalid PNG for ${label}`);
  }
  const png = Buffer.from(base64, "base64");
  if (png.length < 45 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
    || png.toString("ascii", 12, 16) !== "IHDR"
    || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height
    || png.toString("ascii", png.length - 8, png.length - 4) !== "IEND") {
    throw spriteEditorError(400, `Invalid PNG or incorrect dimensions for ${label}`);
  }
  return png;
}

function indexSpriteFramePayload(entries, frameIds, label) {
  const indexed = new Map();
  for (const entry of entries) {
    const index = Number(entry?.index);
    if (entry?.index == null || !Number.isInteger(index) || !frameIds[index] || indexed.has(index)) {
      throw spriteEditorError(400, `Invalid or duplicate frame index in ${label}: ${entry?.index}`);
    }
    if (entry.frameId !== undefined && entry.frameId !== frameIds[index]) {
      throw spriteEditorError(409, `Frame GUID mismatch in ${label} at index ${index}`);
    }
    indexed.set(index, entry);
  }
  return indexed;
}

function planSpriteTimeline(body, frameIds) {
  if (body.baseFrameIds === undefined) return null;
  if (!Array.isArray(body.baseFrameIds) || body.baseFrameIds.length !== frameIds.length
    || body.baseFrameIds.some((id, index) => id !== frameIds[index])) {
    throw spriteEditorError(409, "The sprite timeline changed on disk. Reload the sprite and try again.");
  }
  if (!Array.isArray(body.frames) || !body.frames.length) {
    throw spriteEditorError(400, "The sprite must have at least one frame");
  }
  const clientIds = new Set();
  const allocatedIds = new Map();
  const ids = Array.from({ length: body.frames.length });
  for (const frame of body.frames) {
    const index = frame?.index;
    const id = frame?.frameId;
    if (!Number.isInteger(index) || index < 0 || index >= ids.length || ids[index]
      || typeof id !== "string" || !id || clientIds.has(id)) {
      throw spriteEditorError(400, "Invalid or duplicate timeline frame");
    }
    if (frame.newFrame === true) {
      if (frameIds.includes(id)) throw spriteEditorError(409, `New frame already exists: ${id}`);
      allocatedIds.set(id, randomUUID());
    } else if (!frameIds.includes(id)) {
      throw spriteEditorError(409, `Unknown frame GUID: ${id}`);
    }
    clientIds.add(id);
    ids[index] = id;
  }
  return { clientIds: ids, frameIds: ids.map((id) => allocatedIds.get(id) ?? id), allocatedIds };
}

function syncSpriteTimeline(sprite, name, frameIds) {
  const oldFrames = new Map(sprite.frames.map((frame) => [frame["%Name"] ?? frame.name, frame]));
  sprite.frames = frameIds.map((id) => oldFrames.get(id) ?? {
    "$GMSpriteFrame": "v1", "%Name": id, name: id, resourceType: "GMSpriteFrame", resourceVersion: "2.0"
  });
  if (!sprite.sequence || missingSequenceVersion(sprite)) sprite.sequence = spriteSequence(sprite.sequence);
  const sequence = sprite.sequence;
  sequence.length = frameIds.length;
  const tracks = sequence.tracks ??= [];
  const existing = tracks.findIndex((track) => track.resourceType === "GMSpriteFramesTrack" || "$GMSpriteFramesTrack" in track);
  const track = existing < 0
    ? sequenceTrack("GMSpriteFramesTrack", "frames", 0, keyframeStore("SpriteFrameKeyframe"), [], 0)
    : tracks[existing];
  if (existing < 0) tracks.unshift(track);
  const store = track.keyframes ??= keyframeStore("SpriteFrameKeyframe");
  const oldKeys = new Map((store.Keyframes ?? []).map((key) => [key.Channels?.["0"]?.Id?.name, key]));
  store.Keyframes = frameIds.map((id, index) => {
    const ref = { name: id, path: "sprites/" + name + "/" + name + ".yy" };
    const key = oldKeys.get(id);
    if (!key) return assetKeyframe("SpriteFrameKeyframe", ref, 1, index);
    key.Channels["0"].Id = ref;
    return { ...key, Key: index, Length: 1 };
  });
}

function applySpriteTimelineProperties(sprite, properties = {}) {
  const { width, height } = sprite;
  const bounded = (value, min, max, fallback) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  const integer = (value, min, max, fallback) => Math.trunc(bounded(value, min, max, fallback));
  const sequence = sprite.sequence;
  const origin = properties.origin ?? {};
  const preset = integer(origin.preset, 0, 9, sprite.origin ?? 0);
  const originsX = [0, Math.floor(width / 2), width];
  const originsY = [0, Math.floor(height / 2), height];
  sprite.origin = preset;
  sequence.xorigin = preset < 9 ? originsX[preset % 3] : integer(origin.x, 0, width, sequence.xorigin ?? 0);
  sequence.yorigin = preset < 9 ? originsY[Math.floor(preset / 3)] : integer(origin.y, 0, height, sequence.yorigin ?? 0);
  sequence.playbackSpeedType = integer(properties.playbackSpeedType, 0, 1, sequence.playbackSpeedType ?? 0);
  sequence.playbackSpeed = bounded(properties.playbackSpeed, 0, 10000, sequence.playbackSpeed ?? 15);
  const collision = properties.collision ?? {};
  sprite.bboxMode = integer(collision.bboxMode, 0, 2, sprite.bboxMode ?? 0);
  sprite.collisionKind = integer(collision.collisionKind, 0, 5, sprite.collisionKind ?? 0);
  const left = integer(collision.left, 0, width - 1, sprite.bbox_left ?? 0);
  const right = integer(collision.right, 0, width - 1, sprite.bbox_right ?? width - 1);
  const top = integer(collision.top, 0, height - 1, sprite.bbox_top ?? 0);
  const bottom = integer(collision.bottom, 0, height - 1, sprite.bbox_bottom ?? height - 1);
  sprite.bbox_left = sprite.bboxMode === 1 ? 0 : Math.min(left, right);
  sprite.bbox_right = sprite.bboxMode === 1 ? width - 1 : Math.max(left, right);
  sprite.bbox_top = sprite.bboxMode === 1 ? 0 : Math.min(top, bottom);
  sprite.bbox_bottom = sprite.bboxMode === 1 ? height - 1 : Math.max(top, bottom);
}

async function deletedSpriteFramePaths(frameIds, spriteDir, layerRoot) {
  if (!frameIds.length) return [];
  const sidecarFiles = await fs.promises.readdir(layerRoot).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return frameIds.flatMap((id) => [
    path.join(spriteDir, `${id}.png`),
    path.join(spriteDir, "layers", id),
    ...sidecarFiles.filter((file) => file.startsWith(`${id}_`) && file.endsWith(".png")).map((file) => path.join(layerRoot, file))
  ]);
}

const spriteFrameSaves = new Set();
const spriteSaveKey = (filePath) => process.platform === "win32"
  ? path.resolve(filePath).toLowerCase()
  : path.resolve(filePath);

async function writeSpriteFrameFiles(writes, backupRoot, spriteDir, layerRoot, yyPath, rawYy, removals = []) {
  const pending = [];
  const committed = [];
  const removed = [];
  const backupFor = (target) => target.startsWith(`${layerRoot}${path.sep}`)
    ? path.join(backupRoot, "sprite_layers", path.basename(target))
    : path.join(backupRoot, path.relative(spriteDir, target));
  const token = randomUUID();
  try {
    for (const [target, content] of writes) {
      const backup = backupFor(target);
      await fs.promises.mkdir(path.dirname(backup), { recursive: true });
      let existed = true;
      try {
        await fs.promises.copyFile(target, backup);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        existed = false;
      }
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const entry = { target, temporary: `${target}.tmp-${token}`, backup, existed };
      pending.push(entry);
      await fs.promises.writeFile(entry.temporary, content, { flush: true });
    }
    if (await fs.promises.readFile(yyPath, "utf8") !== rawYy) {
      throw spriteEditorError(409, "Sprite .yy changed while saving. Reload the sprite and try again.");
    }
    for (const entry of pending) {
      await renameWithRetry(entry.temporary, entry.target);
      committed.push(entry);
    }
    for (const target of removals) {
      const backup = backupFor(target);
      await fs.promises.mkdir(path.dirname(backup), { recursive: true });
      try {
        await renameWithRetry(target, backup);
        removed.push({ target, backup });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    const restoration = await Promise.allSettled([
      ...removed.map(({ target, backup }) => fs.promises.rename(backup, target)),
      ...committed.map(({ target, backup, existed }) =>
        existed ? fs.promises.copyFile(backup, target) : fs.promises.rm(target, { force: true }))
    ]);
    if (restoration.some((result) => result.status === "rejected")) {
      throw new Error(`${error.message}. Automatic rollback failed. Backup: ${backupRoot}`);
    }
    throw error;
  } finally {
    await Promise.allSettled(pending.map(({ temporary }) => fs.promises.rm(temporary, { force: true })));
  }
}

controllers.routes.put("/local/sprites/:name/frames", async (req, res) => {
  const name = req.params.name;
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === ".." || name === ".") {
    return res.status(400).json({ error: "Invalid sprite name" });
  }
  const root = projectRoot;
  const spriteDir = path.join(root, "sprites", name);
  const yyPath = path.join(spriteDir, `${name}.yy`);
  if (!fs.existsSync(yyPath)) return res.status(404).json({ error: "Sprite not found" });
  const saveKey = spriteSaveKey(yyPath);
  if (spriteFrameSaves.has(saveKey)) return res.status(409).json({ error: "A save is already in progress for this sprite" });

  spriteFrameSaves.add(saveKey);
  try {
    const rawYy = await fs.promises.readFile(yyPath, "utf8");
    const parsed = parseGmJson(rawYy);
    const originalIds = spriteEditorIds(parsed.frames, "frame");
    const timeline = planSpriteTimeline(req.body ?? {}, originalIds);
    const frameIds = timeline?.frameIds ?? originalIds;
    const clientIds = timeline?.clientIds ?? originalIds;
    const layerIds = spriteEditorIds(parsed.layers, "layer");
    const requested = indexSpriteFramePayload(Array.isArray(req.body?.frames) ? req.body.frames : [], clientIds, "frames");
    const editorFrames = indexSpriteFramePayload(Array.isArray(req.body?.layersData) ? req.body.layersData : [], clientIds, "editor layers");
    const nativeFrames = indexSpriteFramePayload(Array.isArray(req.body?.nativeFrames) ? req.body.nativeFrames : [], clientIds, "GameMaker layers");
    if (!requested.size) throw spriteEditorError(400, "frames is required");
    if ([...editorFrames.keys(), ...nativeFrames.keys()].some((index) => !requested.has(index))) {
      throw spriteEditorError(400, "Layer data must refer to a frame included in the save");
    }

    const settings = req.body?.nativeLayerSettings;
    let yyChanged = false;
    if (timeline) {
      const width = req.body.width;
      const height = req.body.height;
      if (![width, height].every((value) => Number.isInteger(value) && value > 0 && value <= 4096)) {
        throw spriteEditorError(400, "Invalid sprite dimensions (expected 1–4096 pixels)");
      }
      const original = JSON.stringify(parsed);
      parsed.width = width;
      parsed.height = height;
      syncSpriteTimeline(parsed, name, frameIds);
      applySpriteTimelineProperties(parsed, req.body.properties ?? {});
      yyChanged = JSON.stringify(parsed) !== original;
    }
    if (settings !== undefined) {
      if (!Array.isArray(settings) || settings.length !== layerIds.length || settings.some((layer, index) =>
        layer?.id !== layerIds[layerIds.length - index - 1])) {
        throw spriteEditorError(409, "GameMaker layer GUIDs changed. Reload the sprite and try again.");
      }
      parsed.layers.forEach((layer, index) => {
        const { visible, opacity } = settings[layerIds.length - index - 1];
        if (typeof visible !== "boolean" || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
          throw spriteEditorError(400, `Invalid GameMaker layer settings for ${layerIds[index]}`);
        }
        if (visible !== (layer.visible !== false) || opacity * 100 !== Number(layer.opacity ?? 100)) {
          yyChanged = true;
          layer.visible = visible;
          layer.opacity = opacity * 100;
        }
      });
      if (yyChanged && requested.size !== frameIds.length) {
        throw spriteEditorError(400, "Changing GameMaker layer settings requires every frame");
      }
    }

    const layerRoot = cachePath(root, "sprite_layers", name);
    const manifestPath = path.join(layerRoot, "layers.json");
    const oldManifest = spriteSidecarManifest(manifestPath);
    const manifestFrames = Object.fromEntries(frameIds.map((id) => [id, oldManifest.frames?.[id] ?? oldManifest.layers ?? []]));
    const writes = new Map();
    const savedFrames = [];
    for (const [index, frame] of requested) {
      const frameId = frameIds[index];
      const decode = (encoded, label) => decodeSpritePng(encoded, parsed.width, parsed.height, `frame ${index} ${label}`);
      const flattened = decode(frame.flattenedPng ?? frame.base64 ?? frame.dataUrl, "composite");
      writes.set(path.join(spriteDir, `${frameId}.png`), flattened);

      const layerPayload = editorFrames.get(index)?.layers;
      if (editorFrames.has(index) && (!Array.isArray(layerPayload) || !layerPayload.length)) {
        throw spriteEditorError(400, `Editor layers are missing for frame ${index}`);
      }
      const nativePayload = nativeFrames.get(index)?.layers ?? (layerIds.length > 1 ? layerPayload : undefined);
      if (nativePayload !== undefined || layerIds.length > 1) {
        if (!Array.isArray(nativePayload) || nativePayload.length !== layerIds.length
          || new Set(nativePayload.map((layer) => layer?.id)).size !== layerIds.length
          || nativePayload.some((layer) => !layerIds.includes(layer?.id))) {
          throw spriteEditorError(409, `GameMaker layer GUID mismatch for frame ${index}`);
        }
        for (const layer of nativePayload) {
          const encoded = layer.editorLayerId === undefined
            ? layer.base64
            : layerPayload?.find((editorLayer) => editorLayer?.id === layer.editorLayerId)?.base64;
          writes.set(path.join(spriteDir, "layers", frameId, `${layer.id}.png`), decode(encoded, `layer ${layer.id}`));
        }
      } else {
        writes.set(path.join(spriteDir, "layers", frameId, `${layerIds[0]}.png`), flattened);
      }

      const layerIdsSeen = new Set();
      manifestFrames[frameId] = (layerPayload ?? []).map((layer, order) => {
        const id = layer?.id;
        const opacity = Number(layer?.opacity ?? 1);
        if (typeof id !== "string" || !id || layerIdsSeen.has(id) || !Number.isFinite(opacity)) {
          throw spriteEditorError(400, `Invalid or duplicate editor layer for frame ${index}`);
        }
        layerIdsSeen.add(id);
        const fileKey = createHash("sha256").update(id).digest("hex");
        const png = decode(layer.base64, `editor layer ${id}`);
        writes.set(spriteSidecarPng(layerRoot, frameId, { id, fileKey }), png);
        return { id, fileKey, name: String(layer.name || id), visible: layer.visible !== false,
          opacity: Math.min(1, Math.max(0, opacity)), order };
      });
      savedFrames.push({ index, frameId, clientFrameId: clientIds[index] });
    }
    if (yyChanged && timeline) {
      writes.set(yyPath, `${JSON.stringify(parsed, null, 2)}\n`);
    } else if (yyChanged) {
      const bounds = findJsonArrayBounds(rawYy, "layers");
      if (!bounds) throw spriteEditorError(409, "Could not locate the GameMaker layers in the .yy file");
      writes.set(yyPath, rawYy.slice(0, bounds.openIndex) + JSON.stringify(parsed.layers, null, 2) + rawYy.slice(bounds.closeIndex + 1));
    }
    writes.set(manifestPath, `${JSON.stringify({ sprite: name, frames: manifestFrames }, null, 2)}\n`);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID();
    const backupRoot = cachePath(root, "backup", stamp, "sprites", name);
    const removedIds = originalIds.filter((id) => !frameIds.includes(id));
    const removals = await deletedSpriteFramePaths(removedIds, spriteDir, layerRoot);
    await writeSpriteFrameFiles(writes, backupRoot, spriteDir, layerRoot, yyPath, rawYy, removals);
    syncSpriteLayerFiles(spriteDir, parsed);
    try { pruneBackups(root); } catch { /* Best-effort retention pruning. */ }

    spriteMetadataCache.delete(path.resolve(yyPath));
    refreshReferencedOutputTilesets(name);
    const cacheVersion = Date.now();
    res.json({
      savedFrames,
      backupPath: path.relative(root, backupRoot).replace(/\\/g, "/"),
      cacheVersion,
      sprite: { ...parseSpriteMetadata(yyPath), mtime: cacheVersion }
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: `Failed to save sprite frames: ${error.message}` });
  } finally {
    spriteFrameSaves.delete(saveKey);
  }
});

controllers.routes.patch("/local/sprites/:name", (req, res) => {
  const name = req.params.name;
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === ".." || name === ".") {
    return res.status(400).json({ error: "Invalid sprite name" });
  }
  const yyPath = path.join(projectRoot, "sprites", name, `${name}.yy`);
  if (!fs.existsSync(yyPath)) return res.status(404).json({ error: "Sprite not found" });

  try {
    assertSafeProjectPath(yyPath);
    assertSafeProjectPath(cachePath(projectRoot, "backup"));
    if (spriteFrameSaves.has(spriteSaveKey(yyPath))) return res.status(409).json({ error: "스프라이트 저장 중입니다." });

    const metadata = parseSpriteMetadata(yyPath);
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const hasTextureBool = SPRITE_TEXTURE_BOOL_KEYS.some((key) => Object.hasOwn(body, key));
    const hasTextureGroup = Object.hasOwn(body, "textureGroupId");
    const hasTexture = hasTextureBool || hasTextureGroup;
    const hasCore = ["playbackSpeed", "playbackSpeedType", "origin", "collision"].some((key) => Object.hasOwn(body, key));

    const raw = fs.readFileSync(yyPath, "utf8");
    const sprite = parseGmJson(raw);
    if (sprite.resourceType !== "GMSprite") {
      return res.status(409).json({ error: "유효한 GMSprite .yy 파일이 아닙니다." });
    }

    const textureChanges = {};
    if (hasTextureBool) {
      for (const key of SPRITE_TEXTURE_BOOL_KEYS) {
        if (!Object.hasOwn(body, key)) continue;
        if (typeof body[key] !== "boolean") {
          return res.status(400).json({ error: `${key} 값은 boolean이어야 합니다.` });
        }
        if ((sprite[key] === true) !== body[key] || typeof sprite[key] !== "boolean") {
          textureChanges[key] = body[key];
        }
      }
    }
    if (hasTextureGroup) {
      const groupInput = body.textureGroupId;
      const groupName = typeof groupInput === "string"
        ? groupInput.trim()
        : (groupInput && typeof groupInput === "object" && typeof groupInput.name === "string"
          ? groupInput.name.trim()
          : "");
      if (!TEXTURE_GROUP_NAME_PATTERN.test(groupName)) {
        return res.status(400).json({ error: "유효하지 않은 Texture Group 이름입니다." });
      }
      const allowedGroups = getProjectTextureGroupNames();
      if (!allowedGroups.includes(groupName)) {
        return res.status(400).json({ error: `Texture Group "${groupName}"을(를) 찾을 수 없습니다.` });
      }
      const currentGroup = normalizeSpriteTextureGroupId(sprite.textureGroupId);
      const nextGroupRef = { name: groupName, path: `texturegroups/${groupName}` };
      if (currentGroup.name !== groupName || currentGroup.path !== nextGroupRef.path || !sprite.textureGroupId || typeof sprite.textureGroupId !== "object") {
        textureChanges.textureGroupId = nextGroupRef;
      }
    }

    const textureKeys = Object.keys(textureChanges);
    if (hasTexture && !hasCore && textureKeys.length === 0) {
      return res.json(metadata);
    }

    let updated = raw;
    if (textureKeys.length > 0) {
      const expected = { ...sprite };
      for (const key of textureKeys) {
        if (key === "textureGroupId") {
          updated = replaceSpriteTextureGroupId(updated, textureChanges.textureGroupId.name);
          expected.textureGroupId = textureChanges.textureGroupId;
        } else {
          updated = replaceSpriteBooleanField(updated, key, textureChanges[key]);
          expected[key] = textureChanges[key];
        }
      }
      if (JSON.stringify(parseGmJson(updated)) !== JSON.stringify(expected)) {
        return res.status(409).json({ error: "스프라이트 원본을 보존할 수 없습니다." });
      }
    }

    if (hasCore || !hasTexture) {
      const originInput = body.origin || {};
      const collisionInput = body.collision || {};
      const maxX = Math.max(0, metadata.width - 1);
      const maxY = Math.max(0, metadata.height - 1);
      const width = metadata.width;
      const height = metadata.height;

      const clamp = (value, min, max, fallback) => {
        const number = Number(value);
        return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
      };

      const playbackSpeed = Math.max(0, Number.isFinite(Number(body.playbackSpeed)) ? Number(body.playbackSpeed) : metadata.playbackSpeed);
      const playbackSpeedType = clamp(body.playbackSpeedType, 0, 1, metadata.playbackSpeedType);
      const originPreset = clamp(originInput.preset, 0, 9, metadata.origin.preset);
      const originX = clamp(originInput.x, 0, width, metadata.origin.x);
      const originY = clamp(originInput.y, 0, height, metadata.origin.y);
      const bboxMode = clamp(collisionInput.bboxMode, 0, 2, metadata.collision.bboxMode);
      const collisionKind = clamp(collisionInput.collisionKind, 0, 5, metadata.collision.collisionKind);
      let left = clamp(collisionInput.left, 0, maxX, metadata.collision.left);
      let right = clamp(collisionInput.right, 0, maxX, metadata.collision.right);
      let top = clamp(collisionInput.top, 0, maxY, metadata.collision.top);
      let bottom = clamp(collisionInput.bottom, 0, maxY, metadata.collision.bottom);
      if (bboxMode === 1) {
        left = 0;
        top = 0;
        right = maxX;
        bottom = maxY;
      }
      if (bboxMode === 0) {
        left = clamp(metadata.collision.left, 0, maxX, 0);
        right = clamp(metadata.collision.right, 0, maxX, maxX);
        top = clamp(metadata.collision.top, 0, maxY, 0);
        bottom = clamp(metadata.collision.bottom, 0, maxY, maxY);
      }
      if (left > right) [left, right] = [right, left];
      if (top > bottom) [top, bottom] = [bottom, top];
      const tolerance = clamp(collisionInput.tolerance, 0, 255, metadata.collision.tolerance);

      updated = updateYyNumericField(updated, "origin", originPreset);
      updated = updateYyNumericField(updated, "xorigin", originX);
      updated = updateYyNumericField(updated, "yorigin", originY);
      updated = updateYyNumericField(updated, "playbackSpeed", playbackSpeed);
      updated = updateYyNumericField(updated, "playbackSpeedType", playbackSpeedType);
      updated = updateYyNumericField(updated, "bboxMode", bboxMode);
      updated = updateYyNumericField(updated, "collisionKind", collisionKind);
      updated = updateYyNumericField(updated, "bbox_left", left);
      updated = updateYyNumericField(updated, "bbox_right", right);
      updated = updateYyNumericField(updated, "bbox_top", top);
      updated = updateYyNumericField(updated, "bbox_bottom", bottom);
      if (sprite.collisionTolerance !== undefined) {
        updated = updateYyNumericField(updated, "collisionTolerance", tolerance);
      }
    }

    // Validate round-trip JSON before writing patched sprite .yy.
    const verifiedSprite = parseGmJson(updated);
    if (verifiedSprite?.resourceType !== "GMSprite") {
      return res.status(409).json({ error: "스프라이트 메타데이터 검증에 실패했습니다." });
    }
    checkGmYyWrite(yyPath, verifiedSprite);
    createBackup(projectRoot, yyPath);
    writeTextAtomicSync(yyPath, updated);

    spriteMetadataCache.delete(path.resolve(yyPath));
    if (hasCore || !hasTexture) refreshReferencedOutputTilesets(name);
    res.json(parseSpriteMetadata(yyPath));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Failed to save sprite metadata" });
  }
});

app.get("/local/sprites/:name/frame/:index", (req, res) => {
  res.set("Cache-Control", "no-store");
  const name = req.params.name;
  const index = Number.parseInt(req.params.index, 10);
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === ".." || name === "." || !Number.isInteger(index) || index < 0) {
    return res.status(400).json({ error: "Invalid sprite frame request" });
  }
  const yyPath = path.join(projectRoot, "sprites", name, `${name}.yy`);
  if (!fs.existsSync(yyPath)) return res.status(404).json({ error: "Sprite not found" });
  try {
    const metadata = parseSpriteMetadata(assertSafeProjectPath(yyPath), false);
    const frameId = metadata.frameIds[index];
    if (!frameId) return res.status(404).json({ error: "Sprite frame not found" });
    const framePath = path.resolve(projectRoot, "sprites", name, `${frameId}.png`);
    const spriteDir = path.resolve(projectRoot, "sprites", name);
    const stat = framePath.startsWith(`${spriteDir}${path.sep}`)
      && fs.statSync(framePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) return res.status(404).json({ error: "Sprite frame not found" });
    const etag = `"${stat.mtimeMs}-${stat.size}"`;
    res.set({
      "Content-Type": "image/png",
      "ETag": etag
    });
    if (req.headers["if-none-match"] === etag) return res.status(304).end();
    res.sendFile(assertSafeProjectPath(framePath));
  } catch (error) {
    res.status(500).json({ error: "Failed to load sprite frame" });
  }
});

app.get("/api/local/libraries/status", async (_req, res) => {
  try {
    const data = await fetchAssetLibraries();
    const remoteLibraries = Array.isArray(data?.libraries) ? data.libraries : [];
    if (!remoteLibraries.length) return res.json({ available: true, libraries: [] });

    const libraries = remoteLibraries.map((remote) => {
      const gmlPath = path.join(projectRoot, "scripts", remote.name, `${remote.name}.gml`);
      let status = "not_installed";
      if (fs.existsSync(gmlPath)) {
        const localHash = sha256Library(fs.readFileSync(gmlPath, "utf8"));
        status = localHash === remote.sha256 ? "up_to_date" : "outdated";
      }
      return { ...remote, status };
    });
    res.json({ available: true, libraries });
  } catch (error) {
    res.json({
      available: false,
      libraries: [],
      error: error instanceof Error ? error.message : "Asset server unavailable"
    });
  }
});

app.post("/api/local/libraries/install", async (req, res) => {
  const requested = Array.isArray(req.body?.names)
    ? [...new Set(req.body.names.filter((name) => typeof name === "string"))]
    : [];
  if (!requested.length) return res.status(400).json({ error: "names is required" });

  try {
    const listData = await fetchAssetLibraries();
    const remoteLibraries = Array.isArray(listData?.libraries) ? listData.libraries : [];
    const remoteByName = new Map(remoteLibraries.map((library) => [library.name, library]));

    const installSet = new Set();
    function addWithDependencies(name) {
      if (!remoteByName.has(name) || installSet.has(name)) return;
      const library = remoteByName.get(name);
      for (const dependency of library.dependencies || []) addWithDependencies(dependency);
      installSet.add(name);
    }
    for (const name of requested) addWithDependencies(name);

    const names = [...installSet];
    if (!names.length) return res.status(404).json({ error: "No valid libraries found" });

    const bundle = await fetchAssetLibraries(names);
    const sources = Array.isArray(bundle?.libraries) ? bundle.libraries : [];
    const yypPath = findProjectYyp();
    const backup = createLibraryBackup(cachePath(projectRoot, "backup"), yypPath, names);

    const installed = [];
    for (const library of sources) {
      const scriptDir = path.join(projectRoot, "scripts", library.name);
      fs.mkdirSync(scriptDir, { recursive: true });
      const gmlPath = path.join(scriptDir, `${library.name}.gml`);
      fs.writeFileSync(gmlPath, normalizeLibrarySource(library.source), "utf8");
      createScriptMetadata(library.name);
      installed.push(library.name);
    }

    manager.initialize();
    const statusData = await fetchAssetLibraries();
    const remoteLibrariesAfter = Array.isArray(statusData?.libraries) ? statusData.libraries : [];
    const libraries = remoteLibrariesAfter.map((remote) => {
      const gmlPath = path.join(projectRoot, "scripts", remote.name, `${remote.name}.gml`);
      if (!fs.existsSync(gmlPath)) return { ...remote, status: "not_installed" };
      const localHash = sha256Library(fs.readFileSync(gmlPath, "utf8"));
      return { ...remote, status: localHash === remote.sha256 ? "up_to_date" : "outdated" };
    });

    res.json({
      backupId: backup.backupId,
      backupPath: path.relative(projectRoot, backup.backupDir).replace(/\\/g, "/"),
      installed,
      availableLibraries: scanAvailableLibraries(),
      libraries
    });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : "Library installation failed"
    });
  }
});

function registerChatHistoryRoutes(routePrefix) {
  app.get(`${routePrefix}/chat-history`, (_req, res) => {
    res.json({ messages: readChatLog() });
  });

  app.put(`${routePrefix}/chat-history`, (req, res) => {
    const messages = Array.isArray(req.body?.messages)
      ? req.body.messages
      : (req.body?.message ? [...readChatLog(), req.body.message] : null);
    if (!messages) return res.status(400).json({ error: "messages or message is required" });
    res.json({ messages: writeChatLog(messages) });
  });

  app.post(`${routePrefix}/chat-history/message`, (req, res) => {
    const message = req.body?.message;
    if (!message || typeof message !== "object") {
      return res.status(400).json({ error: "message is required" });
    }
    const messages = [...readChatLog()];
    const index = messages.findIndex((item) => item.id === message.id);
    if (index >= 0) messages[index] = { ...messages[index], ...message };
    else messages.push(message);
    res.json({ messages: writeChatLog(messages) });
  });

  app.delete(`${routePrefix}/chat-history`, (_req, res) => {
    writeChatLog([]);
    res.json({ messages: [] });
  });

  app.get(`${routePrefix}/chat-sessions`, (_req, res) => {
    const state = readChatSessions();
    const active = state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0];
    res.json({ ...summarizeChatSessions(state), messages: active?.messages || [] });
  });

  app.post(`${routePrefix}/chat-sessions`, (req, res) => {
    const state = readChatSessions();
    if (state.sessions.length >= MAX_CHAT_SESSIONS) {
      return res.status(400).json({ error: `세션은 최대 ${MAX_CHAT_SESSIONS}개까지 생성할 수 있습니다.` });
    }
    const rawTitle = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 60) : "";
    const session = createEmptyChatSession(rawTitle || "새 대화");
    const next = writeChatSessions({ activeSessionId: session.id, sessions: [session, ...state.sessions] });
    res.status(201).json({
      ...summarizeChatSessions(next),
      session: { id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt, messageCount: 0 },
      messages: []
    });
  });

  app.patch(`${routePrefix}/chat-sessions/:id`, (req, res) => {
    const id = req.params.id;
    if (!isValidChatSessionId(id)) return res.status(400).json({ error: "Invalid session id" });
    const state = readChatSessions();
    const target = state.sessions.find((s) => s.id === id);
    if (!target) return res.status(404).json({ error: "세션을 찾을 수 없습니다." });
    const nextTitle = typeof req.body?.title === "string" && req.body.title.trim()
      ? req.body.title.trim().slice(0, 60)
      : target.title;
    const activate = req.body?.activate === true;
    const nextSessions = state.sessions.map((s) => s.id === id ? { ...s, title: nextTitle } : s);
    const next = writeChatSessions({ activeSessionId: activate ? id : state.activeSessionId, sessions: nextSessions });
    const updated = next.sessions.find((s) => s.id === id);
    res.json({
      ...summarizeChatSessions(next),
      session: { id: updated.id, title: updated.title, createdAt: updated.createdAt, updatedAt: updated.updatedAt, messageCount: updated.messages.length },
      messages: updated.messages
    });
  });

  app.put(`${routePrefix}/chat-sessions/:id/messages`, (req, res) => {
    const id = req.params.id;
    if (!isValidChatSessionId(id)) return res.status(400).json({ error: "Invalid session id" });
    const state = readChatSessions();
    if (!state.sessions.some((s) => s.id === id)) return res.status(404).json({ error: "세션을 찾을 수 없습니다." });
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : null;
    if (!messages) return res.status(400).json({ error: "messages is required" });
    const saved = writeChatLog(messages, id);
    const next = readChatSessions();
    const updated = next.sessions.find((s) => s.id === id);
    res.json({
      ...summarizeChatSessions(next),
      session: { id: updated.id, title: updated.title, createdAt: updated.createdAt, updatedAt: updated.updatedAt, messageCount: saved.length },
      messages: saved
    });
  });

  app.delete(`${routePrefix}/chat-sessions/:id`, (req, res) => {
    const id = req.params.id;
    if (!isValidChatSessionId(id)) return res.status(400).json({ error: "Invalid session id" });
    const state = readChatSessions();
    if (!state.sessions.some((s) => s.id === id)) return res.status(404).json({ error: "세션을 찾을 수 없습니다." });
    let remaining = state.sessions.filter((s) => s.id !== id);
    if (!remaining.length) remaining = [createEmptyChatSession()];
    const nextActiveId = state.activeSessionId === id
      ? remaining.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id
      : state.activeSessionId;
    const next = writeChatSessions({ activeSessionId: nextActiveId, sessions: remaining });
    const active = next.sessions.find((s) => s.id === next.activeSessionId) || next.sessions[0];
    res.json({ ...summarizeChatSessions(next), messages: active?.messages || [] });
  });
}

registerChatHistoryRoutes("/api/local");
registerChatHistoryRoutes("/local");

let cliStatusRequest;
app.get("/api/local/gm-cli/status", async (_req, res) => {
  cliStatusRequest ??= gmCli.status().finally(() => { cliStatusRequest = null; });
  res.json(await cliStatusRequest);
});

function registerCleanRoutes(routePrefix) {
  app.post(routePrefix, async (_req, res) => {
    try {
      return res.status(200).json(await performClean());
    } catch (error) {
      const statusCode = error?.statusCode || 500;
      return res.status(statusCode).json({
        ok: false,
        error: error instanceof Error ? error.message : "빌드 캐시 정리에 실패했습니다."
      });
    }
  });
}

async function stopActiveGame(reason = "Game process stopped.") {
  if (gameStopPromise) {
    await gameStopPromise;
    return true;
  }
  const child = gameProcess;
  if (!child) {
    if (gameRunTimer) {
      clearTimeout(gameRunTimer);
      gameRunTimer = null;
    }
    gameStatus = "idle";
    return false;
  }
  gameStopPromise = (async () => {
    if (gameRunTimer) {
      clearTimeout(gameRunTimer);
      gameRunTimer = null;
    }
    // Detach before killing so the old child's close event cannot clobber a new run.
    gameProcess = null;
    const closed = child.exitCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => {
          const onClose = () => resolve();
          child.once("close", onClose);
          setTimeout(() => {
            child.off("close", onClose);
            resolve();
          }, 3000);
        });
    if (child.pid) {
      const ok = await killProcessTree(child);
      appendGameLog("stdout", ok ? `Process tree stopped (pid ${child.pid})` : `Process tree stop requested for pid ${child.pid}`);
    }
    await closed;
    if (!gameProcess) {
      gameLastExitCode = 143;
      activeBuildMode = null;
      if (windowsBuildState.active) {
        windowsBuildState = {
          ...windowsBuildState,
          active: false,
          finishedAt: new Date().toISOString(),
          lastExitCode: 143,
          error: "빌드가 취소되었습니다."
        };
      }
      setGameStatus("idle");
    }
    appendGameLog("stdout", reason);
  })();
  try {
    await gameStopPromise;
    return true;
  } finally {
    gameStopPromise = null;
  }
}

function registerGameRoutes(routePrefix) {
  app.get(`${routePrefix}/status`, (_req, res) => {
    res.json(getGameStatus());
  });

  app.get(`${routePrefix}/logs`, (_req, res) => {
    res.json({ ...getGameStatus(), logs: gameLogs });
  });

  app.post(`${routePrefix}/run`, async (req, res) => {
    if (cleanInProgress) {
      return res.status(409).json({
        ...getGameStatus(),
        error: "빌드 캐시 정리가 진행 중입니다."
      });
    }
    if (gameStarting || playtestInProgress) {
      return res.status(409).json({
        ...getGameStatus(),
        error: playtestInProgress ? "플레이 검사가 진행 중입니다." : "게임 실행을 준비하는 중입니다."
      });
    }
    gameStarting = true;
    try {
    if (gameProcess && gameProcess.exitCode === null) {
      await stopActiveGame("Stopping previous game before restart.");
    } else if (gameStopPromise) {
      await gameStopPromise;
    }

    if (req.body?.cleanFirst === true) {
      try {
        await performClean();
      } catch (error) {
        return res.status(error?.statusCode || 500).json({
          ...getGameStatus(),
          ok: false,
          error: error instanceof Error ? error.message : "빌드 캐시 정리에 실패했습니다."
        });
      }
    }

    if (!gmCli.yypPath) {
      gameLastExitCode = null;
      setGameStatus("error");
      appendGameLog("stderr", "No .yyp project was detected.");
      return res.status(404).json({ ...getGameStatus(), error: "No .yyp project was detected" });
    }

    gameLogs = [];
    lastGameLogLine = null;
    gameLastError = null;
    gameLastExitCode = null;
    activeBuildMode = "run";
    setGameStatus("building");
    let cacheRoot;
    try {
      ({ cacheRoot } = await gmCli.getOfficialCacheRoot());
    } catch (error) {
      appendGameLog("stderr", error instanceof Error ? error.message : "Failed to resolve gm-cli cache");
      gameLastExitCode = null;
      setGameStatus("error");
      return res.status(500).json({ ...getGameStatus(), error: "Failed to resolve gm-cli cache" });
    }

    const buildGmCliCommand = () => {
      const args = ["run", "--verbose", "--target", "windows", "--runtime", "vm", "--cache-dir", cacheRoot, gmCli.yypPath];
      return gmCli.gmCliCommand(args);
    };

    const launchGameRunner = ({ mode, command, label, allowFallback }) => {
      const display = [command.file, ...command.args].map(arg => /\s/.test(arg) ? '"' + arg + '"' : arg).join(" ");
      appendGameLog("stdout", "Command: " + display);
      const child = spawn(command.file, command.args, {
        cwd: projectRoot,
        env: gmCli.getGmCliEnv(),
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      });

      gameProcess = child;
      appendGameLog("stdout", `${label} process started (pid ${child.pid})`);
      const stdoutBuffer = createGameOutputBuffer("stdout");
      const stderrBuffer = createGameOutputBuffer("stderr");
      let recentOutput = "";
      let hasSpawnedGame = false;
      const rememberOutput = (text) => {
        recentOutput += text;
        if (recentOutput.length > 16384) recentOutput = recentOutput.slice(-16384);
      };

      child.stdout?.on("error", error => appendGameLog("stderr", error.message));
      child.stderr?.on("error", error => appendGameLog("stderr", error.message));

      child.stdout?.on("data", (chunk) => {
        stdoutBuffer.push(chunk);
        const text = stripAnsi(chunk.toString());
        rememberOutput(text);
        if (/starting runner|running game|Runner\.exe/i.test(text)) hasSpawnedGame = true;
        if (text.split(/\r?\n/).some(isGameErrorLogLine)) {
          setGameStatus("error");
        }
      });

      child.stderr?.on("data", (chunk) => {
        stderrBuffer.push(chunk);
        const text = stripAnsi(chunk.toString());
        rememberOutput(text);
        if (text.split(/\r?\n/).some(isGameErrorLogLine)) {
          setGameStatus("error");
        }
      });

      child.on("spawn", () => {
        if (gameRunTimer) clearTimeout(gameRunTimer);
        gameRunTimer = setTimeout(() => {
          if (gameProcess === child && child.exitCode === null && gameStatus === "building") {
            setGameStatus("running");
          }
        }, 1500);
      });

      child.on("error", (error) => {
        appendGameLog("stderr", error.message);
        if (gameRunTimer) {
          clearTimeout(gameRunTimer);
          gameRunTimer = null;
        }
        if (gameProcess === child) {
          gameProcess = null;
          activeBuildMode = null;
        }
        gameLastExitCode = null;
        setGameStatus("error");
      });

      child.on("close", (code, signal) => {
        if (gameProcess !== child) {
          if (!gameProcess && gameStatus !== "idle") setGameStatus("idle");
          return;
        }
        if (gameRunTimer) clearTimeout(gameRunTimer);
        const exitCode = typeof code === "number" ? code : signal ? 1 : null;
        stdoutBuffer.flush();
        stderrBuffer.flush();
        if (allowFallback && exitCode !== 0 && !signal) {
          const fallbackReason = shouldFallbackFromDirectIgor(recentOutput, { hasSpawnedGame });
          if (fallbackReason) {
            appendGameLog("stdout", `Direct Igor failed (${fallbackReason}); retrying with gm-cli run`);
            try {
              setGameStatus("building");
              launchGameRunner({
                mode: "gm-cli",
                command: buildGmCliCommand(),
                label: "gm-cli",
                allowFallback: false
              });
              return;
            } catch (error) {
              appendGameLog("stderr", error instanceof Error ? error.message : "Failed to start fallback gm-cli");
            }
          }
        }
        gameLastExitCode = exitCode;
        appendGameLog("stdout", `${label} run exited (code ${gameLastExitCode}${signal ? `, signal ${signal}` : ""})`);
        gameProcess = null;
        activeBuildMode = null;
        gameLastError = parseGameMakerLastError(gameLastExitCode);
        setGameStatus(gameLastExitCode === 0 ? "idle" : "error");
      });
    };

    try {
      const direct = gmCli.resolveDirectIgorRunCommand({ cacheRoot, verbose: true });
      if (direct.ok) {
        fs.mkdirSync(path.dirname(direct.outputFile), { recursive: true });
        appendGameLog("stdout", `Starting direct Igor run in ${projectRoot} (runtime ${direct.runtimeVersion})`);
        launchGameRunner({
          mode: "igor-direct",
          command: { file: direct.file, args: direct.args },
          label: "Igor",
          allowFallback: true
        });
      } else {
        appendGameLog("stdout", `Skipping direct Igor fast-path (${direct.reason}); using gm-cli run`);
        launchGameRunner({
          mode: "gm-cli",
          command: buildGmCliCommand(),
          label: "gm-cli",
          allowFallback: false
        });
      }
    } catch (error) {
      appendGameLog("stderr", error instanceof Error ? error.message : "Failed to start game runner");
      gameLastExitCode = null;
      setGameStatus("error");
      return res.status(500).json({ ...getGameStatus(), error: "Failed to start game runner" });
    }

    res.status(202).json({ ...getGameStatus(), started: true });
    } finally {
      gameStarting = false;
    }
  });

  app.post(`${routePrefix}/stop`, async (_req, res) => {
    const stopped = await stopActiveGame("Game process stopped.");
    res.json({ ...getGameStatus(), stopped });
  });
}

function resolveAuthorizedBuildFile(reqBodyOrQuery) {
  const defaultDir = defaultWindowsBuildDir(projectRoot);
  const requestedPath = typeof reqBodyOrQuery?.path === "string" ? reqBodyOrQuery.path.trim() : "";
  const requestedFile = typeof reqBodyOrQuery?.file === "string" ? reqBodyOrQuery.file.trim() : "";
  if (requestedPath) {
    const abs = path.resolve(requestedPath);
    const known = allowedBuildArtifacts.get(abs.toLowerCase());
    if (known && fs.existsSync(known) && fs.statSync(known).isFile()) {
      return known;
    }
    const rel = path.relative(defaultDir, abs);
    if (!rel.startsWith("..") && !path.isAbsolute(rel) && !rel.includes(path.sep)) {
      return resolveArtifactInBuildDir(defaultDir, path.basename(abs));
    }
    throw Object.assign(new Error("허용되지 않은 빌드 파일 경로입니다."), { statusCode: 403 });
  }
  if (requestedFile) {
    return resolveArtifactInBuildDir(defaultDir, requestedFile);
  }
  if (windowsBuildState.lastOutputFile) {
    const abs = path.resolve(windowsBuildState.lastOutputFile);
    const known = allowedBuildArtifacts.get(abs.toLowerCase());
    if (known && fs.existsSync(known) && fs.statSync(known).isFile()) {
      return known;
    }
  }
  throw Object.assign(new Error("빌드 산출물 파일을 찾을 수 없습니다."), { statusCode: 404 });
}

function registerWindowsBuildRoutes(routePrefix) {
  app.get(`${routePrefix}/info`, (_req, res) => {
    const defaultDir = defaultWindowsBuildDir(projectRoot);
    const projectName = gmCli.yypPath
      ? path.basename(gmCli.yypPath, path.extname(gmCli.yypPath))
      : path.basename(projectRoot);
    const configs = [];
    try {
      if (gmCli.yypPath && fs.existsSync(gmCli.yypPath)) {
        const yyp = parseGmJsonShared(fs.readFileSync(gmCli.yypPath, "utf8"));
        const collectConfigs = (node) => {
          if (!node || typeof node !== "object") return;
          if (typeof node.name === "string" && node.name.trim()) configs.push(node.name.trim());
          if (Array.isArray(node.children)) node.children.forEach(collectConfigs);
        };
        collectConfigs(yyp?.configs);
      }
    } catch {
      // Ignore config parse failure; fallback to Default
    }
    const artifacts = listWindowsBuildArtifacts(defaultDir).map(({ fullPath, ...rest }) => {
      allowedBuildArtifacts.set(path.resolve(fullPath).toLowerCase(), path.resolve(fullPath));
      return { ...rest, path: fullPath };
    });
    res.json({
      ok: true,
      available: Boolean(gmCli.yypPath),
      platform: process.platform,
      projectName,
      defaultOutputDir: defaultDir,
      configs: [...new Set(["Default", ...configs])],
      visualStudioSdks: detectVisualStudioDevCmds(),
      buildState: windowsBuildState,
      gameStatus: getGameStatus(),
      artifacts
    });
  });

  app.post(routePrefix, async (req, res) => {
    if (cleanInProgress) {
      return res.status(409).json({ ...getGameStatus(), error: "빌드 캐시 정리가 진행 중입니다." });
    }
    if (gameStarting || playtestInProgress) {
      return res.status(409).json({
        ...getGameStatus(),
        error: playtestInProgress ? "플레이 검사가 진행 중입니다." : "다른 게임/빌드 작업이 시작 중입니다."
      });
    }
    if (gameProcess && gameProcess.exitCode === null) {
      return res.status(409).json({
        ...getGameStatus(),
        error: activeBuildMode === "package"
          ? "Windows 빌드가 이미 진행 중입니다."
          : "실행 중인 게임을 먼저 종료해 주세요."
      });
    }
    if (!gmCli.yypPath) {
      return res.status(404).json({ ...getGameStatus(), error: "No .yyp project was detected" });
    }

    const projectName = path.basename(gmCli.yypPath, path.extname(gmCli.yypPath));
    let options;
    try {
      options = resolveWindowsBuildOptions(req.body, { projectRoot, projectName });
    } catch (error) {
      return res.status(error?.statusCode || 400).json({
        ...getGameStatus(),
        error: error instanceof Error ? error.message : "잘못된 빌드 옵션입니다."
      });
    }

    gameStarting = true;
    try {
    if (options.cleanFirst) {
      try {
        await performClean();
      } catch (error) {
        return res.status(error?.statusCode || 500).json({
          ...getGameStatus(),
          ok: false,
          error: error instanceof Error ? error.message : "빌드 캐시 정리에 실패했습니다."
        });
      }
    }

    gameLogs = [];
    lastGameLogLine = null;
    gameLastError = null;
    gameLastExitCode = null;
    activeBuildMode = "package";
    windowsBuildState = {
      ...windowsBuildState,
      active: true,
      runtime: options.runtime,
      packageType: options.packageType,
      config: options.config,
      outputPath: options.outputPath,
      outputDir: options.outputDir,
      fileName: options.fileName,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      lastExitCode: null,
      error: null
    };
    setGameStatus("building");

    let cacheRoot;
    try {
      ({ cacheRoot } = await gmCli.getOfficialCacheRoot());
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to resolve gm-cli cache";
      appendGameLog("stderr", message);
      activeBuildMode = null;
      windowsBuildState = { ...windowsBuildState, active: false, finishedAt: new Date().toISOString(), error: message };
      setGameStatus("error");
      return res.status(500).json({ ...getGameStatus(), error: message });
    }

    try {
      fs.mkdirSync(options.outputDir, { recursive: true });
      const args = buildWindowsPackageArgs({ cacheRoot, yypPath: gmCli.yypPath, options });
      const command = gmCli.gmCliCommand(args);
      const display = [command.file, ...command.args].map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)).join(" ");
      appendGameLog("stdout", `Starting Windows ${options.runtime.toUpperCase()} package build (${options.packageType.toUpperCase()})`);
      appendGameLog("stdout", `Output: ${options.outputPath}`);
      appendGameLog("stdout", `Command: ${display}`);

      const child = spawn(command.file, command.args, {
        cwd: projectRoot,
        env: gmCli.getGmCliEnv(),
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      });
      gameProcess = child;
      appendGameLog("stdout", `gm-cli package process started (pid ${child.pid})`);

      const stdoutBuffer = createGameOutputBuffer("stdout");
      const stderrBuffer = createGameOutputBuffer("stderr");
      child.stdout?.on("error", (error) => appendGameLog("stderr", error.message));
      child.stderr?.on("error", (error) => appendGameLog("stderr", error.message));
      child.stdout?.on("data", (chunk) => stdoutBuffer.push(chunk));
      child.stderr?.on("data", (chunk) => stderrBuffer.push(chunk));

      child.on("error", (error) => {
        appendGameLog("stderr", error.message);
        gameLastExitCode = null;
        windowsBuildState = {
          ...windowsBuildState,
          active: false,
          finishedAt: new Date().toISOString(),
          lastExitCode: null,
          error: error.message
        };
        activeBuildMode = null;
        gameProcess = null;
        setGameStatus("error");
      });

      child.on("close", (code, signal) => {
        if (gameProcess !== child) return;
        const exitCode = typeof code === "number" ? code : signal ? 1 : null;
        stdoutBuffer.flush();
        stderrBuffer.flush();
        gameLastExitCode = exitCode;
        gameProcess = null;
        activeBuildMode = null;

        let outputExists = false;
        let outputSize = 0;
        if (exitCode === 0) {
          try {
            const stat = fs.statSync(options.outputPath);
            outputExists = stat.isFile();
            outputSize = stat.size;
          } catch {
            outputExists = false;
          }
        }

        if (exitCode === 0 && outputExists) {
          const resolved = path.resolve(options.outputPath);
          allowedBuildArtifacts.set(resolved.toLowerCase(), resolved);
          windowsBuildState = {
            ...windowsBuildState,
            active: false,
            finishedAt: new Date().toISOString(),
            lastExitCode: 0,
            lastOutputFile: resolved,
            lastOutputSize: outputSize,
            error: null
          };
          gameLastError = null;
          appendGameLog("stdout", `Windows 빌드 완료: ${resolved} (${(outputSize / (1024 * 1024)).toFixed(2)} MB)`);
          setGameStatus("idle");
        } else {
          const message = exitCode === 0
            ? `빌드 프로세스는 종료됐지만 출력 파일을 찾지 못했습니다: ${options.outputPath}`
            : `Windows 빌드 실패 (code ${exitCode}${signal ? `, signal ${signal}` : ""})`;
          appendGameLog("stderr", message);
          gameLastError = parseGameMakerLastError(exitCode) || {
            summary: message,
            rawTrace: gameLogs.slice(-80).join("\n"),
            exitCode,
            timestamp: new Date().toISOString()
          };
          windowsBuildState = {
            ...windowsBuildState,
            active: false,
            finishedAt: new Date().toISOString(),
            lastExitCode: exitCode,
            error: gameLastError.summary || message
          };
          setGameStatus("error");
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to start Windows package build";
      appendGameLog("stderr", message);
      activeBuildMode = null;
      gameProcess = null;
      windowsBuildState = {
        ...windowsBuildState,
        active: false,
        finishedAt: new Date().toISOString(),
        lastExitCode: null,
        error: message
      };
      setGameStatus("error");
      return res.status(500).json({ ...getGameStatus(), error: message });
    }

    res.status(202).json({ ...getGameStatus(), started: true, options });
    } finally {
      gameStarting = false;
    }
  });

  app.post(`${routePrefix}/cancel`, async (_req, res) => {
    if (activeBuildMode !== "package" && !windowsBuildState.active) {
      return res.json({ ...getGameStatus(), stopped: false });
    }
    const stopped = await stopActiveGame("Windows package build cancelled.");
    windowsBuildState = {
      ...windowsBuildState,
      active: false,
      finishedAt: new Date().toISOString(),
      lastExitCode: gameLastExitCode,
      error: "빌드가 취소되었습니다."
    };
    activeBuildMode = null;
    res.json({ ...getGameStatus(), stopped });
  });

  app.post(`${routePrefix}/reveal`, async (req, res) => {
    try {
      const target = resolveAuthorizedBuildFile(req.body);
      const result = await revealBuildFile(target);
      res.json({ ...result, path: target });
    } catch (error) {
      res.status(error?.statusCode || 500).json({ error: error instanceof Error ? error.message : "폴더 열기 실패" });
    }
  });

  app.get(`${routePrefix}/download`, (req, res) => {
    try {
      const target = resolveAuthorizedBuildFile(req.query);
      res.download(target, path.basename(target));
    } catch (error) {
      res.status(error?.statusCode || 500).json({ error: error instanceof Error ? error.message : "다운로드 실패" });
    }
  });
}

registerCleanRoutes("/api/local/clean");
registerCleanRoutes("/local/clean");

registerGameRoutes("/api/local/game");
registerGameRoutes("/local/game");

registerWindowsBuildRoutes("/api/local/build/windows");
registerWindowsBuildRoutes("/local/build/windows");

app.get("/api/local/files", (req, res) => {
  const relative = String(req.query.path || "");
  if (!relative) return res.status(400).json({ error: "path is required" });
  const filePath = manager.resolveSafe(relative);
  if (!filePath) return res.status(400).json({ error: "Invalid project path" });
  const stat = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stat?.isFile()) return res.status(404).json({ error: "File not found" });
  res.json({ path: relative, content: fs.readFileSync(filePath, "utf8"), mtime: stat.mtimeMs });
});

app.post("/api/local/files/read", (req, res) => {
  const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
  if (paths.length > 50) return res.status(400).json({ error: "Maximum 50 files can be attached" });
  const attached = [];
  for (const relative of paths) {
    if (typeof relative !== "string") continue;
    const filePath = manager.resolveSafe(relative);
    if (!filePath) return res.status(400).json({ error: `Invalid project path: ${relative}` });
    if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) continue;
    let content = fs.readFileSync(filePath, "utf8");
    const relativePath = relative.replace(/\\/g, "/");
    if (/^rooms\/[^/]+\/[^/]+\.yy$/i.test(relativePath)) {
      try {
        const parsed = JSON.parse(stripTrailingCommas(content));
        const instanceLayers = [];
        const visit = (layer) => {
          if (!layer || typeof layer !== "object") return;
          if (layer["$GMRInstanceLayer"] !== undefined || layer.resourceType === "GMRInstanceLayer") {
            const name = layer.name || layer["%Name"];
            if (typeof name === "string" && name.trim()) instanceLayers.push(name);
          }
          if (Array.isArray(layer.layers)) layer.layers.forEach(visit);
        };
        (Array.isArray(parsed.layers) ? parsed.layers : []).forEach(visit);
        content = JSON.stringify({
          roomName: parsed["%Name"] || path.basename(relativePath, ".yy"),
          width: Number(parsed.width || 0),
          height: Number(parsed.height || 0),
          instanceLayers: [...new Set(instanceLayers)]
        });
      } catch {
        content = content.slice(0, 3000);
      }
    }
    attached.push({
      path: relativePath,
      content
    });
  }
  res.json({ files: attached });
});

function executeLocalReadTool(name, args) {
  try {
    if (name === "read_file") return executeReadFile(args);
    if (name === "get_room_info") return executeGetRoomInfo(args);
    if (name === "get_object_info") return executeGetObjectInfo(args);
    if (name === "search_gml") return executeSearchGml(args);
    return { ok: false, error: `Unknown tool: ${name}`, hint: "사용 가능한 도구: read_file, get_room_info, get_object_info, search_gml, get_manual" };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : `${name} 실행 중 오류가 발생했습니다.`,
      hint: "입력 경로나 이름을 확인하고 search_gml 또는 get_object_info로 실제 리소스를 찾으세요."
    };
  }
}

function saveSoundBufferFile(name, buffer, ext, { duration, sampleRate, bitDepth } = {}) {
  const { directory, metadata, yyPath } = loadSound(name);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw Object.assign(new Error("Audio payload is empty"), { status: 400 });
  }
  const normalizedExt = ext.toLocaleLowerCase();
  if (!SOUND_EXTENSIONS.has(normalizedExt)) {
    throw Object.assign(new Error("Unsupported audio extension."), { status: 400 });
  }
  const soundFile = `${name}${normalizedExt}`;
  const targetFile = path.join(directory, soundFile);
  return withProjectBackup([directory, yyPath], (backupRoot) => {
    fs.mkdirSync(directory, { recursive: true });
    writeFileAtomicSync(targetFile, buffer);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (path.extname(entry.name).toLowerCase() === ".yy") continue;
      const entryPath = path.join(directory, entry.name);
      const isOldSoundFile = entry.name === name || entry.name.startsWith(`${name}.`);
      if (isOldSoundFile && entryPath !== targetFile) rmWithRetrySync(entryPath, { force: true });
    }
    metadata.soundFile = soundFile;
    if (Number.isFinite(Number(duration)) && Number(duration) >= 0) metadata.duration = Number(duration);
    if (Number.isFinite(Number(sampleRate)) && Number(sampleRate) > 0) metadata.sampleRate = Number(sampleRate);
    if ([0, 1].includes(Number(bitDepth))) metadata.bitDepth = Number(bitDepth);
    writeGmYy(yyPath, metadata);
    return {
      ok: true,
      soundFile,
      duration: Number(metadata.duration ?? 0),
      sampleRate: Number(metadata.sampleRate ?? 44100),
      sizeBytes: fs.statSync(targetFile).size,
      backupPath: path.relative(projectRoot, backupRoot).replace(/\\/g, "/")
    };
  });
}

const agentBusy = registerAgent(app, {
  diagnose: gmlParserManager.diagnose,
  saveSoundBuffer: saveSoundBufferFile,
  withWriteLock: (action) => projectLocks.write.run(action),
  async reloadObjectParser(name) {
    await gmlParserManager.reloadObjectInParser(name).catch(() => gmlParserManager.refresh().catch(() => {}));
    invalidateGmlProjectSymbols();
  },
  gameBusy: () => Boolean(gameStarting || cleanInProgress || (gameProcess && gameProcess.exitCode === null)),
  stopGame: () => stopActiveGame("플레이 검사를 위해 실행 중인 게임을 종료했습니다."),
  async withPlaytestLock(action) {
    if (playtestInProgress || cleanInProgress || gameStarting) {
      throw Object.assign(new Error("다른 빌드/정리/플레이 검사가 진행 중입니다. 잠시 후 다시 시도하세요."), { preLaunch: true });
    }
    playtestInProgress = true;
    try {
      return await action();
    } finally {
      playtestInProgress = false;
      activePlaytestStop = null;
    }
  },
  registerPlaytestStop(stopFn) {
    activePlaytestStop = stopFn;
    return () => {
      if (activePlaytestStop === stopFn) activePlaytestStop = null;
    };
  },
  compileVm: async ctx => (await import("./project/agentCompile.js")).compileVm(ctx),
  recordInterrupted(userMessageId, data, sessionId) {
    // A closed tab cannot append the reply with the manual rollback handle.
    void projectLocks.chat.run(() => {
      const messages = readChatLog(sessionId);
      const user = messages.at(-1);
      if (!userMessageId || user?.role !== "user" || user.id !== userMessageId) return;
      writeChatLog([...messages, { role: "assistant", id: userMessageId + "-reply", data }], sessionId);
    });
  },
  planChanged() { broadcast({ planRevision: randomUUID() }); },
  manager, gmCli, projectRoot, requireProjectYyp, getProjectResourceOrderPath,
  referencedTilesets: name => refreshReferencedOutputTilesets(name, true),
  assertSafeProjectPath, readFile: executeReadFile, crud: controllers.call, normalizeIncludedPath, includedTextExtensions,
  refresh(paths) {
    if (paths.includes(gamePlanPath)) {
      broadcast({ planRevision: randomUUID() });
      paths = paths.filter(path => path !== gamePlanPath);
      if (!paths.length) return;
    }
    manager.initialize();
    resetSpriteCache();
    invalidateGmlProjectSymbols();
    if (paths.some((p) => /\.(?:gml|yy|yyp)$/i.test(p))) {
      void gmlParserManager.refresh().catch(() => {});
    }
    for (const relative of paths) manager.updateFileCache(relative);
    broadcast({ status: "synchronized", projectMap: manager.projectMap, recentlyModified: manager.recentlyModified,
      agentChange: { id: randomUUID(), paths } });
  }
});

app.post("/api/local/command", async (req, res) => {
  const prompt = String(req.body?.prompt || "").trim();
  const mode = req.body?.mode || "auto";
  const reasoningEffort = ["low", "medium", "high"].includes(String(req.body?.reasoningEffort || "").toLowerCase())
    ? req.body.reasoningEffort
    : "low";
  const attachedPaths = Array.isArray(req.body?.attachedPaths) ? req.body.attachedPaths : [];
  const chatHistory = Array.isArray(req.body?.chatHistory) ? req.body.chatHistory.slice(-4) : [];
  const apiKey = process.env.API_KEY || "";

  async function sendCommand(paths) {
    const read = await (await fetch(`http://127.0.0.1:${localPort}/api/local/files/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths })
    })).json();
    const resourceNames = (type) => (manager.projectMap?.resources?.[type] || [])
      .map((item) => typeof item === "string" ? item : item?.name)
      .filter(Boolean);
    const objectNames = resourceNames("objects");
    const recentObjectNames = (Array.isArray(manager.recentlyModified) ? manager.recentlyModified : [])
      .map((item) => String(typeof item === "string" ? item : item?.path || "").replace(/\\/g, "/").match(/^objects\/([^/]+)\//)?.[1])
      .filter(Boolean);
    const projectContext = {
      objectCount: objectNames.length,
      objects: [...new Set([...recentObjectNames, ...objectNames])],
      rooms: resourceNames("rooms"),
      scripts: resourceNames("scripts"),
      sprites: resourceNames("sprites"),
      sounds: resourceNames("sounds"),
      roomLayers: manager.projectMap?.roomLayers || {},
      roomMeta: manager.projectMap?.roomMeta || {},
      availableLibraries: scanAvailableLibraries(),
      workLog: readWorkLog(5),
      recentlyModified: manager.recentlyModified || []
    };
    const projectMapSlim = {
      projectName: manager.projectMap?.projectName || null,
      yypPath: manager.projectMap?.yypPath || null,
      naming: manager.projectMap?.naming?.prefixes ? { prefixes: manager.projectMap.naming.prefixes } : {},
      projectContext
    };
    const response = await fetch(`${assetServerUrl}/api/agent/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({
        prompt,
        mode,
        reasoningEffort,
        projectMap: projectMapSlim,
        projectContext,
        availableLibraries: projectContext.availableLibraries,
        projectFunctions: scanProjectFunctions(read.files || []),
        attachedFiles: read.files || [],
        recentlyModified: manager.recentlyModified,
        workLogContext: readWorkLog(5),
        chatHistory
      })
    });
    return { response, data: await response.json() };
  }

  try {
    let { response, data } = await sendCommand(attachedPaths);
    if (response.ok && data.status === "need_files" && data.requestedPaths?.length) {
      const merged = [...new Set([...attachedPaths, ...data.requestedPaths])].slice(0, 50);
      ({ response, data } = await sendCommand(merged));
    }
    if (!response.ok) return res.status(response.status).json(data);
    res.json(data);
  } catch (error) {
    res.status(502).json({
      status: "ok",
      intent: "complex_task",
      routeUsed: "local safety fallback",
      reply: error instanceof Error ? error.message : "Local command relay failed",
      actions: []
    });
  }
});

async function handleLocalApply(req, res) {
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
  const messageId = String(req.body?.messageId || "").trim();
  const originalRequest = String(req.body?.request || "").trim().slice(0, 200);
  const summary = String(req.body?.summary || "").trim().slice(0, 200);
  const onConflict = ["skip", "overwrite"].includes(req.body?.onConflict)
    ? req.body.onConflict
    : "error";
  if (!changes.length) return res.status(400).json({ error: "No changes supplied" });

  if (messageId) {
    const chatMessages = readChatLog();
    const chatMessage = chatMessages.find((item) => item.id === messageId);
    if (chatMessage?.applyState?.status === "applied") {
      return res.status(409).json({
        code: "ALREADY_APPLIED",
        error: "이미 프로젝트에 적용된 변경사항입니다."
      });
    }
  }

  const applied = [];
  const validationWarnings = [];
  try {
    for (const change of changes) {
      if (change.type === "upsert_object_event") {
        let normalizedEvent = String(change.event || "");
        try {
          normalizedEvent = resolveObjectEventSpec(change.event).normalizedName;
        } catch {}
        const result = await gmCli.upsertObjectEvent({
          objectName: change.objectName,
          event: normalizedEvent,
          mode: change.mode || "replace",
          code: change.code || "",
          search: change.search,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "upsert_object_event",
          objectName: change.objectName,
          event: normalizedEvent,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "delete_object_event") {
        let normalizedEvent = String(change.event || "");
        try {
          normalizedEvent = resolveObjectEventSpec(change.event).normalizedName;
        } catch {}
        const result = gmCli.deleteObjectEvent({
          objectName: change.objectName,
          event: normalizedEvent,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "delete_object_event",
          objectName: change.objectName,
          event: normalizedEvent,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "room_update_instance") {
        const action = String(change.action || "");
        if (action === "move" && (!Number.isFinite(Number(change.x)) || !Number.isFinite(Number(change.y)))) {
          return res.status(400).json({ error: "room_update_instance move requires numeric x and y" });
        }
        const result = gmCli.updateRoomInstance({
          roomName: change.roomName,
          instanceName: change.instanceName,
          objectName: change.objectName,
          action,
          x: change.x,
          y: change.y,
          creationCode: change.creationCode,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "room_update_instance",
          roomName: change.roomName,
          instanceName: result.instance?.name || change.instanceName,
          action,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "delete_resource") {
        const result = gmCli.deleteResource({
          resourceType: change.resourceType,
          name: change.name,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        if (Array.isArray(result.warnings)) validationWarnings.push(...result.warnings);
        applied.push({
          type: "delete_resource",
          resourceType: change.resourceType,
          name: change.name,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "upsert_object") {
        const result = await gmCli.upsertObject({
          name: change.name,
          sprite: change.sprite,
          parent: change.parent,
          solid: change.solid,
          visible: change.visible,
          persistent: change.persistent,
          events: Array.isArray(change.events) ? change.events : []
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "upsert_object",
          name: change.name,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "upsert_script") {
        const result = await gmCli.upsertScript({
          name: change.name,
          mode: change.mode || "replace",
          code: change.code || "",
          search: change.search,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "upsert_script",
          name: change.name,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "upsert_font") {
        const result = gmCli.upsertFont({
          name: change.name,
          fontName: change.fontName,
          size: change.size,
          bold: change.bold,
          italic: change.italic,
          antiAlias: change.antiAlias,
          usesSDF: change.usesSDF,
          rangePresets: Array.isArray(change.rangePresets) ? change.rangePresets : undefined,
          customRanges: Array.isArray(change.customRanges) ? change.customRanges : undefined,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "upsert_font",
          name: change.name,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "update_sound_properties") {
        const result = gmCli.updateSoundProperties({
          soundName: change.soundName,
          volume: change.volume,
          compression: change.compression,
          channelType: change.channelType,
          sampleRate: change.sampleRate,
          bitRate: change.bitRate,
          bitDepth: change.bitDepth,
          preload: change.preload,
          audioGroup: change.audioGroup,
          description: change.description
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "update_sound_properties",
          soundName: change.soundName,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "upsert_sequence") {
        const result = gmCli.upsertSequence({
          name: change.name,
          length: change.length,
          playbackSpeed: change.playbackSpeed,
          playback: change.playback,
          origin: change.origin,
          tracks: Array.isArray(change.tracks) ? change.tracks : []
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "upsert_sequence",
          name: change.name,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "upsert_room") {
        const result = gmCli.upsertRoom({ name: change.name });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({ type: "upsert_room", name: change.name, targetPath: result.path, method: "room-upsert" });
        continue;
      }
      if (change.type === "upsert_shader") {
        const result = gmCli.upsertShader({ name: change.name });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({ type: "upsert_shader", name: change.name, targetPath: result.path, method: "shader-upsert" });
        continue;
      }
      if (change.type === "upsert_animcurve") {
        const result = gmCli.upsertAnimcurve({ name: change.name });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({ type: "upsert_animcurve", name: change.name, targetPath: result.path, method: "animcurve-upsert" });
        continue;
      }
      if (change.type === "create_object") {
        const result = await gmCli.createObject({
          name: change.name,
          createGml: change.createGml || change.content || "",
          onConflict
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "create_object",
          name: change.name,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (change.type === "add_instance" || change.type === "room_add_instance") {
        const safeX = Number.isFinite(Number(change.x)) ? Number(change.x) : 0;
        const safeY = Number.isFinite(Number(change.y)) ? Number(change.y) : 0;
        const result = await gmCli.addInstance({
          roomName: change.roomName,
          objectName: change.objectName,
          x: safeX,
          y: safeY,
          layer: change.layerName || change.layer || "",
          createLayerIfMissing: change.createLayerIfMissing === true,
          onConflict
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        applied.push({
          type: "add_instance",
          roomName: change.roomName,
          objectName: change.objectName,
          targetPath: result.targetPath,
          backup: result.backup,
          method: result.method,
          layerAdjustment: result.layerAdjustment || null
        });
        continue;
      }
      if (change.type === "duplicate_resource") {
        const result = await gmCli.duplicateResource({
          resourceType: change.resourceType,
          sourceName: change.sourceName,
          targetName: change.targetName,
          onConflict
        });
        manager.initialize();
        broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
        if (result.skipped) {
          applied.push({
            type: "duplicate_resource",
            skipped: true,
            targetPath: result.targetPath,
            resourceType: change.resourceType,
            sourceName: change.sourceName,
            targetName: change.targetName
          });
          continue;
        }
        applied.push({
          type: "duplicate_resource",
          resourceType: change.resourceType,
          sourceName: change.sourceName,
          targetName: change.targetName,
          backup: result.backup,
          method: result.method
        });
        continue;
      }
      if (path.extname(change.path).toLowerCase() !== ".gml") {
        return res.status(400).json({ error: "Use gm-cli for non-GML resources; direct .yy/.yyp modification is not supported" });
      }
      const target = manager.resolveSafe(change.path);
      if (!target) return res.status(400).json({ error: `Invalid project path: ${change.path}` });
      const name = change.name || path.basename(path.dirname(change.path));
      const result = await gmCli.applyGmlFile({
        relativePath: change.path,
        content: change.content,
        edits: change.edits,
        name
      });
      if (Array.isArray(result.warnings)) validationWarnings.push(...result.warnings);
      manager.updateFileCache(change.path);
      manager.recentlyModified.unshift(change.path);
      manager.recentlyModified = [...new Set(manager.recentlyModified)].slice(0, 20);
      applied.push({ path: change.path, backup: result.backup });
    }
    broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified });
    const now = new Date();
    const id = now.toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15).replace(/\.\d{3}Z$/, "");
    const backupIds = applied.map((item) => item.backup).filter(Boolean);
    const backupId = backupIds[0]?.split("/").pop() || id;
    const entitySet = new Set();
    for (const match of originalRequest.matchAll(/\b(?:r|obj|spr|snd|scr|shd|fnt)[A-Za-z0-9_]+\b/g)) entitySet.add(match[0]);
    for (const change of changes) {
      if (change.sourceName) entitySet.add(change.sourceName);
      if (change.targetName) entitySet.add(change.targetName);
      if (change.objectName) entitySet.add(change.objectName);
      if (change.instanceName) entitySet.add(change.instanceName);
      if (change.name) entitySet.add(change.name);
      if (change.path) entitySet.add(path.basename(change.path, ".gml"));
      if (change.resourceType && change.targetName) entitySet.add(change.targetName);
    }
    const workChanges = changes.filter((change) => [
      "edit_gml",
      "create_gml",
      "upsert_object_event",
      "delete_object_event",
      "upsert_object",
      "upsert_script",
      "room_update_instance",
      "delete_resource"
    ].includes(change.type)).map((change) => {
      const diffLines = [];
      for (const edit of Array.isArray(change.edits) ? change.edits : []) {
        for (const line of String(edit.oldText || "").split(/\r?\n/).slice(0, 15)) {
          if (line) diffLines.push(`- ${line}`);
        }
        for (const line of String(edit.newText || "").split(/\r?\n/).slice(0, 15)) {
          if (line) diffLines.push(`+ ${line}`);
        }
      }
      if (!Array.isArray(change.edits) && change.content) {
        diffLines.push(`+ ${String(change.content).split(/\r?\n/).slice(0, 15).join("\n+ ")}`);
      }
      if (change.type === "upsert_object_event") diffLines.push(`+ ${change.objectName}/${change.event}`);
      if (change.type === "delete_object_event") diffLines.push(`- ${change.objectName}/${change.event}`);
      if (change.type === "upsert_object") diffLines.push(`+ object ${change.name}`);
      if (change.type === "upsert_script") diffLines.push(`+ script ${change.name}`);
      if (change.type === "upsert_font") diffLines.push(`+ font ${change.name}`);
      if (change.type === "update_sound_properties") diffLines.push(`~ sound ${change.soundName}`);
      if (change.type === "upsert_sequence") diffLines.push(`+ sequence ${change.name}`);
      if (change.type === "room_update_instance") diffLines.push(`${change.action === "delete" ? "-" : "~"} room ${change.roomName}/${change.instanceName || change.objectName}`);
      if (change.type === "delete_resource") diffLines.push(`- ${change.resourceType} ${change.name}`);
      return {
        type: change.type === "edit_gml" || change.type === "create_gml" ? "edit_gml" : change.type,
        path: change.path || (
          change.type === "upsert_object_event"
            ? `objects/${change.objectName}`
            : change.type === "upsert_object"
              ? `objects/${change.name}`
              : change.type === "upsert_font"
                ? `fonts/${change.name}`
                : change.type === "update_sound_properties"
                  ? `sounds/${change.soundName}`
                  : change.type === "upsert_sequence"
                    ? `sequences/${change.name}`
                    : `scripts/${change.name}`
        ),
        diff: diffLines.slice(0, 15).join("\n")
      };
    });
    appendWorkLog({
      id,
      timestamp: now.toISOString(),
      request: originalRequest,
      summary,
      entities: [...entitySet].slice(0, 30),
      changes: workChanges,
      applied: true,
      backupId
    });
    if (messageId) {
      const chatMessages = readChatLog();
      let found = false;
      const updated = chatMessages.map((chatMessage) => {
        if (chatMessage.id !== messageId) return chatMessage;
        found = true;
        return {
          ...chatMessage,
          applyState: {
            status: "applied",
            appliedAt: now.toISOString(),
            backupId,
            appliedSummary: summary || "프로젝트 변경사항 적용 완료"
          }
        };
      });
      if (found) writeChatLog(updated);
    }
    res.json({
      applied,
      warnings: validationWarnings,
      projectMap: manager.projectMap,
      backupId,
      appliedAt: now.toISOString()
    });
  } catch (error) {
    if (error?.code === "ALREADY_EXISTS") {
      setChatApplyState(messageId, { status: "error", appliedAt: null, backupId: null, appliedSummary: error.message });
      return res.status(409).json({
        code: "ALREADY_EXISTS",
        targetPath: error.targetPath,
        error: error.message
      });
    }
    setChatApplyState(messageId, { status: "error", appliedAt: null, backupId: null, appliedSummary: error instanceof Error ? error.message : "Apply failed" });
    res.status(500).json({ error: error instanceof Error ? error.message : "Apply failed" });
  }
}

app.post("/api/local/apply", handleLocalApply);
app.post("/local/apply", handleLocalApply);

function assertSafeExternalAssetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    throw Object.assign(new Error("Invalid sourceUrl"), { status: 400 });
  }
  if (parsed.protocol !== "https:") {
    throw Object.assign(new Error("Only HTTPS sourceUrl is allowed"), { status: 400 });
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host === "metadata.google.internal" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
    /^0\./.test(host) ||
    host === "::1" ||
    /^(?:fc|fd|fe80:)/i.test(host)
  ) {
    throw Object.assign(new Error("Private or loopback sourceUrl is not allowed"), { status: 403 });
  }
  return parsed;
}

function assertSafeLocalSourceFile(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw Object.assign(new Error("Source file path is required"), { status: 400 });
  }
  const candidate = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(projectRoot, rawPath);
  assertSafeProjectPath(candidate);
  if (!fs.existsSync(candidate) || fs.lstatSync(candidate).isSymbolicLink() || !fs.statSync(candidate).isFile()) {
    throw Object.assign(new Error("Source file must exist inside the active project"), { status: 400 });
  }
  return assertSafeProjectPath(fs.realpathSync.native(candidate));
}

app.post("/api/local/gm-cli/add-resource", async (req, res) => {
  const { type, name, folder, sourcePath, sourceUrl, fshPath, vshPath, gmlPath } = req.body || {};
  let tempDir = null;
  try {
    let resolvedSource = sourcePath ? assertSafeLocalSourceFile(sourcePath) : null;
    if (sourceUrl) {
      const parsedUrl = assertSafeExternalAssetUrl(sourceUrl);
      const ac = new AbortController();
      const timeout = setTimeout(() => ac.abort(), 30_000);
      try {
        const response = await fetch(parsedUrl.href, { signal: ac.signal, redirect: "error" });
        if (!response.ok) throw Object.assign(new Error(`Failed to download generated asset (${response.status})`), { status: 502 });
        const MAX_ASSET_BYTES = 32 * 1024 * 1024;
        const contentLen = Number(response.headers.get("content-length") || 0);
        if (contentLen > MAX_ASSET_BYTES) {
          throw Object.assign(new Error("Downloaded asset exceeds 32MB limit"), { status: 413 });
        }
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.byteLength > MAX_ASSET_BYTES) {
          throw Object.assign(new Error("Downloaded asset exceeds 32MB limit"), { status: 413 });
        }
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gm-asset-"));
        const rawBase = path.basename(parsedUrl.pathname).replace(/[^A-Za-z0-9_.-]/g, "_");
        resolvedSource = path.join(tempDir, rawBase && rawBase !== "." && rawBase !== ".." ? rawBase : "asset");
        fs.writeFileSync(resolvedSource, buf);
      } finally {
        clearTimeout(timeout);
      }
    }
    let result;
    if (type === "sprite") {
      result = await gmCli.addSprite({ name, pngPath: resolvedSource, folder });
    } else if (type === "sound") {
      result = await gmCli.addSound({ name, soundPath: resolvedSource, folder });
    } else if (type === "script") {
      const safeGml = gmlPath ? assertSafeLocalSourceFile(gmlPath) : resolvedSource;
      result = await gmCli.addScript({ name, gmlPath: safeGml, folder });
    } else if (type === "shader") {
      const safeFsh = fshPath ? assertSafeLocalSourceFile(fshPath) : resolvedSource;
      const safeVsh = assertSafeLocalSourceFile(vshPath);
      result = await gmCli.addShader({ name, fshPath: safeFsh, vshPath: safeVsh, folder });
    } else {
      return res.status(400).json({ error: "Unsupported gm-cli resource type" });
    }
    manager.parseProject();
    broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
    res.json({ applied: true, result, projectMap: manager.projectMap });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 502;
    res.status(status).json({
      error: error instanceof Error ? error.message : "gm-cli resource registration failed"
    });
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

const recentSelfWrites = new Map();
const SELF_WRITE_TTL_MS = 650;
const watchPathKey = (filePath) => process.platform === "win32"
  ? path.resolve(filePath).toLowerCase()
  : path.resolve(filePath);
function sourceStamp(filePath) {
  if (!/\.gml$/i.test(filePath)) return;
  const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
  return stat && [stat.ino, stat.mtimeNs, stat.size].join("/");
}
const unregisterSelfWrite = registerSelfWriteObserver((resolvedPath) => {
  resources.watch(resolvedPath);
  liveProject.change(resolvedPath);
  const key = watchPathKey(resolvedPath);
  const now = Date.now();
  recentSelfWrites.set(key, { time: now, stamp: sourceStamp(resolvedPath) });
  if (recentSelfWrites.size > 256) {
    for (const [k, entry] of recentSelfWrites) {
      if (now - entry.time > SELF_WRITE_TTL_MS * 2) recentSelfWrites.delete(k);
    }
  }
});
function isRecentSelfWrite(filePath) {
  const key = watchPathKey(filePath);
  const entry = recentSelfWrites.get(key);
  if (!entry) return false;
  // Another editor can replace the source immediately after our atomic write.
  if (Date.now() - entry.time <= SELF_WRITE_TTL_MS && entry.stamp === sourceStamp(filePath)) return true;
  recentSelfWrites.delete(key);
  return false;
}

const watcher = startProjectWatcher(() => chokidar.watch(projectRoot, {
  ignored: (input) => {
    const normalized = input.replace(/\\/g, "/");
    const base = path.posix.basename(normalized);
    if (/\.tmp(?:$|[.-])/i.test(base) || /\.bak-[0-9a-f]+$/i.test(base) || /\.stage-[0-9a-f]+$/i.test(base)) {
      return true;
    }
    return normalized.includes("/.gm_cache/") || normalized.endsWith("/.gm_cache") ||
      normalized.includes("/.git/") ||
      normalized.includes("/_gm_client/") ||
      normalized.endsWith("/.git") ||
      normalized.endsWith("/_gm_client");
  },
  persistent: true,
  followSymlinks: false,
  ignoreInitial: true
}), {
  onFile: handleProjectFile,
  onReady(recovered) {
    if (recovered) {
      pendingWatchResetSprites = true;
      invalidateGmlIndex();
      refreshWatchedProject();
    }
    liveProject.ready(recovered);
  },
  onFailure(error) {
    liveProject.interrupted();
    console.error("[Project watcher] Retrying", error.code || error.message);
  }
});
let projectRetry;
let watchBroadcastTimer;
let pendingWatchResetSprites = false;
function scheduleProjectBroadcast() {
  clearTimeout(watchBroadcastTimer);
  watchBroadcastTimer = setTimeout(() => {
    if (!disposed) broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
  }, 120);
}

function refreshWatchedProject(attempt = 0) {
  if (disposed) return;
  clearTimeout(projectRetry);
  const resetSprites = pendingWatchResetSprites;
  pendingWatchResetSprites = false;
  try {
    manager.parseProject();
    resources.registrations(manager.projectMap.resources);
    if (resetSprites) resetSpriteCache(true);
    broadcast({ status: "synchronized", recentlyModified: manager.recentlyModified, projectMap: manager.projectMap });
  } catch (error) {
    pendingWatchResetSprites = pendingWatchResetSprites || resetSprites;
    // Editors may replace the file in several writes. Keep the last valid map.
    if (attempt < 3) projectRetry = setTimeout(() => refreshWatchedProject(attempt + 1), 200 * 2 ** attempt);
    else console.error("[Project watcher] Could not refresh project:", error.message);
  }
}

function handleProjectFile(event, filePath) {
  if (disposed) return;
  try {
    resources.watch(filePath);
    liveProject.change(filePath, event);
    const relative = manager.toRelative(filePath);
    const extension = path.extname(relative).toLowerCase();
    const selfWrite = isRecentSelfWrite(filePath);
    if (extension === ".yyp") {
      pendingWatchResetSprites = true;
      if (!selfWrite) invalidateGmlIndex();
      clearTimeout(projectRetry);
      projectRetry = setTimeout(() => refreshWatchedProject(), 150);
    } else if (extension === ".gml" || extension === ".yy") {
      if (relative.startsWith("sprites/")) spriteMetadataCache.delete(path.resolve(filePath));
      if (event === "unlink") manager.fileCache.delete(relative);
      else manager.updateFileCache(relative);
      if (!selfWrite) {
        if (extension === ".gml" && event === "change") invalidateGmlIndex([relative]);
        else if (extension === ".gml" || relative.startsWith("objects/") || relative.startsWith("scripts/")) invalidateGmlIndex();
        else invalidateGmlProjectSymbols();
      }
      if ((extension === ".yy" && relative.startsWith("rooms/")) ||
          (extension === ".gml" && relative.startsWith("objects/") && event !== "change")) {
        // Coalesce multi-file IDE saves and directory renames.
        clearTimeout(projectRetry);
        projectRetry = setTimeout(() => refreshWatchedProject(), 150);
        return;
      }
      if (selfWrite) return;
      scheduleProjectBroadcast();
    }
  } catch (error) {
    console.warn("[Project watcher]", filePath, error.message);
  }
}

function stopGameOnExit() {
  if (typeof activePlaytestStop === "function") {
    try { activePlaytestStop(); } catch {}
    activePlaytestStop = null;
  }
  if (!gameProcess?.pid) return;
  killProcessTreeFireAndForget(gameProcess);
}

return {
  router: app, project, manager,
  waitForIdleWrites: () => projectLocks.write.run(() => {}),
  busy: () => agentBusy() || projectLocks.write.locked || cleanInProgress || gameStarting || playtestInProgress || Boolean(gameProcess) || ["building", "cleaning", "running"].includes(gameStatus),
  async close(exiting = false) {
    disposed = true;
    resources.close();
    liveProject.close();
    unregisterSelfWrite();
    if (exiting) stopGameOnExit();
    else if (typeof activePlaytestStop === "function") {
      try { activePlaytestStop(); } catch {}
      activePlaytestStop = null;
    }
    clearTimeout(projectRetry);
    clearTimeout(watchBroadcastTimer);
    clearTimeout(gameLogBroadcastTimer);
    gameLogBroadcastTimer = null;
    await Promise.all([watcher.close(), gmlParserManager.dispose()]);
  }
};
}

const app = express();
const allowedLocalOriginPorts = new Set([String(localPort), "5173", "5175", "5176"]);
function isAllowedLocalOrigin(origin) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (!/^(?:localhost|127\.0\.0\.1)$/i.test(parsed.hostname)) return false;
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    return allowedLocalOriginPorts.has(port);
  } catch {
    return false;
  }
}
// Only the local UI on allowed studio ports can call the bridge.
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (!/^(?:localhost|127\.0\.0\.1)$/i.test(req.hostname) || !isAllowedLocalOrigin(origin)) {
    return res.sendStatus(403);
  }
  next();
});
app.use(cors({
  origin(origin, callback) {
    callback(null, isAllowedLocalOrigin(origin));
  }
}));

const sseClients = new Set();
let lastState = {};
app.get(["/api/local/events", "/local/events"], (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  const remove = () => sseClients.delete(res);
  res.once("close", remove);
  res.once("error", () => {
    remove();
    res.destroy();
  });
  sseClients.add(res);
  writeEvent(res, `data: ${JSON.stringify(lastState)}\n\n`);
});

function writeEvent(client, message) {
  if (client.destroyed || client.writableEnded) return sseClients.delete(client);
  try {
    client.write(message);
  } catch {
    sseClients.delete(client);
    client.destroy();
  }
}

const pendingSnapshots = new WeakSet();
function broadcast(payload, reset = false) {
  if (reset) lastState = {};
  Object.assign(lastState, payload);
  let message;
  for (const client of sseClients) {
    // Each message is a full snapshot. Retain only the latest while blocked.
    if (client.writableNeedDrain) {
      if (!pendingSnapshots.has(client)) {
        pendingSnapshots.add(client);
        client.once("drain", () => {
          pendingSnapshots.delete(client);
          if (sseClients.has(client)) writeEvent(client, `data: ${JSON.stringify(lastState)}\n\n`);
        });
      }
      continue;
    }
    message ??= `data: ${JSON.stringify(lastState)}\n\n`;
    writeEvent(client, message);
  }
}

setInterval(() => {
  for (const client of sseClients) {
    if (!client.writableNeedDrain) writeEvent(client, ": keepalive\n\n");
  }
}, 20000).unref();


const workspace = await registerWorkspace(app, {
  initialPath: projectPath && path.resolve(projectPath),
  createContext: createProjectContext, onChange: broadcast
});

const clientDist = path.join(__dirname, "dist");
app.use(express.static(clientDist, {
  setHeaders(res, file) {
    if (file.endsWith(".html")) res.set("Cache-Control", "no-store");
    else if (path.dirname(file) === path.join(clientDist, "assets") && /-[\w-]{8}\.(?:js|css)$/.test(file)) {
      res.set("Cache-Control", "public, max-age=31536000, immutable");
    }
  }
}));
// Missing Vite imports must never receive the SPA document, even with Accept: */*.
app.use("/assets", (_req, res) => {
  res.set("Cache-Control", "no-store").status(404).type("text").send("Asset not found");
});
app.use((req, res) => {
  if (req.method !== "GET" || !req.accepts("html") || req.path !== "/") {
    return res.status(404).json({
      error: "Not Found",
      method: req.method,
      path: req.originalUrl
    });
  }
  res.set("Cache-Control", "no-store").sendFile(path.join(clientDist, "index.html"));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err?.status) ? err.status :
    ({ ENOENT: 404, ENOTDIR: 404, EEXIST: 409, EBUSY: 409, EACCES: 403, EPERM: 403,
      LIMIT_FILE_SIZE: 413, LIMIT_FILE_COUNT: 413 })[err?.code] ?? 500;
  console.error(`[Express Error] ${req.method} ${req.originalUrl}: ${err?.stack || err?.message || String(err)}`);
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: err?.message || String(err),
    method: req.method,
    path: req.originalUrl
  });
});

// Express 5 propagates rejected route promises to the JSON middleware above.
// This last resort is for detached tasks only. Never retry a partial mutation.
function reportBackgroundError(reason, origin) {
  console.error("[Studio background]", origin, reason);
  try { broadcast({ status: "백그라운드 오류 · 서버 로그 확인" }); }
  catch (error) { console.error("[Studio notification]", error); }
}
process.on("unhandledRejection", reason => reportBackgroundError(reason, "unhandledRejection"));
process.on("uncaughtException", reportBackgroundError);

const server = app.listen(localPort, "127.0.0.1", () => {
  const actualPort = server.address()?.port ?? localPort;
  allowedLocalOriginPorts.add(String(actualPort));
  console.log(`GM Studio local client: http://127.0.0.1:${actualPort}`);
  console.log(`Project root: ${workspace.status().projectRoot || "(not selected)"}`);
  process.send?.({ ready: true, port: actualPort });
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.log(`Port ${localPort} is already in use. Open the existing studio at http://127.0.0.1:${localPort}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceExit = setTimeout(() => process.exit(0), 5000);
  forceExit.unref();
  for (const client of sseClients) {
    try { client.end(); } catch {}
  }
  sseClients.clear();
  try { await workspace.close(); } catch {}
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
if (process.send) process.once("disconnect", shutdown);
