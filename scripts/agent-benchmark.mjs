// npm run bench:agent [-- --live] [-- --case=plan,script,room]
// Offline runs validate the runner and scoring. Only --live spends Gemini quota.
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { parseGmJson } from "../project/gmYySchema.js";
import { decodeGmvb } from "../src/shared/gmvbCodec.js";
import { GEMINI_CODE_MODEL } from "../project/geminiClient.js";
import { PNG } from "pngjs";

const args=process.argv.slice(2);
const live=args.includes("--live");
const selected=args.find(s=>s.startsWith("--case="))?.slice(7).split(",");
const key=live ? process.env.GEMINI_API_KEY?.trim() : "offline";
if (!key) throw Error("--live requires GEMINI_API_KEY in the environment.");
const planFile=".gm_cache/history/game_plan.json";
const cases=[
  {
    id:"texture",prompt:"3D 모델 mTile에 Box 하나를 만들고 sprTile 16x16 스프라이트를 #36AAFF 단색으로 채워 픽셀 확인 후 슬롯 0에 연결하고 컴파일해 줘. 기획 변경은 생략해.",
    calls:[["sprite_inspect_or_update",{name:"sprTile",width:16,height:16,separateTexturePage:true}],
      ["sprite_fill_empty",{name:"sprTile",color:"#36AAFF"}],["sprite_inspect_pixels",{name:"sprTile"}],
      ["model3d_create_block_model",{name:"mTile",parts:[{name:"tile",type:"Box",materialSlot:0}]}],
      ["model3d_assign_textures",{name:"mTile",mappings:[{materialSlot:0,spriteName:"sprTile"}]}],
      ["model3d_compile_and_inspect",{name:"mTile"}]],
    score:({read,result,registered})=>{
      const sprite=read("sprites/sprTile/sprTile.yy"), id=sprite.frames[0].name;
      const seq=sprite.sequence;
      const pixels=file=>PNG.sync.read(read("sprites/sprTile/"+file+".png")).data.equals(Buffer.alloc(1024,Buffer.from("36aaffff","hex")));
      return {registered:registered("sprites","sprTile"),sequence:seq.$GMSequence==="v1" && seq.resourceType==="GMSequence" && seq.resourceVersion==="2.0",
        composite:pixels(id),layer:pixels("layers/"+id+"/"+sprite.layers[0].name),
        mapped:decodeGmvb(read("datafiles/gma_3d/mTile.gmvb")).submeshes[0].spriteName==="sprTile",
        validated:result.validation?.issues.length===0 && !result.validation.incomplete};
    }
  },
  {
    id:"inspect", prompt:"project_dependency_graph로 첫 룸 이름만 확인해 답해 줘. 파일은 수정하지 마.",
    calls:[["project_dependency_graph",{}]], reply:"Room1",
    score:({result,changed})=>({answer:/\bRoom1\b/.test(result.reply),readOnly:!changed.length})
  },
  {
    id:"plan", planOnly:true, prompt:"기획만 저장해 줘. Room1에서 WASD로 이동하는 2D 게임이다. game_plan_update로 controls와 Room1 리소스 확인 작업(tasks)을 저장해. 구현은 하지 마.",
    calls:[["game_plan_update",{controls:["WASD 이동"],tasks:[{title:"룸 등록",kind:"resource",target:"Room1"}]}]],
    score:({read,changed})=>{
      const plan=read(planFile);
      return {controls:/wasd/i.test(plan?.controls?.join(" ")),task:plan?.tasks?.some(t=>t.kind==="resource"&&t.target==="Room1"),
        isolated:changed.length===1&&changed[0]===planFile};
    }
  },
  {
    id:"script",prompt:"새 스크립트 scrBench에 function bench_add(_a,_b) { return _a + _b; } 코드를 그대로 저장해 줘. 다른 파일 작업이나 기획 갱신은 필요 없어.",
    calls:[["script_upsert",{name:"scrBench",code:"function bench_add(_a,_b) { return _a + _b; }"}]],
    score:({read,result,registered})=>({registered:registered("scripts","scrBench"),
      code:read("scripts/scrBench/scrBench.gml")?.replace(/\s/g,"").includes("functionbench_add(_a,_b){return_a+_b;}"),
      diagnostics:result.validation?.checked===1&&result.validation.errors===0})
  },
  {
    id:"room",prompt:"오브젝트 objBench를 만들고 Room1의 Instances에 x=81, y=42로 정확히 하나 배치해 줘. 기획 갱신은 생략해.",
    calls:[["object_upsert",{name:"objBench"}],["room_place_instance",{objectName:"objBench",roomName:"Room1",layerName:"Instances",x:81,y:42}]],
    score:({read,registered})=>{
      const placed=read("rooms/Room1/Room1.yy").layers.find(l=>l.name==="Instances").instances;
      return {registered:registered("objects","objBench"),placement:placed.length===1 && placed[0].objectId.name==="objBench" && placed[0].x===81 && placed[0].y===42};
    }
  },
  {
    id:"sphere",prompt:"지름 32의 16분할 Sphere 파츠 한 개인 3D 모델 mBench를 만들어 컴파일하고 model3d_preview로 검사해 줘. 기획 변경은 생략해.",
    calls:[["model3d_create_block_model",{name:"mBench",parts:[{name:"ball",type:"Sphere",segments:16,width:32,height:32,depth:32}]}],
      ["model3d_compile_and_inspect",{name:"mBench"}],["model3d_preview",{name:"mBench"}]],
    score:({read,result})=>{
      const binary=read("datafiles/gma_3d/mBench.gmvb");
      const model=read(".gm_cache/3d_models/mBench.json");
      const mesh=binary && decodeGmvb(binary);
      return {sphere:model?.parts?.length===1&&model.parts[0].type==="Sphere", triangles:mesh?.submeshes.reduce((n,m)=>n+m.vertexCount,0)===672,
        bounds:mesh && Object.entries(mesh.bounds).every(([k,v])=>Math.abs(v-(k.startsWith("min")?-16:16))<0.001),
        registered:read("Benchmark.yyp").IncludedFiles.some(f=>f.name==="mBench.gmvb"),
        preview:result.toolTrace.some(t=>t.name==="model3d_preview"&&t.image?.data)};
    }
  }
];
const suite=selected ? selected.map(id=>cases.find(c=>c.id===id)) : live ? cases.filter(c=>["inspect","plan","script"].includes(c.id)) : cases;
if (suite.some(c=>!c) || new Set(suite).size!==suite.length) throw Error("Invalid --case selection");
const maxCalls=live ? 8 : 32;

