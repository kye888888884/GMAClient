import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const ALLOWED_RUNTIMES = new Set(["vm", "native"]);
const ALLOWED_PACKAGE_TYPES = new Set(["zip", "nsis"]);
const INVALID_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export function defaultWindowsBuildDir(projectRoot) {
  return path.join(path.resolve(projectRoot), "build", "windows");
}

export function sanitizeBuildBaseName(rawName, fallback = "game") {
  const base = String(rawName || "")
    .trim()
    .replace(INVALID_FILENAME_RE, "_")
    .replace(/\s+/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80);
  if (!base || WINDOWS_RESERVED_NAME_RE.test(base)) return fallback;
  return base;
}

export function detectVisualStudioDevCmds() {
  if (process.platform !== "win32") return [];
  const roots = [
    process.env.ProgramFiles || "C:\\Program Files",
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"
  ];
  const versions = ["18", "2026", "2022", "2019", "17", "16"];
  const editions = ["Community", "Professional", "Enterprise", "BuildTools"];
  const found = [];
  const seen = new Set();
  for (const root of roots) {
    for (const version of versions) {
      for (const edition of editions) {
        const candidate = path.join(
          root,
          "Microsoft Visual Studio",
          version,
          edition,
          "Common7",
          "Tools",
          "VsDevCmd.bat"
        );
        const key = candidate.toLowerCase();
        if (seen.has(key)) continue;
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            seen.add(key);
            found.push({
              label: `VS ${version} ${edition}`,
              path: candidate
            });
          }
        } catch {
          // Ignore inaccessible install directories
        }
      }
    }
  }
  return found;
}

export function resolveWindowsBuildOptions(rawInput = {}, { projectRoot, projectName = "game" } = {}) {
  const input = rawInput && typeof rawInput === "object" ? rawInput : {};
  const runtime = String(input.runtime || "vm").trim().toLowerCase();
  if (!ALLOWED_RUNTIMES.has(runtime)) {
    throw badRequest("지원하지 않는 런타임입니다. vm 또는 native(YYC)를 선택하세요.");
  }

  const packageType = String(input.packageType || "zip").trim().toLowerCase();
  if (!ALLOWED_PACKAGE_TYPES.has(packageType)) {
    throw badRequest("지원하지 않는 Windows 패키지 형식입니다. zip 또는 nsis를 선택하세요.");
  }

  const configRaw = typeof input.config === "string" ? input.config.trim() : "";
  if (configRaw && (/[\x00-\x1f/\\]/.test(configRaw) || configRaw.length > 64)) {
    throw badRequest("유효하지 않은 프로젝트 Config 이름입니다.");
  }

  const root = path.resolve(projectRoot);
  const rawOutputDir = typeof input.outputDir === "string" ? input.outputDir.trim() : "";
  if (rawOutputDir.includes("\0") || /[\x00-\x1f]/.test(rawOutputDir)) {
    throw badRequest("유효하지 않은 출력 폴더 경로입니다.");
  }
  if (/^(?:\\\\|\/\/)/.test(rawOutputDir)) {
    throw badRequest("네트워크(UNC) 경로는 출력 폴더로 사용할 수 없습니다.");
  }
  const outputDir = rawOutputDir
    ? (path.isAbsolute(rawOutputDir) ? path.resolve(rawOutputDir) : path.resolve(root, rawOutputDir))
    : defaultWindowsBuildDir(root);
  if (path.parse(outputDir).root.toLowerCase() === outputDir.toLowerCase()) {
    throw badRequest("드라이브 루트 폴더에는 직접 빌드할 수 없습니다.");
  }
  const forbiddenRoots = [
    process.env.SystemRoot || process.env.WINDIR || "C:\\Windows",
    process.env.ProgramFiles || "C:\\Program Files",
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    process.env.ProgramData || "C:\\ProgramData"
  ].filter(Boolean).map((dir) => path.resolve(dir).toLowerCase());
  const lowerOut = outputDir.toLowerCase();
  if (forbiddenRoots.some((dir) => lowerOut === dir || lowerOut.startsWith(dir + path.sep))) {
    throw badRequest("시스템 보호 폴더에는 빌드 산출물을 저장할 수 없습니다.");
  }
  try {
    if (fs.existsSync(outputDir) && fs.lstatSync(outputDir).isSymbolicLink()) {
      throw badRequest("심볼릭 링크 출력 폴더는 허용되지 않습니다.");
    }
  } catch (err) {
    if (err?.statusCode === 400) throw err;
  }

  const ext = packageType === "nsis" ? ".exe" : ".zip";
  const defaultBase = sanitizeBuildBaseName(projectName, "game");
  const rawFileName = typeof input.fileName === "string" ? input.fileName.trim() : "";
  let fileName;
  if (!rawFileName) {
    fileName = `${defaultBase}${ext}`;
  } else {
    if (INVALID_FILENAME_RE.test(rawFileName) || rawFileName.includes("..")) {
      throw badRequest("파일명에 사용할 수 없는 문자가 포함되어 있습니다.");
    }
    const stripped = rawFileName.replace(/\.(?:zip|exe)$/i, "");
    const base = sanitizeBuildBaseName(stripped, "");
    if (!base) {
      throw badRequest("유효한 출력 파일명을 입력하세요.");
    }
    fileName = `${base}${ext}`;
  }

  const outputPath = path.resolve(outputDir, fileName);
  const relCheck = path.relative(outputDir, outputPath);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck) || relCheck.includes(path.sep)) {
    throw badRequest("출력 파일 경로가 출력 폴더를 벗어납니다.");
  }

  let visualStudioSdk = "";
  if (runtime === "native") {
    const rawSdk = typeof input.visualStudioSdk === "string" ? input.visualStudioSdk.trim() : "";
    if (!rawSdk) {
      throw badRequest("YYC(native) 빌드는 Visual Studio VsDevCmd.bat 경로가 필요합니다.");
    }
    if (rawSdk.includes("\0") || /[\x00-\x1f]/.test(rawSdk)) {
      throw badRequest("유효하지 않은 Visual Studio SDK 경로입니다.");
    }
    const resolvedSdk = path.resolve(rawSdk);
    if (!/vsdevcmd\.bat$/i.test(path.basename(resolvedSdk))) {
      throw badRequest("Visual Studio SDK 경로는 VsDevCmd.bat 파일을 가리켜야 합니다.");
    }
    if (!fs.existsSync(resolvedSdk) || fs.lstatSync(resolvedSdk).isSymbolicLink() || !fs.statSync(resolvedSdk).isFile()) {
      throw badRequest(`VsDevCmd.bat 파일을 찾을 수 없습니다: ${resolvedSdk}`);
    }
    const realSdk = fs.realpathSync.native(resolvedSdk);
    const detectedSet = new Set(
      detectVisualStudioDevCmds().map((item) => {
        try { return fs.realpathSync.native(item.path).toLowerCase(); } catch { return path.resolve(item.path).toLowerCase(); }
      })
    );
    const vsInstallRoots = [
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft Visual Studio"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio")
    ].map((dir) => path.resolve(dir).toLowerCase() + path.sep);
    const realLower = realSdk.toLowerCase();
    const isUnderVsInstall = vsInstallRoots.some((prefix) => realLower.startsWith(prefix)) &&
      realLower.endsWith(`${path.sep}common7${path.sep}tools${path.sep}vsdevcmd.bat`);
    if (!detectedSet.has(realLower) && !isUnderVsInstall) {
      throw badRequest("설치된 Visual Studio 공식 경로의 VsDevCmd.bat만 사용할 수 있습니다.");
    }
    visualStudioSdk = realSdk;
  }

  return {
    target: "windows",
    runtime,
    packageType,
    config: configRaw || "Default",
    outputDir,
    fileName,
    outputPath,
    visualStudioSdk,
    cleanFirst: input.cleanFirst === true
  };
}

