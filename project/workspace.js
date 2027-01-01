import { workspacePeers } from "./workspacePeers.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pickWindowsFolder } from "./windowsFolderPicker.js";
import express from "express";
import { parseGmJson, serializeGmYy, writeGmYyText } from "./gmYySchema.js";
import { install as installRuntime } from "./models3d/routes.js";
import { projectTemplate } from "./projectTemplate.js";
import { cachePath, prepareCache, writeJsonAtomic } from "./projectCache.js";

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function absolute(value) {
  if (typeof value !== "string" || !path.isAbsolute(value.trim()) || value.includes("\0")) {
    fail("폴더 또는 .yyp 파일의 전체 경로를 입력하세요.");
  }
  return path.resolve(value.trim());
}

function resolveProject(input) {
  let file = absolute(input);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) fail("프로젝트 경로를 찾을 수 없습니다.", 404);
  if (stat.isDirectory()) {
    const files = fs.readdirSync(file, { withFileTypes: true }).filter(item => item.isFile() && /\.yyp$/i.test(item.name));
    if (!files.length) fail("선택한 폴더에 .yyp 파일이 없습니다.");
    if (files.length > 1) fail(".yyp 파일이 여러 개입니다. 파일 경로를 직접 입력하세요.");
    file = path.join(file, files[0].name);
  }
  const yypPath = fs.realpathSync.native(file);
  if (!/\.yyp$/i.test(yypPath) || !fs.statSync(yypPath).isFile()) fail(".yyp 파일을 선택하세요.");
  let data;
  try { data = parseGmJson(fs.readFileSync(yypPath, "utf8")); }
  catch { fail("프로젝트 파일을 읽을 수 없습니다. .yyp 형식을 확인하세요."); }
  if (data?.resourceType !== "GMProject" || !Array.isArray(data.resources) ||
      data.resources.some(item => typeof item?.id?.path !== "string" ||
        /^(?:[\\/]|[a-z]:)|(?:^|[\\/])(?:\.\.|\.gm_cache)(?:[\\/]|$)/i.test(item.id.path))) {
    fail("유효한 GameMaker 프로젝트가 아닙니다.");
  }
  const name = [data.name, data["%Name"]].find(n => typeof n === "string" && n.trim()) || path.parse(yypPath).name;
  return { name, rootPath: path.dirname(yypPath), yypPath };
}

async function createProject({ projectName, parentDir, include3dRuntime, upAxis = "+Z" } = {}) {
  if (!["+Z","-Y"].includes(upAxis)) fail("3D 높이 축은 +Z 또는 -Y를 선택하세요.");
  if (typeof projectName !== "string" || !/^[a-z0-9_]+$/i.test(projectName) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(projectName)) {
    fail("프로젝트 이름은 영문, 숫자, 밑줄만 사용하고 Windows 예약어는 피하세요.");
  }
  const parent = absolute(parentDir);
  if (!fs.statSync(parent, { throwIfNoEntry: false })?.isDirectory()) fail("생성 위치로 기존 폴더를 선택하세요.");
  const root = path.join(parent, projectName);
  if (fs.lstatSync(root, { throwIfNoEntry: false })) fail("같은 이름의 폴더 또는 파일이 있습니다.", 409);
  const stage = fs.mkdtempSync(path.join(parent, ".gma-create-"));
  try {
    const file = relative => path.join(stage, relative);
    const yyp = file(projectName + ".yyp");
    const orderFile = file(projectName + ".resource_order");
    const { project, order, main, windows, room } = projectTemplate(projectName);
    function write(dest, text) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      writeGmYyText(dest, text);
    }
    const json = data => JSON.stringify(data, null, 2) + "\n";
    write(yyp, json(project));
    write(orderFile, json(order));
    write(file("rooms/Room1/Room1.yy"), serializeGmYy(room));
    write(file("options/main/options_main.yy"), json(main));
    write(file("options/windows/options_windows.yy"), json(windows));
    if (include3dRuntime === true) {
      for (const [dest, data] of installRuntime({ file, project, yyp, orderFile, upAxis }, false, false)) write(dest, data);
    }
    await prepareCache(stage);
    fs.renameSync(stage, root);
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  return path.join(root, projectName + ".yyp");
}

