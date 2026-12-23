import fs from "node:fs";
import { z } from "zod";
import { cacheRelative } from "../projectCache.js";
import { inspectPixels, solidPng } from "../spriteIntegrity.js";
import { projectFile } from "./transaction.js";
import { identifier, tool } from "./registry.js";
import { dataOf, targets, uint } from "./resources.js";

const frame = { name:identifier, subimg:uint.optional() };

function image(ctx,sprite,index,layer) {
  const id = sprite.frames?.[index]?.name;
  if (!Number.isInteger(index) || index < 0 || !id || !/^[A-Za-z0-9_-]+$/.test(id) ||
      (layer && !/^[A-Za-z0-9_-]+$/.test(layer))) throw Error("프레임 번호와 레이어 ID를 확인하세요.");
  const file = layer ? "layers/"+id+"/"+layer : id;
  return inspectPixels(projectFile(ctx,"sprites/"+sprite.name+"/"+file+".png"),sprite);
}

export function textureIssue(ctx,sprite,index) {
  try {
    if (!image(ctx,sprite,index).visiblePixels) return "FULLY_TRANSPARENT_TEXTURE";
  } catch { return "INVALID_TEXTURE_FRAME"; }
}

export const pixelTools = [
  tool("sprite_inspect_pixels","저장된 PNG의 크기와 불투명·반투명 픽셀 수를 검사한다. subimg는 기본 0.",frame,null,
    (ctx,{name,subimg=0}) => ({name,subimg,...image(ctx,dataOf(ctx,"sprites",name),subimg)})),
  tool("sprite_fill_empty","완전히 투명한 단일 레이어 프레임만 #RRGGBB 단색으로 채운다. 기존 그림과 레이어는 보호한다.",{
    ...frame, color:z.string().regex(/^#[0-9a-fA-F]{6}$/)
  },({name},ctx)=>[...targets("sprites",name),...ctx.referencedTilesets(name)],
  async (ctx,{name,subimg=0,color})=>{
    const sprite = dataOf(ctx,"sprites",name);
    const layer = sprite.layers?.[0];
    if (sprite.type !== 0 || sprite.layers?.length !== 1 || !layer?.name || layer.isLocked ||
        layer.visible === false || layer.opacity !== 100 || layer.blendMode !== 0 ||
        fs.existsSync(projectFile(ctx,cacheRelative("sprite_layers")+"/"+name+"/layers.json"))) {
      throw Error("기본 레이어 하나만 있는 비트맵에서 사용할 수 있습니다. 레이어 편집 내용을 보존했습니다.");
    }
    const {width,height,visiblePixels} = image(ctx,sprite,subimg);
    if (visiblePixels || image(ctx,sprite,subimg,layer.name).visiblePixels) throw Error("기존 픽셀을 덮어쓸 수 없습니다.");
    const base64 = solidPng(width,height,color).toString("base64");
    await ctx.crud("PUT /local/sprites/:name/frames",name,{
      frames:[{index:subimg,frameId:sprite.frames[subimg].name,base64}]
    });
    const saved = image(ctx,sprite,subimg);
    if (saved.visiblePixels !== saved.totalPixels || image(ctx,sprite,subimg,layer.name).visiblePixels !== saved.totalPixels) {
      throw Error("텍스처 저장 검증에 실패했습니다.");
    }
    return {name,subimg,color,...saved};
  })
];
