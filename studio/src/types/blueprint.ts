import type { BulletSpriteType } from './timeline.ts'
import { parseRgba, toRgbaString } from '../utils/color.ts'
import type { NumberOrRange } from './randomRange.ts'

export interface CoordinatePoint {
  id: string
  dx: number
  dy: number
}

export interface CoordinateLayoutAsset {
  id: string
  name: string
  gridX: number
  gridY: number
  points: CoordinatePoint[]
}

export type EmitterMode = 'normal' | 'layout'
export type LayoutSpeedMode = 'fixed' | 'arrival_ticks'
export type SpawnZoneMode = 'one' | 'all'
export type SpawnZoneShape = 'rect' | 'circle'

export interface SpawnZoneConfig {
  id: string
  shape: SpawnZoneShape
  weight: number
  angleOffsetDeg?: number
  xMin: number
  xMax: number
  yMin: number
  yMax: number
  cx: number
  cy: number
  radius: number
}

export type ActorKind = 'anchor' | 'emitter' | 'bullet' | 'platform'
export type ObjectCategory = 'bullet' | 'block'

export interface LinearModule {
  type: 'Linear'
  speed: NumberOrRange
  angle?: NumberOrRange
  accel?: number
  curve?: number
  friction?: number
  spinSpeed?: number
}
export type BehaviorModuleType =
  | 'Linear' | 'Gravity' | 'Orbit' | 'Wave' | 'Bounce' | 'Path' | 'Split' | 'Scale' | 'Timeline'

export interface GravityModule {
  type: 'Gravity'
  hspeed?: number
  vspeed?: number
  gravity: number
  gravityDirection?: number
}

export interface OrbitModule {
  type: 'Orbit'
  radius: number
  angularSpeed: number
  radialSpeed?: number
  startAngleDeg?: number
  anchorX?: number
  anchorY?: number
}

export interface WaveModule {
  type: 'Wave'
  amplitude: number
  frequency: number
}

export interface BounceModule {
  type: 'Bounce'
  maxBounces: number
  edges?: Array<'left' | 'right' | 'top' | 'bottom'>
}

export interface PathModule {
  type: 'Path'
  loop?: boolean
  points: Array<{ x: number; y: number; durationTicks: number }>
}

export interface SplitModule {
  type: 'Split'
  trigger: 'tick' | 'beat' | 'manual'
  atTick?: number
  spawnBlueprintId: string
  count: number
  spreadDeg?: number
  speed?: number
}

export interface TimelineModule {
  type: 'Timeline'
  steps: Array<{ atTick: number; patch: Record<string, any> }>
}

export interface ScaleModule {
  type: 'Scale'
  scaleSpeed?: number
  minScale?: number
  maxScale?: number
  wiggleAmp?: number
  wiggleFreq?: number
  wiggleSquash?: boolean
}

export type BehaviorModule = (
  | LinearModule
  | GravityModule
  | OrbitModule
  | WaveModule
  | BounceModule
  | PathModule
  | SplitModule
  | ScaleModule
  | TimelineModule
) & {
  enabled?: boolean
  savedByType?: Partial<Record<BehaviorModuleType, Record<string, unknown>>>
}

export interface EmitterConfig {
  id: string
  name?: string
  enabled?: boolean
  spawnBlueprintId?: string
  bulletBlueprintId?: string
  startDelayTicks?: NumberOrRange
  mode?: EmitterMode
  intervalTicks: NumberOrRange
  count: NumberOrRange
  speed: NumberOrRange
  speedPerBullet?: boolean
  angleDeg?: NumberOrRange
  angleStepDeg?: NumberOrRange
  spreadDeg?: NumberOrRange
  coordinateLayoutId?: string
  layoutSpeedMode?: LayoutSpeedMode
  arrivalTicks?: NumberOrRange
  isCircular?: boolean
  attachRotateSpeedDeg?: NumberOrRange
  spawnAtPlayer?: boolean
  aimAtPlayer?: boolean
  spawnRadius?: NumberOrRange
  spawnDirectionDeg?: NumberOrRange
  bulletTag?: string
  attachToParent?: boolean
  emitOnDespawn?: boolean
  emitCount?: number
  spawnZoneMode?: SpawnZoneMode
  spawnZones?: SpawnZoneConfig[]
  spawnZonesEnabled?: boolean
}

