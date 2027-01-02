import { findProjectYyp } from "./projectPath.js";
import fs from "node:fs";
import path from "node:path";
import { parseGmJson } from "./gmYySchema.js";


const resourceFolders = ["objects","scripts","shaders","rooms","sprites","sounds","fonts","paths","animcurves","tilesets","extensions","particles","sequences","timelines","notes"];
const emptyResources = () => Object.fromEntries(resourceFolders.map(dir => [dir, []]));

export class ProjectManager {
  constructor(projectRoot, selectedYyp) {
    this.selectedYyp = selectedYyp;
    this.projectRoot = path.resolve(projectRoot);
    this.projectMap = this.emptyMap();
    this.fileCache = new Map();
    this.projectIndex = new Map();
    this.recentlyModified = [];
  }

  emptyMap() {
    return { projectName: null, resources: emptyResources(),
      folders: [], prefabReferences: [], naming: {}, roomLayers: {}, roomMeta: {}, yypPath: null };
  }

  initialize() {
    this.parseProject();
  }

  collectInstanceLayerNames(layers) {
    const names = [];
    const visit = (layer) => {
      if (!layer || typeof layer !== "object") return;
      const isInstanceLayer =
        layer["$GMRInstanceLayer"] !== undefined ||
        layer.resourceType === "GMRInstanceLayer";
      if (isInstanceLayer) {
        const name = layer.name || layer["%Name"];
        if (typeof name === "string" && name.trim()) names.push(name);
      }
      if (Array.isArray(layer.layers)) {
        for (const child of layer.layers) visit(child);
      }
    };
    for (const layer of Array.isArray(layers) ? layers : []) visit(layer);
    return [...new Set(names)];
  }

  findYyp() {
    return this.selectedYyp || findProjectYyp(this.projectRoot);
  }

  parseProject() {
    const yypPath = this.findYyp();
    if (!yypPath) {
      this.projectMap = this.emptyMap();
      return;
    }
    // Reuse the leaf lstat from validation within this synchronous scan.
    // Do not reuse a path validation result across separate requests.
    const stats = new Map();
    const nextIndex = new Map();
    const cached = (absolute, read) => {
      const stat = stats.get(absolute);
      if (!stat) return null;
      const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("/");
      const previous = this.projectIndex.get(absolute);
      const value = previous?.stamp === stamp ? previous.value : read();
      nextIndex.set(absolute, { stamp, value });
      return value;
    };
    const raw = fs.readFileSync(yypPath, "utf8");
    const parsed = parseGmJson(raw);
    if (!Array.isArray(parsed?.resources)) throw new Error("Invalid .yyp resources");
    const resources = emptyResources();
    for (const resource of parsed.resources || []) {
      const name = resource?.id?.name;
      const resourcePath = resource?.id?.path;
      if (typeof name !== "string" || !name || typeof resourcePath !== "string" || !resourcePath) continue;
      const category = resourcePath.split("/")[0];
      if (Object.hasOwn(resources, category)) resources[category].push({ name, path: resourcePath, folder: path.posix.dirname(resourcePath) });
    }
    for (const resource of resources.objects) {
      const directory = this.resolveSafe(resource.folder, stats);
      const files = stats.get(directory)?.isDirectory()
        ? cached(directory, () => fs.readdirSync(directory).filter(name => name.endsWith(".gml")))
        : [];
      resource.events = files.map(name => ({ name, path: path.posix.join(resource.folder, name) }));
    }

    const folders = (Array.isArray(parsed.Folders) ? parsed.Folders : []).filter(folder => typeof folder?.folderPath === "string").map((folder) => ({
      name: folder.name,
      path: folder.folderPath,
      resourceType: folder.resourceType
    }));
    const previousRoomLayers = this.projectMap?.roomLayers || {};
    const previousRoomMeta = this.projectMap?.roomMeta || {};
    const roomLayers = {};
    const roomMeta = {};
    for (const resource of resources.rooms) {
      const roomPath = this.resolveSafe(resource.path, stats);
      if (!roomPath) continue;
      try {
        const info = cached(roomPath, () => {
          const room = parseGmJson(fs.readFileSync(roomPath, "utf8"));
          const width = Number(room.roomSettings?.Width ?? room.width);
          const height = Number(room.roomSettings?.Height ?? room.height);
          return {
            width: Number.isFinite(width) ? width : 0, height: Number.isFinite(height) ? height : 0,
            instanceLayers: this.collectInstanceLayerNames(room.layers)
          };
        });
        roomLayers[resource.name] = info ? [...info.instanceLayers] : [];
        if (info) roomMeta[resource.name] = { ...info, instanceLayers: roomLayers[resource.name] };
      } catch {
        // Preserve previous cached metadata if a room .yy is temporarily unreadable mid-write.
        if (Array.isArray(previousRoomLayers[resource.name])) {
          roomLayers[resource.name] = [...previousRoomLayers[resource.name]];
          if (previousRoomMeta[resource.name]) {
            roomMeta[resource.name] = {
              ...previousRoomMeta[resource.name],
              instanceLayers: roomLayers[resource.name]
            };
          }
        } else {
          roomLayers[resource.name] = [];
        }
      }
    }
    this.projectIndex = nextIndex;
    const names = Object.values(resources).flat().map((resource) => resource.name);
    const prefixes = ["obj", "spr", "scr", "shd", "snd", "mus", "r"]
      .filter((prefix) => names.some((name) => name.toLowerCase().startsWith(prefix)));
    const prefabReferences = (Array.isArray(parsed.ForcedPrefabProjectReferences) ? parsed.ForcedPrefabProjectReferences : [])
      .map((ref) => typeof ref === "string"
        ? { link: ref, name: ref, path: `${ref}.yyp` }
        : { link: ref?.link || ref?.name || "", name: ref?.name || ref?.link || "", path: ref?.path || "" })
      .filter((ref) => ref.name);
    this.projectMap = {
      projectName: parsed.name || parsed["%Name"] || null,
      yypPath: path.relative(this.projectRoot, yypPath).replace(/\\/g, "/"),
      resources,
      roomLayers,
      roomMeta,
      folders,
      prefabReferences,
      naming: {
        prefixes: prefixes.filter((prefix) => names.some((name) => name.startsWith(prefix))),
        observed: names.slice(0, 300)
      }
    };
  }

