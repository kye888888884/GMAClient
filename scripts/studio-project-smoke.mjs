import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";
import { previewSettings, validTimelines, projectSpeed } from "../project/studioSettings.js";

const {chromium}=createRequire(new URL("../package.json",import.meta.url))("playwright-core");
const cache=".gm_cache/avoidance/studio.json";
const speedFile="options/main/options_main.yy";
const read=(root,file)=>JSON.parse(fs.readFileSync(path.join(root,file),"utf8"));

function fixture(temp) {
  const dir=path.join(temp,"Ordinary");
  const put=(file,obj)=>{
    const target=path.join(dir,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,typeof obj==="string"?obj:JSON.stringify(obj));
  };
  const resources=[];
  function resource(folder,name,data) {
    const file=folder+"/"+name+"/"+name+".yy";
    resources.push({id:{name,path:file}});
    put(file,{name,resourceVersion:"2.0",...data});
  }
  put(speedFile,{resourceType:"GMMainOptions",option_game_speed:60});
  resource("objects","pilot",{resourceType:"GMObject",eventList:[0,3,8].map(eventType=>({eventType,eventNum:0}))});
  put("objects/pilot/Create_0.gml",`
    observedFPS = room_speed; observedW = display_get_gui_width(); observedH = display_get_gui_height();
    observedSlot = view_current; observedPort = view_wport[view_current];
    observedView = camera_get_view_width(view_camera[view_current]); ticks = 0;
    if (room == rInit) global.fromStart = 1;
    booted = variable_global_exists("fromStart");
    global.debugNoDeath = 1; global.debugInfJump = 1; shield = 0;
  `);
  put("objects/pilot/Step_0.gml",`
    ticks++; mx = round(mouse_x); my = round(mouse_y);
    if (keyboard_check_pressed(vk_home)) shield = !shield;
    ${process.argv.includes("--playback-keys") ? 'if (keyboard_check_pressed(ord("M"))) shield = 2;' : ''}
    if (keyboard_check_pressed(ord("N"))) room_goto(tall);
    if (keyboard_check_pressed(ord("D"))) { instance_create_layer(x,y,layer,loss); instance_destroy(); }
  `);
  put("objects/pilot/Draw_0.gml",`
    draw_set_color(c_red);
    draw_rectangle(camera_get_view_x(0),camera_get_view_y(0),camera_get_view_x(0)+24,camera_get_view_y(0)+24,false);
    draw_set_color(c_lime); draw_rectangle(x-2,y-2,x+2,y+2,false);
  `);
  for (const name of ["shot","arrow","beam","loss"]) resource("objects",name,{resourceType:"GMObject",
    parentObjectId:name==="arrow"?{name:"shot",path:"objects/shot/shot.yy"}:undefined,eventList:[]});
  const order=[];
  function room(name,w,h,view) {
    const items=["pilot","shot","arrow","arrow","beam"].map((object,i)=>({
      name:"inst_"+String(order.length*100+i).padStart(8,"0"),objectId:{name:object,path:"objects/"+object+"/"+object+".yy"},
      x:90,y:60,scaleX:1,scaleY:1,colour:4294967295
    }));
    resource("rooms",name,{resourceType:"GMRoom",roomSettings:{Width:w,Height:h},viewSettings:{enableViews:!!view},
      views:view?[{visible:false,wview:999,hview:999},{visible:true,...view}]:[],
      instanceCreationOrder:items.map(item=>({name:item.name})),layers:[
        {name:"Hidden",resourceType:"GMRInstanceLayer",visible:false,depth:200,instances:[]},
        {name:"Actors",resourceType:"GMRInstanceLayer",visible:true,depth:100,instances:items},
        {name:"World",resourceType:"GMRInstanceLayer",visible:true,depth:0,instances:[]},
      ]});
    order.push({roomId:{name,path:"rooms/"+name+"/"+name+".yy"}});
  }
  room("rInit",320,180);
  room("tall",180,320);
  room("battle",1280,720,{xview:64,yview:32,wview:160,hview:90,wport:640,hport:360});
  room("wide",8192,1024);
  put("Ordinary.yyp",{name:"Ordinary",resourceType:"GMProject",resourceVersion:"2.0",resources,RoomOrderNodes:order});
  return dir;
}

