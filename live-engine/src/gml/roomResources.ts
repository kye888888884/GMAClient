import { Method, Struct, mapKeyValue } from './values.ts'
import type { GmlRuntime } from './runtime.ts'

// Live projects can repeatedly enter rooms whose controllers allocate meshes,
// model buffers and sprite textures without a matching Clean Up event. Use
// separate ranges for opaque handles to avoid pinning them via ordinary small
// integers such as x, frame number, or a DS list index.
export const liveHandles = { buffer: 2_000_000, vertex: 4_000_000, surface: 6_000_000, texture: 8_000_000, data: 10_000_000 }

// Run only at a room barrier after Clean Up, with no suspended GML frames.
// Follow DS handles, callbacks and shared/persistent state.
// A cyclic or unusually large graph must never lead to a partial collection.
export function releaseRoomResources(rt: GmlRuntime) {
  const world = rt.state, draw = rt.draw.state
  const keep = new Set<number>(), seen = new Set<object>()
  const stack: unknown[] = [
    rt.vm.state.global, rt.vm.state.statics, world.instances, world.timers,
    world.data.resourceRoots(), draw.stack, draw.pipeline.target,
    draw.pipeline.samplers, draw.primitive, draw.fontEffects, rt.particles.state.types,
  ]
  for (const image of draw.snapshots.values()) if (typeof image==='number') stack.push(image)
  let left = 1_000_000
  while (stack.length) {
    if (--left < stack.length) return
    const value = stack.pop()
    if (typeof value === 'number' || typeof value === 'string') {
      const id = Number(value)
      if (id >= liveHandles.buffer && !keep.has(id)) {
        keep.add(id)
        const data = world.data.resourceReference(id)
        if (data) stack.push(data)
      }
    } else if (value && typeof value === 'object' && !seen.has(value)) {
      seen.add(value)
      if (value instanceof Method) stack.push(value.bound)
      else if (value instanceof Struct) stack.push(value.fields, value.staticFields)
      else if (value instanceof Map) {
        for (const [k, v] of value) stack.push(k, v)
      } else if (Array.isArray(value)) {
        for (const v of value) stack.push(v)
      } else {
        for (const [k, v] of Object.entries(value)) stack.push(mapKeyValue(k), v)
      }
    }
  }
  world.data.releaseUnused(keep)
  rt.releaseVertices?.(keep)
  rt.draw.releaseUnused(keep)
}
