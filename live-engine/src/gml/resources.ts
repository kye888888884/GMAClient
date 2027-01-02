import { decodeMap, type TileMap } from './tiles.ts'
import { buildArena, TEMPLATE, TEMPLATE_ROOM } from '../profiles/arena.ts'
import { strFromU8, unzipSync } from 'fflate'
import type { GmlObject, GmlPlacement, GmlProject, GmlScript, GmlShader } from '../types/gml.ts'
import { validEventKey, validateGmlProject } from '../types/gml.ts'

export { TEMPLATE }
export const eventTypes = ['Create', 'Destroy', 'Alarm', 'Step', 'Collision', 'Keyboard', 'Mouse', 'Other', 'Draw', 'KeyPress', 'KeyRelease', 'Trigger', 'CleanUp']
type Ref = { name: string; path: string }
export type SourceFiles = Record<string, Uint8Array>
export interface RoomInstance {
  properties?: import('../types/gml.ts').PropertyOverride[]
  name: string
  objectId: Ref
  x: number
  y: number
  rotation: number
  scaleX: number
  scaleY: number
  imageIndex: number
  imageSpeed: number
  colour: number
  hasCreationCode: boolean
  ignore: boolean
}
export interface RoomLayer {
  hspeed?: number; vspeed?: number; animationFPS?: number; userdefinedAnimFPS?: boolean; animationSpeedType?: number
  pathId?: Ref | null
  effectEnabled?: boolean; effectType?: string | null; properties?: {name:string;value:string|number}[]
  tilesetId?: Ref | null
  layers?: RoomLayer[]
  name: string
  depth: number
  resourceType: string
  visible: boolean
  instances?: RoomInstance[]
  assets?: {
    name: string; x: number; y: number; scaleX?: number; scaleY?: number; rotation?: number; colour?: number
    ignore?: boolean; particleSystemId?: Ref | null
    spriteId?: Ref | null; sequenceId?: Ref | null; headPosition?: number; animationSpeed?: number
  }[]
  spriteId?: { name: string } | null
  htiled?: boolean
  vtiled?: boolean
  stretch?: boolean
  colour?: number
  x?: number
  y?: number
  tiles?: {
    SerialiseWidth: number
    SerialiseHeight: number
    TileSerialiseData?: number[]
    TileCompressedData?: number[]
  }
}
export interface RoomYY {
  viewSlots?: (NonNullable<RoomYY['view']> & {visible:boolean;wport:number;hport:number} | null)[]
  warning?: string
  output?: {width:number; height:number}
  view?: {
    x:number; y:number; width:number; height:number
    index?:number; xport?:number; yport?:number; target?:string
    hborder?:number; vborder?:number; hspeed?:number; vspeed?:number
  }
  name: string
  '%Name': string
  layers: RoomLayer[]
  roomSettings: { Width: number; Height: number }
  instanceCreationOrder: Ref[]
  creationCodeFile?: string
}
export interface GmRoom {
  viewSlots?: RoomYY['viewSlots']
  warning?: string
  output?: RoomYY['output']
  view?: RoomYY['view']
  scene?: (RoomLayer & {map?:TileMap})[]
  deferred?: boolean
  name: string
  width: number
  height: number
  layers: { name: string; depth: number; visible: boolean }[]
  backgrounds?: RoomLayer[]
  assetLayers?: {
    name:string; depth:number; visible:boolean; x:number; y:number
    particles:{ name:string; resource:string; x:number; y:number; scaleX:number; scaleY:number; angle:number; colour:number }[]
  }[]
  colour: number
  tileDepths: number[]
  tileSource?: { sprite: string; size: number }
  tiles: { x: number; y: number; tile: number; depth: number; source?: TileSource }[]
  instances: (RoomInstance & { layer: string; code?: string; layerOrder?: number })[]
  code?: string
}
export interface SpriteAsset {
  name: string
  width: number
  height: number
  ox: number
  oy: number
  left: number
  top: number
  right: number
  bottom: number
  kind: number
  tolerance: number
  frames: string[]
  speed: number
  speedType?: number
  playbackSpeed?: number
  masks?: Uint8Array[]
}
export interface CurveAsset {
  name: string
  function: number
  channels: { name: string; function?: number; points: { x: number; y: number; th0: number; th1: number; tv0: number; tv1: number }[] }[]
}
export interface FontAsset {
  lineHeight?: number
  kerningPairs?: {first:number;second:number;amount:number}[]
  name: string
  fontName: string
  textureGroupId?: { name: string }
  tags?: string[]
  usesSDF?: boolean
  sdfSpread?: number
  size: number
  ascenderOffset?: number
  glyphs?: Record<string, { character: number; h: number; w: number; x: number; y: number; offset: number; shift: number }>
  bitmap?: { path: string; w: number; h: number }
}
export interface GmlAssets {
  native?: boolean
  /** Only unpackBase's built-in browser library archive uses the sample arena. */
  bundledTemplate?: true
  /** Workspace rooms carry their own placements, fetched at the transition boundary. */
  streamed?: boolean
  /** Authored setup rooms to execute before an explicitly selected live room. */
  startupRooms?: string[]
  audioGroups?: string[]
  soundGroups?: number[]
  modelNames?: string[]
  includedModels?: string[]
  modelFiles?: Map<string,Uint8Array>
  resourceFolders?: Record<string, string>
  gmliveDisabled?: boolean
  rooms: GmRoom[]
  sprites: SpriteAsset[]
  objects: GmlObject[]
  scripts: GmlScript[]
  shaders: GmlShader[]
  sounds: string[]
  soundLengths: number[]
  musicFiles?: (string | undefined)[]
  fonts: string[]
  fontInfo?: FontAsset[]
  curves?: CurveAsset[]
  paths?: import('./motion.ts').PathAsset[]
  sequences?: import('./sequences.ts').SequenceAsset[]
  tilesets?: string[]
  particles: { name: string; drawOrder?: number; xorigin?:number; yorigin?:number; emitters: Record<string, unknown>[] }[]
}
export interface TileSource { sprite:string; width:number; height:number; x:number; y:number; hsep:number; vsep:number }
export interface RoomPage { room:RoomYY; files:Record<string,string> }
export interface GmlPack {
  files: SourceFiles
  assets: GmlAssets
  stream?: {first:RoomPage; tilesets:Record<string,TileSource>}
}