// This preload runs only in the benchmark bridge. The real API key stays out
// of process arguments, mock data, project files, reports and child environment.
function intercept(live,model,fixtures,limit) {
  const original=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async (url,options)=>{
    if (String(url)!=="https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent" || ++calls>limit) throw Error("Benchmark request blocked");
    const {contents}=JSON.parse(options.body);
    const input=JSON.parse(contents[0].parts[0].text);
    const fixture=fixtures.find(c=>c.prompt===input.request);
    if (!fixture || input.project!=="Benchmark" || input.history.length || input.attached.length) throw Error("Unexpected benchmark input");
    process.send({benchmark:true});
    if (live) return original(url,options);
    const call=fixture.calls[(contents.length-1)/2];
    const part=call ? {functionCall:{name:call[0],args:call[1]}} : {text:fixture.reply||"완료"};
    return Response.json({candidates:[{finishReason:"STOP",content:{role:"model",parts:[part]}}]});
  };
}
const preload="("+intercept.toString()+")("+[live,GEMINI_CODE_MODEL,suite,maxCalls].map(x=>JSON.stringify(x)).join(",")+")";
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"gma-benchmark-"));
const socket=createServer().listen(0,"127.0.0.1");
await once(socket,"listening");
const port=socket.address().port;
await new Promise(done=>socket.close(done));
const child=fork("localServer.js",[],{
  execArgv:["--experimental-strip-types","--import","data:text/javascript;base64,"+Buffer.from(preload).toString("base64")],
  silent:true,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,
    PORT:String(port),GM_PROJECT_PATH:"",GMA_DATA_DIR:temp}
});
const exit=once(child,"exit");
child.stdout.resume();
child.stderr.resume();
let requests=0;
child.on("message",m=>{if (m.benchmark) requests++;});
async function post(route,body,chat=false) {
  const r=await fetch("http://127.0.0.1:"+port+"/api/local/"+route,{method:"POST",redirect:"error",
    signal:AbortSignal.timeout(310000),headers:{"content-type":"application/json",...(chat?{"X-GMA-Gemini-Key":key}:{})},body:JSON.stringify(body)});
  if (!r.ok) throw Error(route+" failed");
  return r;
}
function snapshot(root) {
  const files={};
  for (const entry of fs.readdirSync(root,{recursive:true})) {
    const relative=entry.replaceAll("\\","/");
    if (relative.startsWith(".gm_cache/") && relative!==planFile && !relative.startsWith(".gm_cache/3d_models/")) continue;
    const file=path.join(root,entry);
    if (fs.lstatSync(file).isFile()) files[relative]=createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  }
  return files;
}
function difference(before,after) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])].filter(f=>before[f]!==after[f]);
}
async function evaluate(test) {
  const parentDir=path.join(temp,test.id);
  fs.mkdirSync(parentDir);
  await post("workspace/create",{projectName:"Benchmark",parentDir});
  const root=path.join(parentDir,"Benchmark");
  const read=f=>{
    const file=path.join(root,f);
    if (!fs.existsSync(file)) return null;
    if (/\.(gmvb|png)$/.test(f)) return fs.readFileSync(file);
    const s=fs.readFileSync(file,"utf8");
    return f.endsWith(".gml")?s:parseGmJson(s);
  };
  const before=snapshot(root);
  const start=Date.now(), initial=requests;
  const res=await post("agent/chat",{prompt:test.prompt,thinkingLevel:"LOW",planOnly:!!test.planOnly},true);
  const events=(await res.text()).split("\n\n").filter(s=>s.startsWith("event: ")).map(s=>[s.split("\n")[0].slice(7),JSON.parse(s.split("data: ")[1])]);
  const [type,result]=events.at(-1);
  const tools=events.filter(([k,v])=>k==="tool" && v.ok!=null).map(([,v])=>v);
  const changed=difference(before,snapshot(root));
  const registered=(type,name)=>!!read(type+"/"+name+"/"+name+".yy") && read("Benchmark.yyp").resources.some(r=>r.id.name===name) &&
    read("Benchmark.resource_order").ResourceOrderSettings.some(r=>r.name===name);
  const checks={final:type==="final",tools:test.calls.every(([name])=>tools.some(t=>t.name===name&&t.ok)),
    ...(type==="final" ? test.score({read,result,registered,changed}) : {})};
  const elapsedMs=Date.now()-start;
  if (result.transactionId) await post("agent/rollback",{transactionId:result.transactionId});
  checks.restored=difference(before,snapshot(root)).length===0;
  return {id:test.id,passed:Object.values(checks).every(Boolean),checks:Object.fromEntries(Object.entries(checks).map(([k,v])=>[k,!!v])),
    requests:requests-initial,elapsedMs,tools:tools.length,toolErrors:tools.filter(t=>!t.ok).length,
    files:changed.length,tokens:live ? result.totalUsage?.totalTokens ?? null : null};
}
const results=[];
try {
  await Promise.race([once(child,"message",{signal:AbortSignal.timeout(30000)}),exit.then(()=>{throw Error("Bridge startup failed")})]);
  for (const test of suite) {
    if (requests>=maxCalls) { results.push({id:test.id,passed:false,reason:"budget"}); continue; }
    try { results.push(await evaluate(test)); }
    catch { results.push({id:test.id,passed:false,reason:"fixture or scoring error"}); }
  }
  const passed=results.filter(r=>r.passed).length;
  console.log(JSON.stringify({version:1,mode:live?"live":"offline",model:GEMINI_CODE_MODEL,thinking:"LOW",requests,passed,total:suite.length,results},null,2));
  if (passed!==suite.length) process.exitCode=1;
} finally {
  if (child.connected) child.disconnect();
  const timer=setTimeout(()=>child.kill(),8000);
  await exit;
  clearTimeout(timer);
  if (path.dirname(temp)===path.resolve(os.tmpdir()) && path.basename(temp).startsWith("gma-benchmark-")) {
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  }
}
