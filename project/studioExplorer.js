import fs from "node:fs";
import path from "node:path";
import { parseGmJson, stripTrailingCommas, writeGmYyText } from "./gmYySchema.js";
import { renameWithRetrySync, writeTextAtomicSync } from "./atomicFs.js";
import { cachePath } from "./projectCache.js";
import { insertJsonArrayItem } from "./gmCliBridge.js";

// Only string values change. Preserve numeric literals, unknown fields, whitespace
// and GameMaker trailing commas. Reject ambiguous key ordering or duplicate keys.
function patchStrings(raw, update) {
  // parseGmJson promotes extension target masks to strings. Leave them
  // numeric in this temporary view so they never enter the string stream.
  const data = JSON.parse(stripTrailingCommas(raw.replace(/^\uFEFF/, "")));
  const tokens = /"(?:[^"\\]|\\.)*"/g;
  const before = JSON.stringify(data).match(tokens) ?? [];
  update(data);
  const after = JSON.stringify(data).match(tokens) ?? [];
  if (before.length !== after.length) throw new Error("메타데이터 구조가 변경되었습니다.");
  if (before.every((s, i) => s === after[i])) return raw;
  let i = 0;
  const text = raw.replace(tokens, token => {
    const n = i++;
    if (token !== before[n] && JSON.stringify(JSON.parse(token)) !== before[n]) {
      throw new Error("원본 필드를 보존할 수 없어 이름 변경을 중단했습니다.");
    }
    return before[n] === after[n] ? token : after[n];
  });
  if (i !== before.length) throw new Error("메타데이터를 확인해 주세요.");
  return text;
}

function validateTree(root) {
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error("링크된 경로는 변경할 수 없습니다.");
  if (fs.statSync(root).isDirectory()) {
    for (const entry of fs.readdirSync(root)) validateTree(path.join(root, entry));
  }
}

