import { validateGmlProject, type GmlProject } from './gml.ts'
import type { ActorControlEvent, ActorSpawnEvent, CoordinateLayoutAsset, EntityBlueprint, EmitterConfig } from './blueprint.ts'
import { getBlueprintEmitters, normalizeBlueprintEmitters, normalizeBlueprintVisual } from './blueprint.ts'
import { parseRgba } from '../utils/color.ts'
import type { NumberOrRange } from './randomRange.ts'
import { isNumberOrRange } from './randomRange.ts'

export type EventType =
  | 'ring' | 'polygon' | 'spiral' | 'aimed' | 'laser' | 'camera' | 'flash' | 'background'
  | 'bullet_control' | 'vfx' | 'platform' | 'spawn_emitter' | 'modify_emitter' | 'destroy_emitter'
  | 'bg_change' | 'camera_change' | 'vfx_change' | 'bg_effect' | 'screen_effect'
  | 'pattern_macro' | 'spawn' | 'control' | 'reset_scene' | 'set_emitter'
export type EmitterApplyScope = 'both' | 'existing_only' | 'future_only'
export interface SetEmitterEventParams {
  targetBlueprintId: string
  targetInstanceId?: string
  targetTag?: string
  emitterId: string
  applyScope?: EmitterApplyScope
  enabled?: boolean
  intervalTicks?: NumberOrRange
  count?: NumberOrRange
  speed?: NumberOrRange
  angleOffset?: NumberOrRange
  spreadDeg?: NumberOrRange
  spawnBlueprintId?: string
  override_intervalTicks?: boolean
  override_count?: boolean
  override_speed?: boolean
  override_angleOffset?: boolean
  override_spreadDeg?: boolean
  override_spawnBlueprintId?: boolean
}
export type BulletSpriteType = string
export type ConceptIntensity = 'silence' | 'low' | 'mid' | 'high'
export type BulletControlAction = 'despawn' | 'aim_player' | 'accelerate' | 'freeze' | 'resume' | 'split_now'
export type VfxEffectType = 'invert' | 'glitch' | 'chromatic' | 'spotlight' | 'vignette' | 'equalizer'
export type BackgroundProceduralType = 'none' | 'grid' | 'starfield' | 'pulse_rings'
export type PlatformAction = 'spawn' | 'clear'
export type EmitterPattern = 'ring' | 'polygon' | 'spiral' | 'aimed' | 'stream'
export type TransitionEasing = 'linear' | 'easeInOut'
export type BackgroundType = 'color' | 'gradient' | 'image' | 'grid'
export type BackgroundFit = 'stretch' | 'tile' | 'center'
export type PatternMacroType =
  | 'vortex_contract_expand'
  | 'jump_wave_wall'
  | 'time_stop_bloom'
  | 'cage_escape'
  | 'rhythm_meteor_rain'
export type MacroShape = 'circle' | 'star' | 'heart'
export type MacroBloomAction = 'aim' | 'split' | 'radial'

export interface BulletBehaviorStep {
  atTick: number
  speed?: number
  direction?: number
  hspeed?: number
  vspeed?: number
  accel?: number
  angle?: number
  curve?: number
  gravity?: number
  gravityDirection?: number
  friction?: number
  radialSpeed?: number
  angularSpeed?: number
  targetX?: number
  targetY?: number
  tint?: string
  scale?: number
}

export interface EmitterPathPoint {
  x: number
  y: number
  durationTicks: number
}

export interface EmitterDefinition {
  id: string
  name: string
  badgeColor?: string
  pattern: EmitterPattern
  intervalTicks: number
  count: number
  speed: number
  angle?: number
  direction?: number
  hspeed?: number
  vspeed?: number
  gravity?: number
  gravityDirection?: number
  friction?: number
  spawnKind?: 'bullet' | 'emitter'
  childEmitterDefId?: string
  childDurationTicks?: number
  bulletClass?: string
  spinSpeed?: number
  spreadDeg?: number
  sprite?: BulletSpriteType
  tint?: string
  scale?: number
  accel?: number
  curve?: number
  radialSpeed?: number
  angularSpeed?: number
  bounceCount?: number
  visible?: boolean
  emitterColor?: string
  behaviorSteps?: BulletBehaviorStep[]
}

export const MARKER_COLOR_PALETTE = [
  '#38bdf8',
  '#f43f5e',
  '#fb923c',
  '#facc15',
  '#4ade80',
  '#c084fc',
  '#f472b6',
  '#f8fafc',
] as const
export const DEFAULT_MARKER_COLOR = MARKER_COLOR_PALETTE[0]

export interface TimelineRange {
  startSec: number
  endSec: number
}

export interface TimelineEventParams extends Record<string, any> {
  spawn?: ActorSpawnEvent
  control?: ActorControlEvent
  targetBlueprintId?: string
  targetInstanceId?: string
  targetTag?: string
  emitterId?: string
  applyScope?: EmitterApplyScope
  enabled?: boolean
  spawnBlueprintId?: string
  imageId?: string
  procedural?: BackgroundProceduralType
  beatPulse?: number
  bgZoom?: number
  bgAngle?: number
  shakeIntensity?: number
  shakeDurationSec?: number
  vfx?: VfxEffectType | 'none'
  vfxIntensity?: number
  flashColor?: string
  flashDurationSec?: number
  x?: number
  y?: number
  color?: string
  pulseZoom?: number
  anchorX?: number
  anchorY?: number
  radialSpeed?: number
  angularSpeed?: number
  behaviorSteps?: BulletBehaviorStep[]
  pathPoints?: EmitterPathPoint[]
  emitterDefId?: string
  childEmitterDefId?: string
  spawnKind?: 'bullet' | 'emitter'
  childDurationTicks?: number
  keepAliveOffscreen?: boolean
  angleOffset?: number
  relativeToPlayerPos?: boolean
  relativeToPlayerAngle?: boolean
  macro?: PatternMacroType
  shape?: MacroShape
  bloomAction?: MacroBloomAction
  expandTint?: string
  outerRadius?: number
  minRadius?: number
  contractTicks?: number
  radius?: number
  safeAngleDeg?: number
  safeGapDeg?: number
  rows?: number
  minY?: number
  maxY?: number
  bloomTicks?: number
  meteorLanes?: number
  instanceId?: string
  emitterClass?: string
  targetId?: string
  pattern?: EmitterPattern
  intervalTicks?: number
  orbitSpeed?: number
  visible?: boolean
  emitterColor?: string
  durationTicks?: number
  count?: number
  angle?: number
  spinSpeed?: number
  spreadDeg?: number
  paused?: boolean
  clearBullets?: boolean
  resetPlayer?: boolean
  resetEffects?: boolean
  easing?: TransitionEasing
  type?: BackgroundType
  fit?: BackgroundFit
  tileX?: boolean
  tileY?: boolean
  scrollX?: number
  scrollY?: number
  alpha?: number
  gradientTo?: string
  assetId?: string
  offsetX?: number
  offsetY?: number
  sprite?: BulletSpriteType
  tint?: string
  scale?: number
  bulletClass?: string
  targetClass?: string
  action?: BulletControlAction | PlatformAction
  speed?: number
  direction?: number
  hspeed?: number
  vspeed?: number
  gravity?: number
  gravityDirection?: number
  friction?: number
  accel?: number
  curve?: number
  waveAmp?: number
  waveFreq?: number
  bounceCount?: number
  orbitCenterX?: number
  orbitCenterY?: number
  orbitRadius?: number
  orbitAngularSpeed?: number
  splitAfterTicks?: number
  splitCount?: number
  splitSpeed?: number
  splitSprite?: BulletSpriteType
  effect?: VfxEffectType
  active?: boolean
  intensity?: number
  durationSec?: number
  platformId?: string
  width?: number
  height?: number
  vx?: number
  vy?: number
  patrolDistX?: number
  patrolDistY?: number
  blinkPeriodTicks?: number
}

export interface BackgroundConfig {
  type: BackgroundType
  color: string
  gradientTo?: string
  assetId?: string
  fit?: BackgroundFit
  tileX?: boolean
  tileY?: boolean
  scrollX?: number
  scrollY?: number
  alpha?: number
  procedural?: BackgroundProceduralType
  beatPulse?: number
  bgZoom?: number
  bgAngle?: number
}

export interface TimelineInitState {
  bgColor?: string
  cameraZoom?: number
  cameraAngle?: number
  bossX?: number
  bossY?: number
  background?: BackgroundConfig
  resetBullets?: boolean
  resetPlayer?: boolean
  playerX?: number
  playerY?: number
}

export interface EmitterTimelineSpan {
  instanceId: string
  emitterClass?: string
  bulletClass?: string
  emitterDefId?: string
  startSec: number
  endSec: number
  color: string
}

export interface SpriteMaskConfig {
  originX: number
  originY: number
  shape: 'rectangle' | 'ellipse' | 'diamond'
  bboxLeft: number
  bboxRight: number
  bboxTop: number
  bboxBottom: number
}

export interface ConceptScene {
  id: string
  name: string
  startSec: number
  endSec: number
  color: string
  intensity: ConceptIntensity
  visualImage: string
  playerChoreography: string
  motifNote: string
}

export interface ProjectConcept {
  title: string
  audioImpression: string
  colorPalette: string[]
  allowedSprites: BulletSpriteType[]
  vfxDirection: string
  forbiddenRules: string[]
  hookScene: { timeSec: number; description: string }
  scenes: ConceptScene[]
}

export interface TimelineEvent {
  id?: string
  delayTicks: number
  type: EventType
  params: TimelineEventParams
  spawn?: ActorSpawnEvent
  control?: ActorControlEvent
}

export interface TimelineMarker {
  id: string
  name: string
  timeSec: number
  color?: string
  initState?: TimelineInitState
  events: TimelineEvent[]
}

