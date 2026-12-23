import { cacheRelative } from "../projectCache.js";
import fs from "node:fs";
import { z } from "zod";
import { Vector3 } from "three";
import { modelName } from "../models3d/model.js";
import { templates } from "../models3d/templates.js";
import { buildMeshes, compileMeshes, editable, mapping, newPart } from "../../src/components/models3d/geometry.js";
import { curvedChart } from "../../src/components/models3d/editableMesh.js";
import { decodeGmvb, encodeGmvb, GMVB_STRIDE } from "../../src/shared/gmvbCodec.js";
import { identifier, tool } from "./registry.js";
import { dataOf, num, optional, uint } from "./resources.js";
import { projectFile } from "./transaction.js";
import { describePart, operate, orientedMesh } from "./model3dMesh.js";
import { renderModel } from "../agentVisual.js";
import { textureIssue } from "./spritePixels.js";

const name = z.string().min(1).max(80);
const partName = z.string().min(1).max(100);
const slot = uint.max(65535);
const vec = z.array(num).length(3);
const ids = z.array(uint).min(1).max(1024);
const common = { ...optional("x y z rotX rotY rotZ"), texRepeat:z.boolean().optional(), texSize:num.positive().optional(),
  minT:num.nonnegative().optional(),materialSlot:slot.optional() };
const part = z.strictObject({name:partName,type:z.enum(["Box","Plane","Ramp","Cylinder","Sphere"]),
  ...common,...optional("width height depth",num.positive()),segments:uint.min(3).max(256).optional()});
const bevel = {width:num.positive(),segments:uint.min(1).max(8).optional()};
const operation = z.discriminatedUnion("type",[
  z.strictObject({type:z.literal("extrude_faces"),faceIndices:ids,distance:num,
    axis:z.union([z.enum(["X","Y","Z","-X","-Y","-Z"]),vec]).optional()}),
  z.strictObject({type:z.literal("inset_faces"),faceIndices:ids,thickness:num.positive()}),
  z.strictObject({type:z.literal("bevel_edges"),edgeIndices:ids,...bevel}),
  z.strictObject({type:z.literal("bevel_faces"),faceIndices:ids,...bevel}),
  z.strictObject({type:z.literal("transform_vertices"),vertexIndices:ids,op:z.enum(["translate","rotate","scale"]),x:num,y:num,z:num})
]);
const modelPath = name => cacheRelative("3d_models") + "/" + modelName(name) + ".json";
const binaryPath = name => "datafiles/gma_3d/" + modelName(name) + ".gmvb";
const writes = ({name}) => [modelPath(name),binaryPath(name)];
const list = ctx => ctx.crud("GET /local/models3d",undefined,{}, {bounds:"1"}).then(r=>r.models);
const runtime = ctx => ctx.crud("GET /local/models3d/runtime-status");

async function load(ctx,name,create=false) {
  const file = projectFile(ctx,modelPath(name));
  if (create && !fs.existsSync(file)) return {name,mode:"block",files:[],parts:[],materials:{},transform:{}};
  return editable(await ctx.crud("GET /local/models3d/:name",name));
}

function getPart(model,name) {
  const parts = model.parts.filter(p => p.name === name);
  if (parts.length !== 1) throw new Error("파츠 이름이 없거나 중복됩니다. " + name);
  return parts[0];
}

async function save(ctx,model) {
  const {name} = model;
  editable(model);
  if (fs.existsSync(projectFile(ctx,modelPath(name)))) await ctx.crud("PUT /local/models3d/:name",name,model);
  else await ctx.crud("POST /local/models3d",name,model);
}

function blockOnly(model) {
  if (model.mode !== "block") throw new Error("블록 모델의 파츠만 직접 편집할 수 있습니다.");
}

