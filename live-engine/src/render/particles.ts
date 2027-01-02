import type { GmlRuntime, Layer } from '../gml/runtime.ts'
import type { Registry } from '../gml/builtins.ts'
import type { Texture } from './drawing.ts'
import { frameOf, PARTICLE, SPRITE } from '../gml/geometry.ts'
import { ParticleBatch } from './particleBatch.ts'
import { angleTo, clamp, DEG, hsv, int, mergeColour, num, rgb, truth } from '../gml/values.ts'
import type { Value } from '../gml/values.ts'

const shapes = ['pixel','disk','square','line','star','circle','ring','sphere','flare','spark','explosion','cloud','smoke','snow']
const textures = shapes.map((_,i) => 'particle:' + i)
export const particleConstants = {
  ...Object.fromEntries(shapes.map((s, i) => ['pt_shape_' + s, i])),
  ps_shape_rectangle: 0, ps_shape_ellipse: 1, ps_shape_diamond: 2, ps_shape_line: 3,
  ps_distr_linear: 0, ps_distr_gaussian: 1, ps_distr_invgaussian: 2,
}
interface Range { min: number; max: number; inc: number; wiggle: number }
const range = (min = 0, max = min, inc = 0, wiggle = 0): Range => ({ min, max, inc, wiggle })
class ParticleType {
  shared = false
  preset = false
  headPosition = 0
  shape = 0
  sprite = -1
  animate = false
  stretch = false
  random = false
  additive = false
  life = range(100)
  speed = range()
  direction = range()
  orientation = range()
  relative = false
  gravity = 0
  gravityDir = 270
  size = range(1)
  sizeY?: Range
  scaleX = 1
  scaleY = 1
  colours = [0xffffff, 0xffffff, 0xffffff]
  alpha = [1, 1, 1]
  colourMode = ''
  stepType = -1
  stepCount = 0
  deathType = -1
  deathCount = 0
}
class Emitter {
  x1 = 0
  x2 = 0
  y1 = 0
  y2 = 0
  shape = 0
  distribution = 0
  type = -1
  rate = 0
  interval = range(1)
  delay = range()
  next = 0
  burst = false
  enabled = true
}
interface Particle {
  type: ParticleType
  born: number
  age: number; life: number; x: number; y: number
  dir: number; speed: number; orientation: number; size: number; sizeY?: number
  frame: number; colour?: number
}
class System {
  bursts = new Map<number,Emitter[]>()
  particles: Particle[] = []
  updates = 0
  hidden = 0
  expires = new Map<number,number>()
  x = 0
  y = 0
  angle = 0
  scaleX = 1
  scaleY = 1
  colour = 0xffffff
  alpha = 1
  globalSpace = false
  element?: {
    name:string; asset:number; x:number; y:number; scaleX:number; scaleY:number; angle:number; blend:number; alpha:number
  }
  depth = 0
  update = true
  draw = true
  oldest = true
  layer = -1
  persistent = false
  emitters = new Map<number, Emitter>()
  presets: number[] = []
}
class ParticleState {
  serial = 1
  types = new Map<number, ParticleType>()
  systems = new Map<number, System>()
}
const lerp = (a: number, b: number, t: number) => a + (b-a)*t
function tintColour(c: number, tint: number) {
  if (tint === 0xffffff) return c
  return rgb((c&255)*(tint&255)/255, (c>>8&255)*(tint>>8&255)/255, (c>>16&255)*(tint>>16&255)/255)
}
const elementBase = 700_000_000
const simple = (t: ParticleType) => !t.stepCount && !t.deathCount && !t.direction.wiggle &&
  !t.speed.wiggle && !t.orientation.wiggle && !t.size.wiggle && !t.sizeY?.wiggle
const draws = (r?: Range) => r && r.min !== r.max ? 1 : 0
function hide(s: System, ticks: number, count: number) {
  const until = s.updates + Math.ceil(ticks)
  s.expires.set(until,(s.expires.get(until) ?? 0)+count)
  s.hidden += count
}
function clearParticles(s: System) {
  s.hidden = 0
  s.expires.clear()
  s.particles.length = 0
}
function period(fps: number, min: number, max: number, unit: number) {
  if (![min,max].every(Number.isFinite) || min < 0 || max < min || (unit !== 0 && unit !== 1)) {
    throw new Error('파티클 방출 시간, 간격 또는 단위를 확인해 주세요.')
  }
  return unit === 1 ? range(Math.floor(min), Math.floor(max)) : range(min * fps, max * fps)
}
const overLife = (v: number[], t: number, blend = lerp) => t < 0.5 ? blend(v[0], v[1], t*2) : blend(v[1], v[2], t*2-1)

