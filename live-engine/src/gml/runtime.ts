import { projectOptions, type EngineOptions } from '../options.ts'
import { applyDebugInput, avoidance, initializeSampleArena, rememberPlayer, startMusic } from '../profiles/avoidance.ts'
import { eventPath, scriptPath, placementPath, roomPath, roomInstancePath } from './paths.ts'
import { SeededRng } from './SeededRng.ts'
import type { GmlObject, GmlProject } from '../types/gml.ts'
import { constants, coreBuiltins } from './builtins.ts'
import type { Registry } from './builtins.ts'
import { ALL, int, MissingSymbol, NOONE, num, str, Struct, truth } from './values.ts'
import type { Method, Source, Value } from './values.ts'
import { GmlVM, ParseCache } from './vm.ts'
import type { VmHost } from './vm.ts'
import { VirtualData } from './virtualData.ts'
import { eventTypes, isGmliveScript, resolveProject } from './resources.ts'
import type { GmlAssets, GmRoom, RoomInstance } from './resources.ts'
import { advance, bounds, CURVE, FONT, INSTANCE, Instance, OBJECT, overlap, PARTICLE, ROOM, setField, SHADER, SOUND, SPRITE } from './geometry.ts'
import { activeSounds, advanceVoices, audioBuiltins, captureMusic } from './audio.ts'
import type { MusicClip, Voice } from './audio.ts'
export type { SoundEvent } from './audio.ts'
import { PATH, TIMELINE, SEQUENCE, TILESET } from './geometry.ts'
import { advancePath, advanceTimeline, initMotion, momentPath, motionBuiltins } from './motion.ts'
import { RoomScene } from './scene.ts'
import { planRoomEdit } from './liveRoom.ts'
import { tileBuiltins, type TileMap } from './tiles.ts'
import type { Element } from './sequences.ts'
import type { RoomEffect } from '../render/effects.ts'
import { worldBuiltins } from './worldBuiltins.ts'
import { DrawSystem } from '../render/drawing.ts'
import { bufferConstants } from './modelBuffers.ts'
import { graphicsConstants } from './graphics3d.ts'
import { initProperties, propertyDefaults } from './properties.ts'
import type { RenderSink } from '../render/drawing.ts'
import { Particles } from '../render/particles.ts'

function followCamera(origin:number, target:number, size:number, limit:number, border=size/2, speed=-1) {
  const margin = Math.max(0, Math.min(border,size/2))
  const desired = Math.max(target-size+margin, Math.min(origin,target-margin))
  const delta = desired-origin
  const step = speed < 0 ? delta : Math.max(-speed,Math.min(speed,delta))
  return Math.max(0,Math.min(limit-size,origin+step))
}

export interface GmlInput {
  keys?: number[]
  pressed?: number[]
  released?: number[]
  mouse?: { x: number; y: number; buttons: number; width?: number; height?: number }
  mousePressed?: number
  mouseReleased?: number
  invincible?: boolean
  showHitbox?: boolean
  infiniteJump?: boolean
  teleport?: boolean
  revive?: boolean
}
export interface PreviewOptions {
  engine?: Partial<EngineOptions>
  particleStartFrame?: number
  roomTempos?: import('../worker/messages.ts').RoomTempo[]
  seed?: number
  bpm?: number
  offset?: number
  musicDuration?: number
  cache?: ParseCache
  renderer?: RenderSink
}
interface Handler { object: number; key: string; source: Source }
interface ClassInfo {
  defaults?: ReturnType<typeof propertyDefaults>
  resource: GmlObject
  subclasses: Set<number>
  ancestry: number[]
  events: Map<string, Handler>
  collisions: Map<number, Handler>
  input: [string, number, Handler][]
}
interface EventContext { instance: Instance; handler: Handler; other?: Instance; previous?: EventContext }
export interface Layer {
  name: string; id: number; depth: number; visible: boolean
  x?: number; y?: number
  background?: { sprite: number; htiled: boolean; vtiled: boolean; stretch: boolean; colour: number; frame?:number; speed?:number }
  hspeed?:number; vspeed?:number
  map?:TileMap; tileset?:number; path?:number; colour?:number
  elements?:Element[]; effect?:RoomEffect; effectEnabled?:boolean
}
export class WorldState {
  frame = 0
  currentRoom = ROOM
  roomStartFrame = 0
  nextRoom?: number
  restarting = false
  ended = false
  lastPlayer?: { x: number; y: number; object: number; layer: number; effects?: Set<number> }
  viewX = 0
  viewY = 0
  viewWidth: number
  viewHeight: number
  outputWidth: number
  outputHeight: number
  guiWidth = 0
  guiHeight = 0
  constructor({width,height}: EngineOptions) {
    this.outputWidth = this.viewWidth = width
    this.outputHeight = this.viewHeight = height
    this.mouseX = width / 2
    this.mouseY = height / 2
  }
  viewTarget = NOONE
  layers: Layer[] = []
  elements?:Map<number,Element>
  elementSerial=10000
  serial = INSTANCE
  instances = new Map<number, Instance>()
  caption = ''
  fullscreen = false
  volume = 1
  nextTimer = -100_000
  timers = new Map<number, {
    callback: Method; owner: Struct; due: number; period: number; args: Value[]; remaining: number
  }>()
  audioSerial = 1
  voices = new Map<number, Voice>()
  music: MusicClip[] = []
  keys = new Set<number>()
  pressed = new Set<number>()
  released = new Set<number>()
  mouseX: number
  mouseY: number
  mouse = 0
  mousePressed = 0
  mouseReleased = 0
  logs: string[] = []
  data = new VirtualData()
}
const alive = (i: Instance) => i.active && !i.destroyed

