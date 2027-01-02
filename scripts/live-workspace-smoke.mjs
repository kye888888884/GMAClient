import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { PNG } from "pngjs";
import { createGraphic, createRoomLayer } from "../src/shared/roomLayers.js";
import { buildAssetTrack } from "../project/sequenceTracks.js";
import { parseGmJson } from "../project/gmYySchema.js";
import { evaluateActiveGraphicTracks } from "../src/utils/sequenceEval.ts";
import { realKeyframe, colourKeyframe } from "../project/sequenceKeyframes.js";
import { defaultVertex, defaultFragment } from "../live-engine/src/render/defaultShader.ts";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";
import { setup3d, monitor3d } from "./live-3d-fixture.mjs";

const args=process.argv.slice(2);
const arg=prefix=>args.find(v=>v.startsWith(prefix+"="))?.slice(prefix.length+1);
const client=path.resolve(arg("--client") || path.resolve(import.meta.dirname,".."));
const dist=path.resolve(arg("--dist")||path.join(client,"dist"));
const source=arg("--project");
const samples=Number(arg("--samples")||0);
const canvasOnly=args.includes("--canvas");
const surfaceView=!source && args.includes("--surface-view");
const saveTest=!source && args.includes("--saves");
const temp=fs.mkdtempSync(path.join(tmpdir(),"gma-live-test-"));
const root=path.join(temp,"라이브 미리보기");
const {chromium}=createRequire(new URL("../package.json",import.meta.url))("playwright-core");
const put=(file,data)=>{
  const full=path.resolve(root,file);
  assert.ok(full.startsWith(root+path.sep));
  fs.mkdirSync(path.dirname(full),{recursive:true});
  fs.writeFileSync(full,typeof data==="string"||Buffer.isBuffer(data)?data:JSON.stringify(data));
};
const image=(red,green,blue)=>{
  const png=new PNG({width:16,height:16});
  for (let i=0;i<png.data.length;i+=4) png.data.set([red,green,blue,255],i);
  return PNG.sync.write(png);
};
function copyResources(dir) {
  // Never mount a real project in tests. Copy only source data, never local
  // settings, caches, secrets, extensions or previous build products.
  for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    if (entry.isDirectory() && entry.name==="datafiles") {
      for (const folder of fs.readdirSync(path.join(dir,"datafiles"),{withFileTypes:true})) {
        if (!folder.isDirectory() || !/^[\p{L}\d_-]{1,64}$/u.test(folder.name)) continue;
        for (const e of fs.readdirSync(path.join(dir,"datafiles",folder.name),{withFileTypes:true})) {
          if (!e.isFile() || !/^[\p{L}\d_-][\p{L}\d_ -]{0,79}\.(gmvb|smf|obj)$/iu.test(e.name)) continue;
          const key=path.join("datafiles",folder.name,e.name);
          put(key,fs.readFileSync(path.join(dir,key)));
        }
      }
    }
    if (entry.isFile() && /\.(yyp|resource_order)$/i.test(entry.name)) put(entry.name,fs.readFileSync(path.join(dir,entry.name)));
    if (!entry.isDirectory() || !/^(objects|scripts|rooms|sprites|fonts|shaders|sounds|options|tilesets|animcurves|particles|paths|timelines|sequences)$/.test(entry.name)) continue;
    function visit(relative) {
      for (const e of fs.readdirSync(path.join(dir,relative),{withFileTypes:true})) {
        if (e.name.startsWith(".")) continue;
        const key=path.join(relative,e.name);
        if (e.isDirectory()) visit(key);
        else if (e.isFile() && (/\.(yy|gml|fsh|vsh|png|mp3|wav|ogg)$/i.test(key) || entry.name==="sounds" && e.name===path.basename(relative))) {
          put(key,fs.readFileSync(path.join(dir,key)));
        }
      }
    }
    visit(entry.name);
  }
}
const registered=(kind,name)=>({id:{name,path:kind+"/"+name+"/"+name+".yy"}});
const makeRoom=(name,instances=[],colour=0xff332211)=>({
  resourceType:"GMRoom",name,roomSettings:{Width:320,Height:240},
  instanceCreationOrder:instances.map(i=>({name:i.name})),
  layers:[{name:"World",depth:0,visible:true,resourceType:"GMRInstanceLayer",instances},
    {name:"Background",depth:100,visible:true,resourceType:"GMRBackgroundLayer",colour}]
});
const instance={name:"inst_1",objectId:{name:"objTest"},x:16,y:16,imageIndex:0,imageSpeed:1,rotation:0,scaleX:1,scaleY:1,colour:4294967295};
const makeSprite=name=>({resourceType:"GMSprite",name,width:16,height:16,collisionKind:1,bbox_left:0,bbox_top:0,bbox_right:15,bbox_bottom:15,
  frames:[{name:"frame"}],sequence:{xorigin:0,yorigin:0,playbackSpeed:0}});
