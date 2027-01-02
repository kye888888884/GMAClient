import fs from "node:fs";
import path from "node:path";
import { commit } from "./backupManager.js";
import { cachePath } from "./projectCache.js";
import { LiveCatalog, editableEvent } from "./live/catalog.js";
import { ProjectFiles, problem } from "./live/files.js";
import { documentOf, same, sources } from "./studioDocument.js";
import { projectSpeed, validPreview, validTimelines } from "./studioSettings.js";

function conflict(name) {
  problem(name+" · 다른 편집기가 먼저 변경했습니다. 초안을 보관한 뒤 다시 읽어 주세요.",409);
}

// Older automation clients do not supply a base. Both editors send the
// original text, including on keepalive, and can safely retry an identical save.
export function checkSource(file, expected, desired) {
  if (expected === undefined) return;
  const text = fs.existsSync(file) ? fs.readFileSync(file,"utf8") : "";
  if (text !== expected && text !== desired) conflict(path.basename(file));
}

function registeredFiles(project) {
  const disk = new ProjectFiles(project.rootPath);
  const index = disk.yy(path.basename(project.yypPath));
  const registered = new Set(index.resources.map(r=>r.id.path.replaceAll("\\","/")));
  const names = folder=>index.resources.filter(r=>r.id.path.replaceAll("\\","/").startsWith(folder+"/")).map(r=>r.id);
  const rooms = names("rooms").map(r=>r.name);
  function resolve(file) {
    if (typeof file !== "string" || !/^(scripts|objects|shaders|rooms)\/\w{1,96}\/\w+\.(gml|vsh|fsh)$/.test(file)) problem("잘못된 소스 경로입니다.",400);
    const [kind,name,leaf] = file.split("/");
    const yy = kind+"/"+name+"/"+name+".yy";
    if (!registered.has(yy)) conflict(file);
    const meta = disk.yy(yy);
    let allowed = false;
    if (kind==="scripts") allowed = leaf===name+".gml" && !meta.isDnD;
    if (kind==="shaders") allowed = leaf===name+".vsh" || leaf===name+".fsh";
    if (kind==="objects") allowed = leaf.endsWith(".gml") && meta.eventList?.some(e=>editableEvent(e,name)===leaf.slice(0,-4));
    if (kind==="rooms") {
      const contains = layers=>layers?.some(l=>l.instances?.some(i=>!i.ignore && i.hasCreationCode &&
        leaf==="InstanceCreationCode_"+i.name+".gml") || contains(l.layers));
      allowed = leaf==="RoomCreationCode.gml" ? !!meta.creationCodeFile : contains(meta.layers);
    }
    if (!allowed) conflict(file);
    const bytes = disk.read(file,{optional:true});
    if (!bytes) conflict(file);
    return bytes;
  }
  return {resolve, rooms, objects:names("objects"), disk};
}

function planSources(project, registry, edits) {
  if (!Array.isArray(edits) || edits.length>8192) problem("잘못된 변경 목록입니다.",400);
  const writes = new Map();
  for (const {path:file,before,after} of edits) {
    if (typeof before!=="string" || typeof after!=="string" || after.length>1_000_000) problem("소스 형식을 확인하세요.",400);
    const bytes = registry.resolve(file);
    const current = new TextDecoder("utf-8",{fatal:true}).decode(bytes).replace(/\r\n?/g,"\n");
    if (current===after) continue;
    if (current!==before) conflict(file);
    const target = path.join(project.rootPath,file);
    if (writes.has(target)) problem("중복된 파일입니다.",400);
    const bom = bytes.subarray(0,3).equals(Buffer.from([239,187,191])) ? "\uFEFF" : "";
    const text = bytes.includes("\r\n") ? after.replace(/\r?\n/g,"\r\n") : after;
    writes.set(target,Buffer.from(bom+text));
  }
  return writes;
}

