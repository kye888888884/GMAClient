import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rendererProfile } from "../project/rendererProfile.js";
import { runAgent } from "../project/projectAgent.js";
import { cachePath } from "../project/projectCache.js";

const renderer = {
  "scripts/build/build.gml": "function add_quad(buf,p) { vertex_normal(buf,1,0,0); vertex_position_3d(buf,p.x,p.y,p.z); vertex_texcoord(buf,0,0); vertex_color(buf,-1,1); }",
  "objects/objTile/Create_0.gml": "buf=vertex_create_buffer(); vertex_begin(buf,global.myLayout); add_quad(buf,pt); vertex_end(buf); vertex_freeze(buf);",
  "objects/objTile/Draw_0.gml": "matrix_set(matrix_world,matrix_build(x,y,z,0,0,image_angle,1,1,1));gpu_set_tex_repeat(true); vertex_submit(buf,pr_trianglelist,sprite_get_texture(tex,0));",
  "objects/objTile/CleanUp_0.gml":"vertex_delete_buffer(buf);"
};
const runtime = {"scripts/scr_gma_3d/scr_gma_3d.gml":
  fs.readFileSync(new URL("../project/models3d/scr_gma_3d.gml",import.meta.url),"utf8")};

function fixture(t,files) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"gma-renderer-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:6}));
  const resources=new Map();
  for (const [relative,text] of Object.entries(files)) {
    const dir=path.dirname(relative);
    fs.mkdirSync(path.join(root,dir),{recursive:true});
    fs.writeFileSync(path.join(root,relative),text);
    const [type,name]=relative.split("/");
    resources.set(name,{id:{name,path:type+"/"+name+"/"+name+".yy"}});
  }
  const yyp=path.join(root,"Test.yyp");
  fs.writeFileSync(yyp,JSON.stringify({resourceVersion:"2.0",resources:[...resources.values()]}));
  return {projectRoot:root,requireProjectYyp:()=>yyp,assertSafeProjectPath:f=>f,
    manager:{projectMap:{projectName:"Test"},recentlyModified:[]},
    signal:new AbortController().signal,tx:{paths:[]}};
}