export interface PlacedBlock {
  id: string
  x: number
  y: number
  w: number
  h: number
  width?: number
  height?: number
  tiledRender?: boolean
  zIndex?: number
  tilesetId: string
  tileX: number
  tileY: number
  tileSize: number
}

export interface BlockLayoutTile {
  gx: number
  gy: number
  spriteId?: string
}

export interface BlockLayoutAsset {
  id: string
  name: string
  tiles: BlockLayoutTile[]
}

export function createDefaultArenaBlocks(): PlacedBlock[] {
  const blocks: PlacedBlock[] = []
  const add = (x: number, y: number, tileX: number, tileY: number) => {
    blocks.push({
      id: `arena-${x}-${y}`, x, y, w: 32, h: 32, tilesetId: 'tileBasic',
      tileX, tileY, tileSize: 32,
    })
  }
  for (let col = 0; col < 25; col++) {
    const x = col * 32
    const corner = col === 0 || col === 24
    add(x, 0, corner ? 4 : 3, 3)
    add(x, 576, corner ? 4 : 3, 3)
  }
  for (let row = 1; row < 18; row++) {
    const y = row * 32
    add(0, y, 4, 2)
    add(768, y, 4, 2)
  }
  return blocks
}

export interface RoomTimeline {
  room: string
  enabled: boolean
  bpm: number
  beatOffsetSec: number
  durationSec: number
  markers: TimelineMarker[]
}

export interface TimelineProject {
  /** Room mirrored in the editor fields, independent of the launch room. */
  timelineRoom?: string
  roomTimelines?: RoomTimeline[]
  version: 1
  mode?: 'gml' | 'timeline'
  gml?: GmlProject
  title: string
  bpm: number
  beatOffsetSec?: number
  fps: 50
  width: 800
  height: 608
  markers: TimelineMarker[]
  blockLayouts?: BlockLayoutAsset[]
  coordinateLayouts?: CoordinateLayoutAsset[]
  emitterDefs?: EmitterDefinition[]
  blueprints?: EntityBlueprint[]
  concept?: ProjectConcept
  spriteMasks?: Record<string, SpriteMaskConfig>
  bgmFile?: string
  bgmName?: string
  updatedAt?: string
  seed?: number
}

export function migrateLegacyProject(raw: unknown): TimelineProject {
  if (!raw || typeof raw !== 'object') throw new Error('프로젝트 JSON이 객체가 아닙니다.')
  const project = JSON.parse(JSON.stringify(raw)) as TimelineProject & Record<string, unknown>
  delete project.blockWindows
  delete project.blockTimelines
  if (!Array.isArray(project.markers) ||
      project.markers.some(marker => !object(marker) || !Array.isArray(marker.events) || marker.events.some(event => !object(event)))) {
    throw new Error('프로젝트 마커와 이벤트 목록을 확인해 주세요.')
  }
  if (project.blueprints !== undefined && (!Array.isArray(project.blueprints) || project.blueprints.some(item => !object(item)))) {
    throw new Error('프로젝트 오브젝트 목록을 확인해 주세요.')
  }
  if (Array.isArray(project.blueprints)) {
    project.blueprints = project.blueprints.map(blueprint => {
      const cleanBlueprint = blueprint as EntityBlueprint & Record<string, unknown>
      delete cleanBlueprint.behaviors
      delete cleanBlueprint.behaviorModules
      if (cleanBlueprint.visual) {
        const sprite = String(cleanBlueprint.visual.sprite ?? '')
        if (['탄막', '구체', '바늘', '별', '블록'].includes(sprite)) cleanBlueprint.visual.sprite = 'cherry'
      }
      return cleanBlueprint
    })
  }
  return Array.isArray(project.blockSegments) && project.blockSegments.length
    ? normalizeProjectBackgrounds(project) : sanitizeLegacyProjectFields(project)
}

export function sortMarkersByTime(markers: TimelineMarker[]): TimelineMarker[] {
  return [...markers].sort((left, right) => left.timeSec - right.timeSec)
}

export function encodeBlockLayoutSpriteId(block: PlacedBlock): string {
  return [
    block.tilesetId,
    block.tileX,
    block.tileY,
    block.tileSize,
    block.width ?? block.w,
    block.height ?? block.h,
    block.tiledRender === false ? '0' : '1',
    block.zIndex ?? 0,
  ].join(':')
}

export function decodeBlockLayoutSpriteId(spriteId?: string): {
  tilesetId: string
  tileX: number
  tileY: number
  tileSize: number
  width: number
  height: number
  tiledRender: boolean
  zIndex: number
} {
  const parts = (spriteId ?? '').split(':')
  const finite = (value: string | undefined, fallback: number) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return {
    tilesetId: parts[0] || 'tileBasic',
    tileX: Math.max(0, finite(parts[1], 0)),
    tileY: Math.max(0, finite(parts[2], 0)),
    tileSize: Math.max(1, finite(parts[3], 32)),
    width: Math.max(1, finite(parts[4], 32)),
    height: Math.max(1, finite(parts[5], 32)),
    tiledRender: parts[6] !== '0',
    zIndex: finite(parts[7], 0),
  }
}

const types = new Set<EventType>([
  'spawn_emitter', 'modify_emitter', 'destroy_emitter', 'bullet_control', 'bg_change', 'camera_change',
  'vfx_change', 'bg_effect', 'screen_effect', 'platform', 'flash', 'spawn', 'control', 'reset_scene', 'set_emitter',
])
const spriteKeys = new Set([
  'player_idle', 'player_run', 'player_jump', 'player_fall', 'cherry', 'cherry_glow_cyan',
  'cherry_red', 'cherry_outline_white', 'bullet', 'blood',
])
const maskShapes = new Set(['rectangle', 'ellipse', 'diamond'])
const bulletSprites = new Set<BulletSpriteType>([
  'cherry', 'cherry_glow_cyan', 'cherry_red', 'cherry_outline_white', 'bullet', 'orb', 'needle', 'star', 'block',
  'sprCherry',
])
const validSprite = (sprite: unknown) =>
  typeof sprite === 'string' && sprite.trim().length > 0
const bulletControlActions = new Set<BulletControlAction>(['despawn', 'aim_player', 'accelerate', 'freeze', 'resume', 'split_now'])
const vfxEffects = new Set<VfxEffectType>(['invert', 'glitch', 'chromatic', 'spotlight', 'vignette', 'equalizer'])
const easingTypes = new Set<TransitionEasing>(['linear', 'easeInOut'])
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const validSpawnZones = (value: unknown) => Array.isArray(value) && value.every(zone =>
  object(zone) &&
  typeof zone.id === 'string' &&
  ['rect', 'circle'].includes(String(zone.shape)) &&
  finite(zone.weight) && zone.weight >= 0 &&
  ['xMin', 'xMax', 'yMin', 'yMax', 'cx', 'cy', 'radius'].every(key => finite(zone[key])) &&
  finite(zone.radius) && zone.radius >= 0 &&
  (zone.angleOffsetDeg === undefined || finite(zone.angleOffsetDeg)))

const validEmitterConfig = (value: unknown, requireId: boolean) => {
  if (!object(value) ||
      requireId && (typeof value.id !== 'string' || !value.id.trim()) ||
      value.name !== undefined && typeof value.name !== 'string' ||
      value.enabled !== undefined && typeof value.enabled !== 'boolean' ||
      value.enabled !== false && (
        (typeof value.spawnBlueprintId !== 'string' || !value.spawnBlueprintId) &&
        (typeof value.bulletBlueprintId !== 'string' || !value.bulletBlueprintId)) ||
      value.startDelayTicks !== undefined && !validNumberRange(value.startDelayTicks, 0, 300000, true) ||
      (value.mode !== undefined && !['normal', 'layout'].includes(String(value.mode))) ||
      !validNumberRange(value.intervalTicks, 1, 30000, true) ||
      (value.count !== undefined && !validNumberRange(value.count, 1, 1000, true)) ||
      !validNumberRange(value.speed, 0, 100) ||
      (value.speedPerBullet !== undefined && typeof value.speedPerBullet !== 'boolean') ||
      (value.emitCount !== undefined && (!finite(value.emitCount) || value.emitCount < 0 || !Number.isInteger(value.emitCount))) ||
      (value.spawnZonesEnabled !== undefined && typeof value.spawnZonesEnabled !== 'boolean') ||
      (value.spawnZoneMode !== undefined && !['one','all'].includes(String(value.spawnZoneMode))) ||
      (value.spawnZones !== undefined && !validSpawnZones(value.spawnZones)) ||
      (value.angleDeg !== undefined && !finiteOrRange(value.angleDeg)) ||
      (value.angleStepDeg !== undefined && !finiteOrRange(value.angleStepDeg)) ||
      (value.spreadDeg !== undefined && !finiteOrRange(value.spreadDeg)) ||
      (value.isCircular !== undefined && typeof value.isCircular !== 'boolean') ||
      (value.attachRotateSpeedDeg !== undefined && !finiteOrRange(value.attachRotateSpeedDeg)) ||
      (value.layoutSpeedMode !== undefined && !['fixed', 'arrival_ticks'].includes(String(value.layoutSpeedMode))) ||
      (value.arrivalTicks !== undefined && !validNumberRange(value.arrivalTicks, 1, 300000, true)) ||
      value.angle !== undefined && !finiteOrRange(value.angle) ||
      value.spawnAtPlayer !== undefined && typeof value.spawnAtPlayer !== 'boolean' ||
      value.aimAtPlayer !== undefined && typeof value.aimAtPlayer !== 'boolean' ||
      value.spawnRadius !== undefined && !finiteOrRange(value.spawnRadius) ||
      value.spawnDirectionDeg !== undefined && !finiteOrRange(value.spawnDirectionDeg) ||
      value.attachToParent !== undefined && typeof value.attachToParent !== 'boolean' ||
      value.emitOnDespawn !== undefined && typeof value.emitOnDespawn !== 'boolean' ||
      !optionalFinite(value, ['spinSpeed']) ||
      value.bulletTag !== undefined && typeof value.bulletTag !== 'string') return false
  return true
}
const finiteOrRange = (value: unknown): value is NumberOrRange => isNumberOrRange(value)
const validNumberRange = (value: unknown, min: number, max: number, integer = false) => {
  if (!finiteOrRange(value)) return false
  const numbers = typeof value === 'number' ? [value] : [value.min, value.max]
  return numbers.every(number => number >= min && number <= max && (!integer || Number.isInteger(number)))
}
const outOfRange = (value: unknown, min: number, max: number) =>
  value !== undefined && (!finite(value) || value < min || value > max)
