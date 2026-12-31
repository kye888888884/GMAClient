import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { templates } from "../project/models3d/templates.js";
import { encodeGmvb, packVertices } from "../src/shared/gmvbCodec.js";

const model="datafiles/gma_3d/mdProbe.gmvb";
const room="rooms/rmStart/rmStart.yy";
const draw="objects/obj_gma_3d_prop/Draw_0.gml";
const texture="sprites/sprDot/frame.png";
// Executed only in the fixture's dedicated worker. Exercise a real lost
// context and count static vertex uploads separately from 2D batch updates.
export function monitor3d() {
  const probe=self.meshProbe={contexts:0,uploads:0};
  const original=OffscreenCanvas.prototype.getContext;
  OffscreenCanvas.prototype.getContext=function(type,...args) {
    const gl=original.call(this,type,...args);
    if (type!=="webgl2" || !gl || gl===probe.gl) return gl;
    probe.gl=gl;
    probe.contexts++;
    const upload=gl.bufferData;
    gl.bufferData=function(...params) {
      if (params[2]===gl.STATIC_DRAW) probe.uploads++;
      return upload.apply(this,params);
    };
    return gl;
  };
}
function stripe(g) {
  const png=new PNG({width:16,height:16});
  for (let i=0;i<256;i++) png.data.set(i%16<8?[0,g,0,255]:[255,0,0,255],i*4);
  return PNG.sync.write(png);
}
function modelBytes(repeat=true) {
  const triangle=(y,r,g,b)=>packVertices([[-60,-50],[60,-50],[0,50]].map(([x,z])=>
    ({x,y,z,nx:0,ny:1,nz:0,r,g,b,a:255,u:1.25,v:.25})));
  return Buffer.from(encodeGmvb({bounds:{minX:-60,minY:0,minZ:-50,maxX:60,maxY:50,maxZ:50},submeshes:[
    {name:"가까운 면",spriteName:"sprDot",texRepeat:repeat,vertexData:triangle(50,255,255,255)},
    {name:"far",vertexData:triangle(0,0,0,255)}
  ]}));
}
export function setup3d({put,registered,makeRoom,instance,index}) {
  for (const {dir,files,yy} of templates) {
    index.resources.push(registered(dir.split("/")[0],yy.name));
    put(dir+"/"+yy.name+".yy",yy);
    for (const [file,body] of Object.entries(files)) put(dir+"/"+file,body);
  }
  index.IncludedFiles=["mdProbe","mdUnused","상자 2-가"].map(n=>({name:n+".gmvb",resourceType:"GMIncludedFile",filePath:"datafiles/gma_3d"}));
  const item=(name,x,y,props)=>({...instance,x,y,name:"inst_"+name,objectId:{name},
    properties:Object.entries(props).map(([key,value])=>({propertyId:{name:key},objectId:{name},value:String(value)}))});
  const scene=surface=>makeRoom("rmStart",[
    item("obj_gma_3d_camera",0,200,{z:0,pitch:0,useSurface:surface}),
    item("obj_gma_3d_prop",0,0,{model:"mdProbe",collider:"mesh"}),
    item("objTest",16,16,{})
  ]);
  put(room,scene(false));
  put(model,modelBytes());
  put("datafiles/gma_3d/상자 2-가.gmvb",modelBytes(false));
  put(texture,stripe(255));
  put("objects/objTest/Create_0.gml",`
    global.total=0;
    var _builder=new GmaMeshBuilder();
    _builder.begin_mesh();
    _builder.add_box(-1,-1,-1,1,1,1);
    var _box=_builder.end_mesh();
    if (vertex_get_number(_box)!=36) throw "Generated vertex count mismatch";
    vertex_delete_buffer(_box);
    var _world=new GmaCollisionWorld();
    _world.register_room_props();
    var _hit=_world.raycast(0,200,0,0,-1,0,400);
    if (!_hit.hit || abs(_hit.dist-150)>0.001) throw "GMVB collision mesh mismatch";`);
  // Sample the same sprite outside 0..1 in the following ordinary 2D batch.
  put("objects/objTest/Draw_0.gml",`
    if (gpu_get_tex_repeat()) throw "repeat leaked";
    draw_primitive_begin_texture(pr_trianglelist,sprite_get_texture(sprDot,0));
    draw_vertex_texture(0,0,1.25,0.25);
    draw_vertex_texture(70,0,1.25,0.25);
    draw_vertex_texture(0,70,1.25,0.25);
    draw_primitive_end();`);
  put("LiveTest.yyp",index);
  const original=templates.find(t=>t.yy.name==="obj_gma_3d_prop").files["Draw_0.gml"];
  return async({requests,change,pixel,page,api,state,times,samples})=>{
    const expect=async(colour)=>{
      await page.waitForFunction(rgb=>{
        const ctx=document.querySelector(".gma-live canvas").getContext("2d");
        return [...ctx.getImageData(160,120,1,1).data].slice(0,3).join(",")===rgb;
      },colour,{timeout:3000}).catch(async e=>{throw new Error("3D center "+await pixel(160,120)+" expected "+colour,{cause:e})});
      assert.equal(await pixel(10,10),"255,0,0","3D sampler changed 2D wrap mode");
    };
    await expect("0,255,0");
    const worker=page.workers().find(w=>w.url().includes("preview.worker"));
    const uploads=()=>worker.evaluate(()=>self.meshProbe.uploads);
    assert.equal(await uploads(),2);
    const frame=await page.locator(".gma-live-status span").first().textContent();
    await page.waitForFunction(f=>document.querySelector(".gma-live-status span").textContent!==f,frame);
    assert.equal(await uploads(),2,"mesh data reuploaded on ordinary frames");
    await worker.evaluate(()=>self.meshProbe.gl.getExtension("WEBGL_lose_context").loseContext());
    for(let i=0;i<60 && await uploads()<4;i++) await page.waitForTimeout(50);
    assert.equal(await uploads(),4,"two static buffers must be rebuilt after context loss");
    assert.equal(await worker.evaluate(()=>self.meshProbe.contexts),2);
    await page.locator('.gma-live[data-state="ready"] canvas').waitFor();
    await expect("0,255,0");
    console.log("Two stable GPU uploads, WebGL context loss and restore PASS");
    const revision=(await state()).version;
    assert.equal(requests.filter(r=>r[0]==="model" && r[1]===200).length,2);
    assert.equal((await api("model?name=mdProbe&revision="+(revision+1))).status,409);
    assert.equal((await api("model?name=..&revision="+revision)).status,400);
    assert.equal((await api("model?name=mdUnknown&revision="+revision)).status,404);
    const event=async code=>{await change(()=>put(draw,code+"\n"+original+"\ngpu_set_cullmode(cull_noculling); shader_reset();"))};
    await event("gpu_set_zwriteenable(false);");
    await expect("0,0,255");
    await event("gpu_set_ztestenable(false);");
    await expect("0,0,255");
    await event("gpu_set_cullmode(cull_counterclockwise);");
    await expect("17,34,51");
    await event("gpu_set_cullmode(cull_clockwise);");
    await expect("0,255,0");
    await change(()=>put("shaders/shProbe/shProbe.vsh",`
      attribute vec3 in_Position; attribute vec3 in_Normal;
      varying vec4 v_vColour; varying vec2 v_vTexcoord;
      void main() {
        gl_Position=gm_Matrices[MATRIX_WORLD_VIEW_PROJECTION]*vec4(in_Position,1.0);
        v_vColour=vec4(1.0,in_Normal.y,0.0,1.0);
        v_vTexcoord=vec2(.1,.1);
      }`));
    await change(()=>put("shaders/shProbe/shProbe.fsh","varying vec4 v_vColour; void main(){gl_FragColor=v_vColour;}"));
    await event("shader_set(shProbe);");
    await expect("255,255,0");
    await change(()=>put(draw,original));
    await expect("0,255,0");
    await change(()=>put(room,scene(true)));
    await expect("0,255,0");
    times.model=await change(()=>put(model,modelBytes(false)));
    await expect("255,0,0");
    await change(()=>put(model,modelBytes().subarray(0,50)),true);
    assert.equal(await pixel(160,120),"255,0,0","partial GMVB cleared the last good frame");
    await change(()=>put(model,modelBytes()));
    await expect("0,255,0");
    times.modelTexture=await change(()=>put(texture,stripe(155)));
    await expect("0,155,0");
    const script=templates[0].files["scr_gma_3d.gml"];
    const file="scripts/scr_gma_3d/scr_gma_3d.gml";
    // This script includes a macro and static constructors. Existing instances
    // must survive until the user explicitly accepts the restart.
    const restart=async colour=>{
      await expect(colour);
      await change(()=>page.getByRole("button",{name:"최신 파일로 다시 실행",exact:true}).click());
    };
    times.modelScript=await change(()=>put(file,script.replace("gpu_set_tex_repeat(_sm.texRepeat)","gpu_set_tex_repeat(false)")));
    await expect("0,155,0");
    await change(()=>page.getByRole("button",{name:"최신 파일로 다시 실행 필요",exact:true}).click());
    await expect("255,0,0");
    await change(()=>put(file,script));
    await restart("255,0,0");
    await expect("0,155,0");
    const create="objects/obj_gma_3d_prop/Create_0.gml";
    const source=templates.find(t=>t.yy.name==="obj_gma_3d_prop").files["Create_0.gml"];
    await change(()=>put(create,'model="상자 "+string(2)+"-가";\n'+source));
    await restart("0,155,0");
    await expect("255,0,0");
    assert.ok(requests.some(([op,status,q])=>op==="model" && status===200 && new URLSearchParams(q).get("name")==="상자 2-가"));
    await change(()=>put(create,source));
    await restart("255,0,0");
    await expect("0,155,0");
    if (samples>0) {
      const durations=[];
      for(let i=0;i<samples;i++) {
        const start=performance.now();
        await change(()=>put(model,modelBytes(i%2===1)));
        await expect(i%2===1?"0,155,0":"255,0,0");
        durations.push(Math.round(performance.now()-start));
      }
      durations.sort((a,b)=>a-b);
      console.log("GMVB write to verified pixels (ms)",{samples,p50:durations[Math.ceil(.5*samples)-1],p95:durations[Math.ceil(.95*samples)-1]});
    }
    console.log("GMVB, real v6 GML, collision raycast, depth/write, culling, normals, sampler isolation, surface camera, computed Unicode names, SSE recovery PASS");
  };
}