function detectGameMaker(configured) {
  const possible = [];
  if (typeof configured === "string" && configured && path.isAbsolute(configured)) {
    possible.push(configured, path.join(configured, "bin/igor/windows/x64/Igor.exe"));
  }
  if (process.platform === "win32") {
    const programData = process.env.ProgramData || "C:\\ProgramData";
    const programs = process.env.ProgramFiles || "C:\\Program Files";
    for (const id of ["GameMakerStudio2", "GameMakerStudio2-LTS2026", "GameMakerStudio2-LTS", "GameMakerStudio2-Beta"]) {
      const base = path.join(programData, id, "Cache", "runtimes");
      try {
        for (const v of fs.readdirSync(base).sort((a,b) => b.localeCompare(a, "en", { numeric: true }))) {
          possible.push(path.join(base, v, "bin/igor/windows/x64/Igor.exe"));
        }
      } catch { /* This edition is not installed. */ }
    }
    possible.push(path.join(programs, "GameMaker/GameMaker.exe"), path.join(programs, "GameMaker Studio 2/GameMakerStudio.exe"));
  }
  return possible.find(file => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  }) ?? null;
}

async function browseFolder(_req, res) {
  if (process.platform !== "win32") return res.json({ cancelled: true });
  try {
    const folder = await pickWindowsFolder();
    res.json(folder ? { cancelled: false, path: folder } : { cancelled: true });
  } catch {
    res.status(500).json({ error: "Windows 폴더 선택 창을 열 수 없습니다. 경로를 직접 입력해 주세요." });
  }
}

