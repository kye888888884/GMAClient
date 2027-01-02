import type { GmlRuntime, Layer } from './runtime.ts'
import type { GmRoom, RoomLayer } from './resources.ts'
import type { RoomScene } from './scene.ts'
import { mergeMap } from './tiles.ts'
import { roomEffect } from '../render/effects.ts'
import { roomInstancePath, roomPath } from './paths.ts'

export class RestartRequired extends Error {}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
const basic=(l:RoomLayer)=>['GMRInstanceLayer','GMRTileLayer','GMRAssetLayer'].includes(l.resourceType)
const nonSprites=(l:RoomLayer)=>l.assets?.filter(a=>!a.spriteId)??[]

// Diff against the previous disk page, never against current game positions.
// An absent instance may have died or turned into a different object in play.
export function planRoomEdit(rt:GmlRuntime,next:GmRoom,scene:RoomScene) {
  const old=rt.room
  const previous=new Map(old.scene!.map(l=>[l.name,l]))
  const layers=new Map(next.scene!.map(l=>[l.name,l]))
  const before=new Map(old.instances.map(p=>[p.name,p]))
  const after=new Map(next.instances.map(p=>[p.name,p]))
  if (old.width!==next.width || old.height!==next.height || !same(old.view,next.view) || !same(old.output,next.output))
    throw new RestartRequired('룸 크기 또는 카메라 변경')
  for (const l of old.scene!) {
    const n=layers.get(l.name)
    if (!n && (!basic(l) || nonSprites(l).length)) throw new RestartRequired('레이어 삭제')
  }
  for (const l of next.scene!) {
    const prev=previous.get(l.name)
    if (!prev && (!basic(l) || rt.layer(l.name))) throw new RestartRequired('레이어 추가')
    if (prev && (prev.resourceType!==l.resourceType || !rt.layer(l.name))) throw new RestartRequired('레이어 종류 변경')
    if (!same(prev ? nonSprites(prev):[],nonSprites(l)) ||
        (l.resourceType!=='GMREffectLayer' && (!same(prev?.properties,l.properties) || prev?.effectType!==l.effectType)) ||
        prev?.pathId?.name!==l.pathId?.name)
      throw new RestartRequired('시퀀스 또는 효과 변경')
  }
  const sources:{path:string;text:string}[]=[]
  const change=(path:string,a?:string,b?:string)=>{
    if (a===b) return
    if (/#macro|\b(?:enum|static)\b/.test((a??'')+'\n'+(b??''))) throw new RestartRequired('초기화 선언 변경')
    sources.push({path,text:b??''})
  }
  change(roomPath(next.name),old.code,next.code)
  for (const p of next.instances) {
    const prior=before.get(p.name)
    if (!layers.has(p.layer) || rt.id(p.objectId.name)<0) throw new RestartRequired('배치 리소스 변경')
    if (prior && !same(prior.properties,p.properties)) throw new RestartRequired('인스턴스 초기 속성 변경')
    change(roomInstancePath(next.name,p.name),prior?.code,p.code)
  }
  return {sources,apply(){
    rt.vm.resetBudget()
    for (const l of next.scene!) {
      const prev=previous.get(l.name)
      const layer:Layer=rt.layer(l.name)??rt.addLayer(l.depth,l.name)
      if (prev?.depth!==l.depth) {
        layer.depth=l.depth
        for (const i of rt.state.instances.values()) if (i.fields.layer===layer.id) i.fields.depth=l.depth
      }
      if (!prev || prev.visible!==l.visible) layer.visible=l.visible!==false
      if (l.resourceType==='GMREffectLayer') {
        layer.effect=roomEffect(l)
        layer.effectEnabled=l.effectEnabled!==false
      }
      for (const key of ['x','y','hspeed','vspeed'] as const)
        if (prev?.[key]!==l[key]) layer[key]=l[key]??0
      if (prev?.map || l.map) {
        layer.map=mergeMap(prev?.map,layer.map,l.map)
        layer.tileset=rt.id(l.tilesetId?.name)
      }
      if (layer.background && prev) {
        const bg=layer.background
        if (prev.spriteId?.name!==l.spriteId?.name) bg.sprite=rt.id(l.spriteId?.name)
        if (prev.colour!==l.colour) bg.colour=l.colour??0xffffffff
        for (const key of ['htiled','vtiled','stretch'] as const) if (prev[key]!==l[key]) bg[key]=!!l[key]
      }
      if (prev?.assets || l.assets) scene.patchSprites(layer,prev?.assets,l.assets)
    }
    for (const i of Array.from(rt.state.instances.values())) {
      if (!i.placement || i.destroyed) continue
      const a=before.get(i.placement), b=after.get(i.placement)
      if (!a) continue
      if (!b || a.objectId.name!==b.objectId.name) {
        rt.destroy(i,false)
        continue
      }
      if (a.layer!==b.layer) rt.writeField(i,'layer',b.layer)
      if (a.layer!==b.layer || i.drawOrder <= 0) i.drawOrder = -(b.layerOrder ?? 0)
      for (const key of ['x','y'] as const) if (a[key]!==b[key]) {
        rt.writeField(i,key,b[key])
        rt.writeField(i,key+'start',b[key])
        rt.writeField(i,key+'previous',b[key])
      }
      if (a.scaleX!==b.scaleX) rt.writeField(i,'image_xscale',b.scaleX??1)
      if (a.scaleY!==b.scaleY) rt.writeField(i,'image_yscale',b.scaleY??1)
      if (a.rotation!==b.rotation) rt.writeField(i,'image_angle',b.rotation??0)
      if (a.imageIndex!==b.imageIndex) rt.writeField(i,'image_index',b.imageIndex??0)
      if (a.imageSpeed!==b.imageSpeed) rt.writeField(i,'image_speed',b.imageSpeed??1)
      if (a.colour!==b.colour) {
        const c=b.colour??0xffffffff
        i.fields.image_blend=c&0xffffff; i.fields.image_alpha=(c>>>24)/255
      }
    }
    for (const l of old.scene!) if (!layers.has(l.name)) {
      const layer=rt.layer(l.name)
      if (!layer) continue
      scene.patchSprites(layer,l.assets,[])
      // A script may still own objects on a deleted authored layer.
      if (Array.from(rt.state.instances.values()).some(i=>!i.destroyed && i.fields.layer===layer.id) || layer.elements?.length)
        layer.map=undefined
      else rt.state.layers=rt.state.layers.filter(item=>item!==layer)
    }
    for (const name of before.keys()) if (!after.has(name)) rt.state.placementIds.delete(name)
    const added=next.instances.filter(b=>before.get(b.name)?.objectId.name!==b.objectId.name)
    for (const b of added) rt.reservePlacement(b.name)
    for (const b of added) rt.spawnPlacement(b,rt.layer(b.layer)!)
  }}
}