// Matches the supplied _gm_client emitter fields and shapes. Advance in engine
// steps using the project's seeded generator, also while replaying to a marker.
export class Particles {
  private rt: GmlRuntime
  private readonly batch: ParticleBatch
  private readonly pool: Particle[] = []
  // Presentation state, deliberately outside checkpointed simulation data.
  visibleFrom = 0
  get rendered() { return this.batch.submitted }
  beginFrame() { this.batch.submitted = 0 }
  state = new ParticleState()
  constructor(rt: GmlRuntime) {
    this.rt = rt
    this.batch = new ParticleBatch(rt.draw)
    Object.assign(rt.vm.names, particleConstants)
  }
  get count() {
    let n = 0
    for (const s of this.state.systems.values()) n += s.particles.length + s.hidden
    return n
  }
  private system(id: Value) {
    const s = this.state.systems.get(int(id))
    if (!s) throw new Error(`파티클 시스템 ${id}이(가) 없습니다.`)
    return s
  }
  private type(id: Value) {
    const t = this.state.types.get(int(id))
    if (!t) throw new Error(`파티클 타입 ${id}이(가) 없습니다.`)
    return t
  }
  private emitter(a: Value[]) {
    const emitter = this.system(a[0]).emitters.get(int(a[1]))
    if (!emitter) throw new Error('파티클 이미터가 없습니다.')
    return emitter
  }
  private addType() {
    if (this.state.types.size >= 512) throw new Error('파티클 타입 개수 한도를 넘었습니다.')
    const id = this.state.serial++
    this.state.types.set(id, new ParticleType())
    return id
  }
  private addEmitter(s: System) {
    if (s.emitters.size >= 256) throw new Error('파티클 이미터 개수 한도를 넘었습니다.')
    const id = this.state.serial++
    s.emitters.set(id, new Emitter())
    return id
  }
  private addSystem(preset?: Value, layer?: Value, persistent?: Value) {
    if (this.state.systems.size >= 128) throw new Error('파티클 시스템 개수 한도를 넘었습니다.')
    const id = this.state.serial++
    const sys = new System()
    this.state.systems.set(id, sys)
    if (layer !== undefined) {
      const current = this.rt.layer(layer)
      if (!current) throw new Error('파티클 레이어가 없습니다.')
      sys.depth = current.depth
      sys.layer = current.id
    }
    sys.persistent = layer === undefined || truth(persistent)
    if (preset !== undefined && preset !== -1) {
      const asset = this.rt.assets.particles[int(preset) - PARTICLE]
      if (!asset) throw new Error('파티클 리소스가 없습니다.')
      sys.oldest = asset.drawOrder !== 1
      for (const source of asset.emitters) {
        const get = (key: string, fallback = 0) => Number(source[key] ?? fallback)
        const config = (key: string, fallback = 0) => range(get(key+'Min', fallback), get(key+'Max', fallback), get(key+'Increase'), get(key+'Wiggle'))
        const emitter = sys.emitters.get(this.addEmitter(sys))!
        emitter.type = this.addType()
        sys.presets.push(emitter.type)
        const type = this.type(emitter.type)
        emitter.enabled = source.enabled !== false
        emitter.rate = Math.trunc(get('emitCount',1))
        const x = get('regionX') - (asset.xorigin ?? 0), y = get('regionY') - (asset.yorigin ?? 0)
        emitter.x1 = x - get('regionW')/2
        emitter.x2 = x + get('regionW')/2
        emitter.y1 = y - get('regionH')/2
        emitter.y2 = y + get('regionH')/2
        emitter.distribution = get('distribution')
        emitter.shape = get('shape')
        emitter.burst = get('mode') === 1
        emitter.delay = period(this.rt.config.fps, get('emitDelayMin'),get('emitDelayMax'),get('emitDelayUnits'))
        emitter.interval = period(this.rt.config.fps, get('emitIntervalMin'),get('emitIntervalMax'),get('emitIntervalUnits'))
        emitter.next = this.sample(emitter.delay)
        type.shape = clamp(Math.trunc(get('texture')),0,13)
        type.preset = true
        type.headPosition = clamp(get('headPosition'),0,1)
        type.life = config('lifetime', 60)
        type.speed = config('speed')
        type.direction = config('direction')
        type.orientation = config('orientation')
        type.relative = !!source.orientationRelative
        type.size = config('size', 1)
        type.scaleX = get('scaleX', 1)
        type.scaleY = get('scaleY', 1)
        type.additive = !!source.additiveBlend
        type.gravity = get('gravityForce')
        type.gravityDir = get('gravityDirection')
        const colours = ['startColour', 'midColour', 'endColour'].map(n => get(n, 0xffffffff))
        type.colours = colours.map(c => c & 0xffffff)
        type.alpha = colours.map(c => (c >>> 24)/255)
        const sprite = source.spriteId as { name?: string } | null
        type.sprite = this.rt.id(sprite?.name)
        type.animate = !!source.spriteAnimate
        type.random = !!source.spriteRandom
        type.stretch = !!source.spriteStretch
      }
    }
    return id
  }
  private removeSystem(id: number) {
    const s = this.state.systems.get(id)
    if (s) for (const t of s.presets) this.state.types.delete(t)
    this.state.systems.delete(id)
  }
  roomEnd() {
    for (const [id, sys] of this.state.systems) if (!sys.persistent) this.removeSystem(id)
  }
  enterRoom(previous: Map<number,Layer>) {
    for (const sys of this.state.systems.values()) {
      const old = previous.get(sys.layer)
      if (old) sys.layer = (this.rt.layer(old.name) ?? this.rt.addLayer(old.depth,old.name)).id
    }
    for (const layer of this.rt.room.assetLayers ?? []) {
      for (const item of layer.particles) {
        const asset = this.rt.id(item.resource)
        if (!this.rt.assets.particles[asset - PARTICLE]) continue
        const sys = this.system(this.addSystem(asset,layer.name,0))
        sys.element = { name:item.name,asset,x:item.x,y:item.y,scaleX:item.scaleX,scaleY:item.scaleY,
          angle:item.angle,blend:item.colour & 0xffffff,alpha:(item.colour >>> 24)/255 }
      }
    }
  }

