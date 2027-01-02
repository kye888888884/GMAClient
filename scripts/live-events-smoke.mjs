import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";
import { ProjectFiles } from "../project/live/files.js";
import { LiveCatalog } from "../project/live/catalog.js";
import { startProjectWatcher } from "../project/syncManager.js";

const cwd=path.resolve(import.meta.dirname,"..");
const root=fs.mkdtempSync(path.join(tmpdir(),"gma-live-events-"));
function put(file,value) {
  const full=path.resolve(root,file);
  assert.ok(full.startsWith(root+path.sep));
  fs.mkdirSync(path.dirname(full),{recursive:true});
  fs.writeFileSync(full,typeof value==="string"?value:JSON.stringify(value));
}
const id=(folder,name)=>({id:{name,path:folder+"/"+name+"/"+name+".yy"}});
const script="scripts/scrTest/scrTest.gml";
const gmLive="scripts/GMLive/GMLive.gml";
const resources=[id("rooms","rmMain"),id("objects","objOne"),id("scripts","scrTest"),id("shaders","shTest"),id("sounds","sfxTest"),
  id("scripts","GMLive"),
  id("extensions","extTest"),id("sequences","seqTest"),id("timelines","tlTest"),id("paths","pthTest")];
const code=[script,"objects/objOne/Step_0.gml","objects/objOne/Collision_objOne.gml","shaders/shTest/shTest.fsh","shaders/shTest/shTest.vsh","timelines/tlTest/moment_10.gml"];
const assets=["animcurves/variable/variable.yy","paths/pthTest/pthTest.yy","sounds/sfxTest/sfxTest.wav","fonts/fntText/fntText.png",
  "sprites/sprTest/frame.png","sprites/sprTest/layers/f1/layer.png","tilesets/tSet/tSet.yy","particles/ptTest/ptTest.yy",
  "notes/ntTest/ntTest.yy","timelines/tlTest/tlTest.yy","sequences/seqTest/seqTest.yy","extensions/extTest/extTest.js",
  "datafiles/gma_3d/model.gmvb","includedfiles/Data/readme.txt","configs/Release/file.txt","rooms/rmMain/RoomCreationCode.gml",
  "rooms/rmMain/InstanceCreationCode_inst_1.gml"];
const metadata=file=>({name:path.basename(file,".yy"),
  ...(file.startsWith("timelines/")&&{momentList:[{moment:10}]}),
  ...(file.startsWith("sequences/")&&{length:60,tracks:[]}),
  ...(file.startsWith("paths/")&&{points:[]})});
