import type { GmlAssets } from './gml/resources.ts'

/** Studio controls are opt-in. Merely having a similarly named resource is
 * never a request to change how the game runs. */
export interface StudioBindings {
  /** Optional destination after the project's own initializer room finishes. */
  targetRoom?: string
  player: string
  gameOver: string
  hazards: readonly string[]
  teleport: boolean
  revive: boolean
}

export interface EngineOptions {
  width: number
  height: number
  fps: number
  mode: 'run' | 'preview'
  /** Read camera and presentation dimensions from each workspace room. */
  roomViewport?: boolean
  studio?: Readonly<StudioBindings>
}

export const studioDefaults: Readonly<EngineOptions> = Object.freeze({
  width: 800, height: 608, fps: 50, mode: 'preview',
})

export function engineOptions(options: Partial<EngineOptions> = {}): Readonly<EngineOptions> {
  const { width = 800, height = 608, fps = 60, mode = 'preview', roomViewport, studio } = options
  const config: EngineOptions = { width, height, fps, mode, roomViewport, studio }
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 4096) ||
      !Number.isFinite(fps) || fps < 1 || fps > 240 ||
      !['run','preview'].includes(mode)) {
    throw new RangeError('Invalid live engine options')
  }
  if (config.studio) {
    config.roomViewport ??= true
    const {targetRoom,player,gameOver,hazards,teleport,revive} = config.studio
    if (mode !== 'preview' || !Array.isArray(hazards) ||
        (targetRoom !== undefined && (typeof targetRoom !== 'string' || !targetRoom)) ||
        ![player,gameOver,...hazards].every(name=>typeof name === 'string') ||
        typeof teleport !== 'boolean' || typeof revive !== 'boolean') throw new RangeError('Invalid Studio bindings')
    config.studio = Object.freeze({targetRoom,player,gameOver,teleport,revive,hazards:Object.freeze([...new Set(hazards)])})
  }
  return Object.freeze(config)
}

export function projectOptions(assets: GmlAssets, options?: Partial<EngineOptions>, roomName?: string) {
  if (assets.bundledTemplate && !assets.native) return engineOptions({...studioDefaults,...options})
  // Headless callers may have supplied only the project, without a host
  // canvas or explicit options. Use the launch room for that case too.
  let viewport
  if (options?.width === undefined || options.height === undefined) {
    const room = roomName ? assets.rooms.find(r=>r.name === roomName) : assets.rooms[0]
    const bounds = room?.output ?? room?.view ?? room
    if (bounds?.width && bounds.height) {
      const scale = Math.min(1,4096/Math.max(bounds.width,bounds.height))
      viewport = {width:Math.max(1,Math.round(bounds.width*scale)),height:Math.max(1,Math.round(bounds.height*scale))}
    }
  }
  return engineOptions({...viewport,...options})
}
