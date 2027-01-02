import assert from "node:assert/strict";
import {createRequire} from "node:module";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {PNG} from "pngjs";
import {withSmokeBridge} from "./local-bridge-smoke.mjs";
import {spriteSequence} from "../project/spriteIntegrity.js";
import {createRoomLayer} from "../src/shared/roomLayers.js";
import {newPart,buildMeshes,compileMeshes} from "../src/components/models3d/geometry.js";
import {Float32BufferAttribute} from "three";

const {chromium}=createRequire(new URL("../package.json",import.meta.url))("playwright-core");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"gma-room-planes-"));
const resources=[];
function put(file,value) {
  const target=path.resolve(root,file);
  assert.ok(target.startsWith(root+path.sep));
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,value instanceof Uint8Array?value:JSON.stringify(value));
}
function resource(folder,name,data) {
  const id={name,path:folder+"/"+name+"/"+name+".yy"};
  resources.push({id});
  put(id.path,{name,"%Name":name,resourceVersion:"2.0",...data});
  return id;
}
function sprite(name,rgb,width=32) {
  const frame=randomUUID(),layer=randomUUID();
  const png=new PNG({width,height:32});
  for(let i=0;i<png.data.length;i+=4) png.data.set([...rgb,255],i);
  put("sprites/"+name+"/"+frame+".png",PNG.sync.write(png));
  return resource("sprites",name,{$GMSprite:"v2",resourceType:"GMSprite",type:0,width,height:32,
    origin:0,sequence:spriteSequence(),frames:[{name:frame,resourceType:"GMSpriteFrame"}],
    layers:[{name:layer,resourceType:"GMImageLayer",visible:true,opacity:100}]});
}
const upAxis=process.argv.includes("--legacy")?"-Y":"+Z";
function fixture() {
  put(".gm_cache/3d_models/settings.json",{upAxis});
  const red=sprite("sprRed",[255,0,0]),green=sprite("sprGreen",[0,255,0]);
  const blue=sprite("sprBlue",[0,0,255],64);
  const ts=resource("tilesets","tsProbe",{resourceType:"GMTileSet",tileWidth:32,tileHeight:32,tile_count:2,spriteId:blue});
  const obj=resource("objects","objProbe",{resourceType:"GMObject",visible:true,spriteId:red,eventList:[]});
  const prop=resource("objects","obj_gma_3d_prop",{resourceType:"GMObject",visible:true,spriteId:green,eventList:[]});
  const meshes=buildMeshes({mode:"block",parts:[newPart("Box",0,"+Z")]});
  for(const m of meshes) {
    const colors=new Float32Array(m.geometry.attributes.position.count*3);
    for(let i=0;i<colors.length;i+=3) colors.set([1,0,1],i);
    m.geometry.setAttribute("color",new Float32BufferAttribute(colors,3));
  }
  put("datafiles/gma_3d/mdProbe.gmvb",compileMeshes(meshes,{}));
  meshes.forEach(m=>m.geometry.dispose());
  const base={colour:0xffffffff,scaleX:1,scaleY:1,rotation:0,x:100,y:80};
  const instances=[{...base,name:"inst_one",objectId:obj},{...base,x:244,y:130,name:"inst_prop",objectId:prop,
    properties:[{propertyId:{name:"model"},value:"mdProbe"}]}];
  const layers=[
    {...createRoomLayer("GMRAssetLayer","Art"),depth:-58,assets:[{...base,name:"graphic",resourceType:"GMRSpriteGraphic",spriteId:green}]},
    {...createRoomLayer("GMRTileLayer","Tiles"),depth:0,x:100,y:80,tilesetId:ts,tiles:{SerialiseWidth:1,SerialiseHeight:1,TileSerialiseData:[1]}},
    {...createRoomLayer("GMRInstanceLayer","World"),depth:58,instances},
    {...createRoomLayer("GMRBackgroundLayer","Background"),depth:200}];
  const roomId=resource("rooms","rmProbe",{resourceType:"GMRoom",roomSettings:{Width:320,Height:200},
    layers,instanceCreationOrder:instances.map(i=>({name:i.name}))});
  put("Probe.yyp",{name:"Probe",resourceType:"GMProject",resourceVersion:"2.0",resources,Folders:[],IncludedFiles:[],
    RoomOrderNodes:[{roomId}]});
}

// The three RGB assets share XY. Their vertical separation verifies signed depth.
async function verify(port) {
  const browser=await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]});
  const page=await browser.newPage({viewport:{width:1560,height:920}});
  const origin="http://127.0.0.1:"+port;
  const errors=[];
  page.setDefaultTimeout(8000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const button=name=>page.getByRole("button",{name,exact:true});
  const toggle=button("2D 에셋 보기");
  const canvas=page.locator("main canvas").filter({visible:true}).first();
  async function pixels() {
    const {width,data}=PNG.sync.read(await canvas.screenshot());
    const colors=["red","green","blue","model"];
    const totals=Object.fromEntries(colors.map(c=>[c,{count:0,y:0}]));
    for(let i=0;i<data.length;i+=4){
      const r=data[i],g=data[i+1],b=data[i+2];
      const key=r>200&&g<20&&b<20?"red":g>200&&r<20&&b<20?"green":
        b>200&&r<20&&g<20?"blue":r>120&&g<20&&b>120?"model":null;
      if(key){totals[key].count++;totals[key].y+=Math.floor(i/4/width)}
    }
    for(const row of Object.values(totals)) row.y=Math.round(row.y/Math.max(1,row.count));
    return totals;
  }
  async function check(test) {
    let result;
    for(let i=0;i<20;i++) {
      result=await pixels();
      if(test(result))return result;
      await page.waitForTimeout(100);
    }
    assert.fail(JSON.stringify(result));
  }
  try {
    await page.goto(origin);
    await button("룸").click();
    await page.locator("main button").filter({hasText:"rmProbe"}).first().click();
    await button("3D View").click();
    assert.equal(await toggle.getAttribute("aria-pressed"),"false");
    // The legacy XZ floor hides the model at positive room Y.
    const floorVisible=p=>(upAxis==="-Y" || p.model.count>80) && p.blue.count>80 && !p.red.count && !p.green.count;
    await check(floorVisible);
    await toggle.click();
    assert.ok(await button("2D Floor").isDisabled());
    const result=await check(p=>Object.values(p).every(v=>v.count>80));
    console.log("Depth planes and retained GMVB",result);
    assert.ok(result.red.y<result.blue.y && result.blue.y<result.green.y);
    await page.locator("[data-room-layer-index]").getByText("Art",{exact:true}).click();
    const depth=page.getByLabel("Depth",{exact:true});
    await depth.fill("38");
    await depth.press("Enter");
    await check(p=>p.green.count>40 && p.green.y<result.blue.y && p.model.count>80);
    await page.locator("[data-room-layer-index]").filter({hasText:"Art"}).getByTitle("레이어 숨김").click();
    await check(p=>!p.green.count && p.red.count>80 && p.blue.count>80 && p.model.count>80);
    await toggle.click();
    assert.equal(await button("2D Floor").getAttribute("aria-pressed"),"true");
    await check(floorVisible);
    assert.deepEqual(errors,[]);
    console.log("Layer visibility, 2D Floor restore PASS");
  } catch(error) {
    console.log(errors,(await page.locator("body").innerText()).slice(-600));
    throw error;
  } finally {await browser.close()}
}
try {
  fixture();
  await withSmokeBridge({cwd:path.resolve(import.meta.dirname,".."),env:{GM_PROJECT_DIR:root}},verify);
} finally {
  fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}
