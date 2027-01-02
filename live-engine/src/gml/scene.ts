import type { GmlRuntime, Layer } from './runtime.ts'
import type { RoomLayer } from './resources.ts'
import type { Registry } from './builtins.ts'
import { drawPath } from './motion.ts'
import { drawMap } from './tiles.ts'
import { evaluateSequence, releaseClips, type Element } from './sequences.ts'
import { roomEffect } from '../render/effects.ts'
import { SEQUENCE } from './geometry.ts'
import { int, num, truth, type Value } from './values.ts'

export class RoomScene {
  private rt:GmlRuntime
  private get elements() { return this.rt.state.elements??=new Map<number,Element>() }
  constructor(rt:GmlRuntime) { this.rt=rt }
  clear() {
    const previous=this.elements
    this.rt.state.elements=new Map()
    for (const el of previous.values()) releaseClips(this.rt,el)
  }
  private add(layer:Layer,name:string,sequence:boolean,asset:number,x:number,y:number) {
    if (this.elements.size>=16384) throw new Error('에셋 레이어 요소 한도를 초과했습니다.')
    const el:Element={id:this.rt.state.elementSerial++,name,sequence,asset,x,y,sx:1,sy:1,angle:0,colour:0xffffff,
      alpha:1,head:0,speed:1,direction:1,paused:false,finished:false}
    this.elements.set(el.id,el)
    layer.elements??=[]
    layer.elements.push(el)
    return el
  }
  setup() {
    const rt=this.rt, s=rt.state, view=rt.room.view
    s.viewX=view?.x??0; s.viewY=view?.y??0
    s.viewWidth=view?.width??rt.config.width; s.viewHeight=view?.height??rt.config.height
    s.layers=rt.room.scene!.map((l,i)=>{
      const layer:Layer={name:l.name,id:i+1,depth:l.depth,visible:l.visible!==false,x:l.x??0,y:l.y??0,
        hspeed:l.hspeed??0,vspeed:l.vspeed??0}
      if (l.resourceType==='GMRBackgroundLayer') {
        layer.background={sprite:rt.id(l.spriteId?.name),htiled:!!l.htiled,vtiled:!!l.vtiled,stretch:!!l.stretch,
          colour:l.colour??(l.spriteId?0xffffffff:0xff000000),frame:0,
          speed:l.userdefinedAnimFPS ? (l.animationFPS??0)/(l.animationSpeedType===1?1:rt.config.fps) : undefined}
      }
      if (l.map) { layer.map=l.map; layer.tileset=rt.id(l.tilesetId?.name) }
      if (l.pathId) { layer.path=rt.id(l.pathId.name); layer.colour=l.colour??0xff0000ff }
      if (l.effectType && l.effectType!=='none') {
        if (l.resourceType==='GMREffectLayer') layer.effect=roomEffect(l)
        layer.effectEnabled=l.effectEnabled!==false
        if (!layer.effect && layer.effectEnabled) rt.log(l.name+' · 지원하지 않는 레이어 효과 '+l.effectType)
      }
      for (const a of l.assets??[]) this.place(layer,a)
      return layer
    })
  }
  private place(layer:Layer,a:NonNullable<RoomLayer['assets']>[number]) {
    if (a.ignore || !(a.sequenceId || a.spriteId)) return
    const asset=this.rt.id((a.sequenceId??a.spriteId)?.name)
    if (asset<0) { this.rt.log(layer.name+' · 에셋을 찾을 수 없습니다. '+a.name); return }
    const el=this.add(layer,a.name,!!a.sequenceId,asset,a.x,a.y)
    const colour=a.colour??0xffffffff
    el.sx=a.scaleX??1; el.sy=a.scaleY??1; el.angle=a.rotation??0
    el.colour=colour&0xffffff; el.alpha=(colour>>>24)/255
    el.head=a.headPosition??0; el.speed=a.animationSpeed??1
  }
  patchSprites(layer:Layer,before:RoomLayer['assets'],after:RoomLayer['assets']) {
    const old=new Map(before?.filter(a=>a.spriteId && !a.ignore).map(a=>[a.name,a]))
    const next=new Map(after?.filter(a=>a.spriteId && !a.ignore).map(a=>[a.name,a]))
    // Runtime-created elements and sequence playheads are not disk placements.
    layer.elements=layer.elements?.filter(el=>{
      if (el.sequence || !old.has(el.name)) return true
      const a=next.get(el.name)
      if (!a) { this.elements.delete(el.id); return false }
      const prev=old.get(el.name)!
      if (prev.spriteId?.name!==a.spriteId?.name) el.asset=this.rt.id(a.spriteId?.name)
      if (prev.x!==a.x) el.x=a.x
      if (prev.y!==a.y) el.y=a.y
      if (prev.scaleX!==a.scaleX) el.sx=a.scaleX??1
      if (prev.scaleY!==a.scaleY) el.sy=a.scaleY??1
      if (prev.rotation!==a.rotation) el.angle=a.rotation??0
      if (prev.headPosition!==a.headPosition) el.head=a.headPosition??0
      if (prev.animationSpeed!==a.animationSpeed) el.speed=a.animationSpeed??1
      if (prev.colour!==a.colour) {
        const colour=a.colour??0xffffffff
        el.colour=colour&0xffffff; el.alpha=(colour>>>24)/255
      }
      return true
    })
    for (const a of next.values()) if (!old.has(a.name)) this.place(layer,a)
  }
  step(advance:boolean) {
    const rt=this.rt
    for (const layer of rt.state.layers) {
      if (advance) {
        if (layer.hspeed) layer.x=(layer.x??0)+layer.hspeed
        if (layer.vspeed) layer.y=(layer.y??0)+layer.vspeed
        const bg=layer.background
        if (bg && bg.sprite>=0) bg.frame=(bg.frame??0)+(bg.speed??rt.draw.spriteInfo(bg.sprite)?.speed??0)
      }
      if (!layer.elements) continue
      for (const e of layer.elements) {
        rt.vm.spend()
        if (e.sequence) evaluateSequence(rt,layer,e,advance)
        else if (advance) e.head+=e.speed*(rt.draw.spriteInfo(e.asset)?.speed??0)
      }
    }
  }
  draw(layer:Layer) {
    const rt=this.rt
    if (!rt.draw.active) return
    if (layer.background) rt.draw.background(layer)
    if (layer.map) drawMap(rt,layer,layer.map)
    if (layer.path!=null && layer.path>=0) {
      const c=layer.colour!
      drawPath(rt,layer.path,layer.x??0,layer.y??0,true,c&0xffffff,(c>>>24)/255)
    }
    if (layer.elements) for (const el of layer.elements) {
      if (el.sequence) {
        if (el.graphics) for (const g of el.graphics) rt.draw.transformed(g.id,g.frame,g.transform)
      } else rt.draw.sprite(el.asset,el.head,el.x+(layer.x??0),el.y+(layer.y??0),el.sx,el.sy,el.angle,el.colour,el.alpha)
    }
    if (layer.effect && layer.effectEnabled) {
      rt.vm.spend(25000+Math.ceil(rt.state.outputWidth*rt.state.outputHeight/64))
      rt.draw.effect(layer.effect)
    }
  }
  builtins():Registry {
    const rt=this.rt
    const layer=(id:Value)=>{
      const l=rt.layer(id)
      if (!l) throw new Error('레이어를 찾을 수 없습니다. '+id)
      return l
    }
    const item=(id:Value)=>{
      const el=this.elements.get(int(id))
      if (!el) throw new Error('레이어 요소를 찾을 수 없습니다. '+id)
      return el
    }
    const find=(a:Value[],seq:boolean)=>layer(a[0]).elements?.find(e=>e.sequence===seq && e.name===a[1])?.id??-1
    const create=(a:Value[],seq:boolean)=>{
      const asset=int(a[3])
      if (seq?!rt.assets.sequences?.[asset-SEQUENCE]:!rt.draw.spriteInfo(asset)) throw new Error('레이어 리소스를 찾을 수 없습니다.')
      return this.add(layer(a[0]),'',seq,asset,num(a[1]),num(a[2])).id
    }
    const destroy=(a:Value[])=>{
      const el=item(a[0])
      this.elements.delete(el.id)
      for (const l of rt.state.layers) if (l.elements?.includes(el)) l.elements=l.elements.filter(e=>e!==el)
      releaseClips(rt,el)
      return undefined
    }
    const set=(field:'x'|'y'|'sx'|'sy'|'angle'|'speed'|'head'|'alpha'|'colour')=>(a:Value[])=>{
      const el=item(a[0])
      el[field]=num(a[1])
      if (field==='head') el.finished=false
      return undefined
    }
    const sequence=(v:Value)=>rt.assets.sequences?.[int(v)-SEQUENCE]
    return {
      layer_hspeed:a=>{layer(a[0]).hspeed=num(a[1]);return undefined},
      layer_vspeed:a=>{layer(a[0]).vspeed=num(a[1]);return undefined},
      layer_get_hspeed:a=>layer(a[0]).hspeed??0, layer_get_vspeed:a=>layer(a[0]).vspeed??0,
      layer_enable_fx:a=>{layer(a[0]).effectEnabled=truth(a[1]);return undefined},
      layer_fx_is_enabled:a=>Number(!!layer(a[0]).effectEnabled),
      layer_sprite_get_id:a=>find(a,false), layer_sequence_get_id:a=>find(a,true),
      layer_sprite_create:a=>create(a,false), layer_sequence_create:a=>create(a,true),
      layer_sprite_destroy:destroy, layer_sequence_destroy:destroy,
      layer_sprite_exists:a=>Number(layer(a[0]).elements?.some(e=>!e.sequence && e.id===a[1])??false),
      layer_sprite_get_sprite:a=>item(a[0]).asset,
      layer_sprite_get_x:a=>item(a[0]).x, layer_sprite_get_y:a=>item(a[0]).y,
      layer_sprite_get_xscale:a=>item(a[0]).sx, layer_sprite_get_yscale:a=>item(a[0]).sy,
      layer_sprite_get_angle:a=>item(a[0]).angle, layer_sprite_get_alpha:a=>item(a[0]).alpha,
      layer_sprite_get_index:a=>item(a[0]).head, layer_sprite_get_speed:a=>item(a[0]).speed,
      layer_sprite_get_blend:a=>item(a[0]).colour,
      layer_sprite_change:a=>{item(a[0]).asset=int(a[1]);return undefined},
      layer_sprite_x:set('x'), layer_sprite_y:set('y'), layer_sprite_xscale:set('sx'), layer_sprite_yscale:set('sy'),
      layer_sprite_angle:set('angle'), layer_sprite_index:set('head'), layer_sprite_speed:set('speed'),
      layer_sprite_alpha:set('alpha'), layer_sprite_blend:set('colour'),
      sequence_exists:a=>Number(!!sequence(a[0])),sequence_get_name:a=>sequence(a[0])?.name??'',
      layer_sequence_get_sequence:a=>item(a[0]).asset,
      layer_sequence_get_headpos:a=>item(a[0]).head, layer_sequence_headpos:set('head'),
      layer_sequence_get_speedscale:a=>item(a[0]).speed, layer_sequence_speedscale:set('speed'),
      layer_sequence_get_length:a=>sequence(item(a[0]).asset)?.length,
      layer_sequence_get_x:a=>item(a[0]).x, layer_sequence_get_y:a=>item(a[0]).y,
      layer_sequence_x:set('x'),layer_sequence_y:set('y'),
      layer_sequence_xscale:set('sx'),layer_sequence_yscale:set('sy'),layer_sequence_angle:set('angle'),
      layer_sequence_pause:a=>{item(a[0]).paused=true;return undefined},
      layer_sequence_play:a=>{item(a[0]).paused=false;return undefined},
      layer_sequence_is_paused:a=>Number(item(a[0]).paused),
      layer_sequence_is_finished:a=>Number(item(a[0]).finished),
    }
  }
}