function fixture(count=0) {
  const resources=[registered("rooms","rmStart"),registered("rooms","rmNext"),registered("objects","objTest"),registered("sprites","sprDot"),registered("scripts","scrValue")];
  put("options/main/options_main.yy",{option_game_speed:60});
  put("rooms/rmStart/rmStart.yy",makeRoom("rmStart",[instance]));
  put("rooms/rmNext/rmNext.yy",{...makeRoom("rmNext",[],0xffcc8844),parent:{name:"Stages",path:"folders/Rooms/Stages.yy"}});
  resources.push(registered("shaders","shProbe"),registered("sounds","sndProbe"));
  put("shaders/shProbe/shProbe.yy",{resourceType:"GMShader",name:"shProbe"});
  put("shaders/shProbe/shProbe.vsh",defaultVertex);
  put("shaders/shProbe/shProbe.fsh",defaultFragment);
  put("sounds/sndProbe/sndProbe.yy",{resourceType:"GMSound",name:"sndProbe",soundFile:"probe.wav"});
  put("sounds/sndProbe/probe.wav",silentWave(8000));
  put("objects/objTest/objTest.yy",{resourceType:"GMObject",name:"objTest",spriteId:{name:"sprDot"},
    eventList:[{eventType:0,eventNum:0},{eventType:3,eventNum:0},{eventType:8,eventNum:0}]});
  put("objects/objTest/Draw_0.gml","if(shaders_are_supported()) shader_set(shProbe); draw_self(); shader_reset();");
  put("objects/objTest/Create_0.gml","global.total=0; global.marker=10; audio_play_sound(sndProbe,1,true);");
  put("objects/objTest/Step_0.gml",`
    global.total+=scrValue();
    global.tabHeld=keyboard_check(vk_tab);
    if (keyboard_check_pressed(vk_tab)) global.tabPressed=1;
    if (keyboard_check_released(vk_tab)) global.tabReleased=1;
    if (keyboard_check(vk_control) && keyboard_check(ord("S"))) global.saveChord=1;
  `);
  put("scripts/scrValue/scrValue.yy",{resourceType:"GMScript",name:"scrValue"});
  put("scripts/scrValue/scrValue.gml","function scrValue(){ return 2; }");
  put("sprites/sprDot/sprDot.yy",makeSprite("sprDot"));
  put("sprites/sprDot/frame.png",image(255,0,0));
  if (saveTest) {
    put("objects/objTest/Create_0.gml",`
      global.loaded=file_exists("Save1"); shot=-1;
      global.photo=file_exists("Snapshot1.png");
      if (global.photo) shot=sprite_add("Snapshot1.png",0,0,0,0,0);
      if (global.loaded) {
        var b=buffer_load("Save1"); global.slot=buffer_read(b,buffer_string); buffer_delete(b);
        var f=file_text_open_read("notes"); global.note=file_text_read_string(f); file_text_close(f);
        ini_open("controls"); global.volume=ini_read_real("game","vol",0); ini_close();
      }
    `);
    put("objects/objTest/Step_0.gml",`
      if (keyboard_check_pressed(ord("S"))) {
        var b=buffer_create(64,buffer_fixed,1);
        buffer_write(b,buffer_string,"first slot"); buffer_save(b,"Save1"); buffer_delete(b);
        var f=file_text_open_write("notes"); file_text_write_string(f,"text"); file_text_close(f);
        ini_open("controls"); ini_write_real("game","vol",25); ini_close();
        screen_save_part("Snapshot1.png",16,16,16,16);
        global.saved=1;
      }
      if (keyboard_check_pressed(ord("D"))) {
        file_delete("Save1"); file_delete("Snapshot1.png"); global.removed=1;
      }
    `);
    put("objects/objTest/Draw_0.gml","draw_self(); if (shot!=-1) draw_sprite(shot,0,80,80);");
  }
  if (surfaceView) {
    put("rooms/rmStart/rmStart.yy",{...makeRoom("rmStart",[instance]),roomSettings:{Width:1600,Height:720},
      viewSettings:{enableViews:true},views:[{visible:true,xview:638,yview:32,wview:800,hview:608,wport:800,hport:608}]});
    put("objects/objTest/Create_0.gml","global.total=0; buf=surface_create(800,608);");
    put("objects/objTest/Draw_0.gml",`
      var vx=camera_get_view_x(view_camera[0]), vy=camera_get_view_y(view_camera[0]);
      draw_sprite(sprDot,0,630,80);
      matrix_set(matrix_world,matrix_build(-vx,-vy,0,0,0,0,1,1,1));
      surface_set_target(buf);
      draw_clear_alpha(0,0);
      draw_sprite(sprDot,0,630,80);
      draw_sprite(sprDot,0,1038,100);
      matrix_set(matrix_world,matrix_build_identity());
      draw_sprite(sprDot,0,240,160);
      surface_reset_target();
      draw_surface(buf,vx,vy);
    `);
  }
  for(let i=0;i<count;i++){
    const name="sprSpare"+i;
    resources.push(registered("sprites",name));
    put("sprites/"+name+"/"+name+".yy",makeSprite(name));
    put("sprites/"+name+"/frame.png",image(255,0,0));
  }
  const index={resourceType:"GMProject",name:"LiveTest",resourceVersion:"2.0",resources,
    Folders:[{name:"Rooms",folderPath:"folders/Rooms.yy"},{name:"Stages",folderPath:"folders/Rooms/Stages.yy"}],
    RoomOrderNodes:[{roomId:{name:"rmStart"}},{roomId:{name:"rmNext"}}]};
  put("LiveTest.yyp",index);
  return index;
}
function silentWave(frames) {
  const wav=Buffer.alloc(44+2*frames);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length-8,4); wav.write("WAVEfmt ",8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28);
  wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34);
  wav.write("data",36); wav.writeUInt32LE(2*frames,40);
  return wav;
}
async function run(port) {
  const origin="http://127.0.0.1:"+port;
  const browser=await chromium.launch({headless:true,channel:process.env.GML_BROWSER_PATH?undefined:"chrome",
    executablePath:process.env.GML_BROWSER_PATH,args:["--enable-unsafe-swiftshader"]});
  const context=await browser.newContext({viewport:{width:1620,height:940}});
  const page=await context.newPage();
  const problems=[],requests=[];
  await page.addInitScript(()=>{
    const original=AudioContext.prototype.decodeAudioData;
    const createGain=AudioContext.prototype.createGain;
    AudioContext.prototype.createGain=function(...args) {
      const node=createGain.apply(this,args);
      window.liveGain=node.gain;
      return node;
    };
    window.liveDecoded=[];
    AudioContext.prototype.decodeAudioData=async function(...args) {
      const data=await original.apply(this,args);
      window.liveDecoded.push(data.duration);
      return data;
    };
    const Source=window.EventSource;
    const send=Worker.prototype.postMessage;
    window.liveDeltaCount=0;
    Worker.prototype.postMessage=function(data,...args) {
      if(data?.delta && !data.load && data.engine?.mode==="run") window.liveDeltaCount++;
      return send.call(this,data,...args);
    };
    window.liveChanges=[];
    window.EventSource=class extends Source {
      constructor(url,...rest){
        super(url,...rest);
        if (String(url).includes("/live/events")) {
          window.simulateLiveDisconnect=()=>{this.close();this.onerror?.(new Event("error"));};
          this.addEventListener("message",e=>window.liveChanges.push(JSON.parse(e.data)));
        }
      }
    };
  });
  page.on("pageerror",e=>problems.push(e.message));
  page.on("response",r=>{
    const url=new URL(r.url());
    if(url.pathname.includes("/api/local/live/")) requests.push([url.pathname.split("/").at(-1),r.status(),url.search.slice(0,100)]);
  });
  page.setDefaultTimeout(12000);
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin) return route.abort();
    if (url.pathname==="/" || url.pathname.startsWith("/assets/")) {
      const file=path.resolve(dist,"."+(url.pathname==="/"?"/index.html":url.pathname));
      if (check3d && !canvasOnly && file.startsWith(dist+path.sep) && /^\/assets\/preview\.worker-[\w-]+\.js$/.test(url.pathname)) {
        const prefix="("+monitor3d.toString()+")();\n";
        return route.fulfill({body:prefix+fs.readFileSync(file,"utf8"),contentType:"text/javascript"});
      }
      if (canvasOnly && file.startsWith(dist+path.sep) && /^\/assets\/preview\.worker-[\w-]+\.js$/.test(url.pathname)) {
        const prefix='{const get=OffscreenCanvas.prototype.getContext;OffscreenCanvas.prototype.getContext=function(t,...args){return t==="webgl2"?null:get.call(this,t,...args)}}\n';
        return route.fulfill({body:prefix+fs.readFileSync(file,"utf8"),contentType:"text/javascript"});
      }
      if(arg("--dist") && file.startsWith(dist+path.sep) && fs.existsSync(file))return route.fulfill({path:file});
    }
    return route.continue();
  });
  const panel=page.locator(".gma-live");
  const ready=()=>page.locator('.gma-live[data-state="ready"] canvas').waitFor();
  const error=()=>page.locator('.gma-live[data-state="error"]').waitFor();
  const state=async()=>panel.evaluate(el=>({current:el.dataset.state,version:Number(el.dataset.revision),
    text:el.querySelector(".gma-live-status")?.innerText,line:el.querySelector(".gma-live-line")?.innerText,
    values:Object.fromEntries([...el.querySelectorAll("dl div")].map(div=>[div.firstChild.textContent,div.lastChild.textContent]))}));
  const button=name=>page.getByRole("button",{name,exact:true});
  const currentRoom=button("라이브 현재 룸");
  const roomList=page.getByRole("listbox",{name:"라이브 현재 룸"});
  const roomRow=name=>roomList.getByRole("button",{name,exact:true});
  const selectRoom=async name=>{
    await currentRoom.click();
    await roomList.getByRole("textbox").fill(name);
    await roomRow(name).click();
  };
  try {
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    const live=button("라이브 미리보기");
    const openProject=async folder=>{
      const form=page.locator(".project-hub form").first();
      await form.locator("input").fill(folder);
      await Promise.all([page.waitForEvent("domcontentloaded"),form.locator(".hub-action").click()]);
      await live.waitFor();
    };
    await openProject(root);
    await live.waitFor();
    const t0=performance.now();
    await live.click();
    await ready();
    const openMs=Math.round(performance.now()-t0);
    await page.waitForFunction(()=>Number(document.querySelector(".gma-live-status span")?.textContent.split(" ")[0])>8);
    console.log("Opened live panel",openMs,"ms",await panel.locator(".gma-live-status").innerText());
    if(arg("--screen")) await page.screenshot({path:arg("--screen")});
    const canvas = panel.locator("canvas");
    const pixel=async(x=20,y=20)=>canvas.evaluate((node,[x,y])=>[...node.getContext("2d").getImageData(x,y,1,1).data].slice(0,3).join(","),[x,y]);
    const waitValue=(key,v)=>page.waitForFunction(([key,v])=>[...document.querySelectorAll(".gma-live dl div")]
      .some(item=>item.firstChild.textContent===key && item.lastChild.textContent===String(v)),[key,v]);
    const change=async(action,expectFailure=false)=>{
      const previous=(await state()).version;
      const t=performance.now();
      await action();
      if(expectFailure) await error();
      else await page.waitForFunction(rev=>{
        const el=document.querySelector(".gma-live");
        return el?.dataset.state==="ready"&&Number(el.dataset.revision)>rev;
      },previous);
      return Math.round(performance.now()-t);
    };
    const request=async(route,body)=>{
      const r=await page.evaluate(async ([route,body])=>{
        const res=await fetch(route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        return res.status;
      },[route,body]);
      assert.equal(r,200,route);
    };
    const times={};
    const ws=await (await fetch(origin+"/local/workspace/status")).json();
    const api=(file,headers={ "X-GMA-Workspace":ws.workspaceId })=>fetch(origin+"/api/local/live/"+file,{headers});
    assert.equal((await api("snapshot",{})).status,409);
    assert.equal((await api("snapshot",{"X-GMA-Workspace":"stale"})).status,409);
    assert.equal((await api("snapshot",{"X-GMA-Workspace":ws.workspaceId,origin:"https://untrusted.invalid"})).status,403);
    assert.equal((await api("images?ids=..&revision="+(await state()).version)).status,400);
    assert.equal((await api("room?name=..&revision="+(await state()).version)).status,400);
    if(saveTest) {
      const reopen=async()=>{
        await button("라이브 닫기").click();
        await panel.waitFor({state:"detached"});
        await live.click();
        await ready();
      };
      const loaded=async()=>{
        await waitValue("loaded",1);
        await waitValue("slot","first slot");
        await waitValue("note","text");
        await waitValue("volume",25);
        assert.equal(await pixel(84,84),"255,0,0","restored thumbnail");
      };
      await waitValue("loaded",0);
      await canvas.click();
      await page.keyboard.press("s");
      await waitValue("saved",1);
      await change(()=>put("datafiles/live-probe.txt","updated"));
      assert.equal((await state()).values.loaded,"0","input replay keeps the original slot selection");
      await waitValue("saved",1);
      await reopen();
      await loaded();
      const initialCanvas=await canvas.elementHandle();
      await button("최신 파일로 다시 실행").click();
      await initialCanvas.waitForElementState("hidden");
      await ready();
      await loaded();
      const other=path.join(temp,"other");
      fs.cpSync(root,other,{recursive:true,filter:file=>path.basename(file)!==".gm_cache"});
      for (const folder of [other,root]) {
        await page.locator('header button[title*="프로젝트 전환"]').first().click();
        await openProject(folder);
        await live.click();
        await ready();
        if(folder===other) {
          await waitValue("loaded",0);
          await waitValue("photo",0);
        } else await loaded();
      }
      await canvas.click();
      await page.keyboard.press("d");
      await waitValue("removed",1);
      await reopen();
      await waitValue("loaded",0);
      await waitValue("photo",0);
      assert.deepEqual(problems,[]);
      console.log("Live saves, thumbnail, same-name project isolation and deletion PASS");
      return;
    } else if(surfaceView) {
      assert.equal(await pixel(3,52),"255,0,0","sprite clipped at the left edge");
      assert.equal(await pixel(634,84),"17,34,51","duplicate at untransformed room coordinates");
      assert.equal(await pixel(404,72),"255,0,0","offscreen room position translated into the surface");
      assert.equal(await pixel(244,164),"255,0,0","identity restored within the same sprite batch");
      console.log("Camera offset, surface clipping and world matrix reset PASS");
      assert.deepEqual(problems,[]);
      return;
    } else if(check3d) {
      await check3d({requests,change,pixel,page,api,state,times,samples});
    } else if(source) {
      if (args.includes("--shared")) {
        const studio=await page.context().newPage();
        studio.setDefaultTimeout(15000);
        studio.on("pageerror",e=>problems.push(e.message));
        try {
          const t=performance.now();
          await studio.goto(origin+"/avoidance/");
          await studio.locator(".shared-toolbar .project-select").filter({hasText:ws.activeProject.name}).waitFor();
          await studio.locator(".gm-code .cm-content").first().waitFor();
          await studio.locator(".gm-state.ready").waitFor();
          console.log("Shared Studio on project copy PASS", Math.round(performance.now()-t),"ms");
        } catch(error) {
          console.error("Studio load",await studio.locator(".gm-preview-error,.shared-loading,.local-banner").allTextContents());
          throw error;
        } finally { await studio.close(); }
      }
      const firstImages=requests.filter(([op,status])=>op==="images" && status===200).map(r=>new URLSearchParams(r[2]).get("ids")).join(",").split(",").length;
      console.log("Initial room requests",requests.filter(r=>r[0]==="room").length,"images",firstImages);
      // --play=room:frames:key:hold,... waits for simulated frames. Prefix
      // the room with @ to select it through the live start-room menu.
      if (arg("--play")) {
        await page.exposeFunction("noteLiveRoom",(room,frame)=>console.log("Entered",room,frame));
        await panel.evaluate(el=>{
          let last;
          new MutationObserver(()=>{
            const room=el.querySelector(".gma-live-status strong")?.textContent;
            if (room && room!==last) {
              last=room;
              window.noteLiveRoom(room,el.querySelector(".gma-live-status span")?.textContent);
            }
          }).observe(el,{subtree:true,childList:true,characterData:true});
        });
        const waitFor=async(room,frame)=>{
          await page.waitForFunction(([room,frame])=>{
            const el=document.querySelector(".gma-live");
            const status=el.querySelector(".gma-live-status");
            return el.dataset.state==="error" || (el.dataset.state==="ready" &&
              status?.querySelector("strong")?.textContent===room &&
              parseInt(status.querySelector("span")?.textContent,10)>=frame);
          },[room,frame],{timeout:60_000});
          const current=await state();
          if (current.current!=="ready") assert.fail(await panel.locator(".gma-live-error").first().textContent({timeout:500}).catch(()=>current.line));
          return panel.locator(".gma-live-status span").first().evaluate(el=>parseInt(el.textContent,10));
        };
        await canvas.click();
        for (const step of arg("--play").split(",")) {
          const [target,delay,key,hold]=step.split(":");
          const room=target.replace(/^@/,"");
          if (room!==target) {
            await selectRoom(room);
            await waitFor(room,0);
            await canvas.click();
          }
          const frame=await waitFor(room,0);
          const at=await waitFor(room,frame+Number(delay||0));
          console.log("Play",room,at,key||"");
          if (hold && key) {
            await page.keyboard.down(key);
            try {await waitFor(room,at+Number(hold));} finally {await page.keyboard.up(key);}
          } else if (key) await page.keyboard.press(key);
        }
        if (arg("--screen")) await canvas.screenshot({path:arg("--screen")});
        assert.deepEqual(problems,[]);
      }
      if (!arg("--play") && fs.existsSync(path.join(root,"rooms/rTitle/rTitle.yy")) && fs.existsSync(path.join(root,"objects/objTitleMenu/Step_0.gml"))) {
        await panel.locator(".gma-live-status strong").filter({hasText:"rTitle"}).waitFor();
        await canvas.click();
        await page.keyboard.press("Shift");
        await panel.locator(".gma-live-status strong").filter({hasText:"rMenu"}).waitFor();
        const key="objects/objDifficultyMenu/Step_0.gml";
        const original=fs.readFileSync(path.join(root,key),"utf8");
        times.runningEvent=await change(()=>put(key,original+"\nglobal.live_check=97;"));
        await page.waitForFunction(()=>document.querySelector(".gma-live-status strong")?.textContent==="rMenu");
        assert.equal(requests.filter(r=>r[0]==="room"&&r[2].includes("name=rMenu")).length,1);
        times.assetRestart=await change(()=>put("datafiles/live-probe.txt","updated"));
        assert.equal(await panel.locator(".gma-live-status strong").textContent(),"rMenu");
        console.log("rInit → rTitle → Shift → rMenu, live event and asset restart preserved the room");
      }
      // Use the copy's authored sequence as-is, without running unrelated
      // initialization, gameplay or 3D controllers in the test room.
      const sequence="sequences/sqTest/sqTest.yy";
      const indexFile=fs.readdirSync(root).find(f=>f.endsWith(".yyp"));
      if (indexFile && fs.existsSync(path.join(root,sequence))) {
        const doc=parseGmJson(fs.readFileSync(path.join(root,indexFile),"utf8"));
        const id=registered("rooms","rmLiveSequenceProbe");
        const clip=parseGmJson(fs.readFileSync(path.join(root,sequence),"utf8"));
        if (doc.resources.some(r=>r.id.path===sequence) && clip.tracks[0]?.name==="sprCherry" &&
            !doc.resources.some(r=>r.id.name===id.id.name)) {
          const data=makeRoom(id.id.name,[],0xff000000);
          const [{values}]=evaluateActiveGraphicTracks(clip,0);
          const graphic={...createGraphic("seq",{type:"sequences",name:"sqTest"},
            160-values.positionX+(clip.xorigin??0),120-values.positionY+(clip.yorigin??0)),animationSpeed:0};
          data.layers.push({...createRoomLayer("GMRAssetLayer","Art"),depth:5,assets:[graphic]});
          await change(()=>{put(id.id.path,data);put(indexFile,{...doc,resources:[...doc.resources,id]});});
          await selectRoom(id.id.name);
          await panel.locator(".gma-live-status strong").filter({hasText:id.id.name}).waitFor();
          await ready();
          const drawn=()=>canvas.evaluate(el=>{
            const rgba=el.getContext("2d").getImageData(140,100,40,40).data;
            let n=0;
            for(let i=0;i<rgba.length;i+=4) if (rgba[i]||rgba[i+1]||rgba[i+2]) n++;
            return n;
          });
          const count=await drawn();
          assert.ok(count>0);
          await change(()=>put(sequence,{...clip,tracks:[]}));
          assert.equal(await drawn(),0);
          await change(()=>put(sequence,clip));
          assert.equal(await drawn(),count);
          console.log("Authored sequence and sprite, track removal and restore PASS",count,"pixels");
        }
      }
      if (!canvasOnly && indexFile && fs.existsSync(path.join(root,"datafiles/gma_3d/mdTestBox.gmvb")) &&
          fs.existsSync(path.join(root,"rooms/rTest01/rTest01.yy"))) {
        const parse=file=>parseGmJson(fs.readFileSync(path.join(root,file),"utf8"));
        const doc=parse(indexFile),room=parse("rooms/rTest01/rTest01.yy");
        const id=registered("rooms","rmLiveModelProbe");
        const items=room.layers.flatMap(l=>l.instances??[]);
        const cam=items.find(i=>i.objectId.name==="obj_gma_3d_camera");
        const box=items.find(i=>i.objectId.name==="obj_gma_3d_prop" && i.properties?.some(p=>p.value==="mdTestBox"));
        const pitch=cam?.properties.find(p=>p.propertyId.name==="pitch");
        if (cam && box && pitch && !doc.resources.some(r=>r.id.name===id.id.name)) {
          // Keep the authored model, texture, transforms and scripts. Aim the
          // probe camera at the box instead of the original gameplay horizon.
          const z=i=>Number(i.properties.find(p=>p.propertyId.name==="z")?.value??0);
          pitch.value=String(Math.atan2(z(box)-z(cam),Math.hypot(box.x-cam.x,box.y-cam.y))*180/Math.PI);
          const probe=makeRoom(id.id.name,[cam,box],0xff000000);
          await change(()=>{put(id.id.path,probe);put(indexFile,{...doc,resources:[...doc.resources,id]});});
          const previous=requests.filter(r=>r[0]==="model" && r[1]===200).length;
          await selectRoom(id.id.name);
          await panel.locator(".gma-live-status strong").filter({hasText:id.id.name}).waitFor();
          const count=()=>canvas.evaluate(el=>{
            const rgba=el.getContext("2d").getImageData(0,0,320,240).data;
            let n=0;
            for(let i=0;i<rgba.length;i+=4) if(rgba[i]||rgba[i+1]||rgba[i+2]) n++;
            return n;
          });
          await page.waitForFunction(()=>Number(document.querySelector(".gma-live-status span")?.textContent.split(" ")[0])>8);
          const covered=await count();
          assert.ok(covered>100 && covered<320*240/2,"3D box coverage: "+covered);
          assert.equal(requests.filter(r=>r[0]==="model" && r[1]===200).length,previous+1);
          await change(()=>put(id.id.path,makeRoom(id.id.name,[cam],0xff000000)));
          assert.equal(await count(),0);
          await change(()=>put(id.id.path,probe));
          await page.waitForFunction(()=>Number(document.querySelector(".gma-live-status span")?.textContent.split(" ")[0])>8);
          assert.equal(await count(),covered);
          console.log("Authored GMVB, camera, prop, remove and restore PASS",covered,"pixels");
        }
      }
    } else {
      const png="sprites/sprDot/frame.png", step="objects/objTest/Step_0.gml";
      const script="scripts/scrValue/scrValue.gml";
      if(canvasOnly) assert.match((await state()).text,/Canvas 2D/);
      assert.equal(await pixel(),"255,0,0");
      const initialImageRequests=requests.filter(v=>v[0]==="images");
      assert.ok(initialImageRequests.length===1 && !initialImageRequests[0][2].includes("%2C"));
      // Exercise real browser focus traversal as well as the GML input state.
      await page.evaluate(()=>{
        window.editorKeys=[];
        for (const type of ["keydown","keypress","keyup"]) {
          document.addEventListener(type,event=>window.editorKeys.push(type+":"+event.code),true);
        }
      });
      const focused=()=>canvas.evaluate(el=>el===document.activeElement);
      await canvas.click();
      await page.keyboard.down("Tab");
      assert.ok(await focused(),"Tab moved focus away from the game");
      await waitValue("tabHeld",1);
      await waitValue("tabPressed",1);
      await page.keyboard.up("Tab");
      await waitValue("tabHeld",0);
      await waitValue("tabReleased",1);
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.down("Control");
      await page.keyboard.down("s");
      await waitValue("saveChord",1);
      await page.keyboard.up("s");
      await page.keyboard.up("Control");
      for (const chord of ["Meta+s","Escape","Space","F5"]) await page.keyboard.press(chord);
      assert.ok(await focused());
      assert.deepEqual(await page.evaluate(()=>window.editorKeys),[]);
      await page.keyboard.down("Tab");
      await waitValue("tabHeld",1);
      // The draggable title bar prevents the usual pointer focus change.
      await panel.locator("header strong").click();
      assert.equal(await focused(),false);
      await waitValue("tabHeld",0);
      await page.keyboard.up("Tab");
      await currentRoom.focus();
      await page.keyboard.press("Tab");
      assert.ok(await button("라이브 일시정지").evaluate(el=>el===document.activeElement));
      assert.ok(await page.evaluate(()=>window.editorKeys.includes("keydown:Tab")));
      console.log("Live keyboard capture, GML Tab, shortcuts, click release and editor Tab PASS");
      await canvas.click();
      await page.keyboard.down("ArrowRight");
      times.step=await change(()=>put(step,"global.total+=scrValue(); global.marker=99; global.held=keyboard_check(vk_right);"));
      await waitValue("marker",99);
      await waitValue("held",1);
      const oldWorker=page.workers().find(w=>w.url().includes("preview.worker"));
      times.hotPNG=await change(()=>put(png,image(255,128,0)));
      assert.equal(await pixel(),"255,128,0");
      assert.ok(page.workers().includes(oldWorker),"running PNG change replaced the VM");
      assert.equal((await state()).values.held,"1");
      await page.keyboard.up("ArrowRight");
      await waitValue("held",0);
      times.hotRevert=await change(()=>put(png,image(255,0,0)));
      assert.equal(await pixel(),"255,0,0");
      times.hotScript=await change(()=>put(script,"function scrValue(){ global.changed=71; return 6; }"));
      await waitValue("changed",71);
      const afterPatch=await state();
      assert.ok(Number(afterPatch.values.total)<parseInt(afterPatch.text.split(/\s+/)[1])*6,"function edit rewound the game");
      assert.ok(page.workers().includes(oldWorker));
      times.hotMixed=await change(()=>{
        put(step,"global.total+=scrValue(); global.marker=811;");
        put(png,image(88,99,111));
      });
      await waitValue("marker",811);
      assert.equal(await pixel(),"88,99,111");
      assert.ok(page.workers().includes(oldWorker),"combined code and PNG change replaced the VM");
      assert.ok(await page.evaluate(()=>window.liveDeltaCount>=3),"source changes sent complete code to the worker");
      await change(()=>{put(step,"global.marker=;");put(png,image(255,0,0));},true);
      assert.equal(await pixel(),"88,99,111","syntax failure committed a partial texture change");
      await change(()=>put(step,"global.total+=scrValue(); global.marker=812;"));
      await waitValue("marker",812);
      assert.equal(await pixel(),"255,0,0");
      await change(()=>put(png,Buffer.from([4,5,6])),true);
      assert.equal(await pixel(),"255,0,0","bad running image erased the canvas");
      times.hotRepair=await change(()=>put(png,image(255,0,0)));
      await waitValue("changed",71);
      assert.equal(await pixel(),"255,0,0");
      await change(()=>put(script,"function scrValue(){ return 2; }"));
      assert.equal(requests.filter(r=>r[0]==="sound").length,0);
      const slider=panel.getByRole("slider",{name:"라이브 음량"});
      await button("소리 켜기").hover();
      await slider.waitFor();
      assert.equal(await slider.inputValue(),"0");
      const track=await slider.boundingBox();
      const x=track.x+track.width/2, mid=track.y+track.height/2;
      // Move slowly through the gap, then just outside the visible panel.
      await page.mouse.move(x-20,track.y-40);
      await page.mouse.move(x-40,mid);
      await page.waitForTimeout(450);
      assert.ok(await slider.isVisible());
      assert.equal(requests.filter(r=>r[0]==="sound").length,0);
      await button("소리 켜기").click();
      await page.waitForFunction(()=>window.liveDecoded.includes(1));
      await page.mouse.move(x,track.y+8);
      await page.mouse.down();
      await page.mouse.move(x-110,mid);
      await page.waitForTimeout(450);
      assert.ok(await slider.isVisible(),"drag lost the volume panel");
      await page.mouse.move(x,mid);
      await page.mouse.up();
      assert.equal(await slider.inputValue(),"50");
      await page.waitForFunction(()=>window.liveGain?.value===0.5);
      if(arg("--volume-screen")) await panel.screenshot({path:arg("--volume-screen")});
      await slider.press("Home");
      await button("소리 켜기").waitFor();
      await slider.press("ArrowUp");
      assert.equal(await slider.inputValue(),"1");
      await page.mouse.click(x,mid);
      assert.equal(await slider.inputValue(),"50");
      await button("소리 끄기").click();
      assert.equal(await slider.inputValue(),"0");
      await button("소리 켜기").click();
      assert.equal(await slider.inputValue(),"50");
      await page.mouse.move(x-120,mid);
      await slider.waitFor({state:"hidden"});
      console.log("Live volume hover, drag, gain and unmute PASS");
      times.sound=await change(()=>put("sounds/sndProbe/probe.wav",silentWave(4000)));
      await page.waitForFunction(()=>window.liveDecoded.includes(0.5));
      await page.waitForFunction(()=>window.liveGain?.value===0.5);
      await button("소리 끄기").click();
      if(samples>0) {
        const codeMs=[],imageMs=[];
        const steady=page.workers().find(w=>w.url().includes("preview.worker"));
        for(let i=1;i<=samples;i++) {
          codeMs.push(await change(()=>put(step,"global.total+=scrValue(); global.marker="+(500+i)+";")));
          await waitValue("marker",500+i);
          imageMs.push(await change(()=>put(png,image(255,i%255,0))));
          assert.equal(await pixel(),"255,"+i%255+",0");
        }
        assert.ok(page.workers().includes(steady));
        const stats=list=>{
          list.sort((a,b)=>a-b);
          return {p50:list[Math.ceil(list.length*.5)-1],p95:list[Math.ceil(list.length*.95)-1],max:list.at(-1)};
        };
        console.log("Steady-state SSE to displayed revision (ms)",{samples,code:stats(codeMs),image:stats(imageMs)});
        await change(()=>put(png,image(255,0,0)));
      }
      times.rescan=await change(()=>button("최신 파일로 다시 실행").click());
      await page.waitForFunction(()=>Number(document.querySelector(".gma-live-status span")?.textContent.split(" ")[0])>8);
      assert.equal((await state()).values.changed,undefined);
      const imagesBefore=requests.filter(r=>r[0]==="images").length;
      const pausedWorker=page.workers().find(w=>w.url().includes("preview.worker"));
      await button("라이브 일시정지").click();
      const still=parseInt((await state()).text.split(/\s+/)[1]);
      await button("라이브 한 프레임").click();
      await page.waitForFunction(frame=>Number(document.querySelector(".gma-live-status span")?.textContent.split(" ")[0])>frame,still);
      await ready();
      const paused=await state();
      const frame=parseInt(paused.text.split(/\s+/)[1]);
      assert.equal(Number(paused.values.total),frame*2);
      times.script=await change(()=>put(script,"function scrValue(){ return 7; }"));
      assert.equal(Number((await state()).values.total),frame*2,"paused script edit replayed prior ticks");
      const stepOnce=async()=>{
        const before=Number((await state()).text.match(/(\d+) f/)[1]);
        await button("라이브 한 프레임").click();
        await page.waitForFunction(frame=>Number(document.querySelector(".gma-live-status span")?.textContent.split(" ")[0])===frame+1,before);
      };
      await stepOnce();
      await waitValue("total",frame*2+7);
      if(!canvasOnly) {
        const shader="shaders/shProbe/shProbe.fsh";
        const green=defaultFragment.replace("v_vColour * texture2D(gm_BaseTexture, v_vTexcoord)","vec4(0.0,1.0,0.0,1.0)");
        times.shader=await change(()=>put(shader,"#extension GL_OES_standard_derivatives : enable\n#region Shader\n"+green+"\n#endregion\n"));
        assert.equal(await pixel(),"0,255,0");
        await change(()=>put(shader,"void main() { syntax error }"),true);
        assert.equal(await pixel(),"0,255,0");
        await change(()=>put(shader,defaultFragment));
        assert.equal(await pixel(),"255,0,0");
      }
      assert.equal(requests.filter(v=>v[0]==="images").length,imagesBefore,"code edit reloaded textures");
      times.editorSave=await change(()=>request("/local/objects/objTest/event/save",{fileName:"Step_0.gml",code:"global.marker=717;global.total+=scrValue();"}));
      await stepOnce();
      await waitValue("marker",717);
      await change(()=>put(step,"global.total=;"),true);
      assert.equal(await pixel(),"255,0,0","parse failure replaced the last frame");
      times.fix=await change(()=>put(step,"global.total+=3;global.marker=90;"));
      await stepOnce();
      await waitValue("marker",90);
      times.png=await change(()=>put(png,image(0,255,0)));
      assert.equal(await pixel(),"0,255,0");
      await change(()=>{put(step,"global.marker=91;");put(png,Buffer.from([1,2,3]));},true);
      assert.equal(await pixel(),"0,255,0");
      times.repair=await change(()=>put(png,image(0,0,255)));
      await stepOnce();
      await waitValue("marker",91);
      assert.equal(await pixel(),"0,0,255");
      const room="rooms/rmStart/rmStart.yy";
      const nextRoom={...makeRoom("rmStart",[{...instance,x:56,hasCreationCode:true}]),creationCodeFile:"RoomCreationCode.gml"};
      times.room=await change(()=>{
        put("rooms/rmStart/InstanceCreationCode_inst_1.gml","global.from_instance=712;");
        put("rooms/rmStart/RoomCreationCode.gml","global.from_room=71;");
        put(room,nextRoom);
      });
      assert.equal((await state()).values.from_room,undefined,"room creation ran a second time");
      assert.equal((await state()).values.from_instance,undefined,"moving an object reran its creation code");
      assert.equal((await state()).values.marker,"91");
      assert.ok(pausedWorker && page.workers().includes(pausedWorker),"paused edit replaced the worker");
      assert.equal(await pixel(60),"0,0,255");
      assert.equal(await pixel(20),"17,34,51");
      await change(()=>put("rooms/rmStart/RoomCreationCode.gml","global.from_room=81;"));
      assert.equal((await state()).values.from_room,undefined);
      await change(()=>button("최신 파일로 다시 실행").click());
      await waitValue("from_room",81);
      await waitValue("from_instance",712);
      await button("라이브 재생").click();
      times.burst=await change(()=>{
        for(let i=1;i<=60;i++) put(step,"global.marker="+(200+i)+";");
      });
      await waitValue("marker",260);
      await change(()=>fs.unlinkSync(path.join(root,step)),true);
      assert.equal(await pixel(60),"0,0,255");
      await change(()=>put(step,"global.marker=73;"));
      await waitValue("marker",73);
      // Disconnect a real EventSource and leave edits in the server history.
      const eventCount=requests.filter(r=>r[0]==="events").length;
      await page.evaluate(()=>window.simulateLiveDisconnect());
      await change(()=>{put(step,'global.marker=501; if (keyboard_check_pressed(ord("J"))) room_goto(rmNext);'); put(png,image(1,128,255));});
      await waitValue("marker",501);
      assert.equal(await pixel(60),"1,128,255");
      assert.ok(requests.filter(r=>r[0]==="events").length>eventCount);
      assert.equal((await api("images?ids=0&revision=0")).status,409);
      const rev=(await state()).version;
      put(".gm_cache/backup/ignored.gml","not project code");
      await page.waitForTimeout(230);
      assert.equal((await state()).version,rev);
      await change(()=>put("datafiles/gma_3d/test.gmvb","test only"));
      await change(()=>put("LiveTest.yyp","{"),true);
      assert.equal(await pixel(60),"1,128,255");
      await change(()=>put("LiveTest.yyp",fixtureIndex));
      assert.equal(await pixel(60),"1,128,255");
      await canvas.click();
      times.options=await change(()=>put("options/main/options_main.yy",{option_game_speed:30}));
      assert.match((await state()).text,/30 Hz/);
      await page.keyboard.press("Tab");
      assert.ok(await focused(),"replacing the live canvas lost game focus");
      const snapshots=()=>requests.filter(r=>r[0]==="snapshot").length;
      const beforeJump=snapshots();
      const gameWorker=page.workers().find(w=>w.url().includes("preview.worker"));
      await currentRoom.click();
      await roomRow("Rooms").click();
      await roomRow("Stages").click();
      await roomRow("rmNext").waitFor();
      assert.equal(await roomRow("rmStart").getAttribute("aria-current"),"true");
      if(arg("--room-screen")) await panel.screenshot({path:arg("--room-screen")});
      await roomRow("Rooms").click();
      assert.equal(await roomRow("rmNext").count(),0);
      await roomList.getByRole("textbox").fill("rooms/stages");
      assert.equal(await roomRow("rmStart").count(),0);
      await roomRow("rmNext").click();
      await panel.locator(".gma-live-status strong").filter({hasText:"rmNext"}).waitFor();
      assert.equal(await pixel(),"68,136,204");
      await waitValue("marker",501);
      await button("라이브 일시정지").click();
      await currentRoom.click();
      await roomRow("rmNext").waitFor();
      assert.equal(await roomRow("rmNext").getAttribute("aria-current"),"true");
      await page.keyboard.press("Escape");
      await roomList.waitFor({state:"hidden"});
      const atPause=Number((await state()).text.match(/(\d+) f/)[1]);
      await selectRoom("rmStart");
      await panel.locator(".gma-live-status strong").filter({hasText:"rmStart"}).waitFor();
      assert.equal(await pixel(60),"1,128,255");
      assert.equal(Number((await state()).text.match(/(\d+) f/)[1]),atPause+2);
      assert.equal(snapshots(),beforeJump);
      assert.ok(gameWorker && page.workers().includes(gameWorker));
      await button("라이브 재생").click();
      await canvas.click();
      await page.keyboard.press("j");
      await panel.locator(".gma-live-status strong").filter({hasText:"rmNext"}).waitFor();
      await currentRoom.click();
      await roomRow("rmNext").waitFor();
      assert.equal(await roomRow("rmNext").getAttribute("aria-current"),"true");
      await page.keyboard.press("Escape");
      await button("최신 파일로 다시 실행").click();
      await panel.locator(".gma-live-status strong").filter({hasText:"rmStart"}).waitFor();
      await ready();
      console.log("Current room, paused jump, game-driven transition and restart PASS");
      // Check actual pixels, collision geometry and GML results after adding
      // resources to an already-open project. No editor refresh is involved.
      const graph = [
        registered("fonts","fntProbe"),registered("animcurves","acProbe"),
        registered("particles","ptProbe"),registered("tilesets","tsProbe")
      ];
      const updateGraph=(size,count)=> {
        put(graph[0].id.path,{name:"fntProbe",resourceType:"GMFont",fontName:"Probe",size,glyphs:{}});
        put(graph[1].id.path,{name:"acProbe",resourceType:"GMAnimCurve",function:0,
          channels:[{name:"x",points:[{x:0,y:0},{x:1,y:size}]}]});
        put(graph[2].id.path,{name:"ptProbe",resourceType:"GMParticleSystem",
          emitters:[{texture:2,enabled:true,emitCount:count,lifetimeMin:1,lifetimeMax:1,mode:0}]});
      };
      const roomWithLayers={...nextRoom,layers:[...nextRoom.layers,
        {resourceType:"GMRTileLayer",name:"Tiles",visible:true,tilesetId:{name:"tsProbe"},depth:10,x:0,y:0,
          tiles:{SerialiseWidth:1,SerialiseHeight:1,TileCompressedData:[-1,1]}},
        {resourceType:"GMRAssetLayer",name:"Fx",depth:2,visible:true,
          assets:[{name:"particle1",x:160,y:124,particleSystemId:{name:"ptProbe"}}]}
      ]};
      await change(()=>{
        updateGraph(12,3);
        put(graph[3].id.path,{name:"tsProbe",resourceType:"GMTileSet",tileWidth:8,tileHeight:8,spriteId:{name:"sprDot"}});
        put("sprites/sprDot/sprDot.yy",{...makeSprite("sprDot"),collisionKind:0});
        put(step,[
          "global.hit=collision_point(x+3,y+3,objTest,true,false)!=noone;",
          "global.font_size=font_get_info(fntProbe).size;",
          "global.curve=animcurve_channel_evaluate(animcurve_get_channel(acProbe,0),0.5);",
          'global.particles=part_particles_count(layer_particle_get_instance(layer_particle_get_id("Fx","particle1")));',
        ].join("\n"));
        put(room,roomWithLayers);
        put("LiveTest.yyp",{...fixtureIndex,resources:fixtureIndex.resources.concat(graph)});
      });
      if(await button("라이브 재생").count()) await button("라이브 재생").click();
      await waitValue("font_size",12);
      await waitValue("curve",6);
      await waitValue("particles",3);
      await waitValue("hit",1);
      assert.equal(await pixel(3,3),"1,128,255");
      const tileWorker=page.workers().find(w=>w.url().includes("preview.worker"));
      const emptyTiles=structuredClone(roomWithLayers);
      emptyTiles.layers[2].tiles.TileCompressedData=[-1,0];
      await change(()=>put(room,emptyTiles));
      assert.equal(await pixel(3,3),"17,34,51");
      await change(()=>put(room,roomWithLayers));
      assert.equal(await pixel(3,3),"1,128,255");
      assert.ok(tileWorker && page.workers().includes(tileWorker),"editing tiles replaced the worker");
      await change(()=>updateGraph(32,7));
      await waitValue("font_size",32);
      await waitValue("curve",16);
      await waitValue("particles",7);
      const transparent=PNG.sync.read(image(255,0,0));
      transparent.data.fill(0);
      await change(()=>put(png,PNG.sync.write(transparent)));
      await waitValue("hit",0);
      assert.equal(await pixel(60),"17,34,51");
      assert.equal(await pixel(3,3),"17,34,51");
      console.log("YY registration, font, curve, particle, tile and precise mask replacement PASS");
      // Exercise the same room graphics and keyframe writers as the editors.
      const pathId=registered("paths","pthProbe"), seqId=registered("sequences","seqProbe");
      const tlId=registered("timelines","tlProbe"), moment="timelines/tlProbe/moment_0.gml";
      const sceneIndex={...fixtureIndex,resources:fixtureIndex.resources.concat(graph,pathId,seqId,tlId)};
      const makeSequence=x=>({resourceType:"GMSequence",name:"seqProbe",length:10,playback:1,
        playbackSpeed:30,playbackSpeedType:0,tracks:[buildAssetTrack("sprite","sprDot",10,{
          position:[realKeyframe(0,[x,0])],scale:[realKeyframe(0,[1.5,1])],rotation:[realKeyframe(0,[0])],
          blend_multiply:[colourKeyframe(0,{r:255,g:0,b:0,a:255})]
        })]});
      const makePath=x=>({name:"pthProbe",resourceType:"GMPath",closed:false,kind:0,precision:4,
        points:[{x:16,y:64,speed:100},{x,y:64,speed:100}]});
      const fx=(type,properties)=>({...createRoomLayer("GMREffectLayer","Filter"),depth:-2,effectType:type,properties});
      const scene=filter=>({...nextRoom,layers:[...nextRoom.layers,roomWithLayers.layers[2],
        {...createRoomLayer("GMRAssetLayer","Art"),depth:2,
          assets:[createGraphic("seq1",{type:"sequences",name:"seqProbe"},110,64)]},
        {...createRoomLayer("GMRAssetLayer","Top"),depth:-5,assets:[
          {...createGraphic("stamp",{type:"sprites",name:"sprDot"},200,64),colour:0xffff0000}]},
        {...createRoomLayer("GMRPathLayer","Guide"),depth:5,pathId:pathId.id,colour:0xff00ff00},
        filter]});
      const tint=fx("_filter_tintfilter",[{name:"g_TintCol",value:String(0xff00ffff)}]);
      await change(()=>{
        put(pathId.id.path,makePath(80));
        put(seqId.id.path,makeSequence(10));
        put(tlId.id.path,{resourceType:"GMTimeline",name:"tlProbe",momentList:[{moment:0},{moment:2}]});
        put(moment,"global.momentValue=101;");
        put("timelines/tlProbe/moment_2.gml","global.turns++;");
        put("objects/objTest/Create_0.gml",[
          "global.turns=0; timeline_index=tlProbe; timeline_running=true; timeline_loop=true;",
          "path_start(pthProbe,16,path_action_stop,true);"
        ].join("\n"));
        put(step,'global.pos=x; global.cell=tile_get_index(tilemap_get(layer_tilemap_get_id("Tiles"),0,0));');
        put(graph[0].id.path,{resourceType:"GMFont",name:"fntProbe",size:16,lineHeight:10,
          glyphs:{65:{character:65,x:2,y:4,w:5,h:7,shift:9,offset:1}}});
        put("fonts/fntProbe/fntProbe.png",image(0,255,0));
        put("objects/objTest/Draw_0.gml",'draw_self(); draw_set_font(fntProbe); draw_text(240,100,"AA"); global.widthAA=string_width("AA");');
        put(png,image(255,255,255));
        put(room,scene(tint));
        put("LiveTest.yyp",sceneIndex);
      });
      await waitValue("momentValue",101);
      await waitValue("pos",80);
      await waitValue("cell",1);
      await waitValue("widthAA",18);
      assert.equal(await pixel(251,104),"0,255,0","font atlas advance and offset");
      assert.equal(await pixel(248,104),"17,34,0","font atlas gap");
      assert.equal(await pixel(85,70),"255,255,0","path motion and tint");
      assert.equal(await pixel(141,70),"255,0,0","sequence position, scale and ABGR multiply");
      assert.equal(await pixel(201,70),"0,0,255","foreground sprite must be above FX");
      assert.equal(await pixel(4,4),"255,255,0","tile layer must be below FX");
      const timelineWorker=page.workers().find(w=>w.url().includes("preview.worker"));
      const beforeTurns=Number((await state()).values.turns);
      times.hotMoment=await change(()=>put(moment,"global.momentValue=707;"));
      await waitValue("momentValue",707);
      assert.ok(Number((await state()).values.turns)>=beforeTurns);
      assert.ok(timelineWorker && page.workers().includes(timelineWorker));
      await change(()=>put(moment,"global.momentValue=;"),true);
      assert.equal(await pixel(141,70),"255,0,0");
      await change(()=>put(moment,"global.momentValue=808;"));
      await waitValue("momentValue",808);
      await change(()=>put(seqId.id.path,{name:"seqProbe",resourceType:"GMSequence"}),true);
      assert.equal(await pixel(141,70),"255,0,0","incomplete sequence erased the live frame");
      await change(()=>{put(seqId.id.path,makeSequence(40));put(pathId.id.path,makePath(48));});
      await waitValue("pos",48);
      assert.equal(await pixel(141,70),"17,34,0");
      assert.equal(await pixel(151,70),"255,0,0");
      await change(()=>put(room,scene(fx("_filter_greyscale",[{name:"g_Intensity",value:"1"}]))));
      const grey=(await pixel(151,70)).split(",").map(Number);
      assert.ok(grey[0]>40 && grey[0]<70 && Math.max(...grey)-Math.min(...grey)<2,"greyscale "+grey);
      await change(()=>put(room,scene(fx("_filter_vignette",[
        {name:"g_VignetteEdges",value:".4"},{name:"g_VignetteEdges",value:".8"},{name:"g_VignetteSharpness",value:"1"}]))));
      assert.equal(await pixel(4,4),"0,0,0");
      assert.equal(await pixel(160,120),"17,34,51");
      await change(()=>put(room,scene(fx("_filter_pixelate",[{name:"g_CellSize",value:"32"}]))));
      assert.equal(await pixel(4,4),"17,34,51");
      assert.equal(await pixel(201,70),"0,0,255");
      await change(()=>{put(room,scene({...tint,effectEnabled:false}));put("fonts/fntProbe/fntProbe.png",image(25,100,215));});
      assert.equal(await pixel(251,104),"25,100,215","font atlas replacement");
      assert.equal(await pixel(4,4),"255,255,255","disabled filter");
      console.log("Path, sequence, foreground sprite, timeline GML hot patch, tile API and four effects PASS");
      console.log("SSE changes, failures, retries, reconnect, room selection and workspace guards PASS");
    }
    console.log("Live reload ms",times);
    // Switch with live preview open. A stale window must lose access even
    // when a resource has an identical numeric ID or room name.
    const other=path.join(temp,"Second");
    fs.mkdirSync(path.join(other,"rooms","rmStart"),{recursive:true});
    fs.writeFileSync(path.join(other,"Second.yyp"),JSON.stringify({resourceType:"GMProject",name:"Second",resources:[registered("rooms","rmStart")]}));
    fs.writeFileSync(path.join(other,"rooms","rmStart","rmStart.yy"),JSON.stringify(makeRoom("rmStart",[],0xff616263)));
    await page.locator('header button[title*="프로젝트 전환"]').first().click();
    await openProject(other);
    assert.equal((await api("snapshot")).status,409);
    assert.equal((await api("events?workspace="+ws.workspaceId,{})).status,409);
    const editor=page.locator("main:visible").first();
    const editorWidth=(await editor.boundingBox()).width;
    await live.click();
    await ready();
    assert.equal(await pixel(),"99,98,97");
    await currentRoom.click();
    await roomRow("rmStart").waitFor();
    assert.equal(await roomList.getByRole("button").count(),1);
    await page.keyboard.press("Escape");
    console.log("Hub switch with stale snapshot and SSE rejection PASS");
    assert.equal((await editor.boundingBox()).width,editorWidth);
    const originalCanvas=await canvas.elementHandle();
    const drag=async (handle,dx,dy)=>{
      const box=await handle.boundingBox();
      const x=box.x+box.width/2, y=box.y+box.height/2;
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x+dx,y+dy,{steps:6});
      await page.mouse.up();
    };
    const initial=await panel.boundingBox();
    const initialGame=await canvas.boundingBox();
    const title=panel.locator("header strong");
    await drag(title,-160,44);
    await drag(panel.locator('[data-resize="se"]'),64,40);
    const saved=await panel.boundingBox();
    assert.deepEqual(saved,{x:initial.x-160,y:initial.y+44,width:initial.width+64,height:initial.height+40});
    const scaled=await canvas.boundingBox();
    assert.ok(scaled.width>initialGame.width && Math.abs(scaled.width/scaled.height-4/3)<0.001);
    await title.dblclick();
    assert.ok((await panel.boundingBox()).width>saved.width);
    await panel.getByRole("button",{name:"작게 보기"}).click();
    assert.deepEqual(await panel.boundingBox(),saved);
    await button("기획").click();
    await button("기획").click();
    await button("라이브 최소화").click();
    assert.equal(await canvas.isVisible(),false);
    await live.click();
    await ready();
    await button("라이브 일시정지").click();
    await button("라이브 최소화").click();
    await button("라이브 복원").click();
    await button("라이브 재생").waitFor();
    assert.ok(await originalCanvas.evaluate(node=>node.isConnected));
    assert.equal(await pixel(),"99,98,97");
    await button("라이브 최소화").click();
    await change(()=>fs.writeFileSync(path.join(other,"rooms","rmStart","rmStart.yy"),
      JSON.stringify(makeRoom("rmStart",[],0xff332211))));
    await button("라이브 복원").click();
    assert.equal(await pixel(),"17,34,51","missed SSE while minimized");
    assert.deepEqual(await panel.boundingBox(),saved);
    await button("라이브 닫기").click();
    await live.click();
    await ready();
    assert.deepEqual(await panel.boundingBox(),saved);
    await page.setViewportSize({width:720,height:480});
    await page.waitForFunction(()=>{
      const rect=document.querySelector(".gma-live").getBoundingClientRect();
      return rect.x>=0 && rect.y>=0 && rect.right<=innerWidth && rect.bottom<=innerHeight;
    });
    console.log("Floating live window, shared layout, session and persisted bounds PASS");
    await button("라이브 닫기").click();
    await panel.waitFor({state:"detached"});
    await page.waitForFunction(()=>!document.querySelector(".gma-live"));
    for (let i=0;page.workers().some(w=>w.url().includes("preview.worker"))&&i<40;i++) await page.waitForTimeout(50);
    assert.equal(page.workers().filter(w=>w.url().includes("preview.worker")).length,0);
    assert.deepEqual(problems,[]);
    console.log("Live browser PASS",requests.length,"requests, no workers left");
  } catch(e) {
    if(!source) console.error("Recent events",await page.evaluate(()=>window.liveChanges?.slice(-7).map(({kind,revision,paths})=>[kind,revision,paths])));
    console.error("Live test diagnostics",problems,requests.slice(-10),
      await page.locator(".gma-live-error,.gma-live-line,.gma-live-status,.gma-live-connection").allTextContents());
    if(arg("--screen")) await page.screenshot({path:arg("--screen")});
    throw e;
  } finally { await browser.close(); }
}
let fixtureIndex,check3d;
try {
  if (source) copyResources(path.resolve(source));
  else fixtureIndex=fixture(Number(arg("--sprites")||0));
  if (!source && args.includes("--3d")) check3d=setup3d({put,registered,makeRoom,instance,index:fixtureIndex});
  await withSmokeBridge({cwd:client},run);
} finally {
  if (path.dirname(temp)===path.resolve(tmpdir()) && path.basename(temp).startsWith("gma-live-test-"))
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:4});
}
