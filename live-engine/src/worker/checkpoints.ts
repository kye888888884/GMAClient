import { Instance } from '../gml/geometry.ts'
import { Method, Source } from '../gml/values.ts'
import type { PreviewRenderer, SurfaceSnapshot } from '../render/renderer.ts'
import type { GmlRuntime } from '../gml/runtime.ts'

// Snapshots keep shared references (including cyclic structs and bound methods).
// ASTs are immutable, while geometry caches and GPU resources are rebuilt.
function copyFrame<T>(root: T): { value: T; size: number } | undefined {
  const seen = new Map<object, object>()
  const limit = 12 * 1024 * 1024
  let size = 0
  const oversized = new Error('checkpoint capacity')
  function clone(value: unknown, depth = 0): unknown {
    if (depth > 128 || size > limit) throw oversized
    if (!value || typeof value !== 'object' || value instanceof Source) {
      size += 8 + (typeof value === 'string' ? value.length * 2 : 0)
      return value
    }
    if (seen.has(value)) return seen.get(value)
    size += 64
    if (value instanceof Uint8Array || value instanceof Uint32Array) {
      size += value.byteLength
      const dest = value.slice()
      seen.set(value, dest)
      return dest
    }
    if (Array.isArray(value)) {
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
    return { value: value as T, size }
  } catch (error) {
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
  private frames = new Map<number, { value: State; size: number; surfaces?: SurfaceSnapshot }>()
  private size = 0
  get count() { return this.frames.size }
  clear() {
    for (const snap of this.frames.values()) snap.surfaces?.dispose()
    this.frames.clear()
    this.size = 0
  }
  store(rt: GmlRuntime, renderer?: PreviewRenderer) {
    if (this.frames.has(rt.frame)) return
    let pixels = 0
    if (!rt.draw.snapshotSafe) {
      const {surfaces,stack} = rt.draw.state
      const app = surfaces.get(0)
      if (!renderer?.snapshotSurfaces || stack.length || app?.w !== rt.state.outputWidth || app.h !== rt.state.outputHeight) return
      for (const [id,{w,h}] of surfaces) if (id > 0) pixels += w*h
      // Large persistent effects still use deterministic replay instead of exhausting VRAM.
      if (pixels > 1024 * 1024) return
    }
    const snap = copyFrame(exportState(rt))
    if (!snap) return
    let surfaces: SurfaceSnapshot | undefined
    if (pixels) {
      try { surfaces = renderer!.snapshotSurfaces!() }
      catch { return } // Missing an optimization must never break a frame.
    }
    const size = snap.size + pixels*4
    this.frames.set(rt.frame, { value:snap.value, size, surfaces })
    this.size += size
    while (this.size > 48 * 1024 * 1024 || this.frames.size > 128) {
      const [frame, evicted] = this.frames.entries().next().value!
      evicted.surfaces?.dispose()
      this.size -= evicted.size
      this.frames.delete(frame)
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
    rt.vm.state = state.vm
    Object.assign(rt.vm.names, state.names)
    rt.rng.restore(state.rng)
    rt.particles.state = state.particles
    rt.draw.state = state.draw
    rt.installBuiltins()
    return true
  }
}
