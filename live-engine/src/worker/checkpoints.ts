import { Instance } from '../gml/geometry.ts'
import { Method, Source } from '../gml/values.ts'
import type { PreviewRenderer, SurfaceSnapshot } from '../render/renderer.ts'
import type { GmlRuntime } from '../gml/runtime.ts'

// ds_grid_create often reserves thousands of untouched columns. Keep only
// their dimensions in storage, and recreate independent columns on restore.
class EmptyGrid {
  width: number
  height: number
  constructor(width:number,height:number) { this.width=width; this.height=height }
}
const frameLimit = 12 * 1024 * 1024
const sharedColumn = new Error('grid column is also referenced elsewhere')
function emptyGrid(rows:unknown[],seen:Map<object,object>) {
  if (rows.length < 128 || !Array.isArray(rows[0])) return
  const height = rows[0].length
  if (rows.length*(64+height*8)>frameLimit) return
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== height || seen.has(row)) return
    for (let i=0;i<height;i++) if (!Object.is(row[i],0)) return
  }
  for (const row of rows as number[][]) {
    if (seen.has(row)) throw sharedColumn
    seen.set(row,sharedColumn)
  }
  return new EmptyGrid(rows.length,height)
}

// Snapshots keep shared references (including cyclic structs and bound methods).
// ASTs are immutable, while geometry caches and GPU resources are rebuilt.
function copyFrame<T>(root: T, compact=false): { value: T; size: number } | undefined {
  const seen = new Map<object, object>()
  let size = 0, expanded = 0
  const oversized = new Error('checkpoint capacity')
  function clone(value: unknown, depth = 0): unknown {
    if (depth > 128 || size + expanded > frameLimit) throw oversized
    if (!value || typeof value !== 'object' || value instanceof Source) {
      size += 8 + (typeof value === 'string' ? value.length * 2 : 0)
      return value
    }
    const existing = seen.get(value)
    if (existing === sharedColumn) throw sharedColumn
    if (existing) return existing
    size += 64
    if (value instanceof EmptyGrid) {
      size += value.width*(64+value.height*8)
      const dest = Array.from({length:value.width},()=>Array(value.height).fill(0))
      seen.set(value,dest)
      return dest
    }
    if (value instanceof Uint8Array || value instanceof Uint32Array) {
      size += value.byteLength
      const dest = value.slice()
      seen.set(value, dest)
      return dest
    }
    if (Array.isArray(value)) {
      const grid = compact && emptyGrid(value,seen)
      if (grid) {
        expanded += grid.width*(64+grid.height*8)
        seen.set(value,grid)
        return grid
      }
      const dest: unknown[] = []
      seen.set(value, dest)
      for (const item of value) dest.push(clone(item, depth + 1))
      return dest
    }
    if (value instanceof Map) {
      const dest = new Map()
      seen.set(value, dest)
      for (const [key, item] of value) dest.set(key, clone(item, depth + 1))
      return dest
    }
    if (value instanceof Set) {
      const dest = new Set(value)
      seen.set(value, dest)
      size += dest.size * 16
      return dest
    }
    const dest = Object.create(Object.getPrototypeOf(value))
    seen.set(value, dest)
    for (const key of Object.keys(value)) {
      if (value instanceof Instance && key === 'box') continue
      const item = (value as Record<string, unknown>)[key]
      dest[key] = value instanceof Method && key === 'node' ? item : clone(item, depth + 1)
      size += 16 + key.length * 2
    }
    return dest
  }
  try {
    const value = clone(root)
    if (size+expanded>frameLimit) return
    return { value: value as T, size }
  } catch (error) {
    if (compact && error === sharedColumn) return copyFrame(root)
    if (error === oversized) return
    throw error
  }
}

