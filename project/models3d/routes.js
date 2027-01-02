import { cacheRelative } from "../projectCache.js";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { commit } from "../backupManager.js";
import { renameWithRetrySync, writeFileAtomicSync } from "../atomicFs.js";
import { insertJsonArrayItem, removeJsonArrayObjects } from "../gmCliBridge.js";
import express from "express";
import multer from "multer";
import { convertBlend } from "./blend.js";
import { compileModel, normalizeCollision, validateModel, modelName } from "./model.js";
import { checkGmYyWrite, parseGmJson, serializeGmYy } from "../gmYySchema.js";
import { templatesFor, parent, version } from "./templates.js";
import { projectUpAxis, readUpAxisOverride } from "./axis.js";
import { unitCube } from "./sample.js";

const sources = cacheRelative("3d_models");
const objectMappingsPath = cacheRelative("3d_models") + "/object_mappings.json";
const settings3dPath = cacheRelative("3d_models") + "/settings.json";
const output = "datafiles/gma_3d";
const sample = "unit_cube";
const read = file => fs.readFileSync(file, "utf8");
const normalized = text => text.replace(/\r\n?/g, "\n").trimEnd();
const lower = value => String(value).replaceAll("\\", "/").toLowerCase();
const conflict = message => { throw Object.assign(new Error(message), { status: 409 }); };

function append(text, key, entry) {
  const next = insertJsonArrayItem(text, key, JSON.stringify(entry));
  if (JSON.stringify(parseGmJson(next)[key]?.at(-1)) !== JSON.stringify(entry)) {
    conflict(key + " 등록 위치를 확인할 수 없습니다.");
  }
  return next;
}

// Keep unrelated events, properties, and opaque fields in existing resources.
const cameraName = "obj_gma_3d_camera";
const v1Defaults = {z:"128",yaw:"0",pitch:"-20"};
// SHA-256 of the ordered [filename, normalized source] pairs shipped in v1-v5.
// Never silently overwrite edits just because a version marker is still present.
const legacySources = {
  scr_gma_3d_collision: {
    5:"fb3206a1293089097371769611d9e15122dbecb1b2d5aff490839811da70315e",
    4:"ae66b9fb9f9bb0bb66c114650e2fa8e123ccd10071a54ce7d4ac9305f7f3e345"
  },
  scr_gma_3d: {
    5:[
      "d3edbb28315ff1375c0e98bab4dc29add90757c3e9bae42215c5960ff179bf75",
      "adefbe21c9290aa4f7538bba0560420ac8d071d5880b6e3b516ce3ec5d842c16"
    ],
    4:"bd1f42314ac1139069c3fd04d950ff50f0d18f1b2a2c5ffe895dd351771e91ab",
    1:"0c01b1e89c5df78cdd7b1969591e3482ce44c1ccb42054b4965ce34cca3964c7",
    2:"e6cadb2257e914b4b90632e7c29f96ab1f7eb354b6b3c6226722766bcd714625",
    3:"5f99bfd9b5f461729005be1091a374a8afbbd216093aa23e7d4752eaeacd45ea"
  },
  obj_gma_3d_prop: {
    5:"3334187a56001e2469fb078574d0a4334e94ef72529332d29530717b85647331",
    4:"c100650a2a0491beb73de8fcdb9dd297fb30a1c05dc17965e4f0ae9bd6c8ba9c",
    1:"211420c7778844631e8e4807bd2b1f34b3813aa8f83ee5b83bdff6acfaeffcb2",
    2:"2161e742434b6e51020497be6732db13c4ffed99059c57b728b0e7c30226b935",
    3:"0a2193f6be9e360c9fecb72bd821dcb9ff52a3fcd69e7ed07e31dfb19a4da0df"
  },
  obj_gma_3d_camera: {
    5:"0d5fa9982250b4ce89a95eaaa418fd683286488a6f2d3f6875e9cde22756b404",
    4:"ef075492e5cb46f1ae10c3e3875323f97d5f40383a065f36d0a3ba9852253855",
    1:"a42c75b69f3924b688fb7a5ce7458f199cafc58a768077f25d098f34b152cc79",
    2:"f0ddd4f6bbb768797e9be544bdda28abe3d8815d182750bda2dce058687cf775",
    3:"458801283f113bdeb9d0123382721d94842706a87a1c3dc45d18af315cffff42"
  }
};

