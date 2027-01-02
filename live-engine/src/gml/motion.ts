import type { GmlRuntime } from './runtime.ts'
import type { GmlTimeline } from '../types/gml.ts'
import type { Registry } from './builtins.ts'
import { Instance, PATH, TIMELINE, setPolar } from './geometry.ts'
import { asInstance } from './worldBuiltins.ts'
import { clamp, DEG, int, num, truth, type Value } from './values.ts'

interface Point { x:number; y:number; speed:number }
export interface PathAsset { name:string; closed:boolean; kind:number; precision:number; points:Point[] }
export const momentPath = (name:string, n:string|number) => 'timelines/'+name+'/moment_'+n+'.gml'

export function initMotion(i:Instance) {
  Object.assign(i.fields, {
    path_index:-1, path_speed:0, path_scale:1, path_orientation:0, path_position:0, path_positionprevious:0, path_endaction:0,
    timeline_index:-1, timeline_position:0, timeline_speed:1, timeline_running:0, timeline_loop:0,
  })
}

// Catmull-Rom subdivisions follow the editor's pathPolyline. Build an arc
// length table only for a path that is actually used.
function spline(a:number,b:number,c:number,d:number,t:number) {
  return .5*(2*b+(c-a)*t+(2*a-5*b+4*c-d)*t*t+(3*(b-c)+d-a)*t*t*t)
}
function polyline(asset:PathAsset) {
  const {points,closed}=asset, n=points.length
  const steps=asset.kind===1 ? 8+clamp(Math.trunc(asset.precision),0,8)*8 : 1
  const count=n>1 ? n-Number(!closed) : 0
  if (!Number.isFinite(steps) || steps*count>262144) throw new Error('패스 세분화 한도를 초과했습니다. '+asset.name)
  const at=(i:number)=>points[closed ? (n+i)%n : clamp(i,0,n-1)]
  let length=0
  const line=[{...points[0]??{x:0,y:0,speed:100},distance:0}]
  for (let i=0;i<count;i++) {
    const a=at(i-1),b=at(i),c=at(i+1),d=at(i+2)
    for (let j=1;j<=steps;j++) {
      const t=j/steps
      const x=j===steps?c.x:spline(a.x,b.x,c.x,d.x,t)
      const y=j===steps?c.y:spline(a.y,b.y,c.y,d.y,t)
      const last=line[line.length-1]
      length+=Math.hypot(x-last.x,y-last.y)
      line.push({x,y,speed:b.speed+(c.speed-b.speed)*t,distance:length})
    }
  }
  return {line,length}
}
type Line=ReturnType<typeof polyline>
const cache = new WeakMap<PathAsset,Line>()
function path(asset:PathAsset) {
  if (!asset) throw new Error('패스를 찾을 수 없습니다.')
  let p=cache.get(asset)
  if (!p) { p=polyline(asset); cache.set(asset,p) }
  return p
}
function sample(p:Line,position:number) {
  const line=p.line, distance=clamp(position,0,1)*p.length
  let lo=0,hi=line.length-1
  while (hi>lo+1) {
    const mid=(lo+hi)>>>1
    if (line[mid].distance>distance) hi=mid
    else lo=mid
  }
  const a=line[lo], b=line[hi], t=(distance-a.distance)/(b.distance-a.distance||1)
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,speed:a.speed+(b.speed-a.speed)*t}
}
function offset(i:Instance,p:Line,t:number) {
  const pt=sample(p,t), f=i.fields
  const x=(pt.x-p.line[0].x)*f.path_scale, y=(pt.y-p.line[0].y)*f.path_scale
  const c=Math.cos(f.path_orientation*DEG), s=Math.sin(f.path_orientation*DEG)
  return {x:c*x+s*y,y:c*y-s*x}
}
export function advancePath(rt:GmlRuntime,i:Instance) {
  const f=i.fields, origin=i.pathStart
  if (!origin || f.path_index<PATH) return false
  const p=path(rt.assets.paths![f.path_index-PATH])
  f.path_positionprevious=f.path_position
  const length=p.length*Math.abs(f.path_scale)
  const step=length ? f.path_speed*sample(p,f.path_position).speed/100/length : 0
  let t=f.path_position+step
  if (!Number.isFinite(t)) throw new Error('패스 이동 위치를 확인하세요.')
  const end=(step>0 && t>=1) || (step<0 && t<=0)
  if (end) {
    switch (f.path_endaction) {
      case 1: case 2: {
        const loops=step>0?Math.floor(t):Math.ceil(t)-1
        if (f.path_endaction===2) {
          const delta=offset(i,p,1)
          origin.x+=loops*delta.x
          origin.y+=loops*delta.y
        }
        t-=loops
        break
      }
      case 3: {
        const repeat=step>0?Math.floor(t):Math.ceil(t)-1
        if (repeat%2) f.path_speed=-f.path_speed
        t=Math.abs(((t+1)%2+2)%2-1)
        break
      }
      default: t=clamp(t,0,1); f.path_index=-1; i.pathStart=undefined
    }
  }
  const delta=offset(i,p,t)
  f.path_position=t
  f.x=origin.x+delta.x
  f.y=origin.y+delta.y
  i.box=undefined
  if (end) rt.dispatch(i,'Other_8')
  return true
}
export function drawPath(rt:GmlRuntime,id:number,x:number,y:number,absolute:boolean,colour:number,alpha:number) {
  if (!rt.draw.active) return
  const {line}=path(rt.assets.paths![id-PATH])
  const dx=absolute?x:x-line[0].x,dy=absolute?y:y-line[0].y
  rt.vm.spend(line.length)
  for (let j=1;j<line.length;j++) {
    const a=line[j-1], b=line[j]
    rt.draw.line(a.x+dx,a.y+dy,b.x+dx,b.y+dy,1,colour,colour,alpha)
  }
}