function exportState(rt: GmlRuntime) {
  return { world: rt.state, vm: rt.vm.state, names: rt.vm.names,
    draw: rt.draw.state, particles: rt.particles.state, rng: rt.rng.snapshot() }
}
type State = ReturnType<typeof exportState>
export class Checkpoints {
  private frames = new Map<number, { value: State; size: number; project: GmlRuntime['project']; surfaces?: SurfaceSnapshot }>()
  private size = 0
  private recent = new Set<number>()
  private readonly studio: boolean
  private latest = -1
  constructor(studio=false) { this.studio=studio }
  get count() { return this.frames.size }
  get lastFrame() { return this.latest }
  isEntry(rt:GmlRuntime) {
    const world = this.frames.get(rt.frame)?.value.world
    return world?.roomStartFrame === rt.frame && world.currentRoom === rt.state.currentRoom
  }
  clear() {
    for (const snap of this.frames.values()) snap.surfaces?.dispose()
    this.frames.clear()
    this.recent.clear()
    this.latest = -1
    this.size = 0
  }
  discardFrom(frame:number) {
    for (const [at,snap] of this.frames) {
      if (at<frame) continue
      snap.surfaces?.dispose()
      this.frames.delete(at)
      this.recent.delete(at)
      this.size -= snap.size
    }
    this.latest=Math.max(-1,...this.frames.keys())
  }
  // Keep the endpoints. Dense bullet patterns need shorter gaps to cover
  // the same amount of simulation work as a quiet section.
  // Reserve a few of the most recent exact destinations for quick returns.
  private eviction() {
    const frames = [...this.frames.keys()]
    if (!this.studio || frames.length < 3) return frames[0]
    frames.sort((a,b)=>a-b)
    let best = frames[1], gap = Infinity
    for (let i=1;i<frames.length-1;i++) {
      const instances = this.frames.get(frames[i])!.value.world.instances.size
      const span = (frames[i+1]-frames[i-1])*(100+Math.min(800,instances))
      if (span < gap && !this.recent.has(frames[i])) {
        best = frames[i]
        gap = span
      }
    }
    return best
  }
  store(rt: GmlRuntime, renderer?: PreviewRenderer, exact=false) {
    if (exact && this.studio) {
      this.recent.delete(rt.frame)
      this.recent.add(rt.frame)
      if (this.recent.size>6) this.recent.delete(this.recent.values().next().value!)
    }
    // Box2D's contact graph is outside the VM snapshot. Replay from an
    // earlier checkpoint instead of restoring bodies without their solver.
    if (rt.physics.active || this.frames.has(rt.frame)) return
    let pixels = 0
    if (!rt.draw.snapshotSafe) {
      const {surfaces,stack} = rt.draw.state
      const app = surfaces.get(0)
      if (!renderer?.snapshotSurfaces || stack.length || app?.w !== rt.state.outputWidth || app.h !== rt.state.outputHeight) return
      for (const [id,{w,h}] of surfaces) if (id > 0) pixels += w*h
      // Large persistent effects still use deterministic replay instead of exhausting VRAM.
      if (pixels > 1024 * 1024) return
    }
    const snap = copyFrame(exportState(rt),this.studio)
    if (!snap) return
    let surfaces: SurfaceSnapshot | undefined
    if (pixels) {
      try { surfaces = renderer!.snapshotSurfaces!() }
      catch { return } // Missing an optimization must never break a frame.
    }
    const size = snap.size + pixels*4
    this.frames.set(rt.frame, { value:snap.value, size, project:rt.project, surfaces })
    this.latest = Math.max(this.latest,rt.frame)
    this.size += size
    while (this.size > (this.studio ? 128 : 48) * 1024 * 1024 || this.frames.size > (this.studio ? 512 : 128)) {
      const frame = this.eviction()
      const evicted = this.frames.get(frame)!
      evicted.surfaces?.dispose()
      this.size -= evicted.size
      this.frames.delete(frame)
      if (frame===this.latest) this.latest=Math.max(-1,...this.frames.keys())
      this.recent.delete(frame)
    }
  }
  // The requested frame itself must run once to produce its pixels.
  restoreBefore(rt: GmlRuntime, target: number, after = -1, renderer?: PreviewRenderer) {
    let best = after
    for (const frame of this.frames.keys()) if (frame < target && frame > best) best = frame
    if (best === after) return false
    const snap = this.frames.get(best)
    if (!snap) return false
    const state = copyFrame(snap.value)?.value
    if (!state || (snap.surfaces && !renderer)) return false
    // Studio checkpoints may straddle a paused edit. Relink the event table
    // before replacing the VM's globals and bound script methods.
    if (this.studio && rt.project!==snap.project && !rt.patchEvents(snap.project)) return 'restart'
    if (renderer) {
      if (rt.config.roomViewport && renderer.canvas) {
        if (renderer.canvas.width !== state.world.outputWidth) renderer.canvas.width = state.world.outputWidth
        if (renderer.canvas.height !== state.world.outputHeight) renderer.canvas.height = state.world.outputHeight
      }
      renderer.resetSurfaces()
      if (snap.surfaces) {
        try { snap.surfaces.restore(renderer) }
        catch {
          // If one texture is no longer usable, the current GPU state is
          // partial. Discard it and let Playback reboot before any more ticks.
          this.clear()
          return 'restart'
        }
      }
    }
    // Recently used markers stay warm even on long songs.
    this.frames.delete(best)
    this.frames.set(best, snap)
    rt.state = state.world
    rt.physics.reset()
    rt.vm.state = state.vm
    Object.assign(rt.vm.names, state.names)
    rt.rng.restore(state.rng)
    rt.particles.state = state.particles
    rt.draw.state = state.draw
    rt.installBuiltins()
    return true
  }
}