export interface ObjectYY {
  name: string
  eventList: { eventType: number; eventNum: number; isDnD?: boolean; collisionObjectId?: Ref | null }[]
  parentObjectId?: Ref | null
  spriteId?: Ref | null
  spriteMaskId?: Ref | null
  solid: boolean
  visible: boolean
  persistent: boolean
}
export interface SpriteYY {
  name: string
  width: number
  height: number
  bbox_left: number
  bbox_top: number
  bbox_right: number
  bbox_bottom: number
  collisionKind: number
  collisionTolerance: number
  sequence: { xorigin: number; yorigin: number; playbackSpeed: number; playbackSpeedType: number }
  frames: { name: string }[]
}
export interface ProjectYY {
  name: string
  resources: { id: Ref }[]
  RoomOrderNodes: { roomId: Ref }[]
}
export function textFile(files: SourceFiles, path: string) {
  const file = files[path]
  if (!file) throw new Error(`엔진 파일을 찾을 수 없습니다. ${path}`)
  return strFromU8(file).replace(/^\uFEFF/, '')
}

// YY permits trailing commas. Preserve comma-like data inside quoted strings.
export function parseYY<T>(source: string): T {
  return JSON.parse(source.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, value => value === ',' ? '' : value))
}
export function readYY<T>(files: SourceFiles, path: string): T {
  return parseYY<T>(textFile(files, path))
}
export function assetRef(kind: string, name: string): Ref {
  return { name, path: `${kind}/${name}/${name}.yy` }
}