export type LegacyEmitterConfig = Omit<EmitterConfig, 'id'> & { id?: string }

export interface RuntimeEmitterOverride {
  enabled?: boolean
  intervalTicks?: NumberOrRange
  count?: NumberOrRange
  speed?: NumberOrRange
  angleOffset?: NumberOrRange
  spreadDeg?: NumberOrRange
  spawnBlueprintId?: string
}

export interface EntityBlueprint {
  id: string
  name: string
  updatedAt?: number
  kind?: ActorKind
  blockSource?: 'single' | 'layout'
  blockLayoutId?: string
  width?: number
  height?: number
  tiledRender?: boolean
  zIndex?: number
  alpha?: number
  blockTileTilesetId?: string
  blockTileX?: number
  blockTileY?: number
  blockTileSize?: number
  carryPlayer?: boolean
  collidable?: boolean
  isPlatform?: boolean
  keepAliveOffscreen?: boolean
  spinSpeed?: NumberOrRange
  spinRandomSign?: boolean
  badgeColor?: string
  visual?: {
    sprite?: BulletSpriteType | 'none'
    tint?: string
    fillColor?: string
    outlineColor?: string
    scale?: NumberOrRange
    scaleSpeed?: number
    minScale?: number
    maxScale?: number
    wiggleAmp?: number
    wiggleFreq?: number
    wiggleEnabled?: boolean
    wiggleSquash?: boolean
    followDirection?: boolean
    imageAngleOffset?: number
    imageAngle?: NumberOrRange
    imageAngleSpeed?: NumberOrRange
    width?: number
    height?: number
    visible?: boolean
  }
  emitter?: LegacyEmitterConfig
  emitters?: EmitterConfig[]

  modules: BehaviorModule[]
  attachments?: Array<{
    blueprintId: string
    offsetX?: number
    offsetY?: number
    orbitRadius?: number
    orbitSpeed?: number
    startAngleDeg?: number
  }>
  maxTicks?: NumberOrRange
  bounceDelayTicks?: NumberOrRange
  blinkPeriodTicks?: number
  bounce?: {
    enabled: boolean
    maxBounces: NumberOrRange
    onExhaust?: 'pass_through' | 'destroy'
  }

  speedPulse?: {
    enabled: boolean
    intervalTicks: number
    mode: 'set' | 'add'
    speed: NumberOrRange
  }
}

export function getBlueprintEmitters(
  blueprint: Pick<EntityBlueprint, 'emitter' | 'emitters'>,
): EmitterConfig[] {
  if (blueprint.emitters !== undefined) return blueprint.emitters
  if (!blueprint.emitter) return []
  return [{
    ...blueprint.emitter,
    spawnBlueprintId: blueprint.emitter.spawnBlueprintId ?? blueprint.emitter.bulletBlueprintId,
    id: blueprint.emitter.id ?? 'emitter_1',
    name: blueprint.emitter.name ?? '발사기 1',
    enabled: blueprint.emitter.enabled ?? true,
  }]
}

