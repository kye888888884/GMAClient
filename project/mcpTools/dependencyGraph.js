import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { parseGmJson } from "../gmYySchema.js";
import { cacheRelative } from "../projectCache.js";
import { mapGmObjectEvent } from "../gmObjectEvents.js";
import { project, resourceTypes, tool } from "./registry.js";
import { projectFile } from "./transaction.js";
import { missingSequenceVersion } from "../spriteIntegrity.js";

// A snapshot is deliberately short lived. IDE edits need no cache invalidation.
export async function scanDependencies(ctx, focus) {
  const data = project(ctx);
  const nodes = new Map(), edges = [], issues = [], sources = new Map(), shaders = new Map(), textures = [];
  const seen = new Set(), functions = new Map();
  let bytes = 0, incomplete = false;
  function issue(file, reason) {
    if (issues.length < 100) issues.push({ file, reason });
    else incomplete = true;
  }
  function link(from, to, kind, file, line, expected) {
    if (!to || (from === to && kind === "symbol")) return;
    const id = JSON.stringify([from,to,kind,file,expected]);
    if (seen.has(id)) return;
    if (seen.size >= 30000) { incomplete = true; return; }
    seen.add(id);
    const node = nodes.get(to);
    const missing = !node || (expected && node.file !== expected);
    edges.push({ from, to, kind, file, line, missing: missing || undefined });
    if (missing) issue(file, "참조 확인 필요 · " + to);
  }
  async function read(file) {
    ctx.signal?.throwIfAborted();
    const src = projectFile(ctx,file);
    const stat = await fs.stat(src);
    if (!stat.isFile() || stat.size > 4_000_000 || (bytes += stat.size) > 32_000_000) throw Error("limit");
    return fs.readFile(src,"utf8");
  }
  for (const {id} of data.resources) {
    const file = id.path.replaceAll("\\","/");
    const type = file.split("/")[0];
    if (!Object.hasOwn(resourceTypes,type) || file !== type+"/"+id.name+"/"+id.name+".yy") {
      incomplete = true;
      continue;
    }
    nodes.set(id.name,{ name:id.name,type,file });
  }
  const rooms = (data.RoomOrderNodes ?? []).map(r => r.roomId?.name).filter(Boolean);
  for (const room of rooms) if (nodes.get(room)?.type !== "rooms") issue("RoomOrderNodes",room);
  try {
    const { models } = await ctx.crud("GET /local/models3d");
    for (const {name,state,registered,source,build} of models) {
      const key = "model:"+name;
      const binaryOnly = !source && !!build;
      const file = binaryOnly ? "datafiles/gma_3d/"+name+".gmvb" : cacheRelative("3d_models")+"/"+name+".json";
      nodes.set(key,{name:key,type:"model",state,registered,file,binaryOnly});
    }
  } catch { incomplete = true; issue("3d_models","모델 목록 조회 실패"); }
  function walk(from, file, value, key, depth = 0) {
    if (depth > 80) { incomplete = true; return; }
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const v of value) walk(from,file,v,key,depth+1);
      return;
    }
    if (value.name && typeof value.path === "string" && key !== "propertyId") {
      const target = value.path.replaceAll("\\","/");
      // Instance order and sprite keyframes refer to IDs inside the same document.
      if (target !== file && Object.hasOwn(resourceTypes,target.split("/")[0]) && target.endsWith(".yy")) {
        link(from,value.name,key,file,undefined,target);
      }
    }
    if (value.objectId?.name && (key === "instances" || value.resourceType === "GMRInstance")) {
      link(from,value.objectId.name,"instance",file,undefined,value.objectId.path?.replaceAll("\\","/"));
      if (value.objectId.name === "obj_gma_3d_prop") {
        const model = value.properties?.find(p=>p.propertyId?.name==="model")?.value;
        if (model) link(from,"model:"+String(model).replace(/^"|"$/g,""),"prop",file);
      }
    }
    if (from.startsWith("model:") && typeof value.spriteName === "string" && value.spriteName) {
      link(from,value.spriteName,"texture",file);
      if (textures.length < 30000) textures.push({file,name:value.spriteName,index:value.subimg ?? 0});
      else incomplete = true;
    }
    for (const [k,v] of Object.entries(value)) if (v && typeof v === "object") walk(from,file,v,k,depth+1);
  }
  for (const node of nodes.values()) {
    if (focus && !focus.has(node.name)) continue;
    ctx.signal?.throwIfAborted();
    if (bytes > 32_000_000 || sources.size >= 4000) { incomplete = true; break; }
    const {name,file,type} = node;
    try {
      if (node.binaryOnly) {
        node.checked = (await fs.stat(projectFile(ctx,file))).size >= 36;
        continue;
      }
      const doc = parseGmJson(await read(file));
      if (type !== "model" && (doc.name !== name || doc.resourceType !== resourceTypes[type])) throw Error("schema");
      if (type === "sprites") {
        if (missingSequenceVersion(doc)) issue(file,"스프라이트 내부 GMSequence 버전 누락");
        node.bitmap = {name,width:doc.width,height:doc.height,frames:doc.frames};
      }
      if (type === "objects") {
        node.events = (doc.eventList ?? []).map(e=>mapGmObjectEvent(e).fileName);
      }
      if (type === "shaders") {
        node.shaderType = doc.type;
        const dir = path.posix.dirname(file);
        const vshPath = dir + "/" + name + ".vsh";
        const fshPath = dir + "/" + name + ".fsh";
        let vsh = null, fsh = null;
        try { vsh = await read(vshPath); } catch { issue(vshPath, "vertex shader 파일 읽기 실패"); }
        try { fsh = await read(fshPath); } catch { issue(fshPath, "fragment shader 파일 읽기 실패"); }
        shaders.set(name, { name, type: doc.type, vshPath, fshPath, vsh, fsh });
      }
      walk(name,file,doc,"");
      node.checked = true;
      if (!["objects","scripts","timelines","rooms"].includes(type)) continue;
      const dir = path.posix.dirname(file);
      const files = type === "scripts" ? [name+".gml"] : await fs.readdir(projectFile(ctx,dir));
      for (const event of node.events ?? []) if (!files.includes(event)) issue(dir+"/"+event,"이벤트 파일 누락");
      for (const f of files) {
        if (!f.endsWith(".gml")) continue;
        if (sources.size >= 4000) { incomplete = true; break; }
        const relative = dir+"/"+f;
        try {
          const code = await read(relative);
          const clean = code.replace(/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
            token => token.replace(/[^\r\n]/g," "));
          sources.set(relative,{name,code,clean});
          if (type === "scripts") for (const match of clean.matchAll(/\bfunction\s+(\w+)\s*\(/g)) functions.set(match[1],name);
        } catch { incomplete = true; issue(relative,"코드 읽기 실패"); }
      }
    } catch { incomplete = true; issue(file,"파일 누락, 형식 오류 또는 읽기 한도"); }
  }
  for (const [file,{name,code,clean}] of sources) {
    let line = 1;
    for (const match of clean.matchAll(/\n|[A-Za-z_]\w*/g)) {
      const word = match[0];
      if (word === "\n") { line++; continue; }
      if (word === "gma_3d_model_get" || word === "asset_get_index") {
        const literal = /^\s*\(\s*["']([\w.-]+)["']/.exec(code.slice(match.index+word.length,match.index+word.length+200));
        if (literal && /^\s*[,)]/.test(code.slice(match.index+word.length+literal[0].length,match.index+word.length+240))) {
          link(name,(word==="asset_get_index"?"":"model:")+literal[1],"literal",file,line);
        }
      }
      if (functions.has(word) || nodes.has(word)) link(name,functions.get(word) ?? word,"symbol",file,line);
    }
  }
  ctx.signal?.throwIfAborted();
  return {nodes,edges,rooms,issues,incomplete,sources,shaders,textures};
}

export const dependencyGraph = tool("project_dependency_graph",
  "프로젝트 연결과 역참조, 누락 후보, 모델 빌드 상태 조회. name 생략 시 전체. 모델 이름은 model: 접두사. symbol은 추정이며 동적 참조는 누락될 수 있다.",
  { name:z.string().max(160).optional(), direction:z.enum(["in","out","both"]).optional(),
    depth:z.number().int().min(1).max(5).optional(), offset:z.number().int().nonnegative().optional() },
  null, async (ctx,{name,direction="both",depth=2,offset=0}) => {
    const {nodes,edges,rooms,issues,incomplete} = await scanDependencies(ctx);
    const start = name && !nodes.has(name) && nodes.has("model:"+name) ? "model:"+name : name;
    const keys = new Set(start ? [start] : nodes.keys());
    const selected = new Set();
    if (start) for (let i=0;i<depth;i++) {
      const prev = new Set(keys);
      for (const edge of edges) {
        if ((direction !== "in" && prev.has(edge.from)) || (direction !== "out" && prev.has(edge.to))) {
          selected.add(edge);
          keys.add(edge.from);
          keys.add(edge.to);
        }
      }
    }
    const links = start ? [...selected] : edges;
    return { firstRoom:rooms[0], incomplete, issues:issues.slice(0,20), count:keys.size, linkCount:links.length,
      nodes:[...keys].slice(offset,offset+60).map(k=>{
        const {events,bitmap,...item} = nodes.get(k) ?? {name:k,missing:true};
        return item;
      }),
      edges:links.slice(offset,offset+60), nextOffset:Math.max(keys.size,links.length)>offset+60 ? offset+60 : null };
  });