// GameMaker's asset browser uses virtual folders, independent of the file
// location and of parentObjectId (object inheritance). Never resolve these on disk.
export function resourceFolder(path: unknown) {
  if (typeof path !== 'string') return undefined
  const match = /^folders\/(.+)\.yy$/i.exec(path.replaceAll('\\','/'))
  if (!match) return /\.yyp$/i.test(path) ? '' : undefined
  const parts = match[1].split('/')
  if (parts.length > 64 || parts.some(p => !p || p === '.' || p === '..')) return undefined
  return match[1]
}

export function appendRoomInstance(room: RoomYY, item: GmlPlacement, index: number) {
  const layer = room.layers.find(l => l.name === item.layer && l.instances)
  if (!layer?.instances) throw new Error(`${room.name}에 인스턴스 레이어 ${item.layer}이 없습니다.`)
  const name = 'inst_' + (0x6a000000 + index).toString(16).toUpperCase()
  const instance = {
    $GMRInstance: 'v4', '%Name': name, name, objectId: assetRef('objects', item.object),
    x: item.x, y: item.y, rotation: 0, scaleX: 1, scaleY: 1, imageIndex: 0, imageSpeed: 1,
    colour: 4294967295, hasCreationCode: !!item.code, ignore: false, frozen: false,
    inheritCode: false, inheritedItemId: null, inheritItemSettings: false, isDnd: false,
    properties: [], resourceType: 'GMRInstance', resourceVersion: '2.0',
  }
  layer.instances.push(instance)
  room.instanceCreationOrder.push({ name, path: assetRef('rooms', room.name).path })
  return name
}

export function makeArena(files: SourceFiles) {
  return buildArena(readYY<RoomYY>(files,TEMPLATE_ROOM),appendRoomInstance)
}

// Legacy Studio ZIPs use a single 32px tile sheet. Workspace maps use
// decodeMap instead and never materialize one object per occupied cell.
function decodeTiles(layer: RoomLayer) {
  const data = layer.tiles
  if (!data) return []
  const values = data.TileSerialiseData?.slice() ?? []
  const compressed = data.TileCompressedData ?? []
  const size = data.SerialiseWidth * data.SerialiseHeight
  if (!Number.isSafeInteger(size) || size < 0 || size > 1000000) throw new Error('룸 타일 수 한도를 초과했습니다.')
  for (let i = 0; i < compressed.length && values.length < size;) {
    const n = compressed[i++]
    if (n < 0) {
      const tile = compressed[i++]
      for (let r = 0; r < -n && values.length < size; r++) values.push(tile)
    } else {
      for (let r = 0; r < n && i < compressed.length && values.length < size; r++) values.push(compressed[i++])
    }
  }
  return values.flatMap((tile, i) => (tile & 0x7ffff) === 0 ? [] : [{
    tile, x: (layer.x ?? 0) + (i % data.SerialiseWidth) * 32,
    y: (layer.y ?? 0) + Math.floor(i / data.SerialiseWidth) * 32, depth: layer.depth,
  }])
}

