import { randomUUID } from "node:crypto";
import { z } from "zod";
import { decodeTileLayer } from "../tileCodec.js";
import { modelName } from "../models3d/model.js";
import { createGraphic, createRoomLayer } from "../../src/shared/roomLayers.js";
import { CAMERA, PROP, patchSpatial, valuesOf } from "../../src/components/room3d/instances.js";
import { identifier, tool } from "./registry.js";
import { colour, dataOf, ensure, num, optional, ref, targets, uint, update, upsert } from "./resources.js";

const layerTypes = { Instance:"GMRInstanceLayer", Tile:"GMRTileLayer", Background:"GMRBackgroundLayer",
  Path:"GMRPathLayer", Asset:"GMRAssetLayer", Effect:"GMREffectLayer", "3D":"GMRInstanceLayer" };
const roomName = identifier;
const layerName = z.string().min(1).max(128);
const meta = (ctx,name) => ctx.crud("GET /local/rooms/:name/meta3d",name);
const writes = args => targets("rooms",args.roomName);
const position = { x:num, y:num, ...optional("scaleX scaleY rotation") };
const instance = {roomName,layerName, ...position, instanceName:identifier.optional().describe("기존 이름 지정 시 위치와 설정 갱신")};

async function save(ctx,name,layers,spatial,floorPlane) {
  await update(ctx,"rooms",name,{layers});
  if (spatial) {
    const current = await meta(ctx,name);
    await ctx.crud("PUT /local/rooms/:name/meta3d",name,{...current,
      floorPlane:floorPlane ?? current.floorPlane,layer3dNames:[...new Set([...current.layer3dNames,spatial])]});
  }
}

function findLayer(room, name, type, create = false) {
  const current = room.layers.filter(l => l.name === name);
  if (current.length === 1 && current[0].resourceType === type) return current[0];
  if (!create || current.length) throw new Error("레이어 이름과 종류를 확인하세요. " + name);
  const layer = createRoomLayer(type,name);
  layer.depth = Math.min(0,...room.layers.map(layer => Number(layer.depth) || 0)) - 100;
  room.layers.unshift(layer);
  return layer;
}

async function editLayer(ctx, args) {
  const { roomName:name, layerName, type, asset, spriteName, pathName, tilesetName, tiles, floorPlane,
    properties, effectType, ...common } = args;
  const room = await ensure(ctx,"rooms",{name});
  const layer = findLayer(room,layerName,layerTypes[type],true);
  const check = (value,expected) => {
    if (value !== undefined && type !== expected) throw new Error(expected + " 레이어 속성입니다.");
  };
  for (const field of [spriteName,common.htiled,common.vtiled,common.stretch]) check(field,"Background");
  check(pathName,"Path");
  check(tilesetName,"Tile");
  check(tiles,"Tile");
  check(asset,"Asset");
  check(floorPlane,"3D");
  check(properties,"Effect");
  check(effectType,"Effect");
  if (common.colour != null && !["Background","Path"].includes(type)) throw new Error("색상을 지원하지 않는 레이어입니다.");
  if ((common.x != null || common.y != null) && !["Background","Tile"].includes(type)) throw new Error("레이어 위치를 지원하지 않습니다.");
  Object.assign(layer, common);
  if (spriteName !== undefined) layer.spriteId = ref(ctx,"sprites",spriteName);
  if (pathName !== undefined) layer.pathId = ref(ctx,"paths",pathName);
  if (tilesetName !== undefined) layer.tilesetId = ref(ctx,"tilesets",tilesetName);
  if (tiles) {
    if (!layer.tilesetId || tiles.width * tiles.height !== tiles.data.length) throw new Error("타일셋과 셀 개수를 확인하세요.");
    layer.tiles = tiles;
  } else if (type === "Tile") layer.tiles = decodeTileLayer(layer.tiles);
  if (effectType !== undefined) layer.effectType = effectType;
  if (properties) layer.properties = properties.map(p => ({...p,value:String(p.value)}));
  if (asset) {
    const {name:assetName, type:dir, id, ...pose} = asset;
    ref(ctx,dir,assetName);
    const key = id ?? "graphic_" + randomUUID().slice(0,8);
    const old = layer.assets.find(a => a.name === key);
    const graphic = createGraphic(key,asset,pose.x,pose.y);
    if (old && old.resourceType !== graphic.resourceType) throw new Error("에셋 종류 충돌");
    if (old) Object.assign(old, pose, dir === "sprites" ? {spriteId:graphic.spriteId} : {sequenceId:graphic.sequenceId});
    else layer.assets.push({...graphic,...pose});
  }
  await save(ctx,name,room.layers,type === "3D" && layerName,floorPlane);
  return {roomName:name,layerName,type,depth:layer.depth};
}