export class GmlRuntime implements VmHost {
  project: GmlProject
  readonly assets: GmlAssets
  readonly rng: SeededRng
  readonly vm: GmlVM
  readonly seed: number
  private readonly tempos = new Map<string, { bpm:number; beatOffsetSec:number }>()
  private readonly defaultBpm: number
  private readonly defaultOffset: number
  get bpm() { return this.tempos.get(this.room.name)?.bpm ?? this.defaultBpm }
  get offset() { return this.tempos.get(this.room.name)?.beatOffsetSec ?? this.defaultOffset }
  get roomFrame() { return this.state.frame - this.state.roomStartFrame }
  readonly classes = new Map<number, ClassInfo>()
  // Fast event lookup by object id. Inheritance and hot edits share the same
  // handler object, so this stays valid across instance changes and seeks.
  private handlers = new Map<string, Handler[]>()
  private boundaryTypes = new Set<number>()
  readonly ids = new Map<string, number>()
  readonly assetNames = new Map<number, string>()
  readonly draw: DrawSystem
  private readonly scene?:RoomScene
  readonly particles: Particles
  readonly musicDuration: number
  get sounds() { return activeSounds(this) }
  private functions: Registry = Object.create(null)
  private event?: EventContext
  private firstIdThisTick = INSTANCE
  private byClass = new Map<number, Instance[]>()
  private inTransition = false
  private roomChanges = 0
  pendingRoom?: string
  private afterRoom?: () => void
  state: WorldState
  readonly config: Readonly<EngineOptions>
  readonly bundledTemplate: boolean
  private readonly playerId: number
  private readonly gameOverId: number
  private readonly hazardIds = new Set<number>()

