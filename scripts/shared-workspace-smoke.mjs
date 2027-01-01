import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";
import { documentOf } from "../project/studioDocument.js";

const step = "objects/objPattern/Step_0.gml";
const script = "scripts/scrValue/scrValue.gml";
const read = (dir,file)=>fs.readFileSync(path.join(dir,file),"utf8");
function fixture(root,name) {
  const dir=path.join(root,name);
  const put=(file,data)=>{
    const target=path.join(dir,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,typeof data==="string"?data:JSON.stringify(data));
  };
  const resources=[];
  function resource(kind,name,data) {
    const file=kind+"/"+name+"/"+name+".yy";
    resources.push({id:{name,path:file}});
    put(file,{name,resourceVersion:"2.0",...data});
  }
  resource("objects","objPattern",{resourceType:"GMObject",parent:{name:"Wave",path:"folders/탄막/Objects/Wave.yy"},
    eventList:[{eventType:3,eventNum:0},{eventType:8,eventNum:0}]});
  put(step,"x += 1; // "+name+" "+"long comment ".repeat(20));
  put("objects/objPattern/Draw_0.gml","draw_set_color(c_red); draw_rectangle(0,0,30,30,false);");
  resource("scripts","scrValue",{resourceType:"GMScript"});
  put(script,"function scrValue(){ return 1; }");
  const item={name:"inst_12345678",objectId:{name:"objPattern"},x:12,y:16,scaleX:1,scaleY:1,colour:4294967295};
  for (const room of ["rmStart","rmNext"]) resource("rooms",room,{resourceType:"GMRoom",roomSettings:{Width:800,Height:608},
    instanceCreationOrder:[{name:item.name}],layers:[{name:"World",resourceType:"GMRInstanceLayer",depth:0,visible:true,instances:[item]}]});
  put(name+".yyp",{name,resourceType:"GMProject",resourceVersion:"2.0",resources,
    configs:{name:"Default",children:[]},MetaData:{IDEVersion:"2024.11.0.179"},
    RoomOrderNodes:[{roomId:{name:"rmStart",path:"rooms/rmStart/rmStart.yy"}}]});
  return dir;
}