export function normalizeBlueprintEmitters(blueprint: EntityBlueprint): EntityBlueprint {
  const { emitter: _legacyEmitter, ...rest } = blueprint
  const emitters = getBlueprintEmitters(blueprint).map(emitter => {
    const raw = { ...emitter } as EmitterConfig & Record<string, unknown>
    delete raw.pattern
    delete raw.armLayout
    delete raw.customOffsets
    delete raw.spawnArea
    if (raw.spawnAtPlayer === undefined && typeof raw.spawnRelativeToPlayerPos === 'boolean') {
      raw.spawnAtPlayer = raw.spawnRelativeToPlayerPos
    }
    if (raw.aimAtPlayer === undefined && typeof raw.angleRelativeToPlayer === 'boolean') {
      raw.aimAtPlayer = raw.angleRelativeToPlayer
    }
    delete raw.spawnRelativeToPlayerPos
    delete raw.angleRelativeToPlayer
    if (raw.angleDeg === undefined && typeof raw.angle === 'number') raw.angleDeg = raw.angle
    delete raw.angle
    if (raw.emitCount === undefined && raw.emitOnceOnSpawn === true) raw.emitCount = 1
    if (typeof raw.emitCount === 'number') raw.emitCount = Math.max(0, Math.round(raw.emitCount))
    else raw.emitCount = 0
    delete raw.emitOnceOnSpawn
    if (raw.spawnZonesEnabled === undefined) {
      raw.spawnZonesEnabled = Array.isArray(raw.spawnZones) && raw.spawnZones.length > 0
    }
    raw.spawnZoneMode = raw.spawnZoneMode === 'all' ? 'all' : 'one'
    raw.spawnZones = Array.isArray(raw.spawnZones)
      ? raw.spawnZones.map((zone, index) => {
          const item = zone as Partial<SpawnZoneConfig>
          return {
            id: typeof item.id === 'string' && item.id ? item.id : `spawn-zone-${index + 1}`,
            shape: item.shape === 'circle' ? 'circle' : 'rect',
            weight: typeof item.weight === 'number' && Number.isFinite(item.weight) ? Math.max(0, item.weight) : 1,
            angleOffsetDeg: typeof item.angleOffsetDeg === 'number' && Number.isFinite(item.angleOffsetDeg) ? item.angleOffsetDeg : 0,
            xMin: typeof item.xMin === 'number' && Number.isFinite(item.xMin) ? item.xMin : -100,
            xMax: typeof item.xMax === 'number' && Number.isFinite(item.xMax) ? item.xMax : 100,
            yMin: typeof item.yMin === 'number' && Number.isFinite(item.yMin) ? item.yMin : -100,
            yMax: typeof item.yMax === 'number' && Number.isFinite(item.yMax) ? item.yMax : 100,
            cx: typeof item.cx === 'number' && Number.isFinite(item.cx) ? item.cx : 0,
            cy: typeof item.cy === 'number' && Number.isFinite(item.cy) ? item.cy : 0,
            radius: typeof item.radius === 'number' && Number.isFinite(item.radius) ? Math.max(0, item.radius) : 80,
          }
        })
      : []
    const mode = emitter.mode ?? 'normal'
    const angleDeg = raw.angleDeg ?? 0
    const count = emitter.count ?? 1
    const spreadDeg = emitter.spreadDeg ?? 0
    const speed = emitter.speed ?? 4
    return {
      ...raw,
      mode,
      spawnBlueprintId: emitter.spawnBlueprintId ?? emitter.bulletBlueprintId,
      angleDeg,
      angleStepDeg: emitter.angleStepDeg ?? 0,
      count,
      spreadDeg,
      speed,
      layoutSpeedMode: emitter.layoutSpeedMode ?? 'fixed',
      arrivalTicks: emitter.arrivalTicks ?? 50,
      coordinateLayoutId: emitter.coordinateLayoutId,
    }
  })
  return { ...rest, emitters }
}

export function createBlueprintCopy(blueprint: EntityBlueprint): EntityBlueprint {
  return {
    ...structuredClone(blueprint),
    id: crypto.randomUUID(),
    name: `${blueprint.name} (복사)`,
    updatedAt: Date.now(),
  }
}