export async function registerWorkspace(app, { initialPath, createContext, onChange }) {
  const dataDir = process.env.GMA_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), "GMAssistant");
  const file = path.join(dataDir, "config.json");
  let config = { recentProjects: [], lastProjectPath: null, gmRuntimePath: null };
  let configError;
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid config");
      Object.assign(config, parsed);
    }
  } catch { configError = "config.json을 읽을 수 없습니다. 파일을 확인하고 다시 실행하세요."; }
  config.recentProjects = Array.isArray(config.recentProjects) ? config.recentProjects.filter(p =>
    typeof p?.rootPath === "string" && typeof p.yypPath === "string" && typeof p.name === "string") : [];
  const gmPath = detectGameMaker(config.gmRuntimePath);
  let active = null;
  let workspaceId = randomUUID();
  let pending = 0;
  let switching = false;
  const router = express.Router();
  router.use(express.json({ limit: "1mb" }));
  const peers = workspacePeers(router, () => workspaceId);
  let startupError = configError;
  const except = root => config.recentProjects.filter(p => path.relative(root, p.rootPath) !== "");

  function save(update) {
    if (configError) fail(configError);
    fs.mkdirSync(dataDir, { recursive: true });
    const next = { ...config, gmRuntimePath: gmPath ?? config.gmRuntimePath, ...update };
    writeJsonAtomic(file, next);
    config = next;
  }
  function status() {
    const project = active?.project ?? null;
    return {
      ok: true, workspaceId, activeProject: project, gmInstalled: Boolean(gmPath), gmPath, startupError,
      recentProjects: config.recentProjects.map(p => {
        let exists = false;
        try { exists = fs.statSync(p.yypPath).isFile(); } catch { /* offline or removed */ }
        return { ...p, exists };
      }),
      selected: !!project, projectRoot: project?.rootPath ?? null,
      projectName: project?.name ?? null, yypPath: project?.yypPath ?? null
    };
  }
  async function activate(input) {
    const project = resolveProject(input);
    await prepareCache(project.rootPath);
    const id = randomUUID();
    const next = createContext(project, payload => {
      if (id === workspaceId) onChange(payload);
    }, id, event => { if (id === workspaceId) peers.publish(event); }, peers.studioOpen);
    try {
      save({ lastProjectPath: project.yypPath, recentProjects: [
        { ...project, lastOpenedAt: new Date().toISOString() }, ...except(project.rootPath)
      ] });
    } catch (error) {
      void next.close();
      throw error;
    }
    const previous = active;
    active = next;
    workspaceId = id;
    startupError = undefined;
    void previous?.close();
    onChange({ workspaceId, activeProject: project, projectRoot: project.rootPath, projectMap: next.manager.projectMap,
      status: "synchronized", recentlyModified: [] }, true);
  }
  const initial = initialPath || config.lastProjectPath;
  if (initial && !configError) {
    try { await activate(initial); } catch (error) { startupError = error.message; }
  }
  if (!active) onChange({ workspaceId, activeProject: null, projectRoot: null, projectMap: null,
    status: "프로젝트 미선택", recentlyModified: [] }, true);

  router.use((req, res, next) => {
    if (req.method !== "GET" && switching) return res.status(409).json({ error: "프로젝트를 전환하고 있습니다." });
    const id = req.get("X-GMA-Workspace");
    if (req.method !== "GET" && id && id !== workspaceId) return res.status(409).json({ error: "프로젝트가 변경되었습니다. 새로고침해 주세요." });
    next();
  });
  router.get("/status", (_req, res) => res.set("Cache-Control", "no-store").json(status()));
  router.post("/browse-folder", browseFolder);
  router.delete("/recent", (req, res) => {
    const root = absolute(req.body?.rootPath);
    save({ recentProjects: except(root) });
    res.json(status());
  });
  for (const action of ["open", "create"]) {
    router.post("/" + action, async (req, res) => {
      if (configError) fail(configError);
      if (peers.pending) fail("이미 프로젝트를 전환하고 있습니다.",409);
      try {
        // Existing writes and editor flushes still belong to the old context.
        // Do not lock its write queue while waiting for the editors.
        await peers.prepare();
        if (res.destroyed) return;
        if (pending || active?.busy()) fail("저장, 실행 또는 에이전트 작업이 끝난 뒤 다시 시도하세요.", 409);
        switching = true;
        await activate(action === "create" ? await createProject(req.body ?? {}) : req.body?.projectPath);
        res.status(action === "create" ? 201 : 200).json(status());
      } finally {
        switching = false;
        peers.finish();
      }
    });
  }
  app.use(["/local/workspace", "/api/local/workspace"], router);
  app.use((req, res, next) => {
    if (!/^\/(?:api\/)?local(?:\/|$)/i.test(req.path)) return next();
    if (!active) return res.status(409).json({ error: "GameMaker 프로젝트를 먼저 선택하세요." });
    const id = req.get("X-GMA-Workspace");
    if (id && id !== workspaceId) return res.status(409).json({ error: "프로젝트가 변경되었습니다. 다시 열어 주세요." });
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (switching) return res.status(409).json({ error: "프로젝트를 전환하고 있습니다." });
      pending++;
      res.once("close", () => { pending--; });
    }
    active.router(req, res, next);
  });
  return { status, close: () => { peers.close(); return active?.close(true); } };
}

export function registerMetadata(app, root) {
  const route = "/local/metadata/:section/:name";
  function target({ params: { section, name } }) {
    if (!["sequence_meta", "particle_meta", "path_grid"].includes(section) ||
        !/^[a-z0-9_]+$/i.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) fail("잘못된 메타데이터 경로입니다.");
    return cachePath(root, section, name + ".json");
  }
  app.get(route, (req, res) => {
    const file = target(req);
    res.json({ value: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null });
  });
  app.put(route, (req, res) => {
    if (req.body?.value === undefined) fail("메타데이터가 필요합니다.");
    writeJsonAtomic(target(req), req.body.value);
    res.json({ ok: true });
  });
}