await withSmokeBridge({cwd:path.resolve(process.argv.find(arg=>arg.startsWith("--client="))?.slice(9) || path.resolve(import.meta.dirname,".."))},async(port,temp)=>{
  const first=fixture(temp,"SharedFirst"),second=fixture(temp,"SharedSecond");
  const origin="http://127.0.0.1:"+port;
  const browser=await chromium.launch({headless:true,channel:process.env.GML_BROWSER_PATH?undefined:"chrome",
    executablePath:process.env.GML_BROWSER_PATH,args:["--enable-unsafe-swiftshader"]});
  const context=await browser.newContext({viewport:{width:1620,height:940}});
  const gma=await context.newPage(),studio=await context.newPage();
  await gma.addInitScript(()=>localStorage.setItem("gm_code_editor_settings",JSON.stringify({autoSave:false})));
  const errors=[];
  for (const page of [gma,studio]) {
    page.setDefaultTimeout(12000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("dialog",d=>d.accept());
  }
  const project=(page,name)=>page.locator(page===gma?'header button[title*="프로젝트 전환"]':'.shared-toolbar .project-select').filter({hasText:name}).first();
  const open=async(page,dir,initial=false)=>{
    if (!initial) await page.locator('header button[title*="프로젝트 전환"]').first().click();
    const form=page.locator(".project-hub form").first();
    await form.locator("input").fill(dir);
    await form.locator(".hub-action").click();
  };
  const both=async name=>Promise.all([project(gma,name).waitFor(),project(studio,name).waitFor()]);
  const status=async()=> (await fetch(origin+"/local/workspace/status")).json();
  const send=(id,endpoint,body,method="POST")=>fetch(origin+endpoint,{method,
    headers:{"X-GMA-Workspace":id,"Content-Type":"application/json"},body:body&&JSON.stringify(body)});
  const endpoint="/api/local/avoidance/save";
  const event="/local/objects/objPattern/event/save";
  const editor=studio.locator(".gm-editor .cm-content").first();
  const gmaScript = async text=>{
    await gma.locator('button[title="스크립트"]').first().click();
    await gma.getByText("scrValue",{exact:true}).first().click();
    const code = gma.locator(".cm-content:visible").filter({hasText:text}).first();
    await code.waitFor();
    return code;
  };
  const waitText=text=>studio.waitForFunction(text=>document.querySelector(".gm-editor .cm-content")?.innerText.includes(text),text);
  const type=async text=>{
    await editor.click();
    await studio.keyboard.press("Control+a");
    await studio.keyboard.insertText(text);
    await waitText(text);
    await studio.locator('.shared-toolbar [data-state="변경 있음"]').waitFor();
  };
  const save=async()=>{
    const done=studio.waitForResponse(r=>r.url().endsWith(endpoint));
    await studio.keyboard.press("Control+s");
    const res=await done;
    assert.equal(res.status(),200,await res.text());
    await studio.locator('.shared-toolbar [data-state="저장됨"]').waitFor();
  };
  try {
    await gma.goto(origin+"/");
    const studioLink = gma.getByRole("link",{name:"Avoidance Studio 새 탭에서 열기"});
    assert.equal(await studioLink.getAttribute("href"),"/avoidance/");
    await studio.goto(origin+"/avoidance");
    assert.equal(new URL(studio.url()).pathname,"/avoidance/");
    await studio.locator(".project-hub").waitFor();
    await open(gma,first,true);
    await both("SharedFirst");
    await waitText("SharedFirst");
    await studio.waitForFunction(()=>[...document.querySelectorAll("canvas")].some(c=>c.width===800 &&
      c.getContext("2d")?.getImageData(10,10,1,1).data[0]===255));
    await studio.locator('[aria-controls="preview-options-panel"]').click();
    const options=studio.getByRole("region",{name:"프리뷰 옵션"});
    await options.waitFor();
    assert.doesNotMatch(await options.innerText(),/사망 시 정지|무적|무한점프|히트박스|BPM|첫 박자|분석값 적용/);
    assert.equal(await options.getByRole("spinbutton").count(),0);
    for (const name of ["BGM 볼륨","효과음 볼륨"]) {
      const volume=options.getByRole("slider",{name});
      await volume.click({position:{x:5,y:6}});
      assert.ok(Number(await volume.inputValue())<0.1);
    }
    const mute=options.getByRole("button",{name:/음소거/});
    await mute.click();
    assert.equal(await mute.getAttribute("aria-pressed"),"true");
    await mute.click();
    await options.getByRole("button",{name:"옵션 닫기"}).click();
    await options.waitFor({state:"detached"});
    console.log("Studio audio-only preview options, volume and mute PASS");
    const tree=studio.locator(".gm-resource-list");
    const wave=tree.locator('.gm-folder[title="탄막/Objects/Wave"]');
    const pattern=tree.locator('.gm-resource[title="objPattern"]');
    await pattern.waitFor();
    assert.equal(await studio.getByRole("button",{name:/그래픽 예제 추가/}).count(),0);
    assert.equal(await studio.locator(".gm-tree-add").count(),3);
    assert.ok(await tree.evaluate(list=>Math.abs(list.parentElement.getBoundingClientRect().bottom-list.getBoundingClientRect().bottom)<2));
    await wave.click();
    await pattern.waitFor({state:"hidden"});
    const search=studio.getByLabel("리소스 검색");
    await search.fill("objects/wave");
    await pattern.waitFor();
    assert.equal(await tree.locator(".gm-folder").count(),3);
    await search.fill("");
    await pattern.waitFor({state:"hidden"});
    await wave.click();
    await pattern.waitFor();
    const metaFile="objects/objPattern/objPattern.yy";
    const moved=JSON.parse(read(first,metaFile));
    moved.parent={name:"Boss",path:"folders/탄막/Objects/Boss.yy"};
    fs.writeFileSync(path.join(first,metaFile),JSON.stringify(moved));
    await tree.locator('.gm-folder[title="탄막/Objects/Boss"]').waitFor();
    await wave.waitFor({state:"detached"});
    await waitText("SharedFirst");
    console.log("Studio nested folders, search, collapse and live folder move PASS");
    const id=(await status()).workspaceId;
    const scriptEditor=await gmaScript("return 1");
    const line=editor.locator(".cm-line").first();
    const original=await editor.textContent();
    const height=await line.evaluate(el=>el.offsetHeight);
    await editor.press("Alt+z");
    await studio.waitForFunction(h=>document.querySelector(".gm-editor .cm-line")?.offsetHeight>h,height);
    await gma.locator(".cm-content.cm-lineWrapping:visible").first().waitFor();
    assert.equal(await editor.textContent(),original);
    await scriptEditor.press("Alt+z");
    await studio.waitForFunction(h=>document.querySelector(".gm-editor .cm-line")?.offsetHeight===h,height);
    assert.equal(await editor.textContent(),original);
    assert.equal(await studio.locator('.shared-toolbar [data-state="변경 있음"]').count(),0);
    console.log("Studio and GMA word wrap, bidirectional sync and unchanged source PASS");
    const savedScript="function scrValue(){ return 2; }";
    const fromStudio=await send(id,endpoint,{edits:[{path:script,before:read(first,script),after:savedScript}]});
    assert.equal(fromStudio.status,200,await fromStudio.text());
    await gma.locator(".cm-content:visible").filter({hasText:"return 2"}).first().waitFor();
    const old=read(first,step);
    const draft="x += 2; // from Studio";
    await type(draft);
    const other="function scrValue(){ return 3; }";
    const gmaSave=await send(id,"/local/scripts/save",{name:"scrValue",expected:read(first,script),code:other});
    assert.equal(gmaSave.status,200,await gmaSave.text());
    await save();
    assert.equal(read(first,script),other);
    assert.equal(read(first,step),draft);
    assert.equal((await send(id,event,{fileName:"Step_0.gml",expected:old,code:"x++;"})).status,409);
    assert.equal(read(first,step),draft);
    const external="x += 3; // from GMA";
    const delta=studio.waitForResponse(async response=>response.url().includes("/live/studio?since=") &&
      response.ok() && (await response.json()).patch?.some(item=>item.text===external));
    assert.equal((await send(id,event,{fileName:"Step_0.gml",expected:draft,code:external})).status,200);
    await waitText("from GMA");
    await delta;
    console.log("Shared project, preview, disjoint edits, Studio save and GMA reload PASS");
    const unsaved="x += 4; // save before switch";
    await type(unsaved);
    await open(gma,second);
    await both("SharedSecond");
    await waitText("SharedSecond");
    assert.equal(read(first,step),unsaved);
    assert.equal((await send(id,endpoint,{edits:[]})).status,409);
    assert.match(read(second,step),/SharedSecond/);
    await studio.getByLabel("미리보기 룸",{exact:true}).selectOption("rmNext");
    await save();
    const meta=".gm_cache/avoidance/studio.json";
    assert.equal(JSON.parse(read(second,meta)).room,"rmNext");
    assert.ok(!fs.existsSync(path.join(first,meta)));
    const gmaDraft="function scrValue(){ return 33; }";
    const gmaCode=await gmaScript("return 1");
    await gmaCode.click();
    await gma.keyboard.press("Control+a");
    await gma.keyboard.insertText(gmaDraft);
    assert.notEqual(read(second,script),gmaDraft);
    await open(studio,first);
    await both("SharedFirst");
    assert.equal(read(second,script),gmaDraft);
    await waitText("save before switch");
    console.log("Both switch directions, pre-switch flush, stale request and project-only settings PASS");
    const current=(await status()).workspaceId;
    const conflict="x += 5; // draft survives";
    await type(conflict);
    const winner="x += 6; // newer";
    assert.equal((await send(current,event,{fileName:"Step_0.gml",expected:unsaved,code:winner})).status,200);
    await studio.locator(".local-banner").waitFor();
    await open(gma,second);
    await gma.locator(".project-hub [role=alert]").waitFor();
    assert.equal((await status()).workspaceId,current);
    await waitText("draft survives");
    assert.equal(read(first,step),winner);
    const failed=await send(current,endpoint,{edits:[{path:script,before:other,after:""},{path:step,before:unsaved,after:conflict}]});
    assert.equal(failed.status,409);
    assert.equal(read(first,script),other);
    assert.equal((await send(current,endpoint,{edits:[{path:"../SharedSecond/"+step,before:old,after:""}]})).status,400);
    console.log("Concurrent conflict, switch cancellation, all-or-nothing save and path guard PASS");
    const catalog=await (await send(current,"/api/local/live/studio",undefined,"GET")).json();
    const before=documentOf(catalog.code.project);
    const after=structuredClone(before);
    after.objects[0].events.Create_0="x=100;";
    after.instances[0].x=33;
    after.scripts.push({name:"scrNew",code:"function scrNew() {}"});
    const structural=await send(current,endpoint,{structure:{before,after}});
    assert.equal(structural.status,200,await structural.text());
    assert.equal(read(first,"objects/objPattern/Create_0.gml"),"x=100;");
    assert.match(read(first,"rooms/rmStart/rmStart.yy"),/"x":\s*33/);
    assert.match(read(first,"SharedFirst.yyp"),/scrNew/);
    assert.equal((await send(current,"/local/objects/objPattern/properties",{studioRevision:0,visible:false})).status,409);
    assert.equal((await fetch(origin+"/local/rooms/rmStart",{method:"PUT",headers:{"X-GMA-Workspace":current,
      "X-GMA-Studio-Revision":"0","Content-Type":"application/json"},body:'{"layers":[]}'})).status,409);
    assert.equal((await send(current,endpoint,{structure:{before,after}})).status,409);
    assert.deepEqual(errors,[]);
    console.log("Structural edits, metadata, backup transaction and stale structure rejection PASS");
  } catch(error) {
    for (const page of [gma,studio]) console.log((await page.locator("body").innerText({timeout:2000}).catch(()=>"")).slice(0,480));
    console.log(errors);
    throw error;
  } finally { await browser.close(); }
});