function mergeMetadata(existing, yy, previousVersion) {
  if (!existing) return yy;
  if (existing.name !== yy.name || existing.resourceType !== yy.resourceType ||
      existing.resourceVersion !== "2.0" || existing["$" + yy.resourceType] !== yy["$" + yy.resourceType]) {
    conflict(yy.name + " 리소스 형식이 다릅니다.");
  }
  const merged = { ...existing, parent: { ...existing.parent, ...parent } };
  if (!yy.eventList) {
    merged.isDnD = false;
    merged.isCompatibility = false;
    return merged;
  }
  for (const key of ["eventList", "properties"]) {
    const items = [...existing[key]];
    for (const required of yy[key]) {
      const index = items.findIndex(item => key === "properties" ? item.name === required.name :
        item.eventType === required.eventType && item.eventNum === required.eventNum);
      if (index < 0) items.push(required);
      else if (key === "properties") {
        const current = items[index];
        if (current.varType !== required.varType) conflict(yy.name + "." + required.name + " 속성 형식이 다릅니다.");
        if (yy.name===cameraName && previousVersion===1 && Object.hasOwn(v1Defaults,current.name) && current.value===v1Defaults[current.name]) {
          items[index] = {...current,value:required.value};
        }
      } else items[index] = { ...items[index], ...required };
    }
    merged[key] = items;
  }
  return merged;
}

function registered(entries, ref) {
  const matches = entries.filter(item => lower(item.name) === lower(ref.name) || lower(item.path) === lower(ref.path));
  if (!matches.length) return false;
  if (matches.length !== 1 || matches[0].name !== ref.name || matches[0].path !== ref.path) {
    conflict(ref.name + " 이름 또는 경로가 다른 리소스와 충돌합니다.");
  }
  return true;
}

function inspect(template, file, project) {
  const { dir, yy, files } = template;
  const ref = { name: yy.name, path: dir + "/" + yy.name + ".yy" };
  const yyFile = file(ref.path);
  const exists = fs.existsSync(yyFile);
  const existing = exists ? parseGmJson(read(yyFile)) : null;
  const changes = new Map();
  const originals = [];
  const versions = [];
  let complete = exists;
  for (const [filename, source] of Object.entries(files)) {
    const dest = file(dir + "/" + filename);
    const original = fs.existsSync(dest) ? normalized(read(dest)) : null;
    if (original !== normalized(source)) changes.set(dest, source);
    // The camera's regular Draw event is new in v3.
    if (original === null && yy.name===cameraName && filename==="Draw_0.gml") continue;
    if (original === null) complete = false;
    originals.push([filename,original]);
    const match = original?.match(/^\/\/\/ @gma_runtime_version (\d+)\s*$/m);
    versions.push(match ? Number(match[1]) : null);
  }
  const previousVersion = versions.every(v=>v===versions[0]) ? versions[0] : null;
  const legacy = legacySources[yy.name]?.[previousVersion];
  if (!legacy && originals.length!==Object.keys(files).length) complete = false;
  const metadata = mergeMetadata(existing, yy, previousVersion);
  if (JSON.stringify(existing) !== JSON.stringify(metadata)) {
    // serializeGmYy removes editor-only keys. Never silently drop existing data.
    const raw = serializeGmYy(metadata);
    if (JSON.stringify(parseGmJson(raw)) !== JSON.stringify(metadata)) conflict(ref.name + " 메타데이터를 보존할 수 없습니다.");
    changes.set(yyFile, raw);
  }
  const listed = registered(project.resources.map(entry => entry.id), ref);
  const installed = listed && complete;
  const addsCollider = yy.name==="obj_gma_3d_prop" && existing &&
    metadata.properties.at(-1)?.name==="collider" &&
    JSON.stringify({...metadata,properties:metadata.properties.slice(0,-1)})===JSON.stringify(existing);
  const currentHash = createHash("sha256").update(JSON.stringify(originals)).digest("hex");
  const legacyMatch = Array.isArray(legacy) ? legacy.includes(currentHash) : currentHash === legacy;
  const stockUpgrade = installed && legacy && legacyMatch &&
    (!changes.has(yyFile) || addsCollider || (yy.name===cameraName &&
      JSON.stringify(metadata.eventList.slice(0,existing.eventList.length))===JSON.stringify(existing.eventList) &&
      existing.parent?.path===parent.path && existing.parent.name===parent.name));
  return {
    ref, changes, listed,
    status: {
      name: ref.name, installed, version: previousVersion,
      current: installed && !changes.size && project.Folders.some(f => f.folderPath === parent.path),
      overwriteRequired: !stockUpgrade && [...changes.keys()].some(dest => fs.existsSync(dest))
    }
  };
}