// Only structural changes need the native, lossless YY planner. It has no
// HTTP endpoints or write authority here. All mutations use the GMA lock,
// backup transaction and active workspace, just like normal source saves.
function planStructure(project, structure, {ProjectDisk,planSave}) {
  const current = new LiveCatalog(project).studio();
  const gml = current.code.project;
  for (const {text,set} of sources(documentOf(gml)).values()) set(text.replace(/\r\n?/g,"\n"));
  if (!same(documentOf(gml),structure.before)) conflict("프로젝트 구조 또는 코드");
  const disk = new ProjectDisk(project.yypPath);
  disk.read(disk.index);
  disk.read(disk.order,true);
  for (const kind of ["objects","scripts","shaders"]) {
    for (const {name} of gml[kind]) disk.read(kind+"/"+name+"/"+name+".yy");
  }
  const roomLayers = new Map();
  for (const room of current.assets.rooms) {
    disk.read("rooms/"+room.name+"/"+room.name+".yy");
    roomLayers.set(room.name,room.layers.map(l=>l.name));
  }
  for (const [file,entry] of sources(documentOf(gml))) {
    if (disk.text(file)!==entry.text) conflict(file);
  }
  const next = {...gml,...documentOf(structure.after)};
  const changes = planSave({disk,roomLayers,project:{gml}},
    {mode:"gml",gml:next,bpm:current.code.bpm,markers:[]}, structure.eventMoves);
  const writes = new Map();
  for (const [file,bytes] of changes) writes.set(disk.checkWrite(file),bytes);
  return writes;
}

export function registerStudio(app, project, workspaceId, publish) {
  const versions = new Map();
  const version = (dir,name)=>versions.get(dir+"/"+name+"/"+name+".yy") ?? 0;
  app.post("/api/local/avoidance/save", async (req,res)=>{
    try {
      if (req.get("X-GMA-Workspace")!==workspaceId) conflict("프로젝트");
      const {edits=[],structure,settings} = req.body ?? {};
      if (structure && edits.length) problem("잘못된 변경 목록입니다.",400);
      const planner = structure && await import("./studioPlanner.js");
      // No await between reading the current base and committing the batch.
      const registry = registeredFiles(project);
      const changes = structure ? planStructure(project,structure,planner) : planSources(project,registry,edits);
      const paths = [...changes.keys()].map(file=>path.relative(project.rootPath,file).replaceAll("\\","/"));
      if (settings) {
        const file = cachePath(project.rootPath,"avoidance","studio.json");
        const stored = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : null;
        const value = settings.after;
        if (!same(stored,settings.before) && !same(stored,value)) conflict("스튜디오 설정");
        const fps = projectSpeed(registry.disk.yy("options/main/options_main.yy",true));
        if (!validPreview(value?.preview,structure?.after?.objects ?? registry.objects,registry.rooms))
          problem("프리뷰에 지정한 룸과 오브젝트를 확인하세요.");
        if (!registry.rooms.includes(value?.room) || !Number.isInteger(value.seed) || value.seed<0 || value.seed>0xffffffff ||
            !validTimelines(value.roomTimelines,registry.rooms,fps,stored?.roomTimelines)) problem("룸 또는 타임라인 설정을 확인하세요.");
        const json = Buffer.from(JSON.stringify(value,null,2));
        if (json.length>4*1024**2) problem("타임라인 설정이 4MB를 초과했습니다.");
        changes.set(file,json);
      }
      if (changes.size) {
        commit(project.rootPath,changes);
        for (const file of paths) if (file.endsWith(".yy")) versions.set(file,(versions.get(file)??0)+1);
        publish(paths,!!settings);
      }
      res.json({ok:true,paths});
    } catch (error) {
      res.status(error.status ?? (error.constructor.name==="Conflict" ? 409 : 422))
        .json({error:error.code ? "프로젝트 저장에 실패했습니다. 브리지와 파일 상태를 확인하세요." : error.message});
    }
  });
  return { version, check(dir,name,expected) {
    if (expected!=null && Number(expected)!==version(dir,name)) conflict(name+".yy");
  }};
}