assert.equal(projectSpeed({}),60);
assert.equal(projectSpeed({option_game_speed:"120"}),120);
assert.equal(projectSpeed({option_game_speed:0}),60);
// Exercise both saved modes with names that still exist in the project.
const roles={player:"pilot",gameOver:"loss",hazards:["shot"],teleport:true,revive:true};
const objects=["pilot","loss","shot"].map(name=>({name}));
assert.deepEqual(previewSettings({profile:"game",...roles,initRoom:"rInit"},objects,["rInit"]),{...roles,initRoom:"rInit"});
assert.deepEqual(previewSettings({profile:"yoyoyo",...roles},objects,["rInit"]),
  {player:"",gameOver:"",hazards:[],teleport:false,revive:false});
const markers=[0,3/60,4/60].map((timeSec,i)=>({id:"m"+i,timeSec,name:"M"+i,events:[]}));
const tracks=[{room:"rInit",enabled:true,bpm:120,beatOffsetSec:0,durationSec:90,markers}];
assert.equal(validTimelines(tracks,["rInit"],60),true);
assert.equal(validTimelines(tracks,["rInit"],50),false);
assert.equal(validTimelines(tracks,["rInit"],50,tracks),true);

await withSmokeBridge({ cwd: process.env.GMA_SMOKE_CLIENT || path.resolve(import.meta.dirname, "..")},async(port,temp)=>{
  const dir=fixture(temp);
  const origin="http://127.0.0.1:"+port;
  const browser=await chromium.launch({headless:true,channel:process.env.GML_BROWSER_PATH?undefined:"chrome",
    executablePath:process.env.GML_BROWSER_PATH,args:["--enable-unsafe-swiftshader"]});
  const context=await browser.newContext({viewport:{width:1460,height:910}});
  const page=await context.newPage();
  if (process.argv.includes("--canvas")) {
    await context.route("**/assets/preview.worker-*.js",async route=>{
      const response=await route.fetch();
      const prefix='{const get=OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext=function(type,...args){return type==="webgl2"?null:get.call(this,type,...args)}}\n';
      await route.fulfill({response,body:prefix+await response.text()});
    });
  }
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(10000);
  const button=(name,scope=page)=>scope.getByRole("button",{name,exact:true});
  const room=page.getByLabel("미리보기 룸");
  const options=page.locator(".studio-settings");
  const time=page.locator(".transport-time-readout");
  const frame=page.locator(".transport-frame-readout");
  const count=page.locator(".active-bullet-readout");
  const canvas=page.locator(".canvas-frame .gma-live-screen canvas");
  const ready=async(width,height)=>{
    await page.waitForFunction(([width,height])=>{
      const c=document.querySelector(".canvas-frame canvas");
      return document.querySelector(".gm-state.ready") && c?.width===width && c.height===height &&
        c.getContext("2d").getImageData(6,6,1,1).data[0]===255;
    },[width,height]);
    const box=await canvas.boundingBox();
    assert.ok(Math.abs(box.width/box.height-width/height)<0.01);
  };
  const field=async (key,value)=>page.waitForFunction(([key,value])=>
    [...document.querySelectorAll(".gm-grid>div")].some(row=>row.querySelector("span")?.textContent===key &&
      Number(row.querySelector("b")?.textContent)===value),[key,value]);
  const step=async expected=>{
    await button("한 프레임 후").click();
    await frame.filter({hasText:String(expected).padStart(5,"0")}).waitFor();
    await page.locator(".gm-state.ready").waitFor();
  };
  const save=async(root=dir)=>{
    await page.locator('.shared-toolbar [data-state="변경 있음"]').waitFor();
    const saved=page.waitForResponse(r=>r.url().endsWith("/api/local/avoidance/save"));
    await page.keyboard.press("Control+s");
    const response=await saved;
    assert.equal(response.status(),200,await response.text());
    await page.locator('.shared-toolbar [data-state="저장됨"]').waitFor();
    return read(root,cache);
  };
  try {
    await page.goto(origin+"/avoidance/");
    const form=page.locator(".project-hub form").first();
    await form.locator("input").fill(dir);
    await form.locator(".hub-action").click();
    const library=page.locator(".gm-library");
    await library.getByLabel("리소스 검색").waitFor();
    await ready(320,180);
    assert.match(await page.locator(".gm-state.ready").innerText(),process.argv.includes("--canvas")?/Canvas 2D/:/WebGL 2/);
    assert.equal(await library.locator(".shared-toolbar details, .gm-views, .gm-room-scroll").count(),0);
    assert.equal(await button("룸 배치",library).count(),0);
    assert.ok(await button("프로젝트 전환",library).isVisible());
    assert.ok(await button("프로젝트 저장",library).isVisible());
    await button("리소스 접기",library).click();
    await button("리소스 열기",library).click();
    await library.getByLabel("리소스 검색").waitFor();
    assert.ok(await room.isVisible());
    console.log("Compact Studio sidebar, project controls and resource panel toggle PASS");
    if (process.argv.includes("--room")) {
      const { checkStudioRoom } = await import("./studio-room-smoke.mjs");
      await checkStudioRoom({page,button,dir,room,ready});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--playback-keys")) {
      const { checkPlaybackKeys } = await import("./studio-playback-keys-smoke.mjs");
      await checkPlaybackKeys({page,button,field,frame,step,canvas,save});
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--marker-inspector")) {
      const { checkMarkerInspector } = await import("./marker-inspector-smoke.mjs");
      await checkMarkerInspector({ page, button, ready, room, frame, step, save });
      assert.deepEqual(errors, []);
      return;
    }
    await field("observedFPS",60);
    await field("observedW",320);
    await field("observedH",180);
    assert.match(await page.locator(".gm-statusbar").innerText(),/60 FPS/);
    assert.equal(await room.inputValue(),"rInit");
    assert.equal(await page.getByText("그래픽 예제 추가").count(),0);
    assert.equal(await count.innerText(),"탄막 미지정");
    assert.equal(await page.locator(".gm-watch span").count(),0);
    assert.equal(await page.locator(".room-timeline-locked").count(),0);
    assert.equal(fs.existsSync(path.join(dir,cache)),false);
    console.log("Native project without template resources, automatic FPS and start room PASS");

    await button("프리뷰 설정").click();
    assert.equal(await button("일반 GameMaker",options).count(),0);
    assert.equal(await button("YoYoYo 호환",options).count(),0);
    await options.getByRole("combobox",{name:"플레이어",exact:true}).selectOption("pilot");
    await options.getByRole("combobox",{name:"게임 오버",exact:true}).selectOption("loss");
    await options.getByLabel(/Tab으로/).check();
    await options.getByLabel(/T로 게임/).check();
    for (const name of ["shot","arrow","beam"]) await options.getByLabel(name,{exact:true}).check();
    await button("적용",options).click();
    await ready(320,180);
    await count.filter({hasText:"탄막 4"}).waitFor();
    await page.locator(".gm-watch span").filter({hasText:/90, 60/}).waitFor();
    for (let n=1;n<=4;n++) {
      await step(n);
      if (n===3 || n===4) await button("＋ 마커 (M)").click();
    }
    await field("ticks",4);
    assert.match(await time.innerText(),/^00:00.06[67]/);
    // A replay from the start would give 404. Advancing one extra tick
    // would give 105. A paused patch replaces only the fourth Step.
    await button("Step").click();
    const stepCode=page.locator('.gm-editor .cm-content[aria-label="objects/pilot/Step_0.gml"]');
    await stepCode.focus();
    await page.keyboard.press("Control+End");
    // Hold one real request long enough for Undo and retyping to overlap it.
    // Count distinct preview workers as well as requests, since a replacement
    // worker can otherwise mask a dropped draft by replaying from frame zero.
    await page.evaluate(()=>{
      const post=Worker.prototype.postMessage;
      const workers=new Set();
      const probe=window.editProbe={requests:0,workers:0};
      Worker.prototype.postMessage=function(message,...args) {
        if (message?.engine && message.engine.studio) {
          workers.add(this);
          probe.workers=workers.size;
          if (++probe.requests===1 && message.pausedEdit) {
            probe.release=()=>post.call(this,message,...args);
            return;
          }
        }
        return post.call(this,message,...args);
      };
      probe.stop=()=>{Worker.prototype.postMessage=post;};
    });
    await page.keyboard.press("Enter");
    await page.keyboard.type("ticks += 50;");
    await page.waitForFunction(()=>!!window.editProbe.release);
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(160);
    await page.keyboard.press("Enter");
    await page.keyboard.type("ticks += 100;");
    await page.waitForTimeout(160);
    await page.evaluate(()=>window.editProbe.release());
    await page.waitForFunction(()=>window.editProbe.requests>=2 && document.querySelector(".gm-state.ready"));
    assert.deepEqual(await page.evaluate(()=>{
      const probe=window.editProbe;
      probe.stop();
      return [probe.workers,probe.requests];
    }),[1,2]);
    await field("ticks",104);
    assert.match(await frame.innerText(),/00004/);
    await step(5);
    await field("ticks",205);
    await button("한 프레임 전").click();
    await field("ticks",104);
    assert.match(await frame.innerText(),/00004/);
    await button("한 프레임 전").click();
    await field("ticks",3);
    await step(4);
    await field("ticks",104);
    await stepCode.focus();
    await page.keyboard.press("Control+z");
    await field("ticks",4);
    assert.match(await frame.innerText(),/00004/);
    console.log("Overlapping edits use one worker. Step, rewind and undo preserve the edited frame PASS");
    const settings=await save();
    assert.deepEqual(settings.preview,{player:"pilot",gameOver:"loss",hazards:["shot","arrow","beam"],teleport:true,revive:true});
    assert.deepEqual(settings.roomTimelines[0].markers.map(m=>m.timeSec),[0,3/60,4/60]);
    assert.equal(settings.roomTimelines[0].bpm,120);
    assert.equal(settings.fps,undefined);
    await page.reload();
    await ready(320,180);
    await count.filter({hasText:"탄막 4"}).waitFor();
    assert.match(await page.locator(".timeline-footer").innerText(),/MARKERS\s*3/);
    console.log("Mapped controls, distinct parent/child counts and adjacent 60 FPS markers survive save and reload PASS");

    await room.selectOption("battle");
    await ready(640,360);
    await field("observedSlot",1);
    await field("observedPort",640);
    await field("observedView",160);
    await field("booted",0);
    const gma=await context.newPage();
    gma.setDefaultTimeout(12000);
    try {
      await gma.goto(origin+"/");
      await button("라이브 미리보기",gma).click();
      const screen=gma.locator('.gma-live[data-state="ready"] .gma-live-screen canvas');
      await screen.waitFor();
      await gma.getByRole("button",{name:"라이브 시작 룸"}).click();
      await gma.getByRole("listbox",{name:"라이브 시작 룸"}).getByRole("button",{name:"battle",exact:true}).click();
      const shown=async(name,width,height)=>gma.waitForFunction(([name,width,height])=>{
        const c=document.querySelector('.gma-live[data-state="ready"] .gma-live-screen canvas');
        return c?.width===width && c.height===height &&
          document.querySelector(".gma-live-status strong")?.textContent===name;
      },[name,width,height]);
      await shown("battle",640,360);
      assert.ok(await screen.evaluate(c=>c.toDataURL())===await canvas.evaluate(c=>c.toDataURL()),"GMA and Studio render different pixels");
      await screen.click();
      await gma.keyboard.press("n");
      await shown("tall",180,320);
      assert.match(await gma.locator(".gma-live-status").innerText(),/180×320/);
      console.log("GMA and Studio share the same live screen pixels and follow room viewport changes PASS");
    } finally {
      await gma.close();
      await page.bringToFront();
    }
    const area=await canvas.boundingBox();
    await page.mouse.move(area.x+area.width/4,area.y+area.height/2);
    await page.keyboard.press("Tab");
    await button("재생").click();
    await field("mx",104);
    await field("my",77);
    await page.locator(".gm-watch span").filter({hasText:/104, 77/}).waitFor();
    await page.keyboard.press("d");
    await page.locator(".death-shortcuts").waitFor();
    await page.keyboard.press("t");
    await page.locator(".death-shortcuts").waitFor({state:"detached"});
    await page.locator(".gm-watch span").filter({hasText:/104, 77/}).waitFor();
    await button("일시정지").click();
    // Quick placement still lives in object properties. Full room editing uses the floating editor.
    const search=library.getByLabel("리소스 검색");
    await search.fill("beam");
    await library.getByRole("button",{name:"beam Studio 코드 편집기에서 열기"}).click();
    await button("오브젝트 설정").click();
    await button("+ 배치 (1)").click();
    await button("+ 배치 (2)").waitFor();
    await page.keyboard.press("Control+z");
    await button("+ 배치 (1)").waitFor();
    await search.fill("pilot");
    await library.getByRole("button",{name:"pilot Studio 코드 편집기에서 열기"}).click();
    await search.clear();
    console.log("Translated and scaled view, native pointer, opt-in teleport and revive, object quick placement and undo PASS");

    await room.selectOption("tall");
    await ready(180,320);
    await room.selectOption("rInit");
    await ready(320,180);
    await canvas.click();
    await button("Esc 해제").click();
    await button("게임 입력").waitFor();
    await canvas.click();
    await page.keyboard.press("Escape");
    await button("게임 입력").waitFor();
    await button("게임 입력").click();
    await page.keyboard.press("n");
    await ready(180,320);
    await field("observedW",180);
    assert.equal(await room.inputValue(),"rInit");
    await button("일시정지").click();
    await button("한 프레임 전").click();
    await ready(180,320);
    assert.equal(await page.locator(".timeline-current-room").innerText(),"tall");
    console.log("Different aspect ratios on launch and in-game room_goto, seeking in the destination room PASS");

    const id=(await (await fetch(origin+"/local/workspace/status")).json()).workspaceId;
    const headers={"X-GMA-Workspace":id,"Content-Type":"application/json"};
    const data=await (await fetch(origin+"/api/local/live/studio",{headers})).json();
    assert.deepEqual(data.assets.rooms.find(r=>r.name==="wide").output,{width:4096,height:512});
    const before=read(dir,cache);
    for (const invalid of [
      {...before,preview:{...before.preview,player:"doesNotExist"}},
      {...before,preview:{...before.preview,profile:"yoyoyo"}},
      {...before,preview:{...before.preview,profile:"unknown"}},
      {...before,preview:{...before.preview,initRoom:"unknown"}},
      {...before,preview:{...before.preview,hazards:["shot","shot"]}},
      {...before,roomTimelines:[{...tracks[0],markers:[markers[0],markers[1],{...markers[2],timeSec:3.2/60}]}]},
    ]) {
      const rejected=await fetch(origin+"/api/local/avoidance/save",{method:"POST",headers,body:JSON.stringify({settings:{before,after:invalid}})});
      assert.equal(rejected.status,422);
      assert.deepEqual(read(dir,cache),before);
    }
    await room.selectOption("battle");
    await ready(640,360);
    await save();
    fs.writeFileSync(path.join(dir,speedFile),JSON.stringify({resourceType:"GMMainOptions",option_game_speed:50}));
    await field("observedFPS",50);
    await step(1);
    assert.match(await time.innerText(),/^00:00.020/);
    await button("＋ 마커 (M)").click();
    const after=await save();
    assert.deepEqual(after.roomTimelines.find(t=>t.room==="rInit").markers.map(m=>m.timeSec),[0,3/60,4/60]);
    assert.deepEqual(after.roomTimelines.find(t=>t.room==="battle").markers.map(m=>m.timeSec),[0,1/50]);
    assert.equal(after.room,"battle");
    console.log("Bridge rejects invalid roles and duplicate frames. FPS updates keep existing marker times PASS");

    await button("프리뷰 설정").click();
    await options.getByLabel("초기화 룸",{exact:true}).selectOption("rInit");
    assert.equal(await options.getByLabel("초기화 룸",{exact:true}).inputValue(),"rInit");
    const saved=page.waitForResponse(r=>r.url().endsWith("/api/local/avoidance/save"));
    await page.keyboard.press("Control+s");
    assert.equal((await saved).status(),200);
    await ready(640,360);
    await field("booted",1);
    await field("ticks",0);
    assert.equal(read(dir,cache).preview.initRoom,"rInit");
    await page.reload();
    await ready(640,360);
    await field("booted",1);
    await step(1);
    await button("한 프레임 전").click();
    await ready(640,360);
    await field("ticks",0);
    await field("booted",1);
    await button("게임 입력").click();
    await page.keyboard.press("n");
    await ready(180,320);
    await field("booted",1);
    await button("일시정지").click();
    console.log("Project initialization room, replay from frame zero and subsequent normal room_goto PASS");

    await room.selectOption("tall");
    await ready(180,320);
    fs.writeFileSync(path.join(dir,speedFile),JSON.stringify({resourceType:"GMMainOptions",option_game_speed:120}));
    await field("observedFPS",120);
    await step(1);
    await button("＋ 마커 (M)").click();
    await page.keyboard.press("Control+c");
    await step(2);
    await page.keyboard.press("Control+v");
    await page.locator(".timeline-footer").filter({hasText:/MARKERS\s*3/}).waitFor();
    await page.keyboard.press("Control+ArrowLeft");
    await field("ticks",1);
    await page.keyboard.press("Control+ArrowRight");
    await field("ticks",2);
    const fast=await save();
    assert.deepEqual(fast.roomTimelines.find(t=>t.room==="tall").markers.map(m=>m.timeSec),[0,1/120,2/120]);
    console.log("120 FPS adjacent paste and keyboard marker navigation PASS");

    await button("게임 입력").click();
    await page.keyboard.press("Home");
    await field("shield",1);
    await button("일시정지").click();
    await button("＋ 마커 (M)").click();
    const echoed=page.waitForResponse(r=>r.url().includes("/api/local/live/studio"));
    const marked=await save();
    await (await echoed).finished();
    await button("한 프레임 후").click();
    await page.locator(".gm-state.ready").waitFor();
    await field("shield",1);
    assert.equal(marked.roomTimelines.find(t=>t.room==="tall").markers.length,4);
    console.log("Saving markers leaves game-owned keyboard state intact PASS");

    // Retired presets cannot re-enable shortcuts or bind a newly added object.
    const empty=path.join(temp,"BlankGame"), roomFile="rooms/rMenu/rMenu.yy";
    const write=(file,body)=>{
      const target=path.join(empty,file);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.writeFileSync(target,JSON.stringify(body));
    };
    const ref={name:"rMenu",path:roomFile};
    write("BlankGame.yyp",{name:"BlankGame",resourceType:"GMProject",resources:[{id:ref}],RoomOrderNodes:[{roomId:ref}]});
    write(roomFile,{name:"rMenu",resourceType:"GMRoom",roomSettings:{Width:512,Height:512},layers:[],instanceCreationOrder:[]});
    const legacy={seed:31,room:"rMenu",
      preview:{profile:"yoyoyo",player:"avatar",gameOver:"",hazards:["avatar"],teleport:true,revive:false},
      roomTimelines:[{...tracks[0],room:"rMenu",bpm:133,beatOffsetSec:0.16}]};
    write(cache,legacy);
    const untouched=fs.readFileSync(path.join(empty,roomFile),"utf8");
    await button("프로젝트 전환").click();
    await form.locator("input").fill(empty);
    await form.locator(".hub-action").click();
    await button("프로젝트 전환").filter({hasText:"BlankGame"}).waitFor();
    await page.locator(".gm-state.ready").waitFor();
    assert.equal(await room.inputValue(),"rMenu");
    assert.match(await page.locator(".gm-statusbar").innerText(),/60 FPS · 512 × 512/);
    assert.equal(await count.innerText(),"탄막 미지정");
    assert.match(await page.locator(".timeline-footer").innerText(),/MARKERS\s*3/);
    assert.deepEqual(read(empty,cache),legacy);
    await button("리소스 추가").click();
    await page.getByRole("menuitem",{name:"오브젝트",exact:true}).click();
    const create=page.locator(".studio-name-input");
    await create.fill("avatar");
    await create.press("Enter");
    await page.locator('.gm-resource[title="avatar"]').waitFor();
    await button("프리뷰 설정").click();
    assert.equal(await options.getByLabel("플레이어",{exact:true}).inputValue(),"");
    await options.getByLabel("플레이어",{exact:true}).selectOption("avatar");
    await button("적용",options).click();
    const blank=await save(empty);
    assert.deepEqual(blank.preview,{player:"avatar",gameOver:"",hazards:[],teleport:false,revive:false});
    assert.deepEqual(blank.roomTimelines,legacy.roomTimelines);
    assert.equal(fs.readFileSync(path.join(empty,roomFile),"utf8"),untouched);
    assert.equal(fs.existsSync(path.join(empty,"objects/avatar/avatar.yy")),true);
    assert.deepEqual(read(dir,cache),marked);
    await page.reload();
    await page.locator(".gm-state.ready").waitFor();
    await button("프리뷰 설정").click();
    assert.equal(await options.getByLabel("플레이어",{exact:true}).inputValue(),"avatar");
    console.log("Empty project, no layer, no speed file, old markers and new object with simultaneous binding save PASS");
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.log((await page.locator("body").innerText().catch(()=>"")).slice(0,1700),errors);
    throw error;
  } finally { await browser.close(); }
});