export function unpackRoom(room: RoomYY, files: SourceFiles, tilesets?:Record<string,TileSource>): GmRoom {
  const order = new Map(room.instanceCreationOrder.map((item, i) => [item.name, i]))
  const prefix = `rooms/${room.name}/`
  // Capture layer order before sorting by the independent Create list.
  const instances = room.layers.flatMap(layer => (layer.instances ?? []).filter(i => !i.ignore).map((i,layerOrder) => ({
    ...i, layer: layer.name, layerOrder,
    code: i.hasCreationCode ? textFile(files, prefix + 'InstanceCreationCode_' + i.name + '.gml') : undefined,
  })))
  instances.sort((a, b) => (order.get(a.name) ?? Infinity) - (order.get(b.name) ?? Infinity))
  const tiles = tilesets ? [] : room.layers.filter(l => l.visible && l.tiles).flatMap(l=>decodeTiles(l))
  let cells=0, elements=0
  const scene = tilesets && room.layers.map(layer=>{
    const source=layer.tilesetId && tilesets[layer.tilesetId.name]
    elements+=layer.assets?.length??0
    if (elements>16384) throw new Error('룸 에셋 개수 한도를 초과했습니다.')
    let map:TileMap|undefined
    if (layer.tiles && source?.sprite) {
      cells+=layer.tiles.SerialiseWidth*layer.tiles.SerialiseHeight
      if (cells>4194304) throw new Error('룸의 전체 타일 수 한도를 초과했습니다.')
      map=decodeMap(layer.tiles,source)
    }
    return {...layer,instances:undefined,tiles:undefined,map}
  })
  return {
    scene, view:room.view, viewSlots:room.viewSlots, output:room.output,
    name: room.name, width: room.roomSettings.Width, height: room.roomSettings.Height,
    layers: room.layers.filter(l => l.instances).map(({ name, depth, visible }) => ({ name, depth, visible })),
    backgrounds: room.layers.filter(l => l.resourceType === 'GMRBackgroundLayer'),
    assetLayers: room.layers.filter(l => l.assets || l.resourceType === 'GMRAssetLayer').map(l => ({
      name:l.name, depth:l.depth, visible:l.visible !== false, x:l.x ?? 0, y:l.y ?? 0,
      particles:(l.assets ?? []).flatMap(item => {
        if (item.ignore) return []
        // Particle reference fields vary by YY version. Other elements are
        // instantiated by the streamed room's scene.
        const ref = item.particleSystemId ?? Object.values(item).find((v): v is Ref =>
          !!v && typeof v === 'object' && typeof v.path === 'string' && v.path.startsWith('particles/'))
        return ref?.name ? [{name:item.name,resource:ref.name,x:item.x,y:item.y,
          scaleX:item.scaleX ?? 1,scaleY:item.scaleY ?? 1,angle:item.rotation ?? 0,colour:item.colour ?? 0xffffffff}] : []
      }),
    })),
    colour: room.layers.find(l => l.resourceType === 'GMRBackgroundLayer' && l.visible)?.colour ?? 0xff000000,
    tiles, tileDepths: [...new Set(tiles.map(t => t.depth))],
    instances, warning: room.warning, code: room.creationCodeFile ? textFile(files, prefix + room.creationCodeFile) : undefined,
  }
}

export function eventKey(type: number, num: number, collision?: string) {
  return eventTypes[type] + '_' + (collision ?? num)
}

export function readObject(files: SourceFiles, name: string): GmlObject {
  const obj = readYY<ObjectYY>(files, assetRef('objects', name).path)
  if (obj.name !== name || !Array.isArray(obj.eventList)) throw new Error(`오브젝트 정보를 확인해 주세요. ${name}`)
  const events: Record<string, string> = {}
  // Orphan .gml files in the original folders must never run.
  for (const e of obj.eventList) {
    const key = eventKey(e.eventType, e.eventNum, e.collisionObjectId?.name)
    if (!validEventKey(key)) throw new Error(`지원하지 않는 이벤트입니다. ${name}.${key}`)
    if (Object.hasOwn(events,key)) throw new Error(`중복 이벤트입니다. ${name}.${key}`)
    events[key] = textFile(files, `objects/${name}/${key}.gml`)
  }
  return {
    name, sprite: obj.spriteId?.name, parent: obj.parentObjectId?.name, mask: obj.spriteMaskId?.name,
    solid: obj.solid, visible: obj.visible, persistent: obj.persistent, events,
  }
}

