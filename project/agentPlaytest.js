import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { PNG } from "pngjs";
import { parseGmJson, writeGmYy } from "./gmYySchema.js";
import { project, resourceTypes, tool } from "./mcpTools/registry.js";
import { safeRelative } from "./mcpTools/transaction.js";
import { findCli } from "./agentCompile.js";
import { imageResult } from "./agentVisual.js";

const width=128, height=72;
const frames=[15,75];
const frameBytes=width*height*4;
const directories=new Set([...Object.keys(resourceTypes),"options","datafiles","extensions","configs","folders","includedfiles"]);

// Only the two application_surface samples cross the process boundary. Never
// capture a desktop, enumerate windows or accept a path from runner output.
function harness(tag) {
  return frames.map((frame,i)=>[
    "call_later("+frame+", time_source_units_frames, function() {",
    "  if (surface_exists(application_surface)) {",
    "    var _w = surface_get_width(application_surface), _h = surface_get_height(application_surface);",
    "    if (_w * _h <= 16777216) {",
    "      var _raw = buffer_create(_w*_h*4, buffer_fixed, 1);",
    "      var _small = buffer_create("+frameBytes+", buffer_fixed, 1);",
    "      buffer_get_surface(_raw, application_surface, 0);",
    "      for (var _j=0; _j<"+height+"; ++_j) for (var _i=0; _i<"+width+"; ++_i) {",
    "        var _at = floor((_j+0.5)*_h/"+height+")*_w + floor((_i+0.5)*_w/"+width+");",
    "        buffer_write(_small,buffer_u32,buffer_peek(_raw,_at*4,buffer_u32));",
    "      }",
    "      var _b64 = buffer_base64_encode(_small,0,"+frameBytes+");",
    '      repeat (2) for (var _k=1; _k<=string_length(_b64); _k+=768) show_debug_message("'+tag+i+':"+string(_k)+":"+string_copy(_b64,_k,768)+"!");',
    "      buffer_delete(_small); buffer_delete(_raw);",
    "    }",
    "  }",
    i===1 ? "  game_end();" : "",
    "});"
  ].join("\n")).join("\n");
}

async function stage(ctx,temp,tag) {
  const first=project(ctx).RoomOrderNodes?.[0]?.roomId;
  if (!first || !/^[A-Za-z_]\w*$/.test(first.name) || first.path!=="rooms/"+first.name+"/"+first.name+".yy") throw Error("첫 룸을 확인하세요.");
  const yyp=path.basename(ctx.requireProjectYyp());
  let total=0, count=0;
  async function copy(relative) {
    ctx.signal.throwIfAborted();
    const source=ctx.assertSafeProjectPath(path.join(ctx.projectRoot,safeRelative(relative)));
    const stat=await fs.lstat(source);
    if (stat.isSymbolicLink() || ++count>25000) throw Error("플레이 검사 복사 범위를 확인하세요.");
    const dest=path.join(temp,relative);
    if (stat.isDirectory()) {
      await fs.mkdir(dest);
      for (const file of await fs.readdir(source)) if (!file.startsWith(".")) await copy(relative+"/"+file);
    } else {
      if (!stat.isFile() || stat.nlink!==1 || (total+=stat.size)>512*1024*1024) throw Error("플레이 검사 복사 한도(512MB) 또는 링크 파일을 확인하세요.");
      await fs.copyFile(source,dest);
    }
  }
  for (const f of await fs.readdir(ctx.projectRoot)) {
    if (directories.has(f) || f===yyp || f===path.basename(yyp,".yyp")+".resource_order") await copy(f);
  }
  const roomFile=path.join(temp,first.path);
  const room=parseGmJson(await fs.readFile(roomFile,"utf8"));
  const codeFile="rooms/"+first.name+"/RoomCreationCode.gml";
  if (room.creationCodeFile && room.creationCodeFile!==codeFile) throw Error("표준 룸 생성 코드 경로가 필요합니다.");
  const original=room.creationCodeFile ? await fs.readFile(path.join(temp,codeFile),"utf8") : "";
  room.creationCodeFile=codeFile;
  writeGmYy(roomFile,room);
  await fs.writeFile(path.join(temp,codeFile),harness(tag)+"\n"+original);
  return path.join(temp,yyp);
}