function fixture() {
  const IncludedFiles=["Mesh.smf","Triangle.obj","Empty.smf","Empty.obj","notes.txt"].map(name=>({name,filePath:"datafiles/Models"}));
  put("Tiny.yyp",{name:"Tiny",resourceType:"GMProject",resources,IncludedFiles,AudioGroups:[{name:"audiogroup_default"},{name:"sfx"}]});
  put("datafiles/Models/Mesh.smf","SMF_v12_by_Snidr_and_Bart\0"+"\0".repeat(20));
  put("datafiles/Models/Triangle.obj","v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
  put("datafiles/Models/Extra.obj","v 0 0 0\nf 1 1 1\n");
  put("datafiles/Models/Empty.smf","not a binary mesh");
  put("datafiles/Models/Empty.obj","not a mesh");
  put("options/main/options_main.yy",{option_game_speed:60});
  put("Tiny.resource_order",{});
  for (const {id} of resources) put(id.path,{name:id.name});
  put("rooms/rmMain/rmMain.yy",{name:"rmMain",roomSettings:{Width:321,Height:198},layers:[]});
  put("sounds/sfxTest/sfxTest.yy",{name:"sfxTest",duration:1,soundFile:"sfxTest.wav"});
  put("objects/objOne/objOne.yy",{name:"objOne",eventList:[{eventType:3,eventNum:0},
    {eventType:4,eventNum:0},{eventType:4,eventNum:0,collisionObjectId:{name:"objBase"}},
    {eventType:6,eventNum:53},{eventType:7,eventNum:40}],
    parent:{path:"folders/탄막/Objects/패턴.yy"},parentObjectId:{name:"objBase"}});
  put("objects/objOne/Collision_objBase.gml","// explicit");
  put("objects/objOne/Mouse_53.gml","// pressed");
  put("objects/objOne/Other_40.gml","// outside");
  put("objects/objOne/Collision_orphan.gml","// never run");
  put("scripts/scrTest/scrTest.yy",{name:"scrTest",parent:{path:"folders\\탄막\\Scripts\\Math.yy"}});
  put("shaders/shTest/shTest.yy",{name:"shTest",parent:{path:"Tiny.yyp"}});
  for (const file of code) put(file,"// original");
  put(gmLive,"function broken( ;");
  for (const file of assets) put(file,file.endsWith(".yy")?metadata(file):"initial");
}
async function testWatchRecovery() {
  const instances=[], changes=[], ready=[], errors=[];
  const watcher=startProjectWatcher(()=>{
    const events=new EventEmitter();
    events.close=async()=>{ events.stopped=true; };
    instances.push(events);
    return events;
  },{
    onFile:(_event,file)=>changes.push(file),
    onReady:recovered=>ready.push(recovered),
    onFailure:error=>errors.push(error.message),
  });
  try {
    const first=instances[0];
    first.emit("ready");
    first.emit("all","change","original");
    first.emit("error",new Error("watch unavailable"));
    first.emit("error",new Error("late error"));
    first.emit("all","change","late event");
    for(let i=0;i<60 && instances.length<2;i++) await delay(25);
    assert.ok(first.stopped);
    const second=instances[1];
    second.emit("ready");
    second.emit("all","change","recovered");
    await watcher.close();
    second.emit("all","change","obsolete workspace");
    assert.ok(second.stopped);
    assert.deepEqual(changes,["original","recovered"]);
    assert.deepEqual(errors,["watch unavailable"]);
    assert.deepEqual(ready,[false,true]);
  } finally { await watcher.close(); }
}
async function verify(port) {
  const base="http://127.0.0.1:"+port;
  const {workspaceId,selected}=await (await fetch(base+"/local/workspace/status")).json();
  assert.equal(selected,true);
  const api=(op,method="GET")=>fetch(base+"/api/local/live/"+op,{method,headers:{"X-GMA-Workspace":workspaceId},signal:AbortSignal.timeout(12000)});
  const snapshot=async(since)=>{
    for(let i=0;i<6;i++) {
      const res=await api("snapshot"+(since==null?"":"?since="+since));
      if (res.status===409) { await delay(70); continue; }
      const result=await res.json();
      assert.equal(res.status,200,result.error);
      assert.equal(Number(res.headers.get("X-GMA-Live-Revision")),result.revision);
      return result;
    }
    assert.fail("unstable snapshot");
  };
  const abort=new AbortController();
  const res=await fetch(base+"/api/local/live/events?workspace="+workspaceId,{signal:abort.signal});
  assert.equal(res.status,200);
  assert.match(res.headers.get("content-type"),/^text\/event-stream/);
  const events=[];
  const pump=(async()=>{
    let data="";
    for await (const block of res.body.pipeThrough(new TextDecoderStream())) {
      data+=block;
      const records=data.split("\n\n");
      data=records.pop();
      for(const line of records) {
        const event=JSON.parse(line.split("\ndata: ")[1]);
        assert.equal(event.workspaceId,workspaceId);
        assert.equal(Number(line.split("\n")[0].slice(4)),event.revision);
        if(event.kind!=="heartbeat") events.push(event);
      }
    }
  })().catch(e=>{if(!abort.signal.aborted)throw e;});
  const wait=async condition=>{
    for(let i=0;i<350;i++) {
      if(condition()) return;
      await delay(15);
    }
    assert.fail("missing SSE change: "+JSON.stringify(events.slice(-2)).slice(0,500));
  };
  try {
    await wait(()=>events[0]?.kind==="hello");
    await snapshot();
    // The OS watcher may still be indexing when the first HTTP client connects.
    if(!events[0].ready && events.length===1) {
      const probe=await api("events");
      const reader=probe.body.getReader();
      const first=await reader.read();
      await reader.cancel();
      if (!new TextDecoder().decode(first.value).includes('"ready":true')) await wait(()=>events.length>1);
    }
    const initial=await snapshot();
    assert.equal(initial.config.width,321);
    const studio=await (await api("studio")).json();
    assert.deepEqual(studio.assets.resourceFolders,{objOne:"탄막/Objects/패턴",scrTest:"탄막/Scripts/Math",shTest:""});
    assert.equal(initial.assets.resourceFolders,undefined);
    for (const data of [initial,studio]) {
      assert.deepEqual(data.assets.audioGroups,["audiogroup_default","sfx"]);
      assert.deepEqual(data.assets.includedModels,["Models/Mesh.smf","Models/Triangle.obj","Models/Empty.smf","Models/Empty.obj"]);
      assert.deepEqual(data.code.project.objects[0].events,{
        Step_0:"// original",Collision_objOne:"// original",Collision_objBase:"// explicit",Mouse_53:"// pressed",Other_40:"// outside"
      });
      assert.equal(data.assets.gmliveDisabled,true);
      assert.deepEqual(data.code.project.scripts.map(s=>s.name),["scrTest"]);
    }
    assert.deepEqual(initial.roomSizes,[[321,198]]);
    assert.match(initial.warnings.join("\n"),/extensions/);
    assert.equal(initial.assets.paths[0].name,"pthTest");
    assert.equal(initial.assets.sequences[0].name,"seqTest");
    assert.equal(initial.code.project.timelines[0].moments[10],"// original");
    assert.equal((await api("room?revision="+initial.revision+"&name=unknown")).status,404);
    assert.equal((await api("images?revision="+initial.revision+"&ids=0")).status,404);
    assert.equal((await api("sound?revision="+initial.revision+"&name=unknown")).status,404);
    const model=name=>api("model?revision="+initial.revision+"&name="+encodeURIComponent(name));
    const file=name=>fs.readFileSync(path.join(root,"datafiles","Models",name));
    assert.deepEqual(Buffer.from(await (await model("Models/Mesh.smf")).arrayBuffer()),file("Mesh.smf"));
    const source=file("Triangle.obj").toString();
    assert.equal(await (await model("Models/Triangle.obj")).text(),source.replaceAll("\n","\r\n"));
    assert.equal(file("Triangle.obj").toString(),source);
    assert.equal((await model("Models/Extra.obj")).status,404);
    for (const name of ["Models/Empty.smf","Models/Empty.obj","Models/notes.txt","../Mesh.smf"]) {
      assert.equal((await model(name)).ok,false,name);
    }
    assert.equal((await api("sound?revision="+initial.revision+"&name=..%2Fx")).status,400);
    assert.equal((await api("images?revision="+initial.revision+"&ids="+Array(49).fill(0).join(","))).status,400);
    async function changeGroup(list,kind,content) {
      const start=events.length;
      for (const file of list) put(file,content(file));
      const observed=()=>events.slice(start).flatMap(e=>e.paths??[]);
      await wait(()=>list.every(name=>observed().includes(name)));
      assert.ok(events.slice(start).every(item=>item.kind===kind));
    }
    await changeGroup(code,"code",file=>"// new "+file);
    const patch=await snapshot(initial.revision);
    assert.equal(patch.type,"code");
    assert.equal(patch.stats.reads,code.length);
    assert.deepEqual(patch.patch.map(e=>e.field).sort(),["10","Collision_objOne","Step_0","code","fragment","vertex"]);
    assert.equal((await api("room?revision="+initial.revision+"&name=rmMain")).status,409);
    await changeGroup(assets,"resources",file=>file.endsWith(".yy")?{...metadata(file),changed:true}:"updated media");
    const mixed=await snapshot(patch.revision);
    assert.equal(mixed.type,"snapshot");
    assert.equal(await (await api("sound?revision="+mixed.revision+"&name=sfxTest")).text(),"updated media");
    assert.equal(mixed.code.project.scripts[0].code,"// new "+script);
    await changeGroup(["options/main/options_main.yy","Tiny.resource_order"],"project",()=>({option_game_speed:90}));
    const changed=await snapshot(mixed.revision);
    assert.equal(changed.config.fps,90);
    await delay(130);
    const beforeIgnored=events.length;
    for(const file of [gmLive,".gm_cache/backup/draft.gml","scripts/scrTest/scrTest.gml.tmp","scripts/scrTest/.draft.gml","unrelated.log"]) put(file,"skip");
    await delay(240);
    assert.equal(events.length,beforeIgnored);
    assert.equal((await snapshot()).revision,changed.revision);
    const beforeBurst=events.length;
    const files=Array.from({length:160},(_,i)=>"datafiles/f"+i+".bin");
    for(const file of files) put(file,"sample");
    // Under load the OS can split the burst across several debounce windows.
    // Require a full invalidation or proof that every file was delivered.
    await wait(()=>{
      const burst=events.slice(beforeBurst);
      if (burst.some(e=>e.kind==="project" && e.paths===null)) return true;
      const seen=new Set(burst.flatMap(e=>e.paths??[]));
      return files.every(file=>seen.has(file));
    });
    await delay(180);
    assert.ok(events.slice(beforeBurst).every(e=>e.paths===null || e.paths.length<=128));
    const burst=await snapshot(changed.revision);
    assert.equal(burst.type,"snapshot");
    assert.equal(burst.revision,events.at(-1).revision);
    // Roll the bounded history window. A client which missed all those changes
    // must get an authoritative base instead of a partial code patch.
    let next=burst.revision;
    for (let i=0;i<66;i++) {
      put(script,"// actual "+i);
      await wait(()=>events.at(-1).revision>next);
      next=events.at(-1).revision;
    }
    const gap=await snapshot(burst.revision);
    assert.equal(gap.type,"snapshot");
    assert.equal(gap.code.project.scripts[0].code,"// actual 65");
    const fresh=await (await api("rescan","POST")).json();
    const reset=await snapshot(gap.revision);
    assert.ok(fresh.revision>gap.revision && reset.revision>=fresh.revision && reset.stats.reads>=10);
    assert.equal(reset.type,"snapshot");
    console.log("Live events PASS",{code:code.length,resources:assets.length,burst:160,history:66,events:events.length});
  } finally {
    abort.abort();
    await pump;
  }
}
try {
  await testWatchRecovery();
  fixture();
  const snapshot=()=>new LiveCatalog({rootPath:root,yypPath:path.join(root,"Tiny.yyp")}).snapshot({});
  fs.unlinkSync(path.join(root,"objects/objOne/Collision_objOne.gml"));
  const missing=snapshot();
  assert.match(missing.warnings.join("\n"),/objOne .*충돌/);
  assert.deepEqual(Object.keys(missing.code.project.objects[0].events),["Step_0","Collision_objBase","Mouse_53","Other_40"]);
  put("objects/objOne/Collision_objOne.gml","// original");
  fs.unlinkSync(path.join(root,"objects/objOne/Collision_objBase.gml"));
  assert.throws(snapshot,/Collision_objBase\.gml/);
  put("objects/objOne/Collision_objBase.gml","// explicit");
  const disk=new ProjectFiles(root);
  const early=new ProjectFiles(root,true);
  early.text(script);
  early.yy("Tiny.yyp");
  early.text("datafiles/new.txt",true);
  put(script,"// saved before the watcher was ready");
  put("datafiles/new.txt","newly added");
  assert.deepEqual(early.verifyEarly(),[script,"datafiles/new.txt"]);
  assert.deepEqual(early.verifyEarly(),[]);
  for(const name of ["../Tiny.yyp","/Tiny.yyp","..\\Tiny.yyp","C:/app/file","datafiles/../Tiny.yyp"])
    assert.throws(()=>disk.read(name),/경로/);
  await withSmokeBridge({cwd,env:{GM_PROJECT_DIR:root}},verify);
} finally {
  if (path.dirname(root)===path.resolve(tmpdir())&&path.basename(root).startsWith("gma-live-events-"))
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}