export function install(ctx, includeCamera, overwrite) {
  const { file, yyp, project, orderFile } = ctx;
  const changes = new Map();
  let text = read(yyp);
  let orderText = fs.existsSync(orderFile) ? read(orderFile) :
    JSON.stringify({ FolderOrderSettings: [], ResourceOrderSettings: [] }, null, 2) + "\n";
  const order = parseGmJson(orderText);
  const folder = project.Folders.find(f => lower(f.folderPath) === lower(parent.path));
  if (folder && (folder.name !== parent.name || folder.folderPath !== parent.path)) conflict("GMA_3D 폴더 이름 충돌");
  if (!folder) text = append(text, "Folders", {
    "$GMFolder": "", "%Name": parent.name, folderPath: parent.path, name: parent.name,
    resourceType: "GMFolder", resourceVersion: "2.0"
  });
  if (!order.FolderOrderSettings.some(f => lower(f.path) === lower(parent.path))) {
    orderText = append(orderText, "FolderOrderSettings", { name: parent.name, order: project.Folders.length, path: parent.path });
  }
  const axis = ctx.upAxis ?? projectUpAxis(path.dirname(yyp));
  for (const [index, template] of templatesFor(axis).entries()) {
    if (template.yy.name === cameraName && !includeCamera) continue;
    const item = inspect(template, file, project);
    if (!overwrite && item.status.overwriteRequired) conflict(item.ref.name + " 덮어쓰기 확인이 필요합니다.");
    for (const [dest, data] of item.changes) changes.set(dest, data);
    if (!item.listed) text = append(text, "resources", { id: item.ref });
    if (!registered(order.ResourceOrderSettings, item.ref)) {
      orderText = append(orderText, "ResourceOrderSettings", { name: item.ref.name, order: index, path: item.ref.path });
    }
  }
  changes.set(orderFile, orderText);
  changes.set(yyp, text);
  return changes;
}

export function appendIncludedFile(text, filePath, name) {
  return append(text, "IncludedFiles", {
    "$GMIncludedFile": "", "%Name": name, CopyToMask: -1, filePath, name,
    resourceType: "GMIncludedFile", resourceVersion: "2.0"
  });
}

function included(project, filename) {
  return project.IncludedFiles.find(item => lower(item.filePath) === output && lower(item.name) === lower(filename));
}

function compileSample({ file, yyp, project }) {
  const filename = sample + ".gmvb";
  const binary = file(output + "/" + filename);
  const metadata = file(sources + "/" + sample + ".json");
  const data = unitCube();
  const descriptor = JSON.stringify({ name: sample, primitive: "cube", size: 1, version:1 }, null, 2) + "\n";
  if ((fs.existsSync(binary) && !fs.readFileSync(binary).equals(Buffer.from(data))) ||
      (fs.existsSync(metadata) && normalized(read(metadata)) !== normalized(descriptor))) {
    conflict("unit_cube 이름의 다른 모델이 있습니다. 기존 파일을 보존했습니다.");
  }
  const changes = new Map([[metadata, descriptor], [binary, data]]);
  if (!included(project, filename)) {
    changes.set(yyp, appendIncludedFile(read(yyp), output, filename));
  }
  return changes;
}