  constructor(base: GmlAssets, project: GmlProject, options: PreviewOptions = {}) {
    this.config = projectOptions(base, options.engine,project.room)
    this.bundledTemplate = base.bundledTemplate === true && !base.native
    this.state = new WorldState(this.config)
    this.project = project
    this.assets = resolveProject(base, project)
    this.seed = options.seed ?? 42
    this.defaultBpm = options.bpm ?? (base.native ? 120 : 140)
    this.defaultOffset = options.offset ?? 0
    for (const t of options.roomTempos ?? []) this.tempos.set(t.room,t)
    this.musicDuration = options.musicDuration ?? 0
    this.rng = new SeededRng(this.seed)
    this.vm = new GmlVM(this, options.cache)
    // Fail parsing before touching the current session's shaders and surfaces.
    this.link()
    const bindings = this.config.studio
    this.playerId = this.id(bindings?.player ?? (this.bundledTemplate ? avoidance.player : undefined))
    this.gameOverId = this.id(bindings?.gameOver ?? (this.bundledTemplate ? avoidance.gameOver : undefined))
    for (const name of bindings?.hazards ?? (this.bundledTemplate ? [avoidance.hazard] : [])) {
      for (const id of this.classes.get(this.id(name))?.subclasses ?? []) this.hazardIds.add(id)
    }
    this.draw = new DrawSystem(this, options.renderer)
    if (this.assets.streamed) this.scene=new RoomScene(this)
    this.particles = new Particles(this)
    this.particles.visibleFrom = options.particleStartFrame ?? 0
    this.installBuiltins()
    this.boot()
  }
  get frame() { return this.state.frame }
  get global() { return this.vm.global }
  get mouseX() {
    const s = this.state
    return s.viewX + (this.config.roomViewport ? s.mouseX * s.viewWidth / s.outputWidth : s.mouseX)
  }
  get mouseY() {
    const s = this.state
    return s.viewY + (this.config.roomViewport ? s.mouseY * s.viewHeight / s.outputHeight : s.mouseY)
  }
  get room(): GmRoom { return this.assets.rooms[this.state.currentRoom - ROOM] }
  get player(): Instance | undefined { return this.targets(this.playerId)[0] }
  get gameOver() { return this.targets(this.gameOverId) }
  get dead() { return this.gameOver.length > 0 && !this.player }
  get hazards() {
    if (!this.hazardIds.size) return 0
    let count = 0
    for (const i of this.targets(ALL)) if (this.hazardIds.has(i.fields.object_index)) count++
    return count
  }
  get context() { return this.event }
  id(name?: string) { return name ? this.ids.get(name) ?? -1 : -1 }
  of(name: string) { return this.targets(this.id(name)) }
  box(i: Instance, x?: number, y?: number) { return bounds(i, this.assets.sprites, x, y, this.draw.state.dynamic) }
  layer(v: Value) { return this.state.layers.find(l => l.name === v || l.id === v) }
  addLayer(depth: number, name?: string) {
    const layers = this.state.layers
    if (layers.length >= 1024) throw new Error('레이어 한도를 넘었습니다.')
    const id = layers.reduce((n, l) => Math.max(n, l.id + 1), 1)
    const layer = { name: name || '_depth_' + depth + '_' + id, depth, id, visible: true }
    layers.push(layer)
    return layer
  }
  atDepth(depth: number) {
    return this.state.layers.find(l => l.depth === depth && l.name.startsWith('_depth_')) ?? this.addLayer(depth)
  }
  private link() {
    const a = this.assets
    Object.assign(this.vm.names, constants, {
      GM_build_type: 'run',
      fps: this.config.fps, fps_real: this.config.fps, room_speed: this.config.fps, delta_time: 1_000_000 / this.config.fps, room_first: ROOM, room_last: ROOM + a.rooms.length - 1,
      view_camera: [0], view_wport: [this.config.width], view_hport: [this.config.height], view_xport: [0], view_yport: [0],
      view_visible: [1], view_enabled: 1, view_current: 0,
    })
    const link = (list: (string | { name: string })[], offset: number) => {
      list.forEach((item, index) => {
        const name = typeof item === 'string' ? item : item.name
        this.ids.set(name, offset + index)
        this.assetNames.set(offset + index, name)
        this.vm.names[name] = offset + index
      })
    }
    link(a.objects, OBJECT)
    link(a.sprites, SPRITE)
    link(a.rooms, ROOM)
    link(a.sounds, SOUND)
    link(a.shaders, SHADER)
    link(a.particles, PARTICLE)
    link(a.fonts, FONT)
    link(a.curves ?? [], CURVE)
    if (a.streamed) {
      Object.assign(this.vm.names,bufferConstants,graphicsConstants)
      link(a.paths??[],PATH)
      link(a.sequences??[],SEQUENCE)
      link(a.tilesets??[],TILESET)
      link(this.project.timelines??[],TIMELINE)
      Object.assign(this.vm.names, {path_action_stop:0,path_action_restart:1,path_action_continue:2,path_action_reverse:3,
        tile_index_mask:0x7ffff,tile_mirror:0x10000000,tile_flip:0x20000000,tile_rotate:0x40000000})
      for (const t of this.project.timelines??[]) {
        for (const [n,body] of Object.entries(t.moments)) this.vm.register(momentPath(t.name,n),body)
      }
    }
    for (const s of a.scripts) this.vm.register(scriptPath(s.name), s.code, true)
    for (const o of a.objects) {
      const id = this.id(o.name)
      const events = new Map<string, Handler>()
      for (const [key, text] of Object.entries(o.events)) {
        events.set(key, { object: id, key, source: this.vm.register(eventPath(o.name, key), text) })
      }
      this.classes.set(id, { resource: o, ancestry: [], subclasses: new Set(), events, collisions: new Map(), input: [] })
    }
    this.indexEvents()
    for (const room of a.rooms) if (!room.deferred) this.linkRoom(room)
    this.project.instances.forEach((i, index) => { if (i.code) this.vm.register(placementPath(index, i), i.code) })
  }
  private indexEvents() {
    this.handlers.clear()
    this.boundaryTypes.clear()
    for (const [id, cls] of this.classes) {
      cls.input=[]
      cls.collisions.clear()
      cls.ancestry=[]
      for (let parent = id; parent >= OBJECT;) {
        const info = this.classes.get(parent)!
        cls.ancestry.push(parent)
        info.subclasses.add(id)
        for (const [key, handler] of info.events) if (!cls.events.has(key)) cls.events.set(key, handler)
        parent = this.id(info.resource.parent)
      }
      if (this.assets.streamed) cls.defaults=propertyDefaults(cls.ancestry.map(k=>this.classes.get(k)!.resource).reverse())
      for (const [key, handler] of cls.events) {
        let table = this.handlers.get(key)
        if (!table) this.handlers.set(key, table = [])
        table[id] = handler
        if (key === 'Other_0' || key === 'Other_1') this.boundaryTypes.add(id)
        if (key.startsWith('Collision_')) cls.collisions.set(this.id(key.slice(10)), handler)
        if (/^(Keyboard|KeyPress|KeyRelease)_/.test(key)) {
          const [type, n] = key.split('_')
          cls.input.push([type, Number(n), handler])
        }
      }
    }
  }
  private linkRoom(room: GmRoom) {
    if (this.assets.streamed && this.project.roomCodes) {
      const code = this.project.roomCodes[room.name]
      if (code) this.vm.register(roomPath(room.name),code)
      return // Placement source belongs to the Studio draft, not the disk page.
    }
    if (room.code) this.vm.register(roomPath(room.name), room.code)
    for (const i of room.instances) if (i.code) this.vm.register(roomInstancePath(room.name,i.name),i.code)
  }
  releaseRoomSources(room: GmRoom) {
    if (this.assets.streamed && this.project.roomCodes) return
    // Retain sources still referenced by closures. The parse cache bounds
    // any remaining inactive entries and makes subsequent visits cheap.
    if (room.code) this.vm.sources.delete(roomPath(room.name))
    for (const i of room.instances) if (i.code) this.vm.sources.delete(roomInstancePath(room.name,i.name))
  }
  symbols() { return { functions: Object.keys(this.functions), names: Object.keys(this.vm.names) } }
  installBuiltins() {
    this.functions = Object.assign(Object.create(null),
      coreBuiltins(this.vm, this.rng, this.seed), this.state.data.builtins(this.vm,this.assets),
      worldBuiltins(this), audioBuiltins(this), this.draw.builtins(), this.particles.builtins())
    if (this.scene) Object.assign(this.functions,motionBuiltins(this),tileBuiltins(this),this.scene.builtins())
    if (this.assets.gmliveDisabled) this.functions.live_call = () => 0
    this.byClass.clear()
  }
  // A playing preview can replace ordinary event bodies without rewinding
  // player input, alarms or particles. Structural changes require a fresh boot.
  planRoomEdit(next:GmRoom) {
    return planRoomEdit(this,next,this.scene!)
  }
  patchEvents(project: GmlProject, roomSources:{path:string;text:string}[] = [], live=false) {
    const shape = (p: GmlProject) => JSON.stringify({
      ...p, objects: p.objects.map(o => ({ ...o, events: live ? undefined : Object.keys(o.events) })),
      scripts: this.assets.streamed ? p.scripts.map(s=>s.name) : p.scripts,
      shaders: live ? p.shaders.map(s=>s.name) : p.shaders,
      timelines: p.timelines?.map(t=>[t.name,Object.keys(t.moments)]),
    })
    if (shape(this.project) !== shape(project)) return false
    const next = resolveProject(this.assets, project)
    const edits: { handler?: Handler; path:string; text: string }[] = []
    let reindex=false
    for (const item of next.objects) {
      const info = this.classes.get(this.id(item.name))
      if (!info) return false
      if (live) for (const [key,handler] of info.events) {
        if (handler.object!==this.id(item.name) || Object.hasOwn(item.events,key)) continue
        if (/#macro|\b(?:enum|static)\b/.test(handler.source.text)) return false
        reindex=true
      }
      for (const [key, text] of Object.entries(item.events)) {
        const existing = info.events.get(key)
        const handler = existing?.object===this.id(item.name) ? existing : undefined
        if (!handler && !live) return false
        if (!handler) reindex=true
        if (handler?.source.text === text) continue
        if ((!live && !/^(Step|Draw|Alarm|Keyboard|KeyPress|KeyRelease|Collision)_/.test(key)) ||
            /#macro|\benum\b|\bstatic\b/.test(text + '\n' + (handler?.source.text??''))) return false
        edits.push({ handler,path:eventPath(item.name,key),text })
      }
    }
    const scripts = this.assets.streamed ? project.scripts.flatMap((s,i)=>
      isGmliveScript(s.name) || this.project.scripts[i].code === s.code ? [] : [{path:scriptPath(s.name),text:s.code}]) : []
    const bodies = edits.map(e => ({path:e.path,text:e.text}))
    for (const [i,t] of (project.timelines??[]).entries()) {
      const prior=this.project.timelines![i]
      if (t===prior) continue
      for (const [n,text] of Object.entries(t.moments)) {
        const old=prior.moments[n]
        if (old===text) continue
        if (/#macro|\b(?:enum|static)\b/.test(old+'\n'+text)) return false
        bodies.push({path:momentPath(t.name,n),text})
      }
    }
    const shadersChanged=live && project.shaders!==this.project.shaders &&
      JSON.stringify(project.shaders)!==JSON.stringify(this.project.shaders)
    const ready = this.vm.replaceEventSources(bodies.concat(roomSources),scripts,
      shadersChanged ? ()=>this.draw.replaceShaders(next.shaders) : undefined)
    if (!ready) return false
    if (reindex) {
      // Rebuild inherited dispatch, keyboard and collision tables together.
      // Existing instances retain their fields, alarms and object IDs.
      for (const item of next.objects) {
        const id=this.id(item.name), cls=this.classes.get(id)!
        for (const [key,h] of cls.events) {
          if (h.object===id && !Object.hasOwn(item.events,key)) this.vm.sources.delete(h.source.path)
        }
        cls.events.clear()
        for (const key of Object.keys(item.events)) {
          cls.events.set(key,{object:id,key,source:this.vm.sources.get(eventPath(item.name,key))!})
        }
      }
      this.indexEvents()
    } else edits.forEach((e, n) => { e.handler!.source = ready[n] })
    if (this.assets.streamed) {
      for (const item of next.objects) this.classes.get(this.id(item.name))!.resource=item
      this.assets.scripts = next.scripts
      this.assets.objects = next.objects
      this.assets.shaders = next.shaders
    }
    this.project = project
    return true
  }
  private boot() {
    const selected = this.id(this.project.room)
    this.state.currentRoom = selected
    this.vm.initialize(new Struct())
    const started = this.bundledTemplate && initializeSampleArena(this,selected,() => this.setupLayers())
    this.enter(selected,true,started)
    // An explicit initializer uses ordinary room events and persistence. It
    // only redirects the first transition, never a later room_goto or restart.
    const target = this.config.studio?.targetRoom
    if (target && target !== this.project.room && !this.state.ended) {
      const id = this.id(target)
      if (!this.assets.rooms[id-ROOM]) throw new Error('미리보기 룸을 찾을 수 없습니다. ' + target)
      this.state.restarting = false
      this.goto(id)
    }
    this.transition()
    if (this.pendingRoom) this.afterRoom = () => this.render(true)
    else this.render(true)
  }
  private setupLayers() {
    if (this.scene && this.room.scene) return this.scene.setup()
    this.state.layers = this.room.layers.map((l, index) => ({ ...l, id: index + 1 }))
    for (const l of this.room.backgrounds ?? []) {
      this.state.layers.push({
        name:l.name, depth:l.depth, visible:l.visible, id:this.state.layers.length+1, x:l.x, y:l.y,
        background: { sprite:l.spriteId ? this.id(l.spriteId.name) : -1, htiled:!!l.htiled,
          vtiled:!!l.vtiled, stretch:!!l.stretch, colour:l.colour ?? 0xffffffff },
      })
    }
    for (const l of this.room.assetLayers ?? []) {
      if (!this.layer(l.name)) this.state.layers.push({
        name:l.name,depth:l.depth,id:this.state.layers.length+1,visible:l.visible,x:l.x,y:l.y,
      })
    }
  }
  private enter(room: number, initial: boolean, initializedWorld = false) {
    const s = this.state
    const gameStart = initial || s.restarting || (!this.assets.native && room === ROOM)
    s.restarting = false
    if (!this.assets.rooms[room - ROOM]) throw new Error(`룸을 찾을 수 없습니다. ${room}`)
    if (!initial) {
      this.emit('Other_5')
      this.scene?.clear()
      for (const i of Array.from(s.instances.values())) {
        if (!i.fields.persistent) this.destroy(i, false)
      }
      this.purge()
      this.particles.roomEnd()
    }
    s.currentRoom = room
    if (this.assets.native) {
      s.roomStartFrame = s.frame
      s.music = []
    }
    s.lastPlayer = undefined
    s.viewX = s.viewY = 0
    s.viewTarget = NOONE
    const previousLayers = new Map(s.layers.map(l => [l.id,l]))
    this.setupLayers()
    if (this.config.roomViewport) {
      const {output,view,width,height} = this.room
      this.draw.setOutput(output?.width ?? this.config.width, output?.height ?? this.config.height)
      s.viewX = view?.x ?? 0
      s.viewY = view?.y ?? 0
      s.viewWidth = view?.width ?? width
      s.viewHeight = view?.height ?? height
      const target = this.id(view?.target)
      if (this.classes.has(target)) s.viewTarget = target
      // Present a single camera but retain its authored slot. A project may
      // leave viewport zero hidden and use view_camera[view_current] instead.
      const slot = view?.index ?? 0
      const slots = (value:number, empty=0) => {
        const values = Array<number>(8).fill(empty)
        values[slot] = value
        return values
      }
      Object.assign(this.vm.names,{
        view_current:slot,view_camera:slots(0,-1),view_enabled:Number(!!view),view_visible:slots(Number(!!view)),
        view_wport:slots(s.outputWidth),view_hport:slots(s.outputHeight),
        view_xport:slots(view?.xport ?? 0),view_yport:slots(view?.yport ?? 0),
      })
    }
    this.particles.enterRoom(previousLayers)
    for (const i of s.instances.values()) {
      i.active = true
      i.placement = undefined
      // Numeric layer IDs are local to each room. Carry the named layer
      // with a persistent instance if the destination has no matching layer.
      const previous = previousLayers.get(i.fields.layer)
      const l = previous && !previous.name.startsWith('_depth_')
        ? this.layer(previous.name) ?? this.addLayer(previous.depth, previous.name)
        : this.atDepth(i.fields.depth)
      i.fields.layer = l.id
      i.fields.depth = l.depth
    }
    this.byClass.clear()
    const r = this.room
    const native = this.assets.native && (!this.assets.streamed || this.project.roomCodes)
      ? new Map(r.instances.map(i => [i.name,i])) : undefined
    for (const data of native ? [] : r.instances) {
      if (data.ignore) continue
      const layer = this.layer(data.layer)
      if (!layer) continue
      this.spawnPlacement(data,layer)
    }
    this.project.instances.forEach((item, index) => {
      if (item.room !== r.name) return
      const original = item.nativeId ? native?.get(item.nativeId) : undefined
      const obj = this.create(this.id(item.object), item.x, item.y, this.layer(item.layer)!, undefined, original)
      if (!obj.destroyed && item.code) this.vm.execute(this.vm.sources.get(placementPath(index, item))!, obj)
    })
    this.scene?.step(false)
    if (gameStart) {
      for (const i of this.targets(ALL)) {
        if (!initializedWorld || i.fields.object_index !== this.id(avoidance.world)) this.dispatch(i, 'Other_2')
      }
    }
    if (this.project.roomCodes ? this.project.roomCodes[r.name] : r.code)
      this.vm.execute(this.vm.sources.get(roomPath(r.name))!, new Struct())
    // The export appends scrPlayMusic to objWorld's Room Start. Keep the
    // same handle visible to later Room Start events when a BGM is attached.
    const music = this.bundledTemplate && this.musicDuration > 0 && r.name === this.project.room
    for (const i of this.targets(ALL)) {
      if (!alive(i)) continue
      this.dispatch(i, 'Other_4')
      if (music && alive(i)) startMusic(this,i)
    }
    this.purge()
  }
  spawnPlacement(data:GmRoom['instances'][number], layer:Layer) {
    const obj = this.create(this.id(data.objectId.name), data.x, data.y, layer, undefined, data)
    obj.placement = data.name
    if (!obj.destroyed && data.code) this.vm.execute(this.vm.sources.get(roomInstancePath(this.room.name,data.name))!,obj)
  }
  redraw() {
    this.vm.resetBudget()
    this.render(true)
  }
  goto(id: number) { this.state.nextRoom = id }
  // A streamed room suspends only at the room boundary. Never repeat Step,
  // Destroy, audio events or input edges while the host supplies its data.
  resumeRoom(room: GmRoom) {
    if (!this.afterRoom || this.pendingRoom !== room.name || room.deferred) throw new Error('잘못된 룸 응답입니다.')
    this.linkRoom(room)
    this.assets.rooms[this.id(room.name)-ROOM] = room
    this.pendingRoom = undefined
    this.transition(true)
    if (!this.pendingRoom) {
      const finish = this.afterRoom
      this.afterRoom = undefined
      finish()
    }
  }
  private transition(resuming = false) {
    if (this.inTransition) return
    this.inTransition = true
    if (!resuming) this.roomChanges = 0
    try {
      while (this.state.nextRoom !== undefined) {
        const target = this.assets.rooms[this.state.nextRoom-ROOM]
        if (target && (target.deferred || (this.assets.streamed && !resuming))) {
          this.pendingRoom = target.name
          return
        }
        resuming = false
        if (++this.roomChanges > 12) throw new Error('룸 전환이 순환합니다. Room Start 코드를 확인하세요.')
        const room = this.state.nextRoom
        this.state.nextRoom = undefined
        this.enter(room, false)
      }
    } finally { this.inTransition = false }
  }

  targets(value: Value): readonly Instance[] {
    if (Array.isArray(value)) {
      this.vm.spend(value.length)
      const unique = new Set<Instance>()
      for (const entry of value) {
        if (typeof entry !== 'number') throw new Error('오브젝트 또는 인스턴스 ID 배열이 필요합니다.')
        for (const i of this.targets(entry)) { this.vm.spend(); unique.add(i) }
      }
      return Array.from(unique)
    }
    if (typeof value !== 'number') return []
    if (value >= INSTANCE) {
      const i = this.state.instances.get(value)
      return i && alive(i) ? [i] : []
    }
    const cached = this.byClass.get(value)
    if (cached) return cached
    const cls = this.classes.get(value)
    if (!cls && value !== ALL) return []
    const result: Instance[] = []
    for (const i of this.state.instances.values()) if (alive(i) && (!cls || cls.subclasses.has(i.fields.object_index))) result.push(i)
    this.byClass.set(value, result)
    return result
  }
  invalidate() { this.byClass.clear() }
  create(object: number, x: number, y: number, layer: Layer, init?: Struct, data?: RoomInstance): Instance {
    const s = this.state
    if (s.instances.size >= 6000) throw new Error('동시 인스턴스가 6,000개를 넘었습니다. 룸 밖의 탄을 정리하세요.')
    if (!layer) throw new Error('인스턴스 레이어가 없습니다.')
    const cls = this.classes.get(object)
    const resource = cls?.resource
    if (!resource) throw new Error(`오브젝트를 찾을 수 없습니다. ${object}`)
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('생성할 위치가 올바르지 않습니다.')
    const i = new Instance(s.serial++, object, x, y, layer.id, layer.depth)
    if (this.assets.streamed) initMotion(i)
    const f = i.fields
    f.mask_index = this.id(resource.mask)
    f.sprite_index = this.id(resource.sprite)
    f.visible = Number(resource.visible !== false)
    f.solid = Number(!!resource.solid)
    f.persistent = Number(!!resource.persistent)
    if (data) {
      f.image_xscale = data.scaleX ?? 1
      f.image_yscale = data.scaleY ?? 1
      f.image_angle = data.rotation ?? 0
      f.image_index = data.imageIndex ?? 0
      f.image_speed = data.imageSpeed ?? 1
      const colour = data.colour ?? 0xffffffff
      f.image_blend = colour & 0xffffff
      f.image_alpha = (colour >>> 24) / 255
    }
    if (cls.defaults) initProperties(f,cls.defaults,data?.properties)
    if (init) for (const [key, value] of Object.entries(init.fields)) this.writeField(i, key, value)
    s.instances.set(i.id, i)
    // Track children by emitter identity. Unrelated blood in the room belongs
    // to the project even when it happens to be at the same position.
    const effects = s.lastPlayer?.effects
    if (effects && this.event && effects.has(this.event.instance.id) && object === this.id(avoidance.blood)) {
      effects.add(i.id)
    }
    this.invalidate()
    this.dispatch(i, 'Create_0')
    return i
  }
  destroy(i: Instance, event = true) {
    if (i.destroyed || i.destroying) return
    i.destroying = true
    const object = i.fields.object_index
    if ((this.config.studio?.revive ?? this.bundledTemplate) && this.classes.get(object)?.ancestry.includes(this.playerId)) {
      rememberPlayer(this,i,this.firstIdThisTick)
    }
    if (event) this.dispatch(i, 'Destroy_0')
    this.dispatch(i, 'CleanUp_0')
    i.destroyed = true
    this.invalidate()
  }
  private purge() {
    for (const [id, obj] of this.state.instances) if (obj.destroyed) this.state.instances.delete(id)
  }
  private invoke(instance: Instance, handler: Handler, other?: Instance) {
    const previous = this.event
    this.event = { instance, handler, previous, other }
    try { return this.vm.execute(handler.source, instance, other) } finally { this.event = previous }
  }
  dispatch(i: Instance, key: string, other?: Instance, object = i.fields.object_index) {
    const handler = this.handlers.get(key)?.[object]
    if (!handler || i.destroyed) return false
    this.invoke(i, handler, other)
    return true
  }
  inherited() {
    const ctx = this.event
    if (!ctx) return
    const parent = this.classes.get(ctx.handler.object)?.resource.parent
    if (parent) this.dispatch(ctx.instance, ctx.handler.key, ctx.other, this.id(parent))
  }
  private emit(key: string, items?: readonly Instance[]) {
    const table = this.handlers.get(key)
    if (!table) return
    for (const i of items ?? this.targets(ALL)) {
      const handler = table[i.fields.object_index]
      if (handler && alive(i)) {
        this.invoke(i,handler)
        if (this.state.nextRoom !== undefined && key.startsWith('Step_')) return
      }
    }
  }
  readField(i: Struct, name: string): Value {
    const s = this.state
    switch (name) {
      case 'room': return s.currentRoom
      case 'room_width': return this.room.width
      case 'room_height': return this.room.height
      case 'mouse_x': return this.mouseX
      case 'mouse_y': return this.mouseY
      case 'mouse_button': return s.mouse & 1 ? 1 : s.mouse & 2 ? 2 : s.mouse & 4 ? 3 : 0
      case 'current_time': return s.frame * 1000 / this.config.fps
      case 'instance_count': return this.targets(ALL).length
      case 'instance_id': return this.targets(ALL).map(instance => instance.id)
      case 'keyboard_key': return Array.from(s.keys).at(-1) ?? 0
      case 'keyboard_lastkey': return Array.from(s.pressed).at(-1) ?? 0
      case 'event_type': return eventTypes.indexOf(this.event?.handler.key.split('_')[0] ?? '')
      case 'event_number': return Number(this.event?.handler.key.split('_')[1] ?? 0)
      case 'event_object': return this.event?.handler.object ?? -1
      case 'studio_frame': return this.roomFrame
      case 'studio_time': return this.roomFrame / this.config.fps
      case 'studio_bpm': return this.bpm
      case 'studio_beat': return (this.roomFrame / this.config.fps - this.offset) * this.bpm / 60
    }
    if (!(i instanceof Instance)) return undefined
    const f = i.fields, sprite = this.draw.spriteInfo(f.sprite_index)
    switch (name) {
      case 'image_number': return sprite?.frames.length ?? 0
      case 'sprite_width': return (sprite?.width ?? 0) * Math.abs(f.image_xscale)
      case 'sprite_height': return (sprite?.height ?? 0) * Math.abs(f.image_yscale)
      case 'sprite_xoffset': return (sprite?.ox ?? 0) * f.image_xscale
      case 'sprite_yoffset': return (sprite?.oy ?? 0) * f.image_yscale
      case 'bbox_left': return this.box(i).left
      case 'bbox_top': return this.box(i).top
      case 'bbox_right': return this.box(i).right - 1
      case 'bbox_bottom': return this.box(i).bottom - 1
      default: return f[name]
    }
  }
  writeField(i: Struct, name: string, value: Value) {
    if (!(i instanceof Instance)) { i.fields[name] = value; return }
    if (name === 'layer') {
      const layer = this.layer(value)
      if (!layer) throw new Error(`현재 룸에 없는 레이어입니다. ${str(value)}`)
      i.fields.depth = layer.depth
      i.fields.layer = layer.id
      return
    }
    if (name === 'depth') i.fields.layer = this.atDepth(num(value)).id
    if (name === 'room') { this.goto(int(value)); return }
    setField(i, name, value)
  }
  callBuiltin(name: string, args: Value[], self: Struct, other?: Struct) {
    const fn = this.functions[name]
    if (!fn) throw new MissingSymbol(`미리보기에서 지원하지 않거나 정의되지 않은 함수입니다. ${name}()`)
    return fn(args, self, other)
  }
  accessor(target: Value, kind: 'list' | 'map' | 'grid') { return this.state.data.access(target, kind) }
  log(text: string) {
    this.state.logs.push(`[${this.frame}] ${text.slice(0, 512)}`)
    if (this.state.logs.length > 60) this.state.logs.shift()
  }
  key(set: Set<number>, code: number) {
    return code === 0 ? !set.size : code === 1 ? !!set.size : set.has(code)
  }
  clearKeys() {
    this.state.keys.clear()
    this.state.pressed.clear()
    this.state.released.clear()
    this.state.mouse = this.state.mousePressed = this.state.mouseReleased = 0
  }
  private readonly purgeAfterRevive = () => this.purge()
  private setInput(input: GmlInput) {
    const s = this.state
    const keys = new Set(input.keys)
    s.pressed = new Set(input.pressed)
    s.released = new Set(input.released)
    for (const key of keys) if (!s.keys.has(key)) s.pressed.add(key)
    for (const key of s.keys) if (!keys.has(key)) s.released.add(key)
    s.keys = keys
    const buttons = input.mouse?.buttons ?? 0
    s.mousePressed = (buttons & ~s.mouse) | (input.mousePressed ?? 0)
    s.mouseReleased = (s.mouse & ~buttons) | (input.mouseReleased ?? 0)
    s.mouse = buttons
    if (input.mouse) {
      // The pointer can stay still through a room change. Reproject even
      // when the worker simulates several ticks before presenting a bitmap.
      const {x,y,width,height} = input.mouse
      s.mouseX = width ? x * s.outputWidth / width : x
      s.mouseY = height ? y * s.outputHeight / height : y
    }
    if (this.bundledTemplate || this.config.studio) applyDebugInput(this,input,this.purgeAfterRevive)
  }

  private runTimers() {
    const { timers, frame } = this.state
    if (!timers.size) return
    // Callbacks may add and cancel other callbacks; new ones begin next tick.
    for (const [id,timer] of Array.from(timers)) {
      if (timer.owner instanceof Instance && timer.owner.destroyed) { timers.delete(id); continue }
      if (timer.due > frame + 1e-9 || !timers.has(id)) continue
      if (timer.remaining > 0) timer.remaining--
      if (timer.remaining !== 0) timer.due += timer.period
      else timers.delete(id)
      this.vm.invoke(timer.callback,timer.owner,timer.args)
      if (this.state.nextRoom !== undefined) return
    }
  }
  private handleCollisions() {
    for (const i of this.targets(ALL)) {
      if (!alive(i)) continue
      const events = this.classes.get(i.fields.object_index)!.collisions
      if (!events.size) continue
      for (const [type, handler] of events) {
        const candidates = this.targets(type)
        this.vm.spend(candidates.length)
        for (const other of candidates) {
          if (i === other || !alive(i) || !alive(other)) continue
          if (events.size > 1 && this.classes.get(other.fields.object_index)!.ancestry.find(id => events.has(id)) !== type) continue
          if (!overlap(this.box(i), this.box(other), this.vm)) continue
          const f = i.fields
          if (other.fields.solid) {
            f.x = f.xprevious
            f.y = f.yprevious
            i.box = undefined
          }
          this.invoke(i, handler, other)
          if (this.state.nextRoom !== undefined) return
        }
      }
    }
  }
  private updateAnimation(i: Instance) {
    const f = i.fields, sprite = this.draw.spriteInfo(f.sprite_index)
    if (!sprite?.frames.length || !f.image_speed) return
    const prev = f.image_index
    const next = prev + f.image_speed * sprite.speed
    const wrap = next >= sprite.frames.length || next < 0
    f.image_index = wrap ? (next % sprite.frames.length + sprite.frames.length) % sprite.frames.length : next
    if (Math.floor(prev) !== Math.floor(f.image_index)) i.box = undefined
    if (wrap) this.dispatch(i, 'Other_7')
  }
  private boundary(i: Instance) {
    if (!this.boundaryTypes.has(i.fields.object_index)) return
    const b = this.box(i), r = this.room
    if (b.right <= 0 || b.bottom <= 0 || b.left >= r.width || b.top >= r.height) this.dispatch(i, 'Other_0')
    else if (b.left < 0 || b.top < 0 || b.right > r.width || b.bottom > r.height) this.dispatch(i, 'Other_1')
  }
  tick(input: GmlInput = {}, present = true) {
    const s = this.state
    if (s.ended) return
    this.vm.resetBudget()
    const deaths = this.global.deaths
    this.firstIdThisTick = s.serial
    s.frame++
    if (s.voices.size) advanceVoices(this)
    this.setInput(input)
    if (s.nextRoom === undefined) this.runStepEvents()
    this.purge()
    this.transition()
    if (this.pendingRoom) {
      this.afterRoom = () => this.finishTick(present,deaths)
      return
    }
    this.finishTick(present,deaths)
  }
  // Finish the event that requested a room change, then leave the old room.
  // A persistent player created for the destination must not move or collide
  // with the old room while the host is preparing the next room.
  private runStepEvents() {
    const s = this.state
    for (const i of this.targets(ALL)) {
      i.fields.xprevious = i.fields.x
      i.fields.yprevious = i.fields.y
    }
    this.emit('Step_1')
    if (s.nextRoom !== undefined) return
    this.runTimers()
    if (s.nextRoom !== undefined) return
    for (const i of this.targets(ALL)) {
      if (this.scene && i.fields.timeline_running && alive(i)) advanceTimeline(this,i)
      if (s.nextRoom !== undefined) return
      if (!alive(i)) continue
      const alarm = i.fields.alarm
      for (let n = 0; n < 12; n++) {
        const time = alarm[n]
        if (typeof time === 'number' && time >= 0) {
          alarm[n] = time - 1
          if (time === 1) this.dispatch(i, 'Alarm_' + n)
          if (s.nextRoom !== undefined) return
        }
      }
      for (const [type, key, handler] of this.classes.get(i.fields.object_index)!.input) {
        const set = type === 'Keyboard' ? s.keys : type === 'KeyPress' ? s.pressed : s.released
        if (this.key(set, key) && alive(i)) this.invoke(i, handler)
        if (s.nextRoom !== undefined) return
      }
    }
    this.emit('Step_0')
    if (s.nextRoom !== undefined) return
    this.scene?.step(true)
    if (s.nextRoom !== undefined) return
    for (const i of this.targets(ALL)) {
      if (!alive(i)) continue
      if (!i.pathStart || !advancePath(this,i)) advance(i)
      if (s.nextRoom !== undefined) return
      this.boundary(i)
      if (s.nextRoom !== undefined) return
    }
    this.handleCollisions()
    if (s.nextRoom !== undefined) return
    this.emit('Step_2')
    if (s.nextRoom !== undefined) return
    for (const i of this.targets(ALL)) {
      if (alive(i)) this.updateAnimation(i)
      if (s.nextRoom !== undefined) return
    }
    this.particles.update()
  }
  private finishTick(present:boolean, deaths:Value) {
    const s = this.state
    const target = this.targets(s.viewTarget)[0]
    if (target) {
      const view = this.config.roomViewport && this.room.view?.target ? this.room.view : undefined
      s.viewX = followCamera(s.viewX,target.fields.x,s.viewWidth,this.room.width,view?.hborder,view?.hspeed)
      s.viewY = followCamera(s.viewY,target.fields.y,s.viewHeight,this.room.height,view?.vborder,view?.vspeed)
    }
    this.render(present || s.ended || this.bundledTemplate && deaths !== this.global.deaths && !this.player)
  }

  // Draw programs can change GML variables. During a seek only skip raster work,
  // never skip executing the user's Draw events or updating a persistent surface.
  private render(present: boolean) {
    this.draw.begin(present)
    this.particles.beginFrame()
    const items = this.targets(ALL).filter(i => truth(i.fields.visible) && this.layer(i.fields.layer)?.visible !== false)
      .sort((a, b) => b.fields.depth - a.fields.depth)
    const pass = (name: string) => this.emit(name,items)
    pass('Draw_76')
    pass('Draw_72')
    const extra = this.particles.drawingOrder()
    for (const layer of this.state.layers) {
      if (!layer.visible) continue
      if (this.scene) {
        if (layer.background || layer.elements || layer.map || layer.path || layer.effect)
          extra.push({depth:layer.depth,draw:()=>this.scene!.draw(layer)})
      } else if (layer.background) extra.push({ depth: layer.depth, draw: () => this.draw.background(layer) })
    }
    for (const depth of this.room.tileDepths) extra.push({ depth, draw: () => this.draw.tiles(depth) })
    extra.sort((a, b) => b.depth - a.depth)
    let next = 0
    const draw = this.handlers.get('Draw_0')
    for (const i of items) {
      while (next < extra.length && extra[next].depth >= i.fields.depth) extra[next++].draw()
      if (!alive(i)) continue
      const handler = draw?.[i.fields.object_index]
      const layer=this.scene && this.layer(i.fields.layer)
      const view=layer && (layer.x || layer.y) ? this.draw.pipeline.view : undefined
      if (view) this.draw.pipeline.view=[view[0]-(layer!.x??0),view[1]-(layer!.y??0),view[2],view[3]]
      if (handler) this.invoke(i,handler)
      else if (this.draw.active) this.draw.self(i)
      if (view) this.draw.pipeline.view=view
    }
    while (next < extra.length) extra[next++].draw()
    pass('Draw_73')
    this.draw.gui()
    pass('Draw_77')
    pass('Draw_74')
    pass('Draw_64')
    pass('Draw_75')
    this.draw.end()
    captureMusic(this)
  }
}