// The YoYoYo sound metadata has duration=0. PCM files can contain optional
// LIST/JUNK chunks, so use the real fmt/data offsets instead of a 44-byte guess.
function wavLength(bytes?: Uint8Array) {
  if (!bytes || bytes.length < 12) return 0
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return 0
  let rate = 0, length = 0
  for (let i = 12; i + 8 <= bytes.length;) {
    const type = view.getUint32(i), size = view.getUint32(i + 4, true)
    if (i + 8 + size > bytes.length) break
    if (type === 0x666d7420 && size >= 16) rate = view.getUint32(i + 16, true)
    if (type === 0x64617461) length = size
    i += 8 + size + (size & 1)
  }
  return rate ? length / rate : 0
}

export const isGmliveScript = (name: string) => /^gmlive$/i.test(name)

export function unpackBase(bytes: Uint8Array, fps = 50): GmlPack {
  const files = unzipSync(bytes)
  const native = Object.hasOwn(files, '_local/project.yyp')
  const yyp = readYY<ProjectYY & { gmliveDisabled?: boolean; resourceFolders?: Record<string,string> }>(files, native ? '_local/project.yyp' : TEMPLATE + '.yyp')
  const assets: GmlAssets = { objects: [], scripts: [], rooms: [], sprites: [], sounds: [], soundLengths: [], particles: [], fonts: [], shaders: [] }
  const folders: Record<string,string> = Object.assign(Object.create(null), native ? yyp.resourceFolders : {})
  assets.resourceFolders = folders
  for (const { id: { name, path } } of yyp.resources) {
    const folder = path.split('/')[0]
    if (folder === 'scripts' && isGmliveScript(name)) {
      assets.gmliveDisabled = true
      continue
    }
    if (!native && (folder === 'objects' || folder === 'scripts')) {
      const parent = readYY<{ parent?: Ref }>(files, path).parent
      const group = resourceFolder(parent?.path)
      if (group !== undefined) folders[name] = group
    }
    if (folder === 'objects') assets.objects.push(readObject(files, name))
    if (folder === 'sprites') {
      const sprite = readYY<SpriteYY>(files, path)
      const seq = sprite.sequence
      const raw = files['_preview/' + name]
      const pixels = sprite.width * sprite.height
      delete files['_preview/' + name]
      assets.sprites.push({
        name, width: sprite.width, height: sprite.height, ox: seq.xorigin, oy: seq.yorigin,
        left: sprite.bbox_left, top: sprite.bbox_top, right: sprite.bbox_right, bottom: sprite.bbox_bottom,
        masks: raw && Array.from({ length: raw.length / pixels }, (_, i) => raw.subarray(i * pixels, (i + 1) * pixels)),
        kind: sprite.collisionKind, tolerance: sprite.collisionTolerance,
        frames: sprite.frames.map(f => `sprites/${name}/${f.name}.png`),
        speed: seq.playbackSpeed / (seq.playbackSpeedType === 0 ? fps : 1),
        speedType:seq.playbackSpeedType, playbackSpeed:seq.playbackSpeed,
      })
    }
    if (folder === 'scripts') assets.scripts.push({ name, code: textFile(files, `scripts/${name}/${name}.gml`) })
    if (folder === 'animcurves') {
      assets.curves ??= []
      assets.curves.push(readYY<CurveAsset>(files,path))
    }
    if (folder === 'particles') assets.particles.push(readYY(files, path))
    if (folder === 'sounds') {
      assets.sounds.push(name)
      const meta = readYY<{ soundFile?: string; duration?: number; compression?: number; parent?: Ref }>(files,path)
      const duration = wavLength(files['sounds/' + name + '/' + name]) ||
        (typeof meta.duration === 'number' && meta.duration > 0 ? meta.duration : 0)
      assets.soundLengths.push(duration)
      if (native) {
        const music = /^(mus|bgm|song)/i.test(name) || /\b(music|bgm)\b/i.test(meta.parent?.name ?? '') ||
          meta.compression === 3 || duration >= 10
        assets.musicFiles ??= []
        assets.musicFiles.push(music ? meta.soundFile ?? name : undefined)
      }
    }
    if (folder === 'fonts') {
      assets.fonts.push(name)
      const font = readYY<FontAsset>(files, path)
      const png = 'fonts/' + name + '/' + name + '.png'
      const bytes = files[png]
      font.bitmap = undefined
      if (bytes && bytes.length >= 24) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        font.bitmap = { path: png, w: view.getUint32(16), h: view.getUint32(20) }
      }
      assets.fontInfo ??= []
      assets.fontInfo.push(font)
    }
  }
  assets.rooms = yyp.RoomOrderNodes.map(r => unpackRoom(readYY(files, r.roomId.path), files))
  if (native && yyp.gmliveDisabled) assets.gmliveDisabled = true
  if (native) assets.native = true
  else {
    assets.bundledTemplate = true
    assets.rooms.push(unpackRoom(makeArena(files), files))
  }
  return { assets, files }
}