export function buildWindowsPackageArgs({ cacheRoot, yypPath, options }) {
  const toolchainOptions = {
    windows: {
      packageType: options.packageType,
      ...(options.runtime === "native" && options.visualStudioSdk
        ? { visualStudioSdk: options.visualStudioSdk }
        : {})
    }
  };
  const args = [
    "package",
    "--verbose",
    "--target", "windows",
    "--runtime", options.runtime,
    "--cache-dir", cacheRoot,
    "--output", options.outputPath,
    "--toolchain-options", JSON.stringify(toolchainOptions)
  ];
  if (options.config && options.config !== "Default") {
    args.push("--config", options.config);
  }
  args.push(yypPath);
  return args;
}

export function listWindowsBuildArtifacts(buildDir) {
  if (!buildDir || !fs.existsSync(buildDir)) return [];
  let entries;
  try {
    entries = fs.readdirSync(buildDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (ext !== ".zip" && ext !== ".exe") continue;
    const fullPath = path.join(buildDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      items.push({
        fileName: entry.name,
        fullPath,
        packageType: ext === ".exe" ? "nsis" : "zip",
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        updatedAt: stat.mtime.toISOString()
      });
    } catch {
      // Skip unreadable entries
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items;
}

export function resolveArtifactInBuildDir(buildDir, fileName) {
  const cleanName = String(fileName || "").trim();
  if (!cleanName || cleanName.includes("..") || INVALID_FILENAME_RE.test(cleanName)) {
    throw badRequest("유효하지 않은 빌드 파일 이름입니다.");
  }
  const ext = path.extname(cleanName).toLowerCase();
  if (ext !== ".zip" && ext !== ".exe") {
    throw badRequest("ZIP 또는 EXE 빌드 파일만 허용됩니다.");
  }
  const root = path.resolve(buildDir);
  const fullPath = path.resolve(root, cleanName);
  const rel = path.relative(root, fullPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.includes(path.sep)) {
    throw badRequest("허용되지 않은 빌드 파일 경로입니다.");
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw Object.assign(new Error(`빌드 파일을 찾을 수 없습니다: ${cleanName}`), { statusCode: 404 });
  }
  return fullPath;
}

export function revealBuildFile(filePath) {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile("explorer.exe", [`/select,${path.resolve(filePath)}`], { windowsHide: false }, () => {
        resolve({ ok: true });
      });
      return;
    }
    resolve({ ok: false });
  });
}