test("custom renderer facts persist without changing project or plan, update after external edits",async t=>{
  const ctx=fixture(t,renderer);
  const profile=await rendererProfile(ctx);
  assert.equal(profile.kind,"custom");
  assert.deepEqual(profile.builders,["add_quad"]);
  assert.deepEqual(profile.formats,["global.myLayout"]);
  assert.deepEqual(profile.attributes,["vertex_normal → vertex_position_3d → vertex_texcoord → vertex_color"]);
  assert.ok(profile.calls.includes("vertex_delete_buffer"));
  assert.ok(profile.rules.some(r=>r.includes("image_angle")));
  const file=cachePath(ctx.projectRoot,"history","renderer3d.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file,"utf8")),profile);
  assert.equal(fs.existsSync(cachePath(ctx.projectRoot,"history","game_plan.json")),false);
  const time=fs.statSync(file).mtimeMs;
  await rendererProfile({...ctx,manager:{...ctx.manager}});
  assert.equal(fs.statSync(file).mtimeMs,time);
  for(const relative of Object.keys(renderer)) fs.writeFileSync(path.join(ctx.projectRoot,relative),"// removed");
  assert.equal(await rendererProfile(ctx),null);
  assert.equal(JSON.parse(fs.readFileSync(file,"utf8")).kind,"none");
});

test("ignore comments, strings, 2D submissions and files outside registered folders",async t=>{
  const ctx=fixture(t,{"scripts/fx/fx.gml":'/* vertex_position_3d() */ "vertex_begin()" // vertex_format_add_position_3d()\n@"vertex_position_3d()" vertex_submit(buf,pr_trianglelist,tex);'});
  fs.writeFileSync(path.join(ctx.projectRoot,"example.gml"),renderer["scripts/build/build.gml"]);
  assert.equal(await rendererProfile(ctx),null);
  assert.ok(!fs.existsSync(cachePath(ctx.projectRoot,"history","renderer3d.json")));
});

test("detect runtime, mixed and incomplete projects separately",async t=>{
  const ctx=fixture(t,runtime);
  assert.equal((await rendererProfile(ctx)).kind,"gma");
  const mixed=fixture(t,{...runtime,...renderer});
  const both=await rendererProfile(mixed);
  assert.equal(both.kind,"mixed");
  assert.deepEqual(both.builders,["add_quad"]);
  const missing=fixture(t,{"scripts/partial/partial.gml":"vertex_format_add_position_3d();"});
  const partial=await rendererProfile(missing);
  assert.equal(partial.confidence,"partial");
  assert.deepEqual(partial.layouts,["position_3d"]);
  fs.unlinkSync(path.join(missing.projectRoot,"scripts/partial/partial.gml"));
  assert.equal((await rendererProfile(missing)).kind,"unknown");
  assert.equal((await rendererProfile(ctx)).kind,"gma");
});

const response=parts=>({data:{candidates:[{finishReason:"STOP",content:{role:"model",parts}}]},
  usage:{promptTokens:1,outputTokens:1,totalTokens:2}});

test("mixed defaults to GML and rejects forged GMA calls, including dynamic loading",async t=>{
  const ctx=fixture(t,{...runtime,...renderer});
  const calls=[["load_tool_group",{groups:["model"]}],["model3d_ensure_runtime",{}],
    ["room_place_3d_prop",{}],["room_place_3d_camera",{}],["room_upsert_layer",{type:"3D"}],
    ["room_place_instance",{objectName:"obj_gma_3d_prop"}]];
  const result=await runAgent(ctx,{prompt:"기존 3D 모델 구현. GMA 3D 설치 금지",chatHistory:[{role:"user",content:"[GMA 3D]"}]},
    ()=>{},async ({contents,tools,systemPrompt})=>{
      const names=tools[0].functionDeclarations.map(d=>d.name);
      assert.equal(JSON.parse(contents[0].parts[0].text).rendererMode,"existing");
      const props=name=>tools[0].functionDeclarations.find(t=>t.name===name).parametersJsonSchema.properties;
      assert.ok(!props("load_tool_group").groups.items.enum.includes("model"));
      assert.ok(!props("room_upsert_layer").type.enum.includes("3D"));
      assert.ok(!props("room_upsert_layer").floorPlane);
      assert.ok(!names.some(n=>/^(model3d_|room_place_3d_)/.test(n)));
      assert.ok(["object_upsert","script_upsert","room_place_instance","sprite_inspect_pixels"].every(n=>names.includes(n)));
      assert.doesNotMatch(systemPrompt,/GmaCamera3D|yaw 0/);
      return response(contents.length===1?calls.map(([name,args])=>({functionCall:{name,args}})):[{text:"확인"}]);
    });
  assert.equal(result.toolTrace.length,calls.length);
  assert.ok(result.toolTrace.every(t=>!t.ok && t.result.includes("기존 렌더링 방식 보호")));
});

test("explicit override lasts one turn, respects planning mode, and cannot persist via the cache",async t=>{
  const ctx=fixture(t,renderer);
  for(const [prompt,planOnly,gma] of [["[GMA 3D] 모델",false,true],["3D",false,false],["[GMA 3D] 모델",true,true],["3D",true,false]]) {
    await runAgent(ctx,{prompt,planOnly},()=>{},async ({tools,systemPrompt})=>{
      const names=tools[0].functionDeclarations.map(t=>t.name);
      assert.equal(names.includes("model3d_list"),gma);
      assert.equal(names.includes("model3d_ensure_runtime"),gma && !planOnly);
      assert.equal(names.includes("object_upsert"),!planOnly && !gma);
      assert.equal(systemPrompt.includes("GmaCamera3D"),gma);
      return response([{text:"확인"}]);
    });
    fs.writeFileSync(cachePath(ctx.projectRoot,"history","renderer3d.json"),'{"kind":"gma"}');
  }
});
