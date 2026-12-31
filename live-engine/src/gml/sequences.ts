import type { CurveAsset } from './resources.ts'
import type { GmlRuntime, Layer } from './runtime.ts'
import { evaluateCurve } from './curves.ts'
import { CURVE, Instance, SEQUENCE } from './geometry.ts'
import { clamp, DEG, Struct } from './values.ts'

interface Channel {
  Id?:{name:string}; Colour?:number; RealValue?:number; EmbeddedAnimCurve?:CurveAsset; AnimCurveId?:{name:string}
}
interface Key {key:number;length:number;stretch:boolean;channels:Record<number,Channel|number>}
export interface Track {
  name:string; type:string; builtin:number; linear:boolean; keys:Key[]; children:Track[]
}
export interface SequenceAsset {
  name:string; length:number; speed:number; playback:number; ox:number; oy:number; tracks:Track[]
}
export interface Transform {x:number;y:number;xx:number;xy:number;yx:number;yy:number;colour:number;alpha:number}
interface Graphic {id:number;frame:number;transform:Transform}
interface Playing {index:number;asset:number;instance?:Instance;voice?:number;seen:boolean}
export interface Element {
  id:number; name:string; asset:number; sequence:boolean
  x:number; y:number; sx:number; sy:number; angle:number; colour:number; alpha:number
  head:number; speed:number; direction:number; paused:boolean; finished:boolean
  graphics?:Graphic[]; playing?:Map<string,Playing>
}
const scope=new Struct()
function preceding(keys:Key[],frame:number) {
  let l=0,h=keys.length
  while (l<h) { const m=(l+h)>>>1; if (keys[m].key<=frame) l=m+1; else h=m }
  return l-1
}
const properties=new WeakMap<Track,Map<number,Track>>()
const names=new Map([['position',14],['scale',15],['rotation',8],['origin',16],['image_index',18],['image_speed',17],['blend_multiply',10]])
function props(t:Track) {
  let map=properties.get(t)
  if (!map) {
    map=new Map()
    for (const c of t.children) if (c.keys.length) map.set(names.get(c.name)??c.builtin,c)
    properties.set(t,map)
  }
  return map
}
function tween(rt:GmlRuntime,t:Track|undefined,frame:number,index=0,fallback=0,colour=false) {
  if (!t?.keys.length) return fallback
  const at=preceding(t.keys,frame)
  const key=t.keys[Math.max(0,at)], next=t.keys[at+1]
  const read=(k:Key)=>{
    const channel=k.channels[index]
    if (typeof channel==='number') return channel
    if (colour) {
      const packed=k.channels[0]
      if (typeof packed==='object' && packed?.Colour!=null) return (packed.Colour>>>(index*8))&255
    }
    return channel?.RealValue??fallback
  }
  const channel=key.channels[index]
  if (typeof channel==='object' && (channel?.EmbeddedAnimCurve || channel?.AnimCurveId)) {
    const curve=channel.EmbeddedAnimCurve ?? rt.assets.curves?.[rt.id(channel.AnimCurveId?.name)-CURVE]
    if (curve?.channels.length) return evaluateCurve(curve,curve.channels[index]?index:0,clamp((frame-key.key)/Math.max(.000001,key.length),0,1))
  }
  const a=read(key)
  if (at<0 || !next || !t.linear || next.key===key.key) return a
  return a+(read(next)-a)*(frame-key.key)/(next.key-key.key)
}
function transform(parent:Transform,t:Track,frame:number,rt:GmlRuntime):Transform {
  const map=props(t)
  if (!map.size) return parent
  const read=(key:number,index=0,fallback=0)=>tween(rt,map.get(key),frame,index,fallback)
  const angle=read(8)*DEG, c=Math.cos(angle), s=Math.sin(angle)
  const sx=read(15,0,1),sy=read(15,1,1)
  const xx=(parent.xx*c-parent.yx*s)*sx, xy=(parent.xy*c-parent.yy*s)*sx
  const yx=(parent.xx*s+parent.yx*c)*sy, yy=(parent.xy*s+parent.yy*c)*sy
  const x=read(14),y=read(14,1), ox=read(16),oy=read(16,1)
  const tint=map.get(10)
  const byte=(k:number)=>clamp(tween(rt,tint,frame,k,255,true),0,255)/255
  const part=(k:number)=>Math.round(((parent.colour>>>(8*k))&255)*byte(k))<<(8*k)
  return {xx,xy,yx,yy, x:parent.x+x*parent.xx+y*parent.yx-ox*xx-oy*yx,
    y:parent.y+x*parent.xy+y*parent.yy-ox*xy-oy*yy,
    colour:tint ? part(0)|part(1)|part(2) : parent.colour,alpha:tint?parent.alpha*byte(3):parent.alpha}
}
function origin(m:Transform,seq:SequenceAsset) {
  return {...m,x:m.x-seq.ox*m.xx-seq.oy*m.yx,y:m.y-seq.ox*m.xy-seq.oy*m.yy}
}
const mod=(x:number,n:number)=>((x%n)+n)%n
function stop(rt:GmlRuntime,p:Playing) {
  if (p.instance && !p.instance.destroyed) rt.destroy(p.instance)
  if (p.voice!=null) rt.state.voices.delete(p.voice)
}
export function releaseClips(rt:GmlRuntime,el:Element) {
  if (!el.playing) return
  const previous=el.playing
  el.playing=undefined
  for (const clip of previous.values()) stop(rt,clip)
}
export function evaluateSequence(rt:GmlRuntime,layer:Layer,el:Element,advance:boolean) {
  const seq=rt.assets.sequences?.[el.asset-SEQUENCE]
  if (!seq || !(seq.length>0)) return
  const graphics=el.graphics??=[], playing=el.playing??=new Map<string,Playing>()
  graphics.length=0
  for (const clip of playing.values()) clip.seen=false
  if (advance && !el.paused && !el.finished) el.head+=el.direction*el.speed*seq.speed
  if (!Number.isFinite(el.head)) throw new Error('시퀀스 위치를 확인하세요. '+seq.name)
  if (el.head>=seq.length || el.head<0) {
    if (seq.playback===1) { el.head=mod(el.head,seq.length); releaseClips(rt,el); el.playing=playing; playing.clear() }
    else if (seq.playback===2) {
      const pos=mod(el.head,seq.length*2)
      el.head=pos<seq.length?pos:Math.max(0,2*seq.length-pos-1e-7)
      if (pos>=seq.length) el.direction*=-1
    } else { el.head=clamp(el.head,0,Math.max(0,seq.length-1)); el.finished=true }
  }
  const c=Math.cos(el.angle*DEG),s=Math.sin(el.angle*DEG)
  const root=origin({xx:c*el.sx,xy:-s*el.sx,yx:s*el.sy,yy:c*el.sy,
    x:el.x+(layer.x??0),y:el.y+(layer.y??0),colour:el.colour,alpha:el.alpha},seq)
  // All side effects occur once per simulation step, never on a redraw.
  function visit(tracks:Track[],frame:number,parent:Transform,prefix:string,rate:number,depth:number) {
    if (depth>32) throw new Error('시퀀스 참조가 순환하거나 너무 깊습니다. '+seq!.name)
    for (let j=0;j<tracks.length;j++) {
      rt.vm.spend(8)
      const track=tracks[j], key=prefix+'/'+j
      if (track.type==='GMGroupTrack') {
        visit(track.children,frame,transform(parent,track,frame,rt),key,rate,depth+1)
        continue
      }
      const at=preceding(track.keys,frame), clip=track.keys[at]
      if (!clip || !clip.stretch && frame>=clip.key+clip.length) continue
      const channel=clip.channels[0]
      if (!channel || typeof channel==='number' || !channel.Id) continue
      const id=rt.id(channel.Id.name)
      if (id<0) continue
      const m=transform(parent,track,frame,rt)
      const age=(frame-clip.key)/(Math.abs(rate)||1)
      if (track.type==='GMGraphicTrack') {
        const sprite=rt.draw.spriteInfo(id)
        if (!sprite?.frames.length) continue
        const controls=props(track)
        const sub=controls.has(18)?tween(rt,controls.get(18),frame):age*sprite.speed*tween(rt,controls.get(17),frame,0,1)
        graphics.push({id,frame:sub,transform:m})
      } else if (track.type==='GMSequenceTrack') {
        const child=rt.assets.sequences?.[id-SEQUENCE]
        if (!child || !(child.length>0)) continue
        const t=age*child.speed
        const head=child.playback===1?mod(t,child.length):child.playback===2?
          Math.min(child.length-1e-7,child.length-Math.abs(mod(t,child.length*2)-child.length)):Math.min(t,child.length-1)
        visit(child.tracks,head,origin(m,child),key,child.speed,depth+1)
      } else if (track.type==='GMAudioTrack' || track.type==='GMInstanceTrack') {
        let active=playing.get(key)
        if (active?.index!==at || active.asset!==id) {
          if (active) stop(rt,active)
          active={index:at,asset:id,seen:true}
          playing.set(key,active)
          if (track.type==='GMAudioTrack') {
            active.voice=rt.callBuiltin('audio_play_sound',[id,0,0,1,age/rt.config.fps],scope) as number
          } else active.instance=rt.create(id,m.x,m.y,layer)
        }
        active.seen=true
        if (active.voice!=null) {
          const voice=rt.state.voices.get(active.voice)
          if (voice) voice.paused=el.paused
        }
        const i=active.instance
        if (i && !i.destroyed) {
          const sx=Math.hypot(m.xx,m.xy)
          Object.assign(i.fields,{x:m.x,y:m.y,image_xscale:sx,image_yscale:sx?(m.xx*m.yy-m.xy*m.yx)/sx:0,
            image_angle:Math.atan2(-m.xy,m.xx)/DEG,image_blend:m.colour,image_alpha:m.alpha})
          i.box=undefined
        }
      }
    }
  }
  visit(seq.tracks,el.head,root,'',seq.speed,0)
  for (const [key,p] of playing) if (!p.seen) { playing.delete(key); stop(rt,p) }
}