// Check the shared UV samples on each closed, tiled surface separately.
// Poles have one U per wedge. Cap rims and hand-edited UV islands may
// intentionally have different UVs at the same position.
export function inspectTiledCurves(model,meshes) {
  let surfaces=0,shared=0,discontinuous=0;
  const warnings=new Set();
  for (const mesh of meshes) {
    const {position,uv}=mesh.geometry.attributes;
    const material=mapping(model.materials,mesh);
    if (mesh.repeat && !material.texRepeat) warnings.add(mesh.name+" · UV 타일링이 켜졌지만 재질 반복이 꺼져 있습니다.");
    for (const {index,start,count} of mesh.ranges) {
      const p=model.parts[index];
      if (p.editableMesh || !p.texRepeat || !["Sphere","Cylinder"].includes(p.type)) continue;
      surfaces++;
      const samples=new Map();
      const sphere=p.type==="Sphere", n=p.segments;
      const period=curvedChart(p).u;
      // sin(2π) is nonzero in the generated seam. Quantize well below
      // the shortest ring edge before matching the two copies.
      const scale=1e6/Math.min(p.width,p.depth,p.height);
      const keyFor=i=>Math.round(position.getX(i)*scale)+","+Math.round(position.getY(i)*scale)+","+Math.round(position.getZ(i)*scale);
      const end=sphere ? count : 6*n;
      for (let j=0;j<end;j++) {
        if (sphere && ((j<3*n && j%3===0) || (j>=end-3*n && j%3===2))) continue;
        const i=start+j;
        const key=keyFor(i);
        const first=samples.get(key);
        if (first===undefined) { samples.set(key,i);continue; }
        shared++;
        const delta=Math.abs(uv.getX(i)-uv.getX(first));
        if (Math.min(delta,Math.abs(delta-period))>1e-4 || Math.abs(uv.getY(i)-uv.getY(first))>1e-4) discontinuous++;
      }
    }
  }
  if (discontinuous) warnings.add("반복 곡면의 공유 정점에서 UV 불일치 "+discontinuous+"건을 확인했습니다.");
  return {surfaces,shared,discontinuous,warnings:[...warnings]};
}

function compileBlocks(model,report) {
  blockOnly(model);
  const meshes = buildMeshes(model);
  try {
    if (!meshes.length) throw new Error("컴파일할 파츠가 없습니다.");
    if (report) report.tiledCurves=inspectTiledCurves(model,meshes);
    return compileMeshes(meshes,model.materials);
  } finally { for (const {geometry} of meshes) geometry.dispose(); }
}

function inspect(data,limit=5000) {
  const {bounds,submeshes} = decodeGmvb(data);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  let vertexCount = 0;
  for (const mesh of submeshes) {
    vertexCount += mesh.vertexCount;
    const bytes = mesh.vertexData;
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const vertex = (v,i) => v.set(view.getFloat32(i,true),view.getFloat32(i+4,true),view.getFloat32(i+8,true));
    for (let i=0;i<bytes.length;i+=3*GMVB_STRIDE) {
      vertex(a,i);
      vertex(b,i+GMVB_STRIDE).sub(a);
      vertex(c,i+2*GMVB_STRIDE).sub(a);
      if (!b.cross(c).lengthSq()) throw new Error(mesh.name + "에 면적이 0인 삼각형이 있습니다.");
    }
  }
  const triangleCount = vertexCount/3;
  return {bounds,vertexCount,triangleCount,submeshes:submeshes.map(({vertexData,...info})=>info),
    budget:{triangleLimit:limit,withinBudget:triangleCount<=limit,scope:"요청별 저폴리 목표 (엔진 제한과 별개)"}};
}

function mappedSprite(ctx,value) {
  const data = dataOf(ctx,"sprites",identifier.parse(value.spriteName));
  if ((value.subimg ?? 0) >= (data.frames?.length ?? 0)) throw new Error("스프라이트 프레임 번호를 확인하세요. " + value.spriteName);
  return data;
}

function textureWarnings(ctx,submeshes) {
  const warnings = new Set();
  const checked = new Set();
  for (const value of submeshes) {
    if (!value.spriteName) continue;
    const sprite = mappedSprite(ctx,value);
    if (!sprite.For3D && value.texRepeat) warnings.add(value.spriteName + " · Separate Texture Page가 꺼져 있습니다.");
    const index = value.subimg ?? 0;
    const key = value.spriteName+"["+index+"]";
    if (checked.has(key)) continue;
    checked.add(key);
    const issue = textureIssue(ctx,sprite,index);
    if (issue) throw Object.assign(Error(issue+" · "+key+" · 픽셀을 확인한 뒤 연결하세요. 새 빈 프레임은 sprite_fill_empty로 채울 수 있습니다."),{textureIssue:issue});
  }
  return [...warnings];
}

function existingBinary(ctx,name) {
  const file = projectFile(ctx,binaryPath(name));
  if (!fs.existsSync(file)) throw new Error("먼저 3D Models에서 임포트 원본을 컴파일하세요.");
  return fs.readFileSync(file);
}