function overlay<T extends { name: string }>(base: T[], edits: T[]) {
  const byName = new Map(base.map(item => [item.name, item]))
  for (const item of edits) byName.set(item.name, item)
  return [...byName.values()]
}

export function resolveProject(base: GmlAssets, project: GmlProject): GmlAssets {
  validateGmlProject(project, base.native, base.streamed)
  const result = {
    ...base,
    rooms: base.native && !base.streamed ? base.rooms.map(room => ({ ...room, code: project.roomCodes?.[room.name] })) : base.rooms,
    scripts: overlay(base.scripts, project.scripts),
    objects: overlay(base.objects, project.objects),
    shaders: overlay(base.shaders, project.shaders),
  }
  // Also guard imported packs and Studio overlays that bypass the server catalog.
  if (result.scripts.some(s => isGmliveScript(s.name))) {
    result.gmliveDisabled = true
    result.scripts = result.scripts.filter(s => !isGmliveScript(s.name))
  }
  const ids = [...result.objects, ...result.scripts, ...base.sprites, ...base.rooms, ...result.shaders, ...base.particles,
    ...(base.curves??[]), ...(base.paths??[]), ...(base.sequences??[]), ...(project.timelines??[])]
    .map(i => i.name).concat(base.sounds, base.fonts, base.tilesets??[])
  if (new Set(ids.map(s => s.toLowerCase())).size < ids.length) throw new Error('다른 종류의 리소스와 이름이 겹칩니다.')
  const objects = new Map(result.objects.map(o => [o.name, o]))
  const sprites = new Set(base.sprites.map(s=>s.name))
  for (const obj of result.objects) {
    for (const s of [obj.mask, obj.sprite]) {
      if (s && !sprites.has(s)) throw new Error(`${obj.name}에 없는 스프라이트가 지정됐습니다. ${s}`)
    }
    const seen = new Set([obj.name])
    let parent = obj.parent
    while (parent) {
      if (seen.has(parent) || seen.size >= 64) throw new Error(`${obj.name}의 상속 관계가 순환하거나 너무 깊습니다.`)
      if (!objects.has(parent)) throw new Error(`상위 오브젝트 ${parent}을 찾을 수 없습니다.`)
      seen.add(parent)
      parent = objects.get(parent)?.parent
    }
    for (const key of Object.keys(obj.events)) {
      if (key.startsWith('Collision_') && !objects.has(key.slice(10))) throw new Error(`${obj.name}의 충돌 대상이 없습니다. ${key}`)
    }
  }
  if (!base.rooms.some(r => r.name === project.room)) throw new Error(`룸 ${project.room}을 찾을 수 없습니다.`)
  for (const item of project.instances) {
    if (!objects.has(item.object) || !base.rooms.find(r => r.name === item.room)?.layers.some(l => l.name === item.layer)) {
      throw new Error(`룸에 배치할 수 없습니다. ${item.room} / ${item.layer} / ${item.object}`)
    }
  }
  return result
}