function execute(ctx,cli,file) {
  return new Promise((resolve,reject)=>{
    const env=ctx.gmCli.getGmCliEnv();
    for (const key of Object.keys(env)) if (/API_KEY|TOKEN|SECRET|PASSWORD|NODE_OPTIONS/i.test(key)) delete env[key];
    const child=spawn(process.execPath,[cli,"run","--verbose","--target","windows","--runtime","vm",file],
      {env,cwd:os.tmpdir(),windowsHide:true,stdio:["ignore","pipe","pipe"]});
    let data="", stopped=false;
    const stop=()=>{
      if (stopped || !child.pid || child.exitCode!==null) return;
      stopped=true;
      execFile(path.join(process.env.SystemRoot,"System32","taskkill.exe"),["/PID",String(child.pid),"/T","/F"],{windowsHide:true},()=>{});
    };
    const timer=setTimeout(stop,90000);
    const receive=chunk=>{ if (!stopped) data+=chunk; if (data.length>4000000) stop(); };
    child.stdout.on("data",receive);
    child.stderr.on("data",receive);
    child.once("error",reject);
    child.once("close",code=>{
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort",stop);
      if (stopped) reject(Error("플레이 검사가 취소되었거나 시간·출력 한도를 넘었습니다."));
      else resolve({code,data});
    });
    ctx.signal.addEventListener("abort",stop,{once:true});
    if (ctx.signal.aborted) stop();
  });
}

export function compareFrames(samples) {
  const png=new PNG({width:width*2,height});
  let changed=0;
  const stats=samples.map((bytes,n)=>{
    if (bytes.length!==frameBytes) throw Error("게임 프레임이 불완전합니다.");
    const colors=new Map();
    for (let i=0;i<bytes.length;i+=4) {
      const x=i/4%width,y=Math.floor(i/4/width);
      const [r,g,b]=[bytes[i],bytes[i+1],bytes[i+2]];
      if (n && Math.abs(r-samples[0][i])+Math.abs(g-samples[0][i+1])+Math.abs(b-samples[0][i+2])>45) changed++;
      png.data.set([r,g,b,255],4*(y*png.width+n*width+x));
      const key=bytes.toString("hex",i,i+3);
      const c=colors.get(key) ?? {rgb:"#"+key,pixels:0,x:0,y:0};
      c.pixels++; c.x+=x; c.y+=y; colors.set(key,c);
    }
    return {frame:frames[n],distinct:colors.size,dominant:[...colors.values()].sort((a,b)=>b.pixels-a.pixels).slice(0,5)
      .map(c=>({rgb:c.rgb,pixels:c.pixels,center:[Math.round(c.x/c.pixels),Math.round(c.y/c.pixels)]}))};
  });
  return imageResult({status:"captured",width,height,stats,changedPixels:changed},png,"게임 화면 · 15 / 75 프레임 (입력 없음)");
}

export async function playtest(ctx) {
  if (process.platform!=="win32" || ctx.gameBusy()) throw Error("Windows에서 실행 중인 게임이 없을 때 검사할 수 있습니다.");
  const cli=await findCli().catch(()=>null);
  if (!cli) throw Error("로컬 gm-cli가 필요합니다.");
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"gma-play-"));
  const tag="GMA"+randomUUID().replaceAll("-","");
  try {
    const file=await stage(ctx,temp,tag);
    ctx.signal.throwIfAborted();
    if (ctx.gameBusy()) throw Error("게임이 이미 실행 중입니다.");
    const {code,data}=await execute(ctx,cli,file);
    ctx.signal.throwIfAborted();
    const samples=frames.map((_,i)=>{
      // The CLI can interleave log records. Accept only exact chunks in order.
      const chunks=new Map();
      for (const match of data.replace(/\s+/g,"").matchAll(new RegExp(tag+i+":(\\d+):([A-Za-z0-9+/]{768})!","g"))) {
        chunks.set(Number(match[1]),match[2]);
      }
      const encoded=Array.from({length:frameBytes/576},(_,k)=>chunks.get(1+k*768)).join("");
      return Buffer.from(encoded,"base64");
    });
    if (code!==0 || samples.some(b=>b.length!==frameBytes)) {
      const captured=samples.filter(b=>b.length===frameBytes).length;
      throw Error("게임 화면 확인 실패 · 종료 코드 "+code+" · 정상 프레임 "+captured+"/2. 첫 룸 실행과 application_surface를 확인하세요.");
    }
    return compareFrames(samples);
  } finally {
    if (path.dirname(temp)===path.resolve(os.tmpdir()) && path.basename(temp).startsWith("gma-play-")) {
      await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}

export const playTool={
  ...tool("game_playtest","신뢰한 프로젝트 복사본에서 Windows VM 게임을 1회 실행하고 입력 없이 두 프레임을 비교한다. 전체 플레이 검증은 아님.",{},null,ctx=>{
    if (!ctx.playtestAuthorized) throw Error("이번 요청에서 플레이 검사를 선택하세요.");
    return playtest(ctx);
  }),
  readOnly:false, annotations:{readOnlyHint:false}
};