export function normalizeBlueprintVisual(visual: EntityBlueprint['visual'] = {}): NonNullable<EntityBlueprint['visual']> {
  const legacySprite = String(visual.sprite ?? '')
  const removedPresetSprite = ['bullet', 'orb', 'needle', 'star', 'block'].includes(legacySprite)
  const safeSprite = removedPresetSprite ? 'cherry' : legacySprite
  const directionalSprite = legacySprite === 'needle'
  const legacyOutline = legacySprite.startsWith('cherry_outline_')
  const isLegacyCherry = legacySprite === 'sprCherry' || legacySprite === 'cherry_red' ||
    legacySprite.startsWith('cherry_glow_') || legacyOutline
  const legacyFill = legacySprite === 'cherry_red' ? 'rgba(255, 64, 94, 1)'
    : legacySprite.startsWith('cherry_glow_') ? 'rgba(56, 217, 255, 1)' : undefined
  const tint = visual.tint ? parseRgba(visual.tint) : null
  const legacyTint = tint ? toRgbaString(tint) : undefined
  return {
    ...visual,
    followDirection: visual.followDirection ?? directionalSprite,
    imageAngleOffset: visual.imageAngleOffset ?? 0,
    imageAngle: visual.imageAngle ?? 0,
    imageAngleSpeed: visual.imageAngleSpeed ?? 0,
    ...(isLegacyCherry || removedPresetSprite ? { sprite: 'cherry' as const }
      : safeSprite ? { sprite: safeSprite as NonNullable<EntityBlueprint['visual']>['sprite'] } : {}),
    fillColor: visual.fillColor ?? (legacyOutline ? 'rgba(255, 50, 50, 0)'
      : legacyTint ?? legacyFill ?? 'rgba(239, 68, 68, 1)'),
    outlineColor: visual.outlineColor ?? (legacyOutline
      ? legacyTint ?? 'rgba(255, 255, 255, 1)'
      : 'rgba(0, 0, 0, 1)'),
  }
}

export function legacyObjectFlags(blueprint: Pick<EntityBlueprint, 'kind' | 'collidable' | 'isPlatform'>) {
  return {
    collidable: blueprint.collidable ?? (blueprint.kind === undefined || blueprint.kind === 'bullet'),
    isPlatform: blueprint.isPlatform ?? blueprint.kind === 'platform',
  }
}

export function objectCategory(blueprint: Pick<EntityBlueprint, 'kind' | 'collidable' | 'isPlatform'>): ObjectCategory {
  return legacyObjectFlags(blueprint).isPlatform ? 'block' : 'bullet'
}

export interface ActorSpawnEvent {
  blueprintId: string
  instanceId?: string
  tag?: string
  x: NumberOrRange
  y: NumberOrRange
  parentId?: string
  relativeToPlayerPos?: boolean
  relativeToPlayerAngle?: boolean
}

export interface ActorControlEvent {
  targetTag?: string
  targetTagOrId?: string
  targetId?: string
  target?: string
  targetBlueprintId?: string
  action: 'destroy' | 'freeze' | 'resume' | 'split' | 'aim_player' | 'accelerate' | 'transform_blueprint' | 'tween_transform' | 'morph_block_layout'
  value?: number
  newBlueprintId?: string
  detachFromParent?: boolean
  directionMode?: 'new_blueprint' | 'keep' | 'toward_player' | 'away_from_player'
  speedOverride?: NumberOrRange
  durationTicks?: number
  easing?: 'linear' | 'easeInOutQuad' | 'easeOutCubic' | 'easeInOutSine'
  carryPlayer?: boolean
  spriteFadeTicks?: number
  targetX?: { enabled: boolean; value: number; relative?: boolean }
  targetY?: { enabled: boolean; value: number; relative?: boolean }
  targetWidth?: { enabled: boolean; value: number; relative?: boolean }
  targetHeight?: { enabled: boolean; value: number; relative?: boolean }
  resetAge?: boolean
  targetLayoutId?: string
}