async function compile(ctx,model,limit) {
  const {name} = model;
  const uv={};
  let buffer;
  if (model.mode === "import") {
    // Keep the editor-imported vertex bytes. Never regenerate them without the original loader.
    const row = (await list(ctx)).find(item => item.name === name);
    if (row?.state !== "built") throw new Error("임포트 설정을 먼저 3D Models에서 컴파일하세요.");
    const decoded = decodeGmvb(existingBinary(ctx,name));
    decoded.submeshes.forEach((sm,i) => {
      const entry = model.materials["mesh"+i];
      if (entry) Object.assign(sm,{spriteName:entry.spriteName??"",subimg:entry.subimg??0,texRepeat:!!entry.texRepeat});
    });
    buffer = encodeGmvb(decoded);
  } else buffer = compileBlocks(model,uv);
  const report = inspect(buffer,limit);
  const warnings = textureWarnings(ctx,report.submeshes);
  warnings.push(...(uv.tiledCurves?.warnings ?? []));
  if (!report.budget.withinBudget) warnings.push("삼각형 목표 수를 초과했습니다.");
  await save(ctx,model);
  await ctx.crud("POST /local/models3d/:name/compile",name,Buffer.from(buffer));
  const verified = inspect(existingBinary(ctx,name),limit);
  ctx.refresh([modelPath(name),binaryPath(name)]);
  return {name,path:binaryPath(name),...verified,...uv,warnings};
}