export function studioExplorerMiddleware({
  projectRoot, dirs, entries, resolveDir, safe, projectFile, orderFile, backup, roomMeta, register, refresh, changed
}) {
  const kinds = new Map([...dirs].map(([kind, dir]) => [dir, kind]));
  function transfer(kind, sourceName, name, copy, resources) {
    const dir = dirs.get(kind);
    const source = resolveDir(kind, sourceName);
    const target = resolveDir(kind, name);
    const oldPath = dir + "/" + sourceName + "/" + sourceName + ".yy";
    const newPath = dir + "/" + name + "/" + name + ".yy";
    if (!resources.some(r => r.resourcePath.replaceAll("\\", "/") === oldPath && r.name === sourceName)) {
      throw new Error("등록된 원본 리소스를 찾을 수 없습니다.");
    }
    validateTree(source);
    const yyp = projectFile();
    const order = orderFile(yyp);
    const changes = new Map();
    const moves = [];
    function move(from, to) {
      if (!fs.existsSync(from)) return;
      if (fs.existsSync(to)) throw new Error("같은 이름의 파일이 존재합니다.");
      validateTree(from);
      moves.push([from, to]);
    }
    function references(node) {
      if (!node || typeof node !== "object") return;
      if (typeof node.path === "string" && node.path.replaceAll("\\", "/") === oldPath) {
        node.path = newPath;
        if (node.name === sourceName) node.name = name;
        if (node["%Name"] === sourceName) node["%Name"] = name;
      }
      for (const value of Object.values(node)) references(value);
    }
    const sidecars = new Map();
    if (kind === "script") sidecars.set(sourceName + ".gml", name + ".gml");
    if (kind === "font") sidecars.set(sourceName + ".png", name + ".png");
    if (kind === "shader") for (const ext of [".fsh", ".vsh"]) sidecars.set(sourceName + ext, name + ext);
    if (kind === "object") sidecars.set("Collision_" + sourceName + ".gml", "Collision_" + name + ".gml");
    const yy = patchStrings(fs.readFileSync(path.join(source, sourceName + ".yy"), "utf8"), data => {
      if ((data.name ?? data["%Name"]) !== sourceName) throw new Error("리소스 파일과 이름이 일치하지 않습니다.");
      if (data.name === sourceName) data.name = name;
      if (data["%Name"] === sourceName) data["%Name"] = name;
      if (kind === "sprite" && data.sequence) {
        for (const key of ["name", "%Name"]) if (data.sequence[key] === sourceName) data.sequence[key] = name;
      }
      if (kind === "sound" && typeof data.soundFile === "string" && path.parse(data.soundFile).name === sourceName &&
          path.basename(data.soundFile) === data.soundFile) {
        const next = name + path.extname(data.soundFile);
        sidecars.set(data.soundFile, next);
        data.soundFile = next;
      }
      if (kind === "room" && typeof data.creationCodeFile === "string" &&
          data.creationCodeFile.replaceAll("\\", "/") === "rooms/" + sourceName + "/RoomCreationCode.gml") {
        data.creationCodeFile = "rooms/" + name + "/RoomCreationCode.gml";
      }
      references(data);
    });
    function plan(file, update) {
      const raw = fs.readFileSync(safe(file), "utf8");
      if (!raw.includes(sourceName)) return;
      const text = patchStrings(raw, update);
      if (raw !== text) changes.set(file, text);
    }
    if (!copy) {
      plan(yyp, data => {
        references(data);
        if (kind === "room") for (const { roomId } of data.RoomOrderNodes ?? []) {
          if (!roomId?.path && roomId?.name === sourceName) roomId.name = name;
        }
      });
      if (!changes.has(yyp)) throw new Error("프로젝트의 리소스 경로를 확인해 주세요.");
      if (fs.existsSync(order)) plan(order, references);
      for (const entry of resources) {
        const file = safe(path.resolve(projectRoot, entry.resourcePath));
        if (path.dirname(file) === source || !file.endsWith(".yy") || !fs.existsSync(file)) continue;
        plan(file, references);
        if (kind === "object" && changes.has(file) && entry.resourcePath.startsWith("objects/")) {
          const dir = resolveDir("object", entry.name);
          move(path.join(dir, "Collision_" + sourceName + ".gml"), path.join(dir, "Collision_" + name + ".gml"));
        }
      }
      const settings = safe(cachePath(projectRoot, "avoidance", "studio.json"));
      if (fs.existsSync(settings)) plan(settings, data => {
        if (kind === "room") {
          if (data.room === sourceName) data.room = name;
          if (data.preview?.initRoom === sourceName) data.preview.initRoom = name;
          for (const track of data.roomTimelines ?? []) if (track.room === sourceName) track.room = name;
        }
        if (kind === "object" && data.preview) {
          for (const key of ["player", "gameOver"]) if (data.preview[key] === sourceName) data.preview[key] = name;
          data.preview.hazards = data.preview.hazards?.map(id => id === sourceName ? name : id);
        }
      });
    }
    if (kind === "room") move(roomMeta(sourceName), roomMeta(name));
    if (kind === "sprite") move(safe(cachePath(projectRoot, "sprite_layers", sourceName)), safe(cachePath(projectRoot, "sprite_layers", name)));
    const paths = [target, order, ...changes.keys(), ...moves.flatMap(pair => copy ? [pair[1]] : pair)];
    if (!copy) paths.push(source);
    return backup(paths, () => {
      for (const [from, to] of [[source, target], ...moves]) {
        if (copy) fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
        else renameWithRetrySync(from, to);
      }
      sidecars.set(sourceName + ".yy", name + ".yy");
      for (const [from, to] of sidecars) {
        if (!fs.existsSync(path.join(target, from))) continue;
        if (fs.existsSync(path.join(target, to))) throw new Error("같은 이름의 파일이 존재합니다.");
        renameWithRetrySync(path.join(target, from), path.join(target, to));
      }
      writeGmYyText(path.join(target, name + ".yy"), yy);
      if (kind === "script") {
        const script = path.join(target, name + ".gml");
        const text = fs.readFileSync(script, "utf8");
        // Follow the generated function name. Existing non-empty scripts may
        // have external callers and are not refactored by a file rename.
        const declaration = new RegExp("^(\\s*function\\s+)" + sourceName + "(?=\\s*\\()");
        if (copy || /^\s*function\s+\w+\s*\(\s*\)\s*\{\s*\}\s*$/.test(text)) {
          const updated = text.replace(declaration, "$1" + name);
          if (updated !== text) writeTextAtomicSync(script, updated);
        }
      }
      for (const [file, text] of changes) {
        if (file.endsWith(".yy")) writeGmYyText(file, text);
        else writeTextAtomicSync(file, text);
      }
      if (copy) {
        register({ name, path: newPath, resourceType: kind });
        if (kind === "room") {
          const text = fs.readFileSync(yyp, "utf8");
          const node = { roomId: { name, path: newPath } };
          const updated = parseGmJson(text).RoomOrderNodes
            ? insertJsonArrayItem(text, "RoomOrderNodes", JSON.stringify(node) + ",", [])
            : text.replace("{", '{"RoomOrderNodes":[' + JSON.stringify(node) + '],');
          writeTextAtomicSync(yyp, updated);
        }
      }
      refresh();
      return { ok: true, name };
    });
  }

  // Keep the normal resource-sync middleware and the GMA creation/deletion
  // handlers. Only Studio requests opt into the cross-type explorer operations.
  return (req, res, next) => {
    if (req.get("X-GMA-Studio-Explorer") !== "1") return next();
    const [, prefix, dir, part, action] = req.path.split("/");
    if (prefix !== "local") return next();
    try {
      const json = res.json.bind(res);
      res.json = data => {
        if (res.statusCode < 300) changed();
        return json(data);
      };
      const kind = kinds.get(dir);
      if (!kind) return next();
      const resources = entries();
      if (req.method === "DELETE" && kind === "room" && resources.filter(r => r.resourcePath.startsWith("rooms/")).length <= 1) {
        throw new Error("마지막 룸은 제거할 수 없습니다.");
      }
      if (req.method !== "POST") return next();
      const copy = !action && part === "duplicate";
      const rename = action === "rename";
      if (!copy && !rename && part && part !== "create") return next();
      const name = copy || rename ? req.body?.newName : req.body?.name;
      if (typeof name !== "string" || !/^[a-zA-Z_][a-zA-Z_0-9]{0,95}$/.test(name) ||
          /^(?:con|prn|aux|nul|com\d|lpt\d|__proto__|constructor|prototype)$/i.test(name)) {
        throw new Error("영문자 또는 _로 시작하는 영문, 숫자, _ 이름을 사용하세요.");
      }
      if (resources.some(r => r.name.toLowerCase() === name.toLowerCase()) || fs.existsSync(resolveDir(kind, name))) {
        throw new Error("이미 사용 중인 리소스 이름입니다.");
      }
      if (rename || (copy && kind !== "sprite")) {
        return res.json(transfer(kind, rename ? part : req.body.sourceName, name, copy, resources));
      }
      if (!copy && !req.body.folderPath && !part) req.body.folderPath = { root: true };
      next();
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  };
}