function listModels({ file, project }, bounds) {
  const models = new Map();
  for (const [dir, ext, field] of [[sources, ".json", "source"], [output, ".gmvb", "build"]]) {
    const folder = file(dir);
    if (!fs.existsSync(folder)) continue;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(ext)) continue;
      const name = entry.name.slice(0, -ext.length);
      if (ext === ".json" && (name === "object_mappings" || name === "settings")) continue;
      const model = models.get(name) ?? { name };
      const { size, mtimeMs } = fs.statSync(file(dir + "/" + entry.name));
      model[field] = { size, mtimeMs };
      if (ext === ".json") {
        try {
          const parsed = JSON.parse(read(file(dir + "/" + entry.name)));
          const collision = normalizeCollision(parsed?.collision);
          if (collision) model.collision = collision;
        } catch {
          // Leave collision undefined for unreadable legacy descriptors.
        }
      }
      if (bounds && field === "build" && size >= 36) {
        const header = Buffer.alloc(36);
        const fd = fs.openSync(file(dir + "/" + entry.name),"r");
        try {
          if (fs.readSync(fd,header) === 36 && header.readUInt32LE(0) === 0x42564d47 && header.readUInt32LE(4) === 1) {
            const box = Array.from({length:6},(_,i)=>header.readFloatLE(12+i*4));
            if (box.every(Number.isFinite)) model.bounds = box;
          }
        } finally { fs.closeSync(fd); }
      }
      models.set(name, model);
    }
  }
  const sourceDir = file(sources);
  for (const model of models.values()) {
    const previewFile = path.join(sourceDir, model.name + ".preview.png");
    if (fs.existsSync(previewFile)) {
      try {
        const st = fs.statSync(previewFile);
        if (st.isFile()) model.preview = { size: st.size, mtimeMs: st.mtimeMs };
      } catch {
        // Skip unreadable preview file metadata.
      }
    }
  }
  return [...models.values()].map(model => ({
    ...model, registered: !!included(project, model.name + ".gmvb"),
    state: !model.build ? "missing" : model.source?.mtimeMs > model.build.mtimeMs ? "stale" : "built"
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export function registerModels3d(app, { projectRoot, requireProjectYyp, getProjectResourceOrderPath, assertSafeProjectPath, refresh }) {
  const file = relative => assertSafeProjectPath(path.join(projectRoot, relative));
  const route = handler => async (req, res) => {
    try {
      const yyp = requireProjectYyp();
      const project = parseGmJson(read(yyp));
      if (project.resourceVersion !== "2.0") conflict("GameMaker 2.0 프로젝트가 필요합니다.");
      const ctx = { file, yyp, project };
      const result = handler(ctx, req.body ?? {}, req);
      if (!(result instanceof Map)) return res.json(result);
      file(cacheRelative("backup"));
      for (const [file, data] of result) if (file.endsWith(".yy") && data !== null) checkGmYyWrite(file, data);
      const saved = commit(projectRoot, result, ctx.buildFile);
      if (ctx.afterCommit) ctx.afterCommit();
      if (saved.changed && result.has(yyp)) await refresh(req.path.endsWith("/install-runtime"));
      res.json({ ok: true, ...saved, ...ctx.response });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  };
  const base = "/local/models3d";
  app.get(base + "/runtime-status", route(({ file, project }) => {
    const upAxis = projectUpAxis(projectRoot);
    const resources = templatesFor(upAxis).map(template => {
      try { return inspect(template, file, project).status; }
      catch (error) {
        return { name: template.yy.name, installed: false, current: false, version: null, error: error.message };
      }
    });
    return { version, upAxis, resources };
  }));
  app.post(base + "/install-runtime", route((ctx, { includeCamera = false, overwrite = false }) => {
    if (typeof includeCamera !== "boolean" || typeof overwrite !== "boolean") {
      throw Object.assign(new Error("includeCamera와 overwrite는 boolean이어야 합니다."), { status: 400 });
    }
    return install({ ...ctx, orderFile: getProjectResourceOrderPath(ctx.yyp) }, includeCamera, overwrite);
  }));
  app.get(base + "/settings", route(() => {
    const override = readUpAxisOverride(projectRoot);
    return { upAxis: projectUpAxis(projectRoot), source: override ? "override" : "auto" };
  }));
  app.put(base + "/settings", route(({ file }, body) => {
    const upAxis = body?.upAxis;
    if (upAxis !== "+Z" && upAxis !== "-Y") {
      throw Object.assign(new Error("upAxis는 +Z 또는 -Y여야 합니다."), { status: 400 });
    }
    const dest = file(settings3dPath);
    return new Map([[dest, JSON.stringify({ upAxis }, null, 2) + "\n"]]);
  }));
  app.get(base + "/object-mappings", route(({ file }) => {
    const dest = file(objectMappingsPath);
    if (!fs.existsSync(dest)) return { mappings: {} };
    try {
      const parsed = JSON.parse(read(dest));
      return { mappings: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {} };
    } catch {
      return { mappings: {} };
    }
  }));
  app.put(base + "/object-mappings", route(({ file }, body) => {
    const raw = body?.mappings;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw Object.assign(new Error("mappings 객체가 필요합니다."), { status: 400 });
    }
    const clean = {};
    const finiteOr = (v, fallback) => Number.isFinite(Number(v)) ? Number(v) : fallback;
    for (const [objName, entry] of Object.entries(raw)) {
      if (!objName || !/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(objName)) continue;
      if (!entry || typeof entry !== "object" || typeof entry.model !== "string" || !entry.model.trim()) continue;
      clean[objName] = {
        model: modelName(entry.model.trim()),
        offsetX: finiteOr(entry.offsetX, 0),
        offsetY: finiteOr(entry.offsetY, 0),
        offsetZ: finiteOr(entry.offsetZ, 0),
        rotX: finiteOr(entry.rotX, 0),
        rotY: finiteOr(entry.rotY, 0),
        rotZ: finiteOr(entry.rotZ, 0),
        scaleX: finiteOr(entry.scaleX, 1) || 1,
        scaleY: finiteOr(entry.scaleY, 1) || 1,
        scaleZ: finiteOr(entry.scaleZ, 1) || 1,
        showBounds: entry.showBounds !== false,
        tileRepeat: entry.tileRepeat === true,
        tileSize: Math.max(1, finiteOr(entry.tileSize, 16))
      };
    }
    const dest = file(objectMappingsPath);
    return new Map([[dest, JSON.stringify(clean, null, 2) + "\n"]]);
  }));
  app.get(base, route((ctx,_,req) => ({ models: listModels(ctx,req.query.bounds === "1") })));
  app.post(base + "/compile-sample", route(compileSample));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 128 * 1024 * 1024, files: 1, fields: 1 } });
  app.post(base + "/convert-blend", upload.single("file"), convertBlend);
  const paths = (file, name) => ({
    metadata: file(sources + "/" + modelName(name) + ".json"),
    archive: file(sources + "/" + name + ".source"),
    binary: file(output + "/" + name + ".gmvb"),
    preview: file(sources + "/" + name + ".preview.png")
  });
  function loadModel(file, name) {
    const { metadata, archive } = paths(file, name);
    if (!fs.existsSync(metadata)) throw Object.assign(new Error("편집 데이터가 없습니다."), { status: 404 });
    const model = JSON.parse(read(metadata));
    if (model.name !== name) conflict("모델 이름과 파일명이 다릅니다.");
    return validateModel(model, model.mode === "import" ? fs.statSync(archive).size : 0);
  }
  app.get(base + "/:name", route(({ file }, _, req) => loadModel(file, req.params.name)));
  app.get(base + "/:name/preview", (req, res) => {
    try {
      const { preview } = paths(file, req.params.name);
      if (!fs.existsSync(preview)) return res.status(404).json({ error: "미리보기 이미지가 없습니다." });
      res.set("Cache-Control", "no-store").type("image/png").sendFile(preview, { dotfiles: "allow" });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });
  app.put(base + "/:name/preview", express.raw({ type: ["image/png", "application/octet-stream"], limit: "2mb" }), (req, res) => {
    try {
      const name = modelName(req.params.name);
      const { preview, binary, metadata } = paths(file, name);
      if (!fs.existsSync(binary) && !fs.existsSync(metadata)) {
        return res.status(404).json({ error: "모델을 찾을 수 없습니다." });
      }
      const data = req.body;
      const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (!Buffer.isBuffer(data) || data.length < 8 || !data.subarray(0, 8).equals(pngMagic)) {
        return res.status(400).json({ error: "올바른 PNG 이미지가 아닙니다." });
      }
      writeFileAtomicSync(preview, data);
      const st = fs.statSync(preview);
      res.json({ ok: true, size: st.size, mtimeMs: st.mtimeMs });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  });
  app.get(base + "/:name/gmvb", (req,res) => {
    const { binary } = paths(file,req.params.name);
    if (!fs.existsSync(binary)) return res.status(404).json({error:"컴파일된 모델이 없습니다."});
    res.type("application/octet-stream").sendFile(binary);
  });
  app.get(base + "/:name/source", (req, res) => {
    const { archive } = paths(file, req.params.name);
    res.set("Cache-Control", "no-store").type("application/octet-stream").sendFile(archive, { dotfiles: "allow" });
  });
  app.post(base, upload.single("source"), route((ctx, body, req) => {
    const { file, project } = ctx;
    const input = req.file ? JSON.parse(body.model) : body;
    const name = modelName(input.name);
    const dest = paths(file, name);
    if (Object.values(dest).some(p => fs.existsSync(p)) || included(project, name + ".gmvb")) conflict("이미 존재하는 모델입니다.");
    const changes = new Map();
    const original = input.copyFrom ? loadModel(file, input.copyFrom) : input;
    let archive = req.file?.buffer;
    if (input.copyFrom && original.mode === "import") archive = fs.readFileSync(paths(file, input.copyFrom).archive);
    const model = validateModel({ ...original, name }, archive?.length ?? 0);
    if (archive) changes.set(dest.archive, archive);
    changes.set(dest.metadata, JSON.stringify(model, null, 2) + "\n");
    ctx.response = { model };
    return changes;
  }));
  app.put(base + "/:name", route(({ file }, body, req) => {
    const name = req.params.name;
    const previous = loadModel(file, name);
    const dest = paths(file, name);
    if (body.name !== name || body.mode !== (previous.mode ?? "block") ||
        JSON.stringify(body.files ?? []) !== JSON.stringify(previous.files ?? [])) conflict("모델 원본이 일치하지 않습니다.");
    const model = validateModel(body, body.mode === "import" ? fs.statSync(dest.archive).size : 0);
    return new Map([[dest.metadata, JSON.stringify(model, null, 2) + "\n"]]);
  }));
  app.post(base + "/:name/rename", route((ctx, body, req) => {
    const { file, project, yyp } = ctx;
    const oldName = modelName(req.params.name);
    const newName = modelName(body?.name);
    const previous = loadModel(file, oldName);
    if (oldName === newName) {
      return { ok: true, changed: 0, backups: [], model: previous, oldName, name: newName, updatedMappings: 0, affectedRooms: [] };
    }
    const oldPaths = paths(file, oldName);
    const newPaths = paths(file, newName);
    const sameInsensitive = lower(oldName) === lower(newName);
    if (!sameInsensitive && (Object.values(newPaths).some(p => fs.existsSync(p)) || included(project, newName + ".gmvb"))) {
      conflict("이미 존재하는 모델입니다.");
    }
    const updatedModel = validateModel(
      { ...previous, name: newName },
      previous.mode === "import" ? fs.statSync(oldPaths.archive).size : 0
    );
    const changes = new Map();
    changes.set(oldPaths.metadata, null);
    changes.set(newPaths.metadata, JSON.stringify(updatedModel, null, 2) + "\n");
    const caseRenames = [];
    for (const key of ["archive", "binary", "preview"]) {
      const from = oldPaths[key];
      const to = newPaths[key];
      if (!fs.existsSync(from)) continue;
      if (sameInsensitive) {
        if (from !== to) caseRenames.push([from, to]);
      } else {
        changes.set(from, null);
        changes.set(to, fs.readFileSync(from));
      }
    }
    const target = included(project, oldName + ".gmvb");
    if (target) {
      const { text, removed } = removeJsonArrayObjects(read(yyp), "IncludedFiles",
        item => item.filePath === target.filePath && item.name === target.name);
      const expected = project.IncludedFiles.filter(item => item !== target);
      if (!removed || JSON.stringify(parseGmJson(text).IncludedFiles) !== JSON.stringify(expected)) {
        conflict("Included Files를 안전하게 수정할 수 없습니다.");
      }
      const nextFilename = newName + ".gmvb";
      changes.set(yyp, append(text, "IncludedFiles", { ...target, "%Name": nextFilename, name: nextFilename }));
    }
    let updatedMappings = 0;
    const mappingsFile = file(objectMappingsPath);
    if (fs.existsSync(mappingsFile)) {
      try {
        const parsed = JSON.parse(read(mappingsFile));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          let dirty = false;
          for (const entry of Object.values(parsed)) {
            if (entry && typeof entry === "object" && entry.model === oldName) {
              entry.model = newName;
              updatedMappings++;
              dirty = true;
            }
          }
          if (dirty) changes.set(mappingsFile, JSON.stringify(parsed, null, 2) + "\n");
        }
      } catch {
        // Leave unreadable mapping cache untouched.
      }
    }
    const affectedRooms = [];
    const oldToken = JSON.stringify(oldName);
    for (const entry of project.resources ?? []) {
      const rel = entry?.id?.path;
      if (typeof rel !== "string" || !rel.startsWith("rooms/")) continue;
      const roomFile = file(rel);
      if (!fs.existsSync(roomFile)) continue;
      try {
        const raw = read(roomFile);
        if (!raw.includes('"model"') || !raw.includes(oldToken)) continue;
        const room = parseGmJson(raw);
        const used = (room.layers ?? []).some(layer =>
          (layer.instances ?? []).some(inst =>
            (inst.properties ?? []).some(prop => prop.propertyId?.name === "model" && prop.value === oldName)
          )
        );
        if (used) affectedRooms.push(entry.id.name || rel);
      } catch {
        // Skip unreadable room files.
      }
    }
    if (caseRenames.length) {
      ctx.afterCommit = () => {
        const done = [];
        try {
          for (const [from, to] of caseRenames) {
            renameWithRetrySync(from, to);
            done.push([from, to]);
          }
        } catch (err) {
          for (const [from, to] of done.reverse()) {
            try { renameWithRetrySync(to, from); } catch { /* best-effort rollback */ }
          }
          throw err;
        }
      };
    }
    ctx.response = { model: updatedModel, oldName, name: newName, updatedMappings, affectedRooms };
    return changes;
  }));
  app.delete(base + "/:name", route(({ file, project, yyp }, _, req) => {
    const name = req.params.name;
    const changes = new Map(Object.values(paths(file, name)).map(p => [p, null]));
    const target = included(project, name + ".gmvb");
    if (target) {
      const { text, removed } = removeJsonArrayObjects(read(yyp), "IncludedFiles",
        item => item.filePath === target.filePath && item.name === target.name);
      const expected = project.IncludedFiles.filter(item => item !== target);
      if (!removed || JSON.stringify(parseGmJson(text).IncludedFiles) !== JSON.stringify(expected)) conflict("Included Files를 안전하게 수정할 수 없습니다.");
      changes.set(yyp, text);
    }
    return changes;
  }));
  app.post(base + "/:name/compile", express.raw({ type: "application/octet-stream", limit: "128mb" }), route((ctx, body, req) => {
    const { file, project, yyp } = ctx;
    const name = req.params.name;
    loadModel(file, name);
    const { data, bounds, vertexCount } = compileModel(body);
    const { binary, metadata } = paths(file, name);
    // An edit (e.g. a part rename) can produce byte-identical output. Mark it built as well.
    if (fs.existsSync(binary) && fs.statSync(binary).mtimeMs < fs.statSync(metadata).mtimeMs) ctx.buildFile = binary;
    const changes = new Map([[binary, data]]);
    const filename = name + ".gmvb";
    if (!included(project, filename)) changes.set(yyp, appendIncludedFile(read(yyp), output, filename));
    ctx.response = { bounds, vertexCount, size: data.length };
    return changes;
  }));
}
