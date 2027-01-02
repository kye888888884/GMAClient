import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { CodeXml, Copy, ExternalLink, FolderSearch, Layers, PanelsTopLeft, Star, Trash2, CopyPlus } from "lucide-react";
import { explorerRequest } from "../src/components/resourceExplorerApi";
import { registry } from "../src/editor-shell/registry";
import { resourceIcons } from "../src/editor-shell/resourceIcons";
import { toggleFavorite } from "../src/editor-shell/resourceHistory";
import { menuTrigger } from "../src/components/ActionMenu";
import { resourceTree } from "../studio/src/gml/ui/resourceTree";

export const StudioResourceContext = createContext(null);

function folderFor(item, fallback) {
  if (typeof item?.folderPath === "string") return item.folderPath;
  if (typeof item?.parent?.path !== "string") return fallback;
  const path = item.parent.path.replaceAll("\\", "/");
  if (path?.endsWith(".yyp")) return "";
  const group = /^folders\/(.+)\.yy$/i.exec(path)?.[1];
  const parts = group?.split("/");
  return parts && parts.length <= 64 && parts.every(part => part && part !== ".." && part !== ".")
    ? group : fallback;
}

// The preview stores some assets as names, others as metadata. Timelines
// belong to the GML project. The original tree already adds its three code types.
function additionalEntries(assets, timelines, extensions) {
  const entries = [];
  function include(kind, items, fallback) {
    for (const item of items ?? []) {
      const name = typeof item === "string" ? item : item?.name ?? item?.["%Name"];
      if (!name) continue;
      const folder = Object.hasOwn(assets.resourceFolders ?? {}, name)
        ? assets.resourceFolders[name] : folderFor(item, fallback);
      entries.push({ kind, name, folder });
    }
  }
  include("sprite", assets.sprites, "Sprites");
  include("timeline", timelines, "Timelines");
  include("animcurve", assets.curves, "Animation Curves");
  include("particle", assets.particles, "Particle Systems");
  include("font", assets.fontInfo ?? assets.fonts, "Fonts");
  include("path", assets.paths, "Paths");
  include("sound", assets.sounds, "Sounds");
  include("room", assets.rooms, "Rooms");
  include("tileset", assets.tilesets, "Tile Sets");
  include("sequence", assets.sequences, "Sequences");
  include("extension", extensions, "Extensions");
  return entries;
}

export function useStudioResources(assets, timelines, notice) {
  const { open } = useContext(StudioResourceContext) ?? {};
  const [extensions, setExtensions] = useState([]);
  useEffect(() => {
    if (!open) return;
    // Extensions are intentionally excluded from the executable preview.
    const controller = new AbortController();
    explorerRequest("/local/extensions", undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setExtensions(data.items); })
      .catch(error => { if (!controller.signal.aborted) notice("익스텐션 목록을 읽지 못했습니다. " + error.message); });
    return () => controller.abort();
  }, [open, assets, notice]);
  const entries = useMemo(() => open ? additionalEntries(assets, timelines, extensions) : [],
    [open, assets, timelines, extensions]);
  return { open, entries };
}

const collator = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
const byName = (a, b) => collator.compare(a.name, b.name);

// Extend a fresh GML tree without changing the standalone tree's inputs or source.
export function buildStudioTree(assets, project, extra, filter) {
  const tree = resourceTree(assets, project, filter);
  function ensureFolder(folder, count) {
    let node = tree.root;
    node.count += count;
    for (const name of folder.split("/").filter(Boolean)) {
      const path = node.path ? node.path + "/" + name : name;
      if (!tree.folders.has(path)) {
        const child = { name, path, count: 0, children: [], entries: [] };
        tree.folders.set(path, child);
        node.children.push(child);
      }
      node = tree.folders.get(path);
      node.count += count;
    }
    return node;
  }
  for (const folder of assets.virtualFolders ?? []) {
    if (!filter || folder.toLowerCase().includes(filter)) ensureFolder(folder, 0);
  }
  for (const item of extra) {
    if (filter && !(item.folder + "/" + item.name).toLowerCase().includes(filter)) continue;
    ensureFolder(item.folder, 1).entries.push(item);
    tree.entries.set(item.name, item);
  }
  for (const node of [tree.root, ...tree.folders.values()]) {
    node.children.sort(byName);
    node.entries.sort(byName);
  }
  return tree;
}

export const colors = { object: "gm-teal", script: "gm-blue", shader: "gm-purple" };

export function StudioResourceRow({ kind, name, selected, placed, openObject, choose, open, favorite, setMenu, copy, reveal, focused, focus, rename, duplicate, remove }) {
  const Icon = resourceIcons[kind];
  const descriptor = registry[kind];
  const external = descriptor.presentation === "gma-only";
  const Destination = external ? ExternalLink : PanelsTopLeft;
  const action = external ? "GMA에서 열기" : "플로팅 창으로 열기";
  const isObject = kind === "object";
  function editCode() {
    if (isObject) openObject(name);
    else if (kind === "shader") choose({ kind, name, stage: "fragment" });
    else choose({ kind, name });
  }
  const current = selected.kind === kind && selected.name === name;
  function activate() {
    const subTarget = current && kind === "object" ? selected.event + ".gml"
      : current && kind === "shader" && selected.stage === "vertex" ? "vsh" : undefined;
    void open({ type: kind, name, subTarget });
  }
  const destination = [Destination, action, activate];
  const code = [CodeXml, "Studio 코드 편집기에서 열기", editCode];
  const actions = [destination];
  if (isObject || kind === "script" || kind === "shader") actions.push(code);
  actions.push([Star, favorite ? "즐겨찾기 해제" : "즐겨찾기에 추가", () => toggleFavorite({ type: kind, name })]);
  if (reveal) actions.push([FolderSearch, "트리에서 보기", reveal]);
  actions.push([Copy, "이름 복사", () => copy(name)]);
  actions.push([CopyPlus, "리소스 복제", duplicate], [Trash2, descriptor.label + " 제거", remove]);
  const trigger = menuTrigger(setMenu, actions);
  return <li className="studio-resource-row" onFocus={focus} onContextMenuCapture={focus}>
    <button type="button" className={"gm-resource" + (focused ? " selected" : "")}
      {...trigger} title={name} aria-label={descriptor.label + " " + name + " · " + action}
      aria-current={focused || undefined} data-resource-type={kind} onClick={focus} onDoubleClick={activate}
      onKeyDown={e => {
        trigger.onKeyDown(e);
        if (e.key === "F2") { e.preventDefault(); rename(); }
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) activate(); }
      }}>
      <Icon size={14} className={colors[kind] ?? "gm-teal"}/>
      <span className="gm-tree-name"><span>{name.slice(0,-7)}</span>{name.slice(-7)}</span>
      {favorite && <Star size={12} color="#efbf62" fill="currentColor" aria-label="즐겨찾기"/>}
      {placed && <Layers size={12} className="gm-placed" aria-label="룸에 배치됨"/>}
    </button>
    <button type="button" className="gm-icon" title={action} aria-label={name + " " + action} onClick={activate}>
      <Destination size={14}/>
    </button>
    {(isObject || kind === "script" || kind === "shader") && <button className="gm-icon" type="button"
      title={code[1]} aria-label={name + " " + code[1]} onClick={editCode}><CodeXml size={14}/></button>}
  </li>;
}