export const model3dTools = [
  tool("model3d_preview","컴파일한 GMVB의 정면·위·사선 형상과 윤곽(# 내부, + 경계, . 배경) 검사. 텍스처 제외.",{name},null,async (ctx,{name})=>{
    const row=(await list(ctx)).find(m=>m.name===name);
    if (row?.state!=="built") throw Error("최신 모델을 먼저 컴파일하세요.");
    return renderModel(existingBinary(ctx,name),(await runtime(ctx)).upAxis);
  }),
  tool("model3d_ensure_runtime","두 GMA 스크립트, 프롭과 카메라 확인 및 안전한 설치·갱신. 사용자 수정은 보호.",{},
    () => templates.map(t => t.dir),async ctx => {
      const status = await runtime(ctx);
      if (!status.resources.every(r => r.current)) await ctx.crud("POST /local/models3d/install-runtime",undefined,{includeCamera:true,overwrite:false});
      return runtime(ctx);
    }),
  tool("model3d_list","편집 원본·빌드·등록 상태와 GM 바운딩 박스 목록.",{},null,list),
  tool("model3d_get","파츠, 슬롯, 정점·삼각형 수와 GM 바운딩 박스. partName으로 공유 정점·면 중심·법선·모서리 조회. offset은 0부터.",{
    name,partName:partName.optional(),offset:uint.optional()
  },null,async (ctx,{name,partName,offset=0}) => {
    const model = await load(ctx,name);
    const uv={};
    const stats = model.mode === "block" ? inspect(compileBlocks(model,uv)) :
      fs.existsSync(projectFile(ctx,binaryPath(name))) ? inspect(existingBinary(ctx,name)) : {state:"uncompiled"};
    Object.assign(stats,uv);
    if (partName) {
      const item = getPart(model,partName);
      return {name,partName,...describePart(item,offset,128,true),...stats};
    }
    return {name,mode:model.mode,materials:model.materials,...stats,partCount:model.parts.length,
      parts:model.parts.slice(offset,offset+100).map(({editableMesh,...p})=>({...p,editable:!!editableMesh}))};
  }),
  tool("model3d_create_block_model","GM 단위로 블록 파츠 생성. 공은 Sphere, 지름을 세 축에 동일하게 지정. Sphere segments는 4~64, 4의 배수 권장. 프로젝트 높이 축 기준으로 width는 X, height는 높이, depth는 앞뒤, 회전은 도. 기존 모델에는 append=true로 추가.",{
    name,parts:z.array(part).min(1).max(500),append:z.boolean().optional()
  },writes,async (ctx,{name,parts,append}) => {
    const model = await load(ctx,name,true);
    blockOnly(model);
    if (model.parts.length && !append) throw new Error("기존 파츠가 있습니다. 추가하려면 append를 지정하세요.");
    const {upAxis}=await runtime(ctx);
    for (const p of parts) {
      if (model.parts.some(v=>v.name===p.name)) throw new Error("중복된 파츠 이름입니다. " + p.name);
      model.parts.push({...newPart(p.type,model.parts.length,upAxis),...p});
    }
    const report = inspect(compileBlocks(model));
    await save(ctx,model);
    return {name,...report,partCount:model.parts.length,firstPart:describePart(getPart(model,parts[0].name),0,12)};
  }),
  tool("model3d_create_editable_mesh","GM 로컬 좌표로 삼각형·사각형 메시 파츠 생성 또는 추가. 면 인덱스는 0부터. 닫힌 메시는 외향 정렬, 열린 메시는 첫 면 기준.",{
    name,partName,...common,vertices:z.array(vec).min(3).max(8192),
    faces:z.array(z.strictObject({indices:z.array(uint).min(3).max(4),materialSlot:slot.optional()})).min(1).max(8192)
  },writes,async (ctx,{name,partName,vertices,faces,...settings}) => {
    const model = await load(ctx,name,true);
    blockOnly(model);
    if (model.parts.some(p=>p.name===partName)) throw new Error("중복된 파츠 이름입니다.");
    const {mesh,flipped,openShells} = orientedMesh({vertices,faces:faces.map(f=>({materialSlot:settings.materialSlot??0,...f}))});
    const size = [0,1,2].map(i => {
      const values = vertices.map(v=>v[i]);
      return Math.max(...values) - Math.min(...values) || 1;
    });
    const {upAxis}=await runtime(ctx);
    const item = {...newPart("Box",0,upAxis),name:partName,width:size[0],height:size[upAxis==="+Z"?2:1],depth:size[upAxis==="+Z"?1:2],...settings,editableMesh:mesh};
    model.parts.push(item);
    inspect(compileBlocks(model));
    await save(ctx,model);
    return {name,partName,flipped,openShells,...describePart(item)};
  }),
  tool("model3d_mesh_ops","순차 편집. 각 연산 결과의 면·모서리 인덱스로 다음 연산. 프로젝트의 높이 축 방향이 윗면. 기본 돌출은 평균 법선, 이동·회전(도)·배율은 GM 축, 피벗은 선택 중심.",{
    name,partName,operations:z.array(operation).min(1).max(24)
  },writes,async (ctx,{name,partName,operations}) => {
    const model = await load(ctx,name);
    blockOnly(model);
    const reports = operate(getPart(model,partName),operations,ctx.signal);
    inspect(compileBlocks(model));
    await save(ctx,model);
    return {name,partName,operations:reports};
  }),
  tool("model3d_assign_textures","슬롯 번호별 스프라이트와 프레임 매핑. 반복 시 Separate Texture Page 경고 또는 자동 활성화.",{
    name,autoEnableSeparateTexturePage:z.boolean().optional(),mappings:z.array(z.strictObject({
      materialSlot:slot,spriteName:identifier,subimg:slot.optional(),texRepeat:z.boolean().optional()
    })).min(1).max(128)
  },args => [...writes(args),...args.autoEnableSeparateTexturePage ? args.mappings.map(m=>`sprites/${m.spriteName}/${m.spriteName}.yy`) : []],
  async (ctx,{name,mappings,autoEnableSeparateTexturePage}) => {
    const model = await load(ctx,name);
    const imported = model.mode === "import";
    const slots = imported ? decodeGmvb(existingBinary(ctx,name)).submeshes.map((_,i)=>"mesh"+i) :
      inspect(compileBlocks(model)).submeshes.map(sm=>"slot"+sm.name.slice(5));
    for (const {materialSlot,spriteName,subimg=0,texRepeat} of mappings) {
      const key = (imported ? "mesh" : "slot")+materialSlot;
      if (!slots.includes(key)) throw new Error("존재하지 않는 슬롯입니다. " + key);
      const users = model.parts.filter(p=>p.editableMesh ? p.editableMesh.faces.some(f=>f.materialSlot===materialSlot) : p.materialSlot===materialSlot);
      const repeat = texRepeat ?? model.materials[key]?.texRepeat ?? users.some(p=>p.texRepeat);
      if (!mappedSprite(ctx,{spriteName,subimg}).For3D && repeat && autoEnableSeparateTexturePage) {
        await ctx.crud("PATCH /local/sprites/:name",spriteName,{For3D:true});
      }
      model.materials[key] = {spriteName,subimg,texRepeat:repeat};
      if (texRepeat != null) for (const p of users) p.texRepeat = texRepeat;
    }
    if (imported) return compile(ctx,model);
    const warnings = textureWarnings(ctx,inspect(compileBlocks(model)).submeshes);
    await save(ctx,model);
    return {name,materials:model.materials,warnings};
  }),
  tool("model3d_compile_and_inspect","편집 원본 저장, 반복 구체·원통 측면 UV 연속성 검사, GMVB 컴파일과 Included Files 등록 후 디코딩 검사. triangleBudget은 프로젝트 목표값이며 기본 5000.",{
    name,triangleBudget:uint.min(1).optional()
  },writes,async (ctx,{name,triangleBudget}) => compile(ctx,await load(ctx,name),triangleBudget))
];