const optionalFinite = (value: Record<string, unknown>, keys: string[]) =>
  keys.every(key => value[key] === undefined || finite(value[key]))

function validBehaviorModule(module: unknown): module is Record<string, unknown> {
  if (!object(module)) return false
  if (module.enabled !== undefined && typeof module.enabled !== 'boolean') return false
  if (module.savedByType !== undefined && !object(module.savedByType)) return false
  switch (module.type) {
    case 'Linear':
      return validNumberRange(module.speed, 0, 100) &&
        (module.angle === undefined || finiteOrRange(module.angle)) &&
        optionalFinite(module, ['accel', 'curve', 'friction', 'spinSpeed'])
    case 'Gravity':
      return finite(module.gravity) && optionalFinite(module, ['hspeed', 'vspeed', 'gravityDirection'])
    case 'Orbit':
      return finite(module.radius) && module.radius >= 0 && finite(module.angularSpeed) &&
        optionalFinite(module, ['radialSpeed', 'startAngleDeg', 'anchorX', 'anchorY'])
    case 'Wave':
      return finite(module.amplitude) && finite(module.frequency) && module.frequency >= 0
    case 'Bounce':
      return finite(module.maxBounces) && Number.isInteger(module.maxBounces) && module.maxBounces >= 0 &&
        (module.edges === undefined || (Array.isArray(module.edges) &&
          module.edges.every(edge => ['left', 'right', 'top', 'bottom'].includes(String(edge)))))
    case 'Path':
      return (module.loop === undefined || typeof module.loop === 'boolean') && Array.isArray(module.points) &&
        module.points.every(point => object(point) && finite(point.x) && finite(point.y) &&
          finite(point.durationTicks) && Number.isInteger(point.durationTicks) && point.durationTicks > 0)
    case 'Split':
      return ['tick', 'beat', 'manual'].includes(String(module.trigger)) &&
        typeof module.spawnBlueprintId === 'string' && module.spawnBlueprintId.length > 0 &&
        finite(module.count) && Number.isInteger(module.count) && module.count > 0 &&
        optionalFinite(module, ['atTick', 'spreadDeg', 'speed']) &&
        (module.atTick === undefined || (finite(module.atTick) && Number.isInteger(module.atTick) && module.atTick >= 0))
    case 'Scale':
      return optionalFinite(module, ['scaleSpeed', 'minScale', 'maxScale', 'wiggleAmp', 'wiggleFreq']) &&
        (module.wiggleSquash === undefined || typeof module.wiggleSquash === 'boolean')
    case 'Timeline':
      return Array.isArray(module.steps) && module.steps.every(step =>
        object(step) && finite(step.atTick) && Number.isInteger(step.atTick) && step.atTick >= 0 &&
        object(step.patch))
    default:
      return false
  }
}

function validBackground(value: unknown): value is BackgroundConfig {
  if (!object(value) || !['color', 'gradient', 'image', 'grid'].includes(String(value.type)) ||
      typeof value.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.color)) return false
  if (value.gradientTo !== undefined && (typeof value.gradientTo !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.gradientTo))) return false
  if (value.assetId !== undefined && (typeof value.assetId !== 'string' || !/^bg_[a-z0-9_]{1,60}$/.test(value.assetId))) return false
  if (value.fit !== undefined && !['stretch', 'tile', 'center'].includes(String(value.fit))) return false
  if (value.tileX !== undefined && typeof value.tileX !== 'boolean') return false
  if (value.tileY !== undefined && typeof value.tileY !== 'boolean') return false
  if (value.scrollX !== undefined && (!finite(value.scrollX) || value.scrollX < -1000 || value.scrollX > 1000)) return false
  if (value.scrollY !== undefined && (!finite(value.scrollY) || value.scrollY < -1000 || value.scrollY > 1000)) return false
  if (value.alpha !== undefined && (!finite(value.alpha) || value.alpha < 0 || value.alpha > 1)) return false
  return true
}

function removeLegacySpawnFields(target: object) {
  for (const key of ['angleOffset', 'speed', 'lifeTicks', 'speedOverride', 'angleOffsetDeg', 'lifeTicksOverride']) {
    delete (target as Record<string, unknown>)[key]
  }
}

export function sanitizeLegacyProjectFields(project: TimelineProject): TimelineProject {
  const clean = { ...project } as TimelineProject & Record<string, unknown>
  delete clean.blockSegments
  delete clean.spawners
  delete clean.patterns
  delete clean.actions
  clean.markers = project.markers.map(marker => {
    const cleanMarker = { ...marker } as TimelineMarker & Record<string, unknown>
    delete cleanMarker.spawners
    delete cleanMarker.patterns
    delete cleanMarker.actions
    cleanMarker.events = marker.events.map(event => {
      const legacy = event as TimelineEvent & { offsetSec?: number; delaySec?: number }
      const delayTicks = legacy.delayTicks === undefined
        ? Math.max(0, Math.round((legacy.delaySec ?? legacy.offsetSec ?? 0) * 50))
        : legacy.delayTicks
      const { offsetSec: _offsetSec, delaySec: _delaySec, ...eventFields } = legacy
      removeLegacySpawnFields(eventFields)
      if (object(event.spawn)) {
        eventFields.spawn = { ...event.spawn }
        removeLegacySpawnFields(eventFields.spawn)
      }
      if (object(event.params?.spawn)) {
        const spawn = { ...event.params.spawn }
        removeLegacySpawnFields(spawn)
        eventFields.params = { ...event.params, spawn }
      }
      return { ...eventFields, delayTicks }
    })
    return cleanMarker
  })
  clean.blueprints = project.blueprints?.map(normalizeBlueprintEmitters)
  return clean
}