const indexes=new WeakMap<GmlTimeline,number[]>()
function moments(t:GmlTimeline) {
  let keys=indexes.get(t)
  if (!keys) { keys=Object.keys(t.moments).map(Number); indexes.set(t,keys) }
  return keys
}
export function advanceTimeline(rt:GmlRuntime,i:Instance) {
  const f=i.fields, id=f.timeline_index
  const t=rt.project.timelines?.[id-TIMELINE]
  if (!t || !f.timeline_running || !f.timeline_speed) return
  const keys=moments(t)
  if (!keys.length) return
  const length=keys[keys.length-1]+1, sign=Math.sign(f.timeline_speed)
  let from=f.timeline_position, remaining=Math.abs(f.timeline_speed)
  if (!Number.isFinite(from) || !Number.isFinite(remaining)) throw new Error('타임라인 재생 값을 확인하세요.')
  // The runner determines a batch before invoking its first moment. In
  // reverse, it reaches a moment only when crossing its preceding key.
  // Studio's timeline scrubber keeps its continuous wrap semantics.
  for (let loop=0;remaining>0;loop++) {
    if (loop>=128) throw new Error('한 스텝의 타임라인 반복 한도를 초과했습니다.')
    const to=from+sign*remaining
    let lo=0,hi=keys.length
    while (lo<hi) {
      const mid=(lo+hi)>>>1
      if (sign>0 ? keys[mid]<from : keys[mid]<=from) lo=mid+1
      else hi=mid
    }
    for (let j=sign>0?lo:lo-1; j>=0 && j<keys.length; j+=sign) {
      if (rt.liveRun && sign<0 ? j===0 || keys[j-1]<to : sign*(keys[j]-to)>=0) break
      rt.vm.spend()
      rt.vm.execute(rt.vm.sources.get(momentPath(t.name,keys[j]))!,i)
      if (rt.liveRun && (rt.state.ended || rt.state.nextRoom !== undefined)) return
      if (i.destroyed || f.timeline_index!==id) return
      if (!rt.liveRun && (!f.timeline_running || f.timeline_position!==from)) return
    }
    if (rt.liveRun) {
      // Non-looping clocks keep advancing past the last moment. Looping
      // clocks restart on the next tick, never spending overshoot twice.
      if (f.timeline_position===from) {
        const last=length-1
        const wrap=f.timeline_loop && (sign>0 ? to>last : to<0)
        f.timeline_position=wrap ? (sign>0 ? 0 : last) : to
      }
      return
    }
    if (to>=0 && to<length) { f.timeline_position=to; return }
    if (!f.timeline_loop) { f.timeline_running=0; f.timeline_position=sign>0?length:0; return }
    remaining=sign>0 ? to-length : -to
    from=f.timeline_position=sign>0 ? 0 : length
  }
}

export function motionBuiltins(rt:GmlRuntime):Registry {
  const get=(v:Value)=>rt.assets.paths?.[int(v)-PATH]
  const line=(v:Value)=>path(get(v)!)
  const timeline=(v:Value)=>rt.project.timelines?.[int(v)-TIMELINE]
  return {
    path_exists:a=>Number(!!get(a[0])),
    path_get_name:a=>get(a[0])?.name??'',
    path_get_length:a=>line(a[0]).length,
    path_get_closed:a=>Number(get(a[0])?.closed),
    path_get_kind:a=>get(a[0])?.kind,
    path_get_precision:a=>get(a[0])?.precision,
    path_get_number:a=>get(a[0])?.points.length,
    path_get_point_x:a=>get(a[0])?.points[int(a[1])]?.x,
    path_get_point_y:a=>get(a[0])?.points[int(a[1])]?.y,
    path_get_point_speed:a=>get(a[0])?.points[int(a[1])]?.speed,
    path_get_x:a=>sample(line(a[0]),num(a[1])).x,
    path_get_y:a=>sample(line(a[0]),num(a[1])).y,
    path_get_speed:a=>sample(line(a[0]),num(a[1])).speed,
    path_start:(a,self)=>{
      const i=asInstance(self), f=i.fields, p=line(a[0]), speed=num(a[1])
      const start=speed<0?1:0, absolute=truth(a[3])
      const pt=sample(p,start)
      f.path_index=int(a[0]); f.path_speed=speed; f.path_position=f.path_positionprevious=start
      f.path_scale=1; f.path_orientation=0; f.path_endaction=int(a[2])
      setPolar(f,0,f.direction)
      if (absolute) { f.x=pt.x; f.y=pt.y; i.box=undefined }
      i.pathStart={x:f.x-pt.x+p.line[0].x,y:f.y-pt.y+p.line[0].y}
      return undefined
    },
    path_end:(_,self)=>{const i=asInstance(self); i.pathStart=undefined; i.fields.path_index=-1; return undefined},
    draw_path:a=>{
      const absolute=truth(a[3])
      drawPath(rt,int(a[0]),absolute?0:num(a[1]),absolute?0:num(a[2]),absolute,rt.draw.state.colour,rt.draw.state.alpha)
      return undefined
    },
    timeline_exists:a=>Number(!!timeline(a[0])),
    timeline_get_name:a=>timeline(a[0])?.name??'',
    timeline_size:a=>moments(timeline(a[0])!).length,
    timeline_max_moment:a=>moments(timeline(a[0])!).at(-1)??-1,
  }
}