async function place(ctx, {roomName:name,layerName,instanceName,objectName,...values}, spatial) {
  const room = dataOf(ctx,"rooms",name);
  const objectId = ref(ctx,"objects",objectName);
  const layer = findLayer(room,layerName,"GMRInstanceLayer");
  const key = instanceName ?? "inst_" + randomUUID().slice(0,8).toUpperCase();
  const old = layer.instances.find(i => i.name === key);
  if ((old && old.objectId?.name !== objectName) || room.layers.some(l => l !== layer && l.instances?.some(i => i.name === key))) {
    throw new Error("다른 인스턴스와 이름이 겹칩니다.");
  }
  let item = old ?? { name:key, objectId };
  if (spatial) {
    if (objectName === PROP) {
      modelName(values.model);
      const { models } = await ctx.crud("GET /local/models3d");
      if (!models.some(m => m.name === values.model && m.registered && m.state === "built")) {
        throw new Error("먼저 모델을 컴파일하세요. " + values.model);
      }
    }
    const zUp = (await meta(ctx,name)).upAxis==="+Z";
    const settings = {...valuesOf(item,zUp),...values};
    if (objectName === CAMERA && settings.znear >= settings.zfar) throw new Error("znear는 zfar보다 작아야 합니다.");
    const defs = dataOf(ctx,"objects",objectName).properties;
    for (const field of Object.keys(valuesOf(item))) {
      if (!defs.some(p => p.name === field)) throw new Error("model3d_ensure_runtime으로 런타임 업데이트가 필요합니다.");
    }
    item = patchSpatial(item,settings,!old,zUp);
  } else item = {...item,...values};
  if (old) layer.instances[layer.instances.indexOf(old)] = item;
  else layer.instances.push(item);
  await save(ctx,name,room.layers,spatial && layerName);
  return {roomName:name,layerName,instanceName:key,objectName,...values};
}

export const roomTools = [
  tool("room_inspect","룸 설정, 레이어, 인스턴스와 3D 속성 조회. layerName으로 상세 조회.",{
    roomName, layerName:layerName.optional()
  },null,async (ctx,{roomName,layerName}) => {
    const {roomSettings,layers,creationCodeFile} = dataOf(ctx,"rooms",roomName);
    return {roomSettings,creationCodeFile,meta3d:await meta(ctx,roomName),layers:layerName ? layers.filter(l => l.name === layerName)
      : layers.map(l => ({name:l.name,type:l.resourceType,depth:l.depth,visible:l.visible,count:l.instances?.length ?? l.assets?.length,
        objectNames:[...new Set(l.instances?.map(i => i.objectId?.name))],effect:l.effectType,tileset:l.tilesetId?.name}))};
  }),
  upsert("rooms","room_upsert","룸 생성 또는 크기·유지 설정과 룸 생성 코드 변경.",{
    ...optional("width height",uint.min(1)),persistent:z.boolean().optional(),creationCode:z.string().optional()
  },async (ctx,name,{creationCode,...roomSettings}) => {
    if (Object.keys(roomSettings).length) await update(ctx,"rooms",name,{roomSettings});
    if (creationCode != null) await ctx.crud("PUT /local/rooms/:name/creation-code",name,{code:creationCode});
  }),
  tool("room_upsert_layer","레이어를 생성하거나 이름으로 수정. 없는 룸은 생성. 3D는 표준 인스턴스 레이어와 별도 메타데이터. 타일은 행 우선.",{
    roomName,layerName,type:z.enum(Object.keys(layerTypes)),...optional("x y depth"),colour:colour.optional(),
    ...optional("visible htiled vtiled stretch effectEnabled",z.boolean()),floorPlane:z.enum(["XZ","XY"]).optional(),
    ...optional("spriteName pathName tilesetName",identifier.nullable()),
    tiles:z.strictObject({width:uint,height:uint,data:z.array(colour).max(65536)}).optional(),
    asset:z.strictObject({id:identifier.optional(),name:identifier,type:z.enum(["sprites","sequences"]),...position}).optional(),
    effectType:z.string().nullable().optional(),properties:z.array(z.strictObject({
      name:z.string(),type:uint.max(2),value:z.union([num,z.string()])
    })).optional()
  },writes,editLayer),
  tool("room_place_instance","기존 인스턴스 레이어에 오브젝트 배치 또는 이동.",{
    ...instance,objectName:identifier
  },writes,(ctx,args)=>place(ctx,args,false)),
  tool("room_place_3d_prop","컴파일한 모델 프롭 배치. room_inspect의 meta3d.upAxis가 높이 축. rotation은 Z축.",{
    ...instance,model:z.string(),...optional("z rotX rotY scaleZ"),collider:z.enum(["none","aabb","mesh"]).optional()
  },writes,(ctx,args)=>place(ctx,{...args,objectName:PROP},true)),
  tool("room_place_3d_camera","3D 카메라 배치. yaw 0은 +Z 위일 때 -Y, -Y 위일 때 -Z, 각도는 도 단위.",{
    ...instance,...optional("z yaw pitch"),fov:num.positive().lt(180).optional(),...optional("znear zfar",num.positive()),
    ...optional("autoApply useSurface",z.boolean())
  },writes,(ctx,args)=>place(ctx,{...args,objectName:CAMERA},true))
];