export function normalizeProjectBackgrounds(project: TimelineProject): TimelineProject {
  const raw = project as unknown as { blockSegments?: Array<{ id: string; name: string; startSec: number; endSec: number; blocks: PlacedBlock[] }> }
  const legacySegments = Array.isArray(raw.blockSegments) ? raw.blockSegments : []
  project = sanitizeLegacyProjectFields(project)
  const existingLayouts = Array.isArray(project.blockLayouts)
    ? project.blockLayouts.map(layout => ({
      ...layout,
      name: typeof layout.name === 'string' && layout.name.trim() ? layout.name : '새 배치',
      tiles: Array.isArray(layout.tiles) ? layout.tiles.filter(tile =>
        tile && Number.isFinite(tile.gx) && Number.isFinite(tile.gy) &&
        tile.gx >= 0 && tile.gy >= 0).map(tile => ({
          gx: Math.floor(tile.gx),
          gy: Math.floor(tile.gy),
          ...(typeof tile.spriteId === 'string' ? { spriteId: tile.spriteId } : {}),
        })) : [],
    }))
    : []
  const segmentLayouts = legacySegments.map((segment, index) => {
    const id = `layout-${segment.id || index + 1}`
    return {
      id,
      name: segment.name?.trim() || `배치 ${index + 1}`,
      tiles: segment.blocks.map(block => ({
        gx: Math.round(block.x / 32),
        gy: Math.round(block.y / 32),
        spriteId: encodeBlockLayoutSpriteId(block),
      })),
    } satisfies BlockLayoutAsset
  })
  const blockLayouts = existingLayouts.length
    ? existingLayouts
    : legacySegments.length ? segmentLayouts : [{
      id: 'layout-room-default',
      name: '기본 룸',
      tiles: createDefaultArenaBlocks().map(block => ({
        gx: Math.round(block.x / 32),
        gy: Math.round(block.y / 32),
        spriteId: encodeBlockLayoutSpriteId(block),
      })),
    }]
  const coordinateLayouts = (Array.isArray(project.coordinateLayouts) ? project.coordinateLayouts : [])
    .filter(layout => layout && typeof layout.id === 'string' && typeof layout.name === 'string')
    .map(layout => ({
      id: layout.id,
      name: layout.name.trim() || '새 좌표 배치',
      gridX: Math.max(4, Math.min(200, Math.round(Number.isFinite(layout.gridX) ? layout.gridX : 32))),
      gridY: Math.max(4, Math.min(200, Math.round(Number.isFinite(layout.gridY) ? layout.gridY : 32))),
      points: (Array.isArray(layout.points) ? layout.points : [])
        .filter(point => point && typeof point.id === 'string' && Number.isFinite(point.dx) && Number.isFinite(point.dy))
        .map(point => ({ id: point.id, dx: Math.round(point.dx), dy: Math.round(point.dy) })),
    } satisfies CoordinateLayoutAsset))
  const migratedBlueprints = [...(project.blueprints ?? [])]
  const migratedMarkers = project.markers.map(marker => ({ ...marker }))
  // A migrated room can start or end on an existing beat. Preserve that marker's
  // identity and append the layout operation rather than creating a duplicate tick.
  const placeLayout = (marker: TimelineMarker) => {
    const existing = migratedMarkers.find(item => Math.round(item.timeSec * 50) === Math.round(marker.timeSec * 50))
    if (existing) existing.events = [...existing.events, ...marker.events]
    else migratedMarkers.push(marker)
  }
  if (!existingLayouts.length) {
    legacySegments.forEach((segment, index) => {
      const layout = segmentLayouts[index]
      if (!layout) return
      const blueprintId = `legacy-block-layout-${segment.id || index + 1}`
      if (!migratedBlueprints.some(blueprint => blueprint.id === blueprintId)) {
        migratedBlueprints.push({
          id: blueprintId,
          name: segment.name?.trim() || `블럭 배치 ${index + 1}`,
          kind: 'platform',
          isPlatform: true,
          collidable: false,
          blockSource: 'layout',
          blockLayoutId: layout.id,
          width: 32,
          height: 32,
          tiledRender: true,
          zIndex: 0,
          visual: { sprite: 'block', visible: true },
          modules: [],
        })
      }
      const markerId = `legacy-layout-marker-${segment.id || index + 1}`
      const markerIndex = migratedMarkers.findIndex(marker => marker.id === markerId)
      if (markerIndex < 0) {
        placeLayout({
          id: markerId,
          name: segment.name?.trim() || `배치 ${index + 1}`,
          timeSec: Math.max(0, segment.startSec),
          events: [{
            id: `legacy-layout-spawn-${segment.id || index + 1}`,
            delayTicks: 0,
            type: 'spawn',
            params: {},
            spawn: { blueprintId, x: 0, y: 0 },
          }],
        })
      }
      const removalTime = Math.max(segment.startSec, segment.endSec)
      const removalMarkerId = `legacy-layout-remove-${segment.id || index + 1}`
      if (!migratedMarkers.some(marker => marker.id === removalMarkerId)) {
        placeLayout({
          id: removalMarkerId,
          name: `${segment.name?.trim() || `배치 ${index + 1}`} 제거`,
          timeSec: removalTime,
          events: [{
            id: `legacy-layout-destroy-${segment.id || index + 1}`,
            delayTicks: 0,
            type: 'control',
            params: {},
            control: { targetBlueprintId: blueprintId, action: 'destroy' },
          }],
        })
      }
    })
    if (project.mode !== 'gml' && legacySegments.length === 0 && !migratedBlueprints.some(blueprint =>
      (blueprint.kind === 'platform' || blueprint.isPlatform) && blueprint.blockSource === 'layout')) {
      const layout = blockLayouts[0]
      const blueprintId = 'block-layout-room-default'
      if (layout && !migratedBlueprints.some(blueprint => blueprint.id === blueprintId)) {
        migratedBlueprints.push({
          id: blueprintId,
          name: '기본 룸',
          kind: 'platform',
          isPlatform: true,
          collidable: false,
          blockSource: 'layout',
          blockLayoutId: layout.id,
          width: 32,
          height: 32,
          tiledRender: true,
          zIndex: 0,
          visual: { sprite: 'block', visible: true },
          modules: [],
        })
        if (!migratedMarkers.some(marker => marker.events.some(event =>
          event.spawn?.blueprintId === blueprintId))) {
          placeLayout({
            id: 'marker-block-layout-room-default',
            name: '기본 룸 배치',
            timeSec: 0,
            events: [{
              id: 'event-block-layout-room-default',
              delayTicks: 0,
              type: 'spawn',
              params: {},
              spawn: { blueprintId, x: 0, y: 0 },
            }],
          })
        }
      }
    }
  }
  return {
    ...project,
    blockLayouts,
    coordinateLayouts,
    blueprints: migratedBlueprints.map(blueprint => ({
      ...normalizeBlueprintEmitters(blueprint),
      visual: normalizeBlueprintVisual(blueprint.visual),
      ...(blueprint.kind === 'platform' || blueprint.isPlatform
        ? { blockSource: blueprint.blockSource ?? 'single' }
        : {}),
    })),
    markers: sortMarkersByTime(migratedMarkers).map(marker => {
      const state = marker.initState ?? {}
      const background = state.background ?? (state.bgColor !== undefined
        ? { type: 'color' as const, color: /^#[0-9a-f]{6}$/i.test(state.bgColor) ? state.bgColor : '#000000' }
        : undefined)
      return { ...marker, initState: { ...state, ...(background ? { background } : {}) } }
    }),
  }
}

export function validateProject(value: unknown, local = false): asserts value is TimelineProject {
  if (!object(value) || value.version !== 1 || typeof value.title !== 'string' || !finite(value.bpm) || value.bpm <= 0 ||
      (value.beatOffsetSec !== undefined && (!finite(value.beatOffsetSec) || value.beatOffsetSec < 0 || value.beatOffsetSec > 1)) ||
      (value.seed !== undefined && (!finite(value.seed) || !Number.isInteger(value.seed) || value.seed < 0 || value.seed > 0xffffffff)) ||
      value.fps !== 50 || value.width !== 800 || value.height !== 608 || !Array.isArray(value.markers) || value.markers.length === 0) {
    throw new Error('프로젝트 형식이 올바르지 않습니다. version 1, 50fps, 800×608 및 하나 이상의 마커가 필요합니다.')
  }
  if (value.mode !== undefined && value.mode !== 'gml' && value.mode !== 'timeline') {
    throw new Error('지원하지 않는 실행 모드입니다.')
  }
  if (value.gml !== undefined || value.mode === 'gml') validateGmlProject(value.gml, local)
  if (value.blockLayouts !== undefined && (!Array.isArray(value.blockLayouts) ||
    value.blockLayouts.some(layout => !object(layout) || typeof layout.id !== 'string' ||
      typeof layout.name !== 'string' || !Array.isArray(layout.tiles) ||
      layout.tiles.some(tile => !object(tile) || !finite(tile.gx) || !finite(tile.gy) ||
        tile.gx < 0 || tile.gy < 0 ||
        (tile.spriteId !== undefined && typeof tile.spriteId !== 'string'))))) {
    throw new Error('블럭 배치 라이브러리 데이터 형식이 올바르지 않습니다.')
  }
  if (value.coordinateLayouts !== undefined) {
    if (!Array.isArray(value.coordinateLayouts) || value.coordinateLayouts.some(layout =>
      !object(layout) || typeof layout.id !== 'string' || typeof layout.name !== 'string' ||
      !finite(layout.gridX) || !finite(layout.gridY) || layout.gridX < 4 || layout.gridY < 4 ||
      layout.gridX > 200 || layout.gridY > 200 || !Array.isArray(layout.points) ||
      layout.points.some(point => !object(point) || typeof point.id !== 'string' ||
        !finite(point.dx) || !finite(point.dy)))) {
      throw new Error('좌표 배치 라이브러리 데이터 형식이 올바르지 않습니다.')
    }
  }
  const emitterDefs = value.emitterDefs
  if (emitterDefs !== undefined && !Array.isArray(emitterDefs)) {
    throw new Error('기존 발사기 프리셋 목록 형식이 올바르지 않습니다.')
  }
  if (value.blueprints !== undefined && !Array.isArray(value.blueprints)) {
    throw new Error('오브젝트 목록 형식이 올바르지 않습니다.')
  }
  const blueprintIds = new Set<string>()
  for (const blueprint of (value.blueprints ?? []) as unknown[]) {
    if (!object(blueprint) || typeof blueprint.id !== 'string' || !blueprint.id.trim() ||
        blueprintIds.has(blueprint.id) || typeof blueprint.name !== 'string' || !blueprint.name.trim() ||
        (blueprint.updatedAt !== undefined && !finite(blueprint.updatedAt)) ||
        (blueprint.kind !== undefined && !['anchor', 'emitter', 'bullet', 'platform'].includes(String(blueprint.kind))) ||
        (blueprint.collidable !== undefined && typeof blueprint.collidable !== 'boolean') ||
        (blueprint.isPlatform !== undefined && typeof blueprint.isPlatform !== 'boolean') ||
        (blueprint.carryPlayer !== undefined && typeof blueprint.carryPlayer !== 'boolean') ||
        !Array.isArray(blueprint.modules) ||
        (blueprint.badgeColor !== undefined && (typeof blueprint.badgeColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(blueprint.badgeColor)))) {
      throw new Error('오브젝트의 ID, 이름, 종류 또는 모듈 형식이 올바르지 않습니다.')
    }
    const visual = blueprint.visual
    if (visual !== undefined && (!object(visual) ||
        (visual.sprite !== undefined && visual.sprite !== 'none' && !validSprite(visual.sprite)) ||
        (visual.tint !== undefined && (typeof visual.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(visual.tint))) ||
        ['fillColor', 'outlineColor'].some(key => visual[key] !== undefined &&
          (typeof visual[key] !== 'string' || !parseRgba(visual[key]))) ||
        (visual.scale !== undefined && !validNumberRange(visual.scale, 0.1, 6)) ||
        ['width', 'height'].some(key => visual[key] !== undefined && (!finite(visual[key]) || visual[key] <= 0)) ||
        ['imageAngle', 'imageAngleSpeed'].some(key => visual[key] !== undefined && !finiteOrRange(visual[key])) ||
        !optionalFinite(visual, ['scaleSpeed', 'minScale', 'maxScale', 'wiggleAmp', 'wiggleFreq']) ||
        (visual.wiggleEnabled !== undefined && typeof visual.wiggleEnabled !== 'boolean') ||
        outOfRange(visual.minScale, 0.1, 8) ||
        outOfRange(visual.maxScale, 0.1, 8) ||
        (visual.wiggleSquash !== undefined && typeof visual.wiggleSquash !== 'boolean') ||
        (visual.visible !== undefined && typeof visual.visible !== 'boolean'))) {
      throw new Error(`오브젝트 ${blueprint.name}의 시각 설정이 올바르지 않습니다.`)
    }
    if ((blueprint.spinSpeed !== undefined && !finiteOrRange(blueprint.spinSpeed)) ||
        (blueprint.spinRandomSign !== undefined && typeof blueprint.spinRandomSign !== 'boolean')) {
      throw new Error(`오브젝트 ${blueprint.name}의 자체 회전 설정이 올바르지 않습니다.`)
    }
    if (blueprint.emitter !== undefined && (!object(blueprint.emitter) ||
        (blueprint.emitter.enabled !== undefined && typeof blueprint.emitter.enabled !== 'boolean') ||
        (blueprint.emitter.enabled !== false && (typeof blueprint.emitter.spawnBlueprintId !== 'string' || !blueprint.emitter.spawnBlueprintId)) ||
        !validNumberRange(blueprint.emitter.intervalTicks, 1, 30000, true) || !finite(blueprint.emitter.count) ||
        blueprint.emitter.count < 1 || blueprint.emitter.count > 1000 || !Number.isInteger(blueprint.emitter.count) ||
        !validNumberRange(blueprint.emitter.speed, 0, 100) ||
        (blueprint.emitter.angleDeg !== undefined && !finiteOrRange(blueprint.emitter.angleDeg)) ||
        (blueprint.emitter.spawnAtPlayer !== undefined &&
          typeof blueprint.emitter.spawnAtPlayer !== 'boolean') ||
        (blueprint.emitter.aimAtPlayer !== undefined &&
          typeof blueprint.emitter.aimAtPlayer !== 'boolean') ||
        (blueprint.emitter.attachToParent !== undefined &&
          typeof blueprint.emitter.attachToParent !== 'boolean') ||
        (blueprint.emitter.emitOnDespawn !== undefined &&
          typeof blueprint.emitter.emitOnDespawn !== 'boolean') ||
        !optionalFinite(blueprint.emitter, ['spreadDeg']) ||
        (blueprint.emitter.bulletTag !== undefined && typeof blueprint.emitter.bulletTag !== 'string'))) {
      throw new Error(`오브젝트 ${blueprint.name}의 Emitter 설정이 올바르지 않습니다.`)
    }
    const emitterConfigs = blueprint.emitters as EmitterConfig[] | undefined
    if (emitterConfigs !== undefined && (!Array.isArray(emitterConfigs) ||
        emitterConfigs.some((emitter, index) =>
          !validEmitterConfig(emitter, true) ||
          emitterConfigs.some((other, otherIndex) => otherIndex !== index && other.id === emitter.id)))) {
      throw new Error(`오브젝트 ${blueprint.name}의 다중 Emitter 설정이 올바르지 않습니다.`)
    }
    if (blueprint.bounceDelayTicks !== undefined &&
        !validNumberRange(blueprint.bounceDelayTicks, 0, 300000, true)) {
      throw new Error(`오브젝트 ${blueprint.name}의 튕김 지연 설정이 올바르지 않습니다.`)
    }
    if (blueprint.speedPulse !== undefined && (!object(blueprint.speedPulse) ||
        typeof blueprint.speedPulse.enabled !== 'boolean' ||
        !finite(blueprint.speedPulse.intervalTicks) || !Number.isInteger(blueprint.speedPulse.intervalTicks) ||
        blueprint.speedPulse.intervalTicks < 1 || blueprint.speedPulse.intervalTicks > 30000 ||
        !['set', 'add'].includes(String(blueprint.speedPulse.mode)) ||
        !validNumberRange(blueprint.speedPulse.speed, 0, 100))) {
      throw new Error(`오브젝트 ${blueprint.name}의 주기적 속도 펄스 설정이 올바르지 않습니다.`)
    }
    if (blueprint.maxTicks !== undefined && !validNumberRange(blueprint.maxTicks, 0, 300000, true)) {
      throw new Error(`오브젝트 ${blueprint.name}의 수명이 올바르지 않습니다.`)
    }
    if (blueprint.blinkPeriodTicks !== undefined && (!finite(blueprint.blinkPeriodTicks) ||
        !Number.isInteger(blueprint.blinkPeriodTicks) || blueprint.blinkPeriodTicks < 0 ||
        blueprint.blinkPeriodTicks > 30000)) {
      throw new Error(`오브젝트 ${blueprint.name}의 점멸 주기가 올바르지 않습니다.`)
    }
    if (blueprint.bounce !== undefined && (!object(blueprint.bounce) ||
        typeof blueprint.bounce.enabled !== 'boolean' ||
        !validNumberRange(blueprint.bounce.maxBounces, 0, 100000, true) ||
        (blueprint.bounce.onExhaust !== undefined &&
          !['pass_through', 'destroy'].includes(String(blueprint.bounce.onExhaust))))) {
      throw new Error(`오브젝트 ${blueprint.name}의 블럭 튕김 설정이 올바르지 않습니다.`)
    }
    if (blueprint.attachments !== undefined && (!Array.isArray(blueprint.attachments) ||
        blueprint.attachments.some(attachment => !object(attachment) ||
          typeof attachment.blueprintId !== 'string' ||
          ['offsetX', 'offsetY', 'orbitRadius', 'orbitSpeed', 'startAngleDeg'].some(key =>
            attachment[key] !== undefined && !finite(attachment[key]))))) {
      throw new Error(`오브젝트 ${blueprint.name}의 부착 설정이 올바르지 않습니다.`)
    }
    for (const module of blueprint.modules) {
      if (!validBehaviorModule(module)) {
        throw new Error(`오브젝트 ${blueprint.name}의 행동 모듈 형식이 올바르지 않습니다.`)
      }
    }
    blueprintIds.add(blueprint.id)
  }
  const blockLayoutIds = new Set((value.blockLayouts ?? []).map(layout => layout.id))
  const coordinateLayoutIds = new Set((value.coordinateLayouts ?? []).map(layout => layout.id))
  if (blockLayoutIds.size !== (value.blockLayouts?.length ?? 0) ||
      coordinateLayoutIds.size !== (value.coordinateLayouts?.length ?? 0)) {
    throw new Error('배치 ID가 중복되었습니다.')
  }
  for (const blueprint of (value.blueprints ?? []) as EntityBlueprint[]) {
    if (blueprint.blockSource === 'layout' && blueprint.blockLayoutId && !blockLayoutIds.has(blueprint.blockLayoutId)) {
      throw new Error(`오브젝트 ${blueprint.name}의 블럭 배치를 찾을 수 없습니다.`)
    }
    for (const emitter of getBlueprintEmitters(blueprint)) {
      if (emitter.mode === 'layout' && emitter.coordinateLayoutId && !coordinateLayoutIds.has(emitter.coordinateLayoutId)) {
        throw new Error(`오브젝트 ${blueprint.name}의 좌표 배치를 찾을 수 없습니다.`)
      }
      if (emitter.enabled !== false && emitter.spawnBlueprintId && !blueprintIds.has(emitter.spawnBlueprintId)) {
        throw new Error(`오브젝트 ${blueprint.name}의 발사 대상 오브젝트를 찾을 수 없습니다.`)
      }
    }
    if (blueprint.attachments?.some(attachment => !blueprintIds.has(attachment.blueprintId))) {
      throw new Error(`오브젝트 ${blueprint.name}의 부착 오브젝트를 찾을 수 없습니다.`)
    }
    if (blueprint.modules.some(module => module.enabled !== false && module.type === 'Split' &&
        !blueprintIds.has(module.spawnBlueprintId))) {
      throw new Error(`오브젝트 ${blueprint.name}의 분열 대상 오브젝트를 찾을 수 없습니다.`)
    }
  }
  // Attachments instantiate synchronously. Reject cycles and excessive depth
  // before an invalid edit can reach the player or replace a working project.
  const objects = new Map((value.blueprints ?? []).map(item => [item.id, item as EntityBlueprint] as const))
  const heights = new Map<string, number>()
  const visiting = new Set<string>()
  const height = (item: EntityBlueprint, depth: number): number => {
    if (visiting.has(item.id)) throw new Error(`오브젝트 ${item.name}의 부착 관계가 순환합니다.`)
    if (depth > 16) throw new Error('오브젝트 부착 깊이가 16단계를 초과합니다.')
    const cached = heights.get(item.id)
    if (cached !== undefined) return cached
    visiting.add(item.id)
    let result = 0
    for (const child of item.attachments ?? []) {
      result = Math.max(result, 1 + height(objects.get(child.blueprintId)!, depth + 1))
    }
    visiting.delete(item.id)
    heights.set(item.id, result)
    return result
  }
  for (const item of objects.values()) {
    if (height(item, 0) > 16) throw new Error('오브젝트 부착 깊이가 16단계를 초과합니다.')
  }
  if (value.concept !== undefined) {
    const concept = value.concept
    if (!object(concept) || typeof concept.title !== 'string' || !concept.title.trim() ||
        typeof concept.audioImpression !== 'string' || !Array.isArray(concept.colorPalette) ||
        !concept.colorPalette.length || concept.colorPalette.some(color =>
          typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) ||
        !Array.isArray(concept.allowedSprites) || !concept.allowedSprites.length ||
        concept.allowedSprites.some(sprite => !validSprite(sprite)) ||
        typeof concept.vfxDirection !== 'string' || !Array.isArray(concept.forbiddenRules) ||
        concept.forbiddenRules.some(rule => typeof rule !== 'string') ||
        !object(concept.hookScene) || !finite(concept.hookScene.timeSec) || concept.hookScene.timeSec < 0 ||
        typeof concept.hookScene.description !== 'string' || !Array.isArray(concept.scenes)) {
      throw new Error('프로젝트 컨셉의 제목, 팔레트, 탄종 또는 하이라이트 형식이 올바르지 않습니다.')
    }
    const sceneIds = new Set<string>()
    for (const scene of concept.scenes as unknown[]) {
      if (!object(scene) || typeof scene.id !== 'string' || !scene.id.trim() || sceneIds.has(scene.id) ||
          typeof scene.name !== 'string' || !scene.name.trim() || !finite(scene.startSec) || scene.startSec < 0 ||
          !finite(scene.endSec) || scene.endSec <= scene.startSec ||
          typeof scene.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(scene.color) ||
          !['silence', 'low', 'mid', 'high'].includes(String(scene.intensity)) ||
          typeof scene.visualImage !== 'string' || typeof scene.playerChoreography !== 'string' ||
          typeof scene.motifNote !== 'string') {
        throw new Error('프로젝트 컨셉 장면의 시간, 색상 또는 콘티 형식이 올바르지 않습니다.')
      }
      sceneIds.add(scene.id)
    }
  }
  const emitterDefIds = new Set<string>()
  for (const definition of (emitterDefs ?? []) as unknown[]) {
    if (!object(definition) || typeof definition.id !== 'string' || !definition.id.trim() ||
        definition.id.length > 64 || emitterDefIds.has(definition.id) ||
        typeof definition.name !== 'string' || !definition.name.trim() || definition.name.length > 80 ||
        (definition.badgeColor !== undefined && (typeof definition.badgeColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(definition.badgeColor))) ||
        !finite(definition.intervalTicks) || !Number.isInteger(definition.intervalTicks) || definition.intervalTicks < 1 || definition.intervalTicks > 30000 ||
        !finite(definition.count) || !Number.isInteger(definition.count) || definition.count < 1 || definition.count > 1000 ||
        !finite(definition.speed) || definition.speed < 0 || definition.speed > 100 ||
        (definition.spawnKind !== undefined && !['bullet', 'emitter'].includes(String(definition.spawnKind)))) {
      throw new Error('기존 발사기 프리셋의 ID, 이름 또는 필수 발사 설정이 올바르지 않습니다.')
    }
    const definitionRanges: Record<string, [number, number]> = {
      angle: [-10000, 10000], spinSpeed: [-180, 180], spreadDeg: [0, 360],
      scale: [0.1, 10], accel: [-10, 10], curve: [-180, 180],
      radialSpeed: [-100, 100], angularSpeed: [-180, 180], bounceCount: [0, 100],
      direction: [-10000, 10000], hspeed: [-100, 100], vspeed: [-100, 100],
      gravity: [-10, 10], gravityDirection: [-10000, 10000], friction: [0, 10],
      childDurationTicks: [1, 300000],
    }
    for (const [key, [min, max]] of Object.entries(definitionRanges)) {
      const parameter = definition[key]
      if (parameter !== undefined && (!finite(parameter) || parameter < min || parameter > max ||
          (key === 'bounceCount' && !Number.isInteger(parameter)))) {
        throw new Error(`기존 발사기 프리셋 ${definition.name}.${key} 값이 올바르지 않습니다.`)
      }
    }
    if ((definition.sprite !== undefined && !bulletSprites.has(definition.sprite as BulletSpriteType)) ||
        (definition.tint !== undefined && (typeof definition.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(definition.tint))) ||
        (definition.emitterColor !== undefined && (typeof definition.emitterColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(definition.emitterColor))) ||
        (definition.bulletClass !== undefined &&
          (typeof definition.bulletClass !== 'string' || !definition.bulletClass.trim() || definition.bulletClass.length > 64)) ||
        (definition.visible !== undefined && typeof definition.visible !== 'boolean') ||
        (definition.childEmitterDefId !== undefined &&
          (typeof definition.childEmitterDefId !== 'string' || !definition.childEmitterDefId.trim() ||
           definition.childEmitterDefId.length > 64)) ||
        (definition.childDurationTicks !== undefined && !Number.isInteger(definition.childDurationTicks)) ||
        (definition.behaviorSteps !== undefined &&
          (!Array.isArray(definition.behaviorSteps) || definition.behaviorSteps.length > 100 ||
           definition.behaviorSteps.some(step => !object(step) || !finite(step.atTick) || !Number.isInteger(step.atTick) || step.atTick < 0 ||
             ['speed', 'direction', 'hspeed', 'vspeed', 'accel', 'angle', 'curve', 'gravity', 'gravityDirection',
               'friction', 'radialSpeed', 'angularSpeed', 'targetX', 'targetY', 'scale']
               .some(key => step[key] !== undefined && !finite(step[key])) ||
             outOfRange(step.speed, 0, 100) || outOfRange(step.accel, -10, 10) ||
             outOfRange(step.direction, -10000, 10000) || outOfRange(step.hspeed, -100, 100) ||
             outOfRange(step.vspeed, -100, 100) || outOfRange(step.gravity, -10, 10) ||
             outOfRange(step.gravityDirection, -10000, 10000) || outOfRange(step.friction, 0, 10) ||
             outOfRange(step.curve, -180, 180) || outOfRange(step.radialSpeed, -100, 100) ||
             outOfRange(step.angularSpeed, -180, 180) || outOfRange(step.scale, 0.1, 10) ||
             (step.tint !== undefined && (typeof step.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(step.tint))))))) {
      throw new Error(`기존 발사기 프리셋 ${definition.name}의 발사 확장 설정이 올바르지 않습니다.`)
    }
    emitterDefIds.add(definition.id)
  }
  for (const definition of (emitterDefs ?? []) as EmitterDefinition[]) {
    if (definition.spawnKind === 'emitter' &&
        (!definition.childEmitterDefId || !emitterDefIds.has(definition.childEmitterDefId))) {
      throw new Error(`기존 발사기 프리셋 ${definition.name}의 자식 생성기 ID가 올바르지 않습니다.`)
    }
    if (definition.childEmitterDefId && !emitterDefIds.has(definition.childEmitterDefId)) {
      throw new Error(`기존 발사기 프리셋 ${definition.name}의 자식 생성기 ID를 찾을 수 없습니다.`)
    }
  }
  if (value.spriteMasks !== undefined) {
    if (!object(value.spriteMasks)) throw new Error('스프라이트 마스크 형식이 올바르지 않습니다.')
    for (const [key, mask] of Object.entries(value.spriteMasks)) {
      if (!(spriteKeys.has(key) || key === 'sprCherry' || /^cherry_(?:glow|outline)_[-a-z0-9_]+$/i.test(key)) ||
          !object(mask) || !finite(mask.originX) || !finite(mask.originY) ||
          typeof mask.shape !== 'string' || !maskShapes.has(mask.shape) ||
          !finite(mask.bboxLeft) || !finite(mask.bboxRight) || !finite(mask.bboxTop) || !finite(mask.bboxBottom) ||
          mask.bboxLeft > mask.bboxRight || mask.bboxTop > mask.bboxBottom) {
        throw new Error(`"${key}" 스프라이트 마스크 설정이 올바르지 않습니다.`)
      }
    }
  }
  if ((value.bgmFile !== undefined && (typeof value.bgmFile !== 'string' || !/^bgm(?:-[a-f0-9]{32})?\.(mp3|ogg|wav|m4a|webm|opus)$/.test(value.bgmFile))) ||
      (value.bgmName !== undefined && (typeof value.bgmName !== 'string' || value.bgmName.length > 180)) ||
      (value.updatedAt !== undefined && typeof value.updatedAt !== 'string')) {
    throw new Error('프로젝트 BGM 저장 정보가 올바르지 않습니다.')
  }
  const ids = new Set<string>()
  for (const marker of value.markers) {
    if (!object(marker) || typeof marker.id !== 'string' || !marker.id || ids.has(marker.id) ||
        typeof marker.name !== 'string' || !finite(marker.timeSec) || marker.timeSec < 0 ||
        (marker.color !== undefined && (typeof marker.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(marker.color))) ||
        (marker.initState !== undefined && !object(marker.initState)) || !Array.isArray(marker.events)) {
      throw new Error('마커의 ID, 시간 또는 초기 상태가 올바르지 않습니다.')
    }
    const state = marker.initState ?? {}
    if ((state.bgColor !== undefined && (typeof state.bgColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(state.bgColor))) ||
        (state.cameraZoom !== undefined && (!finite(state.cameraZoom) || state.cameraZoom <= 0)) ||
        (state.cameraAngle !== undefined && !finite(state.cameraAngle)) ||
        (state.bossX !== undefined && !finite(state.bossX)) ||
        (state.bossY !== undefined && !finite(state.bossY)) ||
        (state.resetBullets !== undefined && typeof state.resetBullets !== 'boolean') ||
        (state.resetPlayer !== undefined && typeof state.resetPlayer !== 'boolean') ||
        (state.playerX !== undefined && !finite(state.playerX)) ||
        (state.playerY !== undefined && !finite(state.playerY))) {
      throw new Error(`"${marker.name}"의 초기 상태 값이 올바르지 않습니다.`)
    }
    if (state.background !== undefined && !validBackground(state.background)) {
      throw new Error(`"${marker.name}"의 배경 설정이 올바르지 않습니다.`)
    }
    ids.add(marker.id)
    for (const event of marker.events) {
      if (!object(event) ||
          (!finite(event.delayTicks) || event.delayTicks < 0 || !Number.isInteger(event.delayTicks)) ||
          typeof event.type !== 'string' || !types.has(event.type as EventType) || !object(event.params)) {
        throw new Error(`"${marker.name}"의 이벤트 형식이 올바르지 않습니다.`)
      }
      const spawn = event.spawn ?? event.params.spawn
      const control = event.control ?? event.params.control
      if (event.type === 'spawn' && (!object(spawn) || typeof spawn.blueprintId !== 'string' ||
          !blueprintIds.has(spawn.blueprintId) ||
          !validNumberRange(spawn.x, -10000, 10000) || !validNumberRange(spawn.y, -10000, 10000) ||
          ['relativeToPlayerPos', 'relativeToPlayerAngle'].some(key =>
            spawn[key] !== undefined && typeof spawn[key] !== 'boolean') ||
          (spawn.instanceId !== undefined && typeof spawn.instanceId !== 'string') ||
          (spawn.tag !== undefined && typeof spawn.tag !== 'string') ||
          (spawn.parentId !== undefined && typeof spawn.parentId !== 'string'))) {
        throw new Error(`"${marker.name}"의 spawn 이벤트 설정이 올바르지 않습니다.`)
      }
      if (event.type === 'control' && (!object(control) ||
          (control.targetTag !== undefined && typeof control.targetTag !== 'string') ||
          (control.targetTagOrId !== undefined && typeof control.targetTagOrId !== 'string') ||
          (control.targetId !== undefined && typeof control.targetId !== 'string') ||
          (control.target !== undefined && typeof control.target !== 'string') ||
          (control.targetBlueprintId !== undefined && typeof control.targetBlueprintId !== 'string') ||
          !['destroy', 'freeze', 'resume', 'split', 'aim_player', 'accelerate', 'transform_blueprint', 'tween_transform', 'morph_block_layout'].includes(String(control.action)) ||
          (control.value !== undefined && !finite(control.value)) ||
          (control.newBlueprintId !== undefined && typeof control.newBlueprintId !== 'string') ||
          control.action === 'transform_blueprint' &&
            (typeof control.newBlueprintId !== 'string' || control.newBlueprintId.trim().length === 0 ||
              !blueprintIds.has(control.newBlueprintId)) ||
          control.action === 'morph_block_layout' &&
            (control.targetLayoutId !== undefined &&
              (typeof control.targetLayoutId !== 'string' ||
                (blockLayoutIds.size > 0 && !blockLayoutIds.has(control.targetLayoutId)))) ||
          control.action === 'morph_block_layout' &&
            (control.durationTicks !== undefined &&
              (!Number.isInteger(control.durationTicks) || Number(control.durationTicks) < 1)) ||
          control.action === 'morph_block_layout' &&
            (control.easing !== undefined &&
              !(['linear', 'easeInOutQuad', 'easeOutCubic', 'easeInOutSine'] as string[]).includes(String(control.easing))) ||
          (control.carryPlayer !== undefined && typeof control.carryPlayer !== 'boolean') ||
          (control.spriteFadeTicks !== undefined &&
            (!Number.isInteger(control.spriteFadeTicks) || Number(control.spriteFadeTicks) < 0)) ||
          (control.detachFromParent !== undefined && typeof control.detachFromParent !== 'boolean') ||
          (control.directionMode !== undefined && !['new_blueprint', 'keep', 'toward_player', 'away_from_player'].includes(String(control.directionMode))) ||
          (control.speedOverride !== undefined && !isNumberOrRange(control.speedOverride)) ||
          (control.resetAge !== undefined && typeof control.resetAge !== 'boolean') ||
          control.action === 'tween_transform' && (
            (!Number.isInteger(control.durationTicks) || Number(control.durationTicks ?? 0) < 1) ||
            (control.easing !== undefined && !(['linear', 'easeInOutQuad', 'easeOutCubic', 'easeInOutSine'] as string[]).includes(String(control.easing))) ||
            ['targetX', 'targetY', 'targetWidth', 'targetHeight'].some(key => {
              const target = control[key as 'targetX' | 'targetY' | 'targetWidth' | 'targetHeight']
              return target !== undefined && (!object(target) || typeof target.enabled !== 'boolean' ||
                typeof target.value !== 'number' || !finite(target.value) ||
                (target.relative !== undefined && typeof target.relative !== 'boolean'))
            })
          ))) {
        throw new Error(`"${marker.name}"의 control 이벤트 설정이 올바르지 않습니다.`)
      }
      if (event.type === 'set_emitter') {
        const command = event.params as unknown as SetEmitterEventParams
        const target = typeof command.targetBlueprintId === 'string'
          ? (value.blueprints as EntityBlueprint[] | undefined)?.find(item => item.id === command.targetBlueprintId)
          : undefined
        const configs = target ? getBlueprintEmitters(target) : []
        if (!target || typeof command.emitterId !== 'string' || !command.emitterId.trim() ||
            (command.emitterId !== 'all' && !configs.some(emitter => emitter.id === command.emitterId)) ||
            (command.targetInstanceId !== undefined && typeof command.targetInstanceId !== 'string') ||
            (command.targetTag !== undefined && typeof command.targetTag !== 'string') ||
            (command.applyScope !== undefined && !['both', 'existing_only', 'future_only'].includes(command.applyScope)) ||
            (command.enabled !== undefined && typeof command.enabled !== 'boolean') ||
            (command.intervalTicks !== undefined && !validNumberRange(command.intervalTicks, 1, 30000, true)) ||
            (command.count !== undefined && !validNumberRange(command.count, 1, 1000, true)) ||
            (command.speed !== undefined && !validNumberRange(command.speed, 0, 100)) ||
            (command.angleOffset !== undefined && !validNumberRange(command.angleOffset, -10000, 10000)) ||
            (command.spreadDeg !== undefined && !validNumberRange(command.spreadDeg, 0, 360)) ||
            (command.spawnBlueprintId !== undefined &&
              (typeof command.spawnBlueprintId !== 'string' ||
                command.spawnBlueprintId !== '' && !blueprintIds.has(command.spawnBlueprintId)))) {
          throw new Error(`"${marker.name}"의 set_emitter 설정이 올바르지 않습니다.`)
        }
      }
      const bounds: Record<string, [number, number]> = {
        x: [-10000, 10000], y: [-10000, 10000], speed: [0, 100], angle: [-10000, 10000],
        rotation: [-10000, 10000], angleStep: [-10000, 10000], interval: [0.02, 3600],
        accel: [-10, 10], curve: [-180, 180], pulseZoom: [0.1, 10], pulseShake: [0, 100],
        direction: [-10000, 10000], hspeed: [-100, 100], vspeed: [-100, 100],
        gravity: [-10, 10], gravityDirection: [-10000, 10000], friction: [0, 10],
        repeat: [1, 10000], count: [1, event.type === 'spiral' ? 10000 : 1000],
        points: [3, 32], step: [1, 31], spread: [0, 360], width: [1, 800],
        angleOffset: [-10000, 10000],
        duration: [0.02, 60], zoom: [0.1, 10], shake: [0, 100], intensity: [0, 1], glitch: [0, 100],
        scale: [0.1, 10], waveAmp: [-200, 200], waveFreq: [0, 10], bounceCount: [0, 100],
        orbitCenterX: [-10000, 10000], orbitCenterY: [-10000, 10000], orbitRadius: [0, 1000],
        orbitAngularSpeed: [-180, 180], splitAfterTicks: [1, 30000], splitCount: [2, 128], splitSpeed: [0, 100],
        durationSec: [0, 60], durationTicks: [1, 300000], intervalTicks: [1, 30000],
        orbitSpeed: [-180, 180], spinSpeed: [-180, 180], spreadDeg: [0, 360],
        anchorX: [-10000, 10000], anchorY: [-10000, 10000], radialSpeed: [-100, 100], angularSpeed: [-180, 180],
        outerRadius: [0, 1000], minRadius: [0, 1000], contractTicks: [1, 30000], radius: [0, 1000],
        safeAngleDeg: [-360, 360], safeGapDeg: [0, 360], rows: [1, 100], minY: [-1000, 1000], maxY: [-1000, 1000],
        bloomTicks: [1, 30000], meteorLanes: [1, 100],
        offsetX: [-800, 800], offsetY: [-608, 608], height: [1, 608], vx: [-100, 100], vy: [-100, 100],
        patrolDistX: [0, 800], patrolDistY: [0, 608], blinkPeriodTicks: [0, 30000],
      }
      for (const [key, [min, max]] of Object.entries(bounds)) {
        // These overrides have already been validated as a number or a seeded range.
        if (event.type === 'set_emitter' && ['intervalTicks', 'count', 'speed', 'angleOffset', 'spreadDeg'].includes(key)) continue
        const parameter = event.params[key]
        if (parameter !== undefined && (!finite(parameter) || parameter < min || parameter > max ||
            (['count', 'repeat', 'points', 'step', 'bounceCount', 'splitAfterTicks', 'splitCount', 'blinkPeriodTicks', 'durationTicks', 'intervalTicks', 'contractTicks', 'rows', 'bloomTicks', 'meteorLanes', 'childDurationTicks'].includes(key) && !Number.isInteger(parameter)))) {
          throw new Error(`"${marker.name}"의 ${event.type}.${key} 값이 올바르지 않습니다 (${min}–${max}).`)
        }
      }
      if (event.params.color !== undefined && (typeof event.params.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(event.params.color))) {
        throw new Error(`"${marker.name}"의 ${event.type}.color는 #RRGGBB 형식이어야 합니다.`)
      }
      if (event.params.tint !== undefined && (typeof event.params.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(event.params.tint))) {
        throw new Error(`"${marker.name}"의 ${event.type}.tint는 #RRGGBB 형식이어야 합니다.`)
      }
      if (event.params.emitterColor !== undefined && (typeof event.params.emitterColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(event.params.emitterColor))) {
        throw new Error(`"${marker.name}"의 ${event.type}.emitterColor는 #RRGGBB 형식이어야 합니다.`)
      }
      if (event.params.expandTint !== undefined && (typeof event.params.expandTint !== 'string' || !/^#[0-9a-f]{6}$/i.test(event.params.expandTint))) {
        throw new Error(`"${marker.name}"의 ${event.type}.expandTint는 #RRGGBB 형식이어야 합니다.`)
      }
      if (event.params.behaviorSteps !== undefined) {
        if (!Array.isArray(event.params.behaviorSteps) || event.params.behaviorSteps.length > 100) {
          throw new Error(`"${marker.name}"의 ${event.type}.behaviorSteps는 최대 100개 단계의 배열이어야 합니다.`)
        }
        for (const [stepIndex, step] of event.params.behaviorSteps.entries()) {
          if (!object(step) || !finite(step.atTick) || !Number.isInteger(step.atTick) || step.atTick < 0 ||
              ['speed', 'direction', 'hspeed', 'vspeed', 'accel', 'angle', 'curve', 'gravity', 'gravityDirection',
                'friction', 'radialSpeed', 'angularSpeed', 'targetX', 'targetY', 'scale']
                .some(key => step[key] !== undefined && !finite(step[key])) ||
              outOfRange(step.speed, 0, 100) ||
              outOfRange(step.direction, -10000, 10000) ||
              outOfRange(step.hspeed, -100, 100) ||
              outOfRange(step.vspeed, -100, 100) ||
              outOfRange(step.accel, -10, 10) ||
              outOfRange(step.gravity, -10, 10) ||
              outOfRange(step.gravityDirection, -10000, 10000) ||
              outOfRange(step.friction, 0, 10) ||
              outOfRange(step.curve, -180, 180) ||
              outOfRange(step.radialSpeed, -100, 100) ||
              outOfRange(step.angularSpeed, -180, 180) ||
              outOfRange(step.scale, 0.1, 10) ||
              (step.tint !== undefined && (typeof step.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(step.tint)))) {
            throw new Error(`"${marker.name}"의 ${event.type}.behaviorSteps[${stepIndex}] 값이 올바르지 않습니다.`)
          }
        }
      }
      if (event.params.pathPoints !== undefined) {
        if (!Array.isArray(event.params.pathPoints) || event.params.pathPoints.length > 100) {
          throw new Error(`"${marker.name}"의 ${event.type}.pathPoints는 최대 100개 경유점의 배열이어야 합니다.`)
        }
        for (const [pointIndex, point] of event.params.pathPoints.entries()) {
          if (!object(point) || !finite(point.x) || !finite(point.y) ||
              !finite(point.durationTicks) || !Number.isInteger(point.durationTicks) || point.durationTicks < 1) {
            throw new Error(`"${marker.name}"의 ${event.type}.pathPoints[${pointIndex}]는 x/y와 양의 durationTicks가 필요합니다.`)
          }
        }
      }
      if (event.type === 'pattern_macro' &&
          (!['vortex_contract_expand', 'jump_wave_wall', 'time_stop_bloom', 'cage_escape', 'rhythm_meteor_rain'].includes(String(event.params.macro)) ||
           (event.params.shape !== undefined && !['circle', 'star', 'heart'].includes(String(event.params.shape))) ||
           (event.params.bloomAction !== undefined && !['aim', 'split', 'radial'].includes(String(event.params.bloomAction))))) {
        throw new Error(`"${marker.name}"의 pattern_macro 이름, shape 또는 bloomAction이 올바르지 않습니다.`)
      }
      if (event.params.sprite !== undefined && (!validSprite(event.params.sprite) ||
          (event.type === 'spawn_emitter' && !bulletSprites.has(event.params.sprite as BulletSpriteType)))) {
        throw new Error(`"${marker.name}"의 ${event.type}.sprite 탄종이 올바르지 않습니다.`)
      }
      if (event.params.splitSprite !== undefined && !validSprite(event.params.splitSprite)) {
        throw new Error(`"${marker.name}"의 ${event.type}.splitSprite 탄종이 올바르지 않습니다.`)
      }
      if (event.params.bulletClass !== undefined &&
          (typeof event.params.bulletClass !== 'string' || !event.params.bulletClass.trim() || event.params.bulletClass.length > 64)) {
        throw new Error(`"${marker.name}"의 ${event.type}.bulletClass는 1~64자 문자열이어야 합니다.`)
      }
      if (event.type === 'bullet_control' &&
          (!bulletControlActions.has(event.params.action as BulletControlAction) ||
           (event.params.targetClass !== undefined &&
            (typeof event.params.targetClass !== 'string' || event.params.targetClass.length > 64)))) {
        throw new Error(`"${marker.name}"의 bullet_control action 또는 targetClass 값이 올바르지 않습니다.`)
      }
      if (event.type === 'vfx' &&
          (!vfxEffects.has(event.params.effect as VfxEffectType) || typeof event.params.active !== 'boolean')) {
        throw new Error(`"${marker.name}"의 vfx.effect 또는 active 값이 올바르지 않습니다.`)
      }
      if (event.type === 'platform' &&
          (!['spawn', 'clear'].includes(String(event.params.action)) ||
           (event.params.action === 'spawn' &&
            (!finite(event.params.x) || !finite(event.params.y) || !finite(event.params.width) || event.params.width <= 0)) ||
           (event.params.platformId !== undefined &&
            (typeof event.params.platformId !== 'string' || event.params.platformId.length > 64)))) {
        throw new Error(`"${marker.name}"의 platform action 또는 spawn 위치/크기가 올바르지 않습니다.`)
      }
      if (event.type === 'reset_scene' &&
          ((event.params.clearBullets !== undefined && typeof event.params.clearBullets !== 'boolean') ||
           (event.params.resetPlayer !== undefined && typeof event.params.resetPlayer !== 'boolean') ||
           (event.params.resetEffects !== undefined && typeof event.params.resetEffects !== 'boolean'))) {
        throw new Error(`"${marker.name}"의 reset_scene 초기화 옵션은 true/false여야 합니다.`)
      }
      if (event.params.easing !== undefined && !easingTypes.has(event.params.easing as TransitionEasing)) {
        throw new Error(`"${marker.name}"의 ${event.type}.easing 값이 올바르지 않습니다.`)
      }
      if (event.type === 'spawn_emitter' &&
          (typeof event.params.instanceId !== 'string' || !event.params.instanceId.trim() || event.params.instanceId.length > 64 ||
           (event.params.emitterClass !== undefined && (typeof event.params.emitterClass !== 'string' || event.params.emitterClass.length > 64)) ||
           !finite(event.params.x) || !finite(event.params.y) ||
           typeof event.params.emitterDefId !== 'string' || !emitterDefIds.has(event.params.emitterDefId) ||
           (event.params.visible !== undefined && typeof event.params.visible !== 'boolean'))) {
        throw new Error(`"${marker.name}"의 spawn_emitter는 등록된 emitterDefId와 instanceId, 위치가 필요합니다.`)
      }
      if ((event.type === 'modify_emitter' || event.type === 'destroy_emitter') &&
          ((event.params.targetId !== undefined && (typeof event.params.targetId !== 'string' || event.params.targetId.length > 64)) ||
           (event.params.targetClass !== undefined && (typeof event.params.targetClass !== 'string' || event.params.targetClass.length > 64)) ||
           (event.type === 'modify_emitter' && event.params.paused !== undefined && typeof event.params.paused !== 'boolean') ||
           (event.type === 'destroy_emitter' && event.params.clearBullets !== undefined && typeof event.params.clearBullets !== 'boolean'))) {
        throw new Error(`"${marker.name}"의 ${event.type} 대상 또는 제어 값이 올바르지 않습니다.`)
      }
      if (event.type === 'bg_change' || event.type === 'bg_effect') {
        if ((event.params.type !== undefined && !['color', 'gradient', 'image', 'grid'].includes(String(event.params.type))) ||
            (event.params.fit !== undefined && !['stretch', 'tile', 'center'].includes(String(event.params.fit))) ||
            (event.params.tileX !== undefined && typeof event.params.tileX !== 'boolean') ||
            (event.params.tileY !== undefined && typeof event.params.tileY !== 'boolean') ||
            (event.params.assetId !== undefined && (typeof event.params.assetId !== 'string' || !/^bg_[a-z0-9_]{1,60}$/.test(event.params.assetId))) ||
            (event.params.imageId !== undefined && (typeof event.params.imageId !== 'string' ||
              !/^bg_[a-z0-9_]{1,60}$/.test(event.params.imageId))) ||
            (event.type === 'bg_effect' && event.params.procedural !== undefined &&
              !['none', 'grid', 'starfield', 'pulse_rings'].includes(String(event.params.procedural))) ||
            (event.type === 'bg_effect' && (outOfRange(event.params.beatPulse, 0, 1) ||
              outOfRange(event.params.bgZoom, 0.1, 10) || outOfRange(event.params.bgAngle, -360, 360) ||
              outOfRange(event.params.scrollX, -100, 100) || outOfRange(event.params.scrollY, -100, 100)))) {
          throw new Error(`"${marker.name}"의 ${event.type} 설정이 올바르지 않습니다.`)
        }
      }
      if (event.type === 'vfx_change' &&
          (!vfxEffects.has(event.params.effect as VfxEffectType) || typeof event.params.active !== 'boolean')) {
        throw new Error(`"${marker.name}"의 vfx_change.effect 또는 active 값이 올바르지 않습니다.`)
      }
      if (event.type === 'camera_change' || event.type === 'screen_effect') {
        const invalidCamera = event.params.zoom !== undefined && (!finite(event.params.zoom) || event.params.zoom <= 0) ||
          event.params.angle !== undefined && !finite(event.params.angle) ||
          event.params.offsetX !== undefined && !finite(event.params.offsetX) ||
          event.params.offsetY !== undefined && !finite(event.params.offsetY)
        const invalidScreen = event.type === 'screen_effect' &&
          (outOfRange(event.params.shakeIntensity, 0, 100) || outOfRange(event.params.shakeDurationSec, 0, 60) ||
           outOfRange(event.params.vfxIntensity, 0, 1) || outOfRange(event.params.durationSec, 0, 60) ||
           outOfRange(event.params.flashDurationSec, 0, 60) ||
           event.params.vfx !== undefined && event.params.vfx !== 'none' && !vfxEffects.has(event.params.vfx as VfxEffectType) ||
           event.params.flashColor !== undefined && (typeof event.params.flashColor !== 'string' ||
             !/^#[0-9a-f]{6}$/i.test(event.params.flashColor)))
        if (invalidCamera || invalidScreen) {
          throw new Error(`"${marker.name}"의 ${event.type} 목표값이 올바르지 않습니다.`)
        }
      }
      if (event.type === 'background') {
        const background = object(event.params.background) ? event.params.background : event.params
        if (!validBackground(background)) throw new Error(`"${marker.name}"의 배경 전환 설정이 올바르지 않습니다.`)
      }
      if (event.type === 'polygon' && finite(event.params.points) && finite(event.params.step) && event.params.step >= event.params.points) {
        throw new Error('polygon.step은 points보다 작아야 합니다.')
      }
    }
  }
  const markers = value.markers as TimelineMarker[]
  if (markers.some((marker, i) => i > 0 && Math.round(marker.timeSec * 50) <= Math.round(markers[i - 1].timeSec * 50))) {
    throw new Error('마커 시간은 서로 다른 프레임에 오름차순으로 지정해야 합니다.')
  }
}
