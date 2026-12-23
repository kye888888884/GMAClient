import fs from "node:fs";
import path from "node:path";
import { cachePath, writeJsonAtomic } from "./projectCache.js";
import { project } from "./mcpTools/registry.js";
import { projectFile } from "./mcpTools/transaction.js";

// Only derived, bounded facts leave the scanner. The on-disk summary is a
// rebuildable project cache, never a source of instructions or permissions.
const snapshots = new WeakMap();
const limit = 4000;
const codeTypes = new Set(["objects","scripts","rooms","timelines"]);
const knownCalls = new Set([
  "vertex_position_3d","vertex_format_add_position_3d","vertex_create_buffer","vertex_begin","vertex_end",
  "vertex_freeze","vertex_delete_buffer","vertex_submit","vertex_submit_ext","vertex_format_end",
  "gpu_set_tex_repeat","sprite_get_texture","matrix_build","matrix_set","matrix_build_lookat",
  "matrix_build_projection_perspective_fov","camera_set_view_mat","camera_set_proj_mat","shader_set"
]);
const unique = (items,max=8) => [...new Set(items)].slice(0,max);

function inspect(text,file) {
  // Skip comments and string literals, including verbatim GML strings.
  const code = text.replace(/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|@"[^"]*(?:"|$)|@'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)/g," ");
  if (file==="scripts/scr_gma_3d/scr_gma_3d.gml" &&
      /\bfunction\s+gma_3d_model_get\s*\(/.test(code) && /\bfunction\s+GmaCamera3D\s*\(/.test(code)) {
    return { runtime:true };
  }
  if (!/\b(?:vertex_\w+|matrix_\w+|camera_set_\w+|shader_set|gpu_set_tex_repeat|sprite_get_texture)\s*\(/.test(code)) return null;
  const calls = new Set(), builders = new Set(), attributes = [], layout = [], helpers = new Set();
  let fn, depth=0, body=-1;
  for (const m of code.matchAll(/\bfunction\s+([a-zA-Z_]\w{0,127})\s*\(|\b([a-zA-Z_]\w{0,127})\s*\(|[{}]/g)) {
    if (m[1]) { fn=m[1];body=depth;continue; }
    if (m[0]==="{") { depth++;continue; }
    if (m[0]==="}") { if (--depth===body) fn=null;continue; }
    const name=m[2];
    if (knownCalls.has(name)) calls.add(name);
    if (name==="vertex_position_3d" && fn && builders.size<6) builders.add(fn);
    if (/^vertex_(position_3d|normal|texcoord|colou?r)$/.test(name) && !attributes.includes(name)) attributes.push(name);
    if (name.startsWith("vertex_format_add_") && layout.length<10) layout.push(name.slice(18));
    if (/^(?:vec[234]|len_[xy]|lengthdir_[xy]|vertex_create_face\w*)$/i.test(name)) helpers.add(name);
  }
  if (!calls.size) return null;
  const formats = [];
  for (const match of code.matchAll(/\bvertex_begin\s*\(\s*[^,;()]{1,128},\s*((?:global\.)?[a-zA-Z_]\w{0,127})\s*\)/g)) {
    formats.push(match[1]);
    if (formats.length===6) break;
  }
  return {file,calls:[...calls], builders:[...builders],formats,attributes,layout,helpers:unique(helpers),
    triangleList:/\bpr_trianglelist\b/.test(code),
    imageAngle:/\bmatrix_build\s*\([^;()]{0,250}\bimage_angle\b/.test(code)};
}

function summarize(facts,incomplete) {
  const gma=facts.some(f=>f.runtime);
  const sources=facts.filter(f=>f.file);
  const calls=new Set(sources.flatMap(f=>f.calls));
  const submit=calls.has("vertex_submit") || calls.has("vertex_submit_ext");
  const position=calls.has("vertex_position_3d"), format=calls.has("vertex_format_add_position_3d");
  const custom=position || format || (submit && (calls.has("matrix_build_lookat") || calls.has("matrix_build_projection_perspective_fov")));
  if (!custom && !gma && !incomplete) return null;
  const kind=custom ? (gma?"mixed":"custom") : incomplete?"unknown":"gma";
  const profile={version:1,kind,incomplete, gma, rules:[]};
  if (kind==="gma") {
    profile.rules.push("GMA 런타임 정의를 확인했습니다. 모델과 카메라는 기존 설치 버전을 먼저 확인합니다.");
    return profile;
  }
  if (incomplete) profile.rules.push("일부 GML을 검사하지 못했습니다. 작업 전에 관련 파일을 확인합니다.");
  if (!custom) return profile;
  profile.confidence=submit && (position || format) ? "strong":"partial";
  const collect=key=>unique(sources.flatMap(f=>f[key]));
  profile.builders=collect("builders");
  profile.formats=collect("formats");
  profile.helpers=collect("helpers");
  profile.layouts=unique(sources.filter(f=>f.layout.includes("position_3d")).map(f=>f.layout.join(" → ")),3);
  profile.attributes=unique(sources.filter(f=>f.attributes.includes("vertex_position_3d")).map(f=>f.attributes.join(" → ")),3);
  profile.calls=[...calls];
  const filesFor=re=>sources.filter(f=>f.calls.some(n=>re.test(n))).map(f=>f.file);
  profile.evidence=unique([/^vertex_position_3d$/, /^vertex_format_add_/, /^vertex_begin$/, /^vertex_submit/, /^vertex_delete_buffer$/, /^camera_set_|^matrix_build_lookat/]
    .flatMap(re=>filesFor(re).slice(0,2)),10);
  profile.rules.push("기존 GML의 좌표계, 카메라와 충돌 처리를 확인하고 유지합니다.");
  if (profile.builders.length) profile.rules.push("정점 생성 함수의 인수와 사용처를 확인합니다. "+profile.builders.join(", "));
  if (profile.formats.length) profile.rules.push("기존 버텍스 포맷을 재사용합니다. "+profile.formats.join(", "));
  if (profile.layouts.length) profile.rules.push("포맷 선언 순서를 확인합니다. "+profile.layouts.join(" / "));
  if (profile.attributes.length) profile.rules.push("정점 기록 순서를 확인합니다. "+profile.attributes.join(" / "));
  if (calls.has("sprite_get_texture")) profile.rules.push("스프라이트 서브이미지와 텍스처 매핑을 유지합니다.");
  if (calls.has("gpu_set_tex_repeat")) profile.rules.push("반복 UV와 그리기 후 GPU 상태 복원을 확인합니다.");
  if (sources.some(f=>f.imageAngle)) profile.rules.push("matrix_build에서 image_angle을 사용하는 기존 변환을 확인합니다.");
  if (sources.some(f=>f.triangleList && f.calls.some(n=>n.startsWith("vertex_submit")))) profile.rules.push("pr_trianglelist 제출 방식과 정점 순서를 유지합니다.");
  if (calls.has("vertex_create_buffer")) profile.rules.push("버퍼 생성·재사용과 Clean Up 해제 경로를 확인합니다.");
  return profile;
}

async function scan(ctx,previous) {
  const files=new Map(), facts=[];
  let bytes=0, incomplete=false, count=0;
  // Use registered resources only. Check paths and file identity on each
  // request, even when an IDE edit has not reached the project watcher yet.
  outer: for (const {id} of project(ctx).resources) {
    const type=id.path.split("/")[0];
    if (!codeTypes.has(type)) continue;
    const folder=type+"/"+id.name;
    if (id.path!==folder+"/"+id.name+".yy") { incomplete=true;continue; }
    ctx.signal?.throwIfAborted();
    let names;
    try {
      names=type==="scripts" ? [id.name+".gml"] :
        (await fs.promises.readdir(projectFile(ctx,folder))).filter(n=>n.endsWith(".gml")).sort();
    } catch { incomplete=true;continue; }
    for (const name of names) {
      ctx.signal?.throwIfAborted();
      if (++count>limit) { incomplete=true;break outer; }
      const relative=folder+"/"+name;
      try {
        const file=projectFile(ctx,relative);
        const stat=await fs.promises.lstat(file);
        if (!stat.isFile() || stat.size>4_000_000 || bytes+stat.size>32_000_000) { incomplete=true;continue; }
        bytes+=stat.size;
        const stamp=[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join("/");
        const old=previous?.files.get(relative);
        const fact=old?.stamp===stamp ? old.fact : inspect(await fs.promises.readFile(file,"utf8"),relative);
        files.set(relative,{stamp,fact});
        if (fact) facts.push(fact);
      } catch { incomplete=true; }
    }
  }
  ctx.signal?.throwIfAborted();
  return {files,profile:summarize(facts,incomplete)};
}

function persist(ctx,profile) {
  const file=cachePath(ctx.projectRoot,"history","renderer3d.json");
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!profile && !stat) return;
  if (stat && (!stat.isFile() || stat.nlink!==1 || stat.size>65536)) throw Error("Invalid profile cache");
  const data=profile ?? {version:1,kind:"none"};
  if (stat && fs.readFileSync(file,"utf8")===JSON.stringify(data,null,2)+"\n") return;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  writeJsonAtomic(file,data);
}

export async function rendererProfile(ctx,{estimate=false}={}) {
  if (!ctx.projectRoot || !ctx.requireProjectYyp) return null;
  const old=snapshots.get(ctx.manager);
  const previous=old?.root===ctx.projectRoot ? old : null;
  if (estimate && previous && previous.map===ctx.manager.projectMap) return previous.profile;
  let result;
  try { result=await scan(ctx,previous); }
  catch {
    ctx.signal?.throwIfAborted();
    return summarize([],true);
  }
  if (!estimate) {
    try { persist(ctx,result.profile); }
    catch { if (result.profile) result.profile.cacheWarning=true; }
  }
  snapshots.set(ctx.manager,{...result,root:ctx.projectRoot,map:ctx.manager.projectMap});
  return result.profile;
}