  resolveSafe(relativePath, stats) {
    if (typeof relativePath !== "string" || path.isAbsolute(relativePath) || /[:\0]/.test(relativePath)) return null;
    const segments = relativePath.split(/[\\/]/);
    let current = this.projectRoot;
    let missing = false;
    for (const segment of segments) {
      if (!segment || segment === ".") continue;
      if (segment === ".." || /[. ]$/.test(segment) || /^(?:_gm_client|\.gm_cache|\.git)$/i.test(segment)) return null;
      current = path.join(current, segment);
      if (missing) continue;
      const entry = stats?.get(current) ?? fs.lstatSync(current, { throwIfNoEntry: false });
      if (entry) stats?.set(current, entry);
      if (entry?.isSymbolicLink()) return null;
      missing = !entry;
    }
    return current === this.projectRoot ? null : current;
  }

  toRelative(filePath) {
    return path.relative(this.projectRoot, filePath).replace(/\\/g, "/");
  }

  updateFileCache(relativePath) {
    if (![".gml", ".yy"].includes(path.extname(relativePath).toLowerCase())) return;
    const stats = new Map();
    const filePath = this.resolveSafe(relativePath, stats);
    const stat = stats.get(filePath);
    if (!stat?.isFile()) return;
    // Watcher consumers only need timestamps and paths. Avoid retaining a
    // second copy of every room, font atlas and GML source in memory.
    this.fileCache.delete(relativePath);
    if (this.fileCache.size >= 20) this.fileCache.delete(this.fileCache.keys().next().value);
    this.fileCache.set(relativePath, {
      path: relativePath,
      mtime: stat.mtimeMs,
      mtimeIso: stat.mtime.toISOString()
    });
    this.recentlyModified = [relativePath, ...this.recentlyModified.filter((item) => item !== relativePath)].slice(0, 20);
  }
}
