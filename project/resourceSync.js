import { AsyncResource } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const kinds = new Set(["scripts","objects","shaders","sprites","timelines","sounds","fonts",
  "paths","animcurves","particles","rooms","tilesets","sequences","extensions"]);
const guarded = new Set(["sprites","sounds","fonts","paths","animcurves","particles"]);
const valid = name => typeof name === "string" && /^[\w.-]+$/.test(name) && !/^\.+$/.test(name);
const revisionHeader = "X-GMA-Revision";

// Mounted *after* the project write lock. A version belongs to a single
// document, never to a browser's latest request for the same URL.
export function resourceSync({ root, safe, publish, lock }) {
  const seen = new Map();
  const queued = new Set();
  let timer, closed = false;
  let registered;
  const removed = new Set();

  // A .yyp edit can unregister a resource without touching any asset file.
  function registrations(resources) {
    const next = new Set();
    for (const dir of kinds) {
      for (const { name } of resources[dir] ?? []) if (valid(name)) next.add(dir + "/" + name);
    }
    const changes = [];
    if (registered) {
      for (const key of registered) if (!next.has(key)) {
        removed.add(key);
        const [dir,name] = key.split("/");
        changes.push(change(dir,name,null));
      }
      for (const key of next) if (!registered.has(key)) {
        removed.delete(key);
        const [dir,name] = key.split("/");
        watch(path.join(root,dir,name));
      }
    }
    registered = next;
    send(changes);
  }

  function revision(dir, name) {
    const base = safe(path.join(root, dir, name));
    const yy = safe(path.join(base, name + ".yy"));
    if (!fs.existsSync(yy)) return null;
    const hash = createHash("sha256");
    // Do not read large audio or pixel buffers on the HTTP thread. Include
    // replacement identity and nanosecond timestamps even for equal sizes.
    function add(file) {
      const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (stat?.isFile()) hash.update(JSON.stringify([path.relative(root,file),
        String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]));
    }
    function scan(folder, depth) {
      if (!fs.existsSync(folder)) return;
      const items = fs.readdirSync(folder, { withFileTypes:true });
      items.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      for (const item of items) {
        const file = path.join(folder, item.name);
        if (item.isDirectory() && depth) scan(file,depth-1);
        else if (item.isFile() && /\.(?:png|json|ttf|otf|ogg|wav|mp3|wma|m4a|aac|flac|gml|vsh|fsh)$/i.test(item.name)) add(file);
      }
    }
    add(yy);
    if (dir==="sprites") {
      scan(base,2);
      scan(safe(path.join(root,".gm_cache","sprite_layers",name)),2);
    } else if (["sounds","fonts","objects","scripts","shaders","timelines"].includes(dir)) scan(base,0);
    return hash.digest("hex");
  }

  function change(dir, name, version, renamedTo) {
    const key = dir + "/" + name;
    if (!renamedTo && seen.get(key) === version) return;
    seen.set(key, version);
    if (seen.size > 8192) seen.delete(seen.keys().next().value);
    return { dir, name, removed:version === null, renamedTo };
  }
  function send(items, sender) {
    const changes = items.filter(Boolean);
    if (changes.length) publish({ kind:"resources", id:randomUUID(), changes, sender });
  }

  // Coalesce the watcher and bridge echoes. Waiting for the same lock keeps
  // intermediate sprite files and partially renamed directories out of the UI.
  function watch(file) {
    const [dir,name] = path.relative(root,file).split(path.sep);
    if (!kinds.has(dir) || !valid(name)) return;
    queued.add(dir + "/" + name);
    timer ??= setTimeout(drain,120);
  }
  // The mutex is reentrant via AsyncLocalStorage. A self-write timer must
  // not inherit the writer's token while a transaction is still running.
  const drain = AsyncResource.bind(() => {
    timer = undefined;
    void lock.run(() => {
      if (closed) return;
      const changes = [];
      for (const key of queued) {
        const [dir,name] = key.split("/");
        if (removed.has(key)) continue;
        try { changes.push(change(dir,name,revision(dir,name))); }
        catch { /* A partially replaced or unsafe path is not a deletion. */ }
      }
      queued.clear();
      send(changes);
    });
  });

  function middleware(req, res, next) {
    const [,prefix,dir,part,action] = req.path.split("/");
    if (prefix !== "local" || !kinds.has(dir)) return next();
    const reading = req.method === "GET";
    const post = req.method === "POST";
    const rename = post && (action === "rename" || (!action && part === "rename"));
    const duplicate = post && (action === "duplicate" || (!action && part === "duplicate"));
    let name = part;
    if (rename) name = action ? part : req.body?.sourceName;
    else if (duplicate) name = req.body?.newName;
    else if (post && !action && (!part || ["save","create","delete"].includes(part))) name = req.body?.name;
    if (!valid(name)) return next();
    const media = guarded.has(dir);
    if (reading && (!media || (action && action !== "editor-layers") ||
        (dir === "fonts" && part === "system-list"))) return next();
    if (!reading && !["PUT","POST","PATCH","DELETE"].includes(req.method)) return next();
    if (post && (part === "ai-generate" || part === "ai" || action === "ai" || action === "analyze-order")) return next();
    const expected = !reading && media && req.get(revisionHeader);
    const before = media && (reading || expected) ? revision(dir,name) : undefined;
    if (expected && (expected !== before || removed.has(dir + "/" + name))) {
      return res.status(409).json({ error:"다른 편집기에서 리소스를 변경하거나 삭제했습니다. 초안을 유지했습니다. 최신 내용을 확인하세요." });
    }
    const json = res.json.bind(res);
    res.json = data => {
      if (res.statusCode >= 300 || data?.ok === false) return json(data);
      const renamedTo = rename && valid(req.body?.newName) && req.body.newName !== name ? req.body.newName : undefined;
      const version = reading ? before : revision(dir,name);
      if (media && version) {
        res.set(revisionHeader,version);
        if (dir === "sprites") {
          if (data.metadata) data = { ...data, metadata:{ ...data.metadata, editorRevision:version } };
          else if (data.sprite) data = { ...data, sprite:{ ...data.sprite, editorRevision:version } };
          else data = { ...data, editorRevision:version };
        }
      }
      if (!reading) {
        if (version && (part === "create" || duplicate || !part)) removed.delete(dir + "/" + name);
        if (renamedTo) removed.delete(dir + "/" + renamedTo);
        const updates = [change(dir,name,version,renamedTo)];
        if (renamedTo) updates.push(change(dir,renamedTo,revision(dir,renamedTo)));
        const sender = req.get("X-GMA-Client");
        send(updates, /^\d+(?:-\d+){3}$/.test(sender) ? sender : undefined);
      }
      return json(data);
    };
    next();
  }
  return { middleware, watch, registrations, close() { closed = true; clearTimeout(timer); queued.clear(); } };
}