  private sample(range: Range) {
    return range.min === range.max ? range.min : this.rt.rng.range(range.min, range.max)
  }
  private delta(r: Range) { return r.inc + (r.wiggle ? this.rt.rng.range(-r.wiggle, r.wiggle) : 0) }
  private offset(e: Emitter) {
    const rng = this.rt.rng
    function random() {
      if (e.distribution === 0) return rng.range(-1, 1)
      const normal = Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next())
      const v = clamp(normal * 0.35, -1, 1)
      return e.distribution === 1 ? v : v < 0 ? -1 - v : 1 - v
    }
    let x = random(), y = random()
    if (e.shape === 1) {
      const a = rng.next() * 2 * Math.PI, r = Math.sqrt(Math.abs(x))
      x = r * Math.cos(a)
      y = r * Math.sin(a)
    } else if (e.shape === 2) [x,y] = [(x+y)/2, (x-y)/2]
    else if (e.shape === 3) y = x
    return [lerp(e.x1,e.x2,(x+1)/2), lerp(e.y1,e.y2,(y+1)/2)]
  }
  // Before a seek destination, a particle without per-tick randomness or
  // children only needs an expiry. Count the exact draws used by offset(),
  // colour selection and sample() so later bullet patterns stay identical.
  private skipBirths(s: System, type: ParticleType, count: number, e?: Emitter, colour?: number) {
    const offset = e ? (e.distribution === 0 ? 2 : 4) + Number(e.shape === 1) : 0
    const tint = colour !== undefined || !type.colourMode ? 0 : type.colourMode === 'mix' ? 1 : 3
    const before = offset + tint
    const after = draws(type.direction) + draws(type.speed) + draws(type.orientation) +
      draws(type.size) + draws(type.sizeY) + Number(type.random)
    const rng = this.rt.rng
    if (type.life.min === type.life.max) {
      rng.skip(count*(before+after))
      const life = Math.max(1,Math.round(type.life.min))
      hide(s,life-Math.min(life-1,life*type.headPosition),count)
      return
    }
    for (let k=0;k<count;k++) {
      rng.skip(before)
      const life = Math.max(1,Math.round(this.sample(type.life)))
      rng.skip(after)
      hide(s,life-Math.min(life-1,life*type.headPosition),1)
    }
  }
  private emit(s: System, id: number, count: number, x: number, y: number, e?: Emitter, colour?: number, child = false) {
    if (!count) return
    const rng = this.rt.rng
    if (count < 0) count = Number(rng.next() < -1 / count)
    if (!count) return
    const type = this.type(id)
    if (count + s.particles.length + s.hidden > 20000) throw new Error('시스템별 파티클 한도인 20,000개를 넘었습니다.')
    this.rt.vm.spend(count * 10)
    if (this.rt.frame < this.visibleFrom && simple(type)) return this.skipBirths(s,type,count,e,colour)
    type.shared = true
    const angle = s.globalSpace ? s.angle : 0
    const cs = angle ? Math.cos(angle*DEG) : 1, sn = angle ? Math.sin(angle*DEG) : 0
    for (let k = 0; k < count; k++) {
      if (e) [x,y] = this.offset(e)
      let tint = colour
      if (tint === undefined && type.colourMode) {
        const c = type.colours
        if (type.colourMode === 'mix') tint = mergeColour(c[0], c[1], rng.next())
        else {
          const make = type.colourMode === 'hsv' ? hsv : rgb
          tint = make(rng.range(c[0],c[1]),rng.range(c[2],c[3]),rng.range(c[4],c[5]))
        }
      }
      const p = this.pool.pop() ?? {} as Particle
      p.born = this.rt.frame
      p.type = type
      p.x = s.globalSpace && !child ? s.x + x*cs + y*sn : x
      p.y = s.globalSpace && !child ? s.y + y*cs - x*sn : y
      p.life = Math.max(1,Math.round(this.sample(type.life)))
      p.age = Math.min(p.life-1,p.life*type.headPosition)
      p.dir = this.sample(type.direction) + angle
      p.speed = this.sample(type.speed)
      p.orientation = this.sample(type.orientation) + (type.relative ? 0 : angle)
      p.size = this.sample(type.size)
      p.sizeY = type.sizeY && this.sample(type.sizeY)
      p.frame = type.random ? Math.floor(rng.next()*32768) : 0
      p.colour = tint
      s.particles.push(p)
    }
  }
  update() {
    let total = 0
    for (const s of this.state.systems.values()) {
      if (s.update) this.advance(s)
      total += s.particles.length + s.hidden
    }
    if (total > 40000) throw new Error('전체 파티클 수가 40,000개를 넘었습니다.')
  }
  private advance(s: System) {
    s.updates++
    if (s.hidden) {
      s.hidden -= s.expires.get(s.updates) ?? 0
      s.expires.delete(s.updates)
    }
    const list = s.particles
    const n = list.length
    let kept = 0
    this.rt.vm.spend(n * 2)
    for (let i = 0; i < n; i++) {
      const p = list[i], t = p.type
      p.age++
      if (p.age >= p.life) {
        if (t.deathCount) this.emit(s, t.deathType, t.deathCount, p.x, p.y,undefined,undefined,true)
        if (this.pool.length < 4096) this.pool.push(p)
        continue
      }
      // This particle was already live when the seek began.
      if (p.born < this.visibleFrom && simple(t)) {
        hide(s,p.life-p.age,1)
        if (this.pool.length < 4096) this.pool.push(p)
        continue
      }
      if (t.stepCount) this.emit(s, t.stepType, t.stepCount, p.x, p.y,undefined,undefined,true)
      p.dir += this.delta(t.direction)
      p.speed = Math.max(0, p.speed + this.delta(t.speed))
      p.orientation += this.delta(t.orientation)
      if (t.sizeY) p.sizeY = Math.max(0,(p.sizeY ?? p.size) + this.delta(t.sizeY))
      else p.sizeY = undefined
      p.size = Math.max(0, p.size + this.delta(t.size))
      if (!p.speed && !t.gravity) { list[kept++] = p; continue }
      let vx = Math.cos(p.dir * DEG) * p.speed, vy = -Math.sin(p.dir * DEG) * p.speed
      if (t.gravity) {
        vx += t.gravity * Math.cos(t.gravityDir * DEG)
        vy -= t.gravity * Math.sin(t.gravityDir * DEG)
        p.dir = angleTo(vx, vy)
        p.speed = Math.hypot(vx,vy)
      }
      p.x += vx
      p.y += vy
      list[kept++] = p
    }
    for (let i = n; i < list.length; i++) list[kept++] = list[i]
    list.length = kept
    for (const emitter of s.emitters.values()) {
      if (!emitter.enabled || !emitter.rate) continue
      if (emitter.next > 1e-9) { emitter.next--; continue }
      this.emit(s, emitter.type, emitter.rate, 0, 0, emitter)
      emitter.next += Math.max(1,this.sample(emitter.interval)) - 1
      if (emitter.burst) emitter.rate = 0
    }
  }
  drawingOrder(): { depth: number; draw: () => void }[] {
    const result = []
    if (this.rt.draw.active) for (const s of this.state.systems.values()) {
      const l = this.rt.layer(s.layer)
      if (s.draw && l?.visible !== false) result.push({ depth: l?.depth ?? s.depth, draw: () => this.render(s) })
    }
    return result
  }
  private render(s: System) {
    const draw = this.rt.draw, list = s.particles
    if (!draw.active || !list.length || list[list.length-1].born < this.visibleFrom) return
    // Emission appends in frame order and compaction preserves that order.
    // Find the first visible birth without scanning a long pre-seek history.
    let first = 0, end = list.length
    if (list[0].born < this.visibleFrom) {
      while (first < end) {
        const mid = (first + end) >>> 1
        if (list[mid].born < this.visibleFrom) first = mid+1
        else end = mid
      }
    }
    const layer = s.layer >= 0 ? this.rt.layer(s.layer) : undefined
    const opacity = s.alpha * (s.element?.alpha ?? 1)
    if (opacity <= 0.002 || !s.scaleX || !s.scaleY || s.element && (!s.element.scaleX || !s.element.scaleY)) return
    const tint = tintColour(s.colour,s.element?.blend ?? 0xffffff)
    this.batch.begin(layer?.x ?? 0,layer?.y ?? 0)
    if (s.element) this.batch.transform(s.element)
    if (!s.globalSpace) this.batch.transform(s)
    const blend = draw.pipeline.blend
    for (let i=first;i<list.length;i++) {
      const p = list[s.oldest ? i : list.length-1-(i-first)]
      const t = p.type, k = p.age / p.life
      const sx = p.size*t.scaleX, sy = (p.sizeY ?? p.size)*t.scaleY
      if (!sx || !sy) continue
      const alpha = overLife(t.alpha,k) * opacity
      if (alpha <= 0.002) continue
      const angle = p.orientation + (t.relative ? p.dir : 0)
      const colour = p.colour ?? (t.colours[0] === t.colours[1] && t.colours[1] === t.colours[2]
        ? t.colours[0] : overLife(t.colours,k,mergeColour))
      let texture: Texture, w: number, h: number, ox: number, oy: number
      if (t.sprite >= 0) {
        const dynamic = t.sprite >= 500_000_000 ? draw.state.dynamic.get(t.sprite) : undefined
        const sprite = dynamic?.info ?? this.rt.assets.sprites[t.sprite - SPRITE]
        if (!sprite?.frames.length) continue
        const frame = p.frame + (t.animate ? (t.stretch ? k * sprite.frames.length : p.age) : 0)
        texture = dynamic?.surface ?? sprite.frames[frameOf(frame,sprite.frames.length)]
        w = sprite.width * sx; h = sprite.height * sy
        ox = sprite.ox * sx; oy = sprite.oy * sy
      } else {
        texture = t.shape ? textures[t.shape] : null
        // The GMA emitter editor uses a radius and padded shape textures.
        // GML part_type_size uses a scale factor on the native texture.
        const size = t.shape ? 64 : 1
        w = t.preset && t.shape ? 2*sx+8 : sx*size
        h = t.preset && t.shape ? 2*sy+8 : sy*size
        ox = w/2; oy = h/2
      }
      this.batch.add(texture,t.additive ? 1 : blend,p.x,p.y,w,h,ox,oy,angle,tintColour(colour,tint),alpha)
    }
    this.batch.flush()
  }

  builtins(): Registry {
    const element = (v:Value) => {
      const item = this.state.systems.get(int(v) - elementBase)?.element
      if (!item) throw new Error('레이어에 배치된 파티클 시스템을 찾을 수 없습니다.')
      return item
    }
    const run = (fn: (a: Value[]) => void) => (a: Value[]) => { fn(a); return undefined }
    const system = (fn: (s: System, a: Value[]) => void) => run(a => fn(this.system(a[0]), a))
    const type = (fn: (t: ParticleType, a: Value[]) => void) => run(a => {
      let t = this.type(a[0])
      // A changing emitter must not recolour or resize its existing trail.
      if (t.shared) {
        t = { ...t,shared:false }
        this.state.types.set(int(a[0]),t)
      }
      fn(t,a)
    })
    const emitter = (fn: (e: Emitter, a: Value[]) => void) => run(a => fn(this.emitter(a), a))
    const config = (a: Value[]) => range(num(a[1]), num(a[2]), num(a[3]), num(a[4]))
    const gradient = (a: Value[], colour: boolean) => {
      const x = num(a[1]), y = num(a[2] ?? x)
      return a.length === 4 ? [x,y,num(a[3])] : [x,colour ? mergeColour(x, y, 0.5) : (x+y)/2,y]
    }
    const colours = type((t,a) => { t.colourMode = ''; t.colours = gradient(a,true) })
    const alpha = type((t,a) => { t.alpha = gradient(a,false) })
    const api: Registry = {
      layer_particle_get_id: a => {
        const layer = this.rt.layer(a[0])
        if (layer) for (const [id,s] of this.state.systems) {
          if (s.layer === layer.id && s.element?.name === a[1]) return elementBase+id
        }
        return -1
      },
      layer_particle_get_instance: a => { element(a[0]); return int(a[0])-elementBase },
      layer_particle_get_system: a => element(a[0]).asset,
      part_system_create: a => this.addSystem(a[0]),
      part_system_create_layer: a => this.addSystem(a[2], a[0], a[1]),
      part_system_exists: a => Number(this.state.systems.has(int(a[0]))),
      part_system_destroy: run(a => this.removeSystem(int(a[0]))),
      part_system_clear: system(s => { clearParticles(s); s.emitters.clear() }),
      part_system_position: system((s,a) => { s.x = num(a[1]); s.y = num(a[2]) }),
      part_system_depth: system((s,a) => { s.depth = num(a[1]); s.layer = -1 }),
      part_system_layer: system((s,a) => {
        const layer = this.rt.layer(a[1])
        if (!layer) throw new Error('파티클 레이어가 없습니다.')
        s.layer = layer.id; s.depth = layer.depth
        if (a[2] !== undefined) s.persistent = truth(a[2])
      }),
      part_system_get_layer: a => this.system(a[0]).layer,
      part_system_angle: system((s,a) => { s.angle = num(a[1]) }),
      part_system_global_space: system((s,a) => { s.globalSpace = truth(a[1]) }),
      part_system_colour: system((s,a) => { s.colour = int(a[1]) & 0xffffff; s.alpha = clamp(num(a[2]),0,1) }),
      part_system_draw_order: system((s,a) => { s.oldest = truth(a[1]) }),
      part_system_automatic_draw: system((s,a) => { s.draw = truth(a[1]) }),
      part_system_automatic_update: system((s,a) => { s.update = truth(a[1]) }),
      part_system_update: system(s => this.advance(s)),
      part_system_drawit: system(s => this.render(s)),
      part_type_create: () => this.addType(),
      part_type_exists: a => Number(this.state.types.has(int(a[0]))),
      part_type_destroy: run(a => this.state.types.delete(int(a[0]))),
      part_type_clear: type(t => Object.assign(t, new ParticleType())),
      part_type_shape: type((t,a) => { t.shape = clamp(int(a[1]), 0, 13); t.sprite = -1 }),
      part_type_sprite: type((t,a) => { t.sprite = int(a[1]); t.animate = truth(a[2]); t.stretch = truth(a[3]); t.random = truth(a[4]) }),
      part_type_size: type((t,a) => { t.size = config(a); t.sizeY = undefined }),
      part_type_size_x: type((t,a) => { t.sizeY ??= t.size; t.size = config(a) }),
      part_type_size_y: type((t,a) => { t.sizeY = config(a) }),
      part_type_scale: type((t,a) => { t.scaleX = num(a[1]); t.scaleY = num(a[2]) }),
      part_type_life: type((t,a) => { t.life = range(int(a[1]),int(a[2])) }),
      part_type_speed: type((t,a) => { t.speed = config(a) }),
      part_type_direction: type((t,a) => { t.direction = config(a) }),
      part_type_gravity: type((t,a) => { t.gravity = num(a[1]); t.gravityDir = num(a[2]) }),
      part_type_orientation: type((t,a) => { t.orientation = config(a); t.relative = truth(a[5]) }),
      part_type_blend: type((t,a) => { t.additive = truth(a[1]) }),
      part_type_step: type((t,a) => { t.stepCount = int(a[1]); t.stepType = int(a[2]) }),
      part_type_death: type((t,a) => { t.deathCount = int(a[1]); t.deathType = int(a[2]) }),
      part_type_alpha1: alpha, part_type_alpha2: alpha, part_type_alpha3: alpha,
      part_type_colour1: colours, part_type_colour2: colours, part_type_colour3: colours,
      part_type_colour_mix: type((t,a) => { t.colourMode = 'mix'; t.colours = a.slice(1).map(int) }),
      part_type_colour_rgb: type((t,a) => { t.colourMode = 'rgb'; t.colours = a.slice(1).map(int) }),
      part_type_colour_hsv: type((t,a) => { t.colourMode = 'hsv'; t.colours = a.slice(1).map(int) }),
      part_particles_create: system((s,a) => this.emit(s,int(a[3]),int(a[4]),num(a[1]),num(a[2]))),
      part_particles_burst:system((s,a)=>{
        const asset=int(a[3]),x=num(a[1]),y=num(a[2])
        let emitters=s.bursts.get(asset)
        if (!emitters) {
          // Borrow the preset's decoded types, but keep them alive with the
          // receiving system. A repeated burst must not allocate a new system.
          const id=this.addSystem(asset),preset=this.system(id)
          emitters=[...preset.emitters.values()]
          s.bursts.set(asset,emitters)
          s.presets.push(...preset.presets)
          this.state.systems.delete(id)
        }
        for (const e of emitters) if (e.enabled) {
          this.emit(s,e.type,e.rate,0,0,{...e,x1:e.x1+x,x2:e.x2+x,y1:e.y1+y,y2:e.y2+y})
        }
      }),
      part_particles_create_colour: system((s,a) => this.emit(s,int(a[3]),int(a[5]),num(a[1]),num(a[2]),undefined,int(a[4]))),
      part_particles_count: a => { const s = this.system(a[0]); return s.particles.length + s.hidden },
      part_particles_clear: system(clearParticles),
      part_emitter_create: a => this.addEmitter(this.system(a[0])),
      part_emitter_exists: a => Number(this.system(a[0]).emitters.has(int(a[1]))),
      part_emitter_destroy: system((s,a) => s.emitters.delete(int(a[1]))),
      part_emitter_destroy_all: system(s => s.emitters.clear()),
      part_emitter_clear: emitter(e => Object.assign(e, new Emitter())),
      part_emitter_enable: emitter((e,a) => { e.enabled = truth(a[2]) }),
      part_emitter_region: emitter((e,a) => {
        e.x1 = num(a[2]); e.x2 = num(a[3]); e.y1 = num(a[4]); e.y2 = num(a[5])
        e.shape = int(a[6]); e.distribution = int(a[7])
      }),
      part_emitter_delay: emitter((e,a) => { e.delay = period(this.rt.config.fps, num(a[2]),num(a[3]),int(a[4])) }),
      part_emitter_interval: emitter((e,a) => { e.interval = period(this.rt.config.fps, num(a[2]),num(a[3]),int(a[4])) }),
      part_emitter_stream: emitter((e,a) => {
        if (!e.rate || e.burst) e.next = this.sample(e.delay)
        e.type = int(a[2]); e.rate = int(a[3]); e.burst = false
      }),
      part_emitter_burst: emitter((e,a) => this.emit(this.system(a[0]),int(a[2]),int(a[3]),0,0,e)),
    }
    for (const field of ['x','y','scaleX','scaleY','angle','blend','alpha'] as const) {
      const suffix = field === 'scaleX' ? 'xscale' : field === 'scaleY' ? 'yscale' : field
      api['layer_particle_' + suffix] = run(a => { element(a[0])[field] = num(a[1]) })
      api['layer_particle_get_' + suffix] = a => element(a[0])[field]
    }
    for (const key of Object.keys(api)) if (key.includes('colour')) api[key.replace('colour', 'color')] = api[key]
    return api
  }
}
