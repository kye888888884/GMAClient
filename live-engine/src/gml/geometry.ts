import { angleTo, clamp, DEG, normalizeAngle, num, Struct } from './values.ts'
import type { Value, Vars } from './values.ts'
import type { SpriteAsset } from './resources.ts'
import type { GmlVM } from './vm.ts'

export const OBJECT = 100, SPRITE = 10000, ROOM = 20000, SOUND = 30000, SHADER = 40000, FONT = 50000,
  PARTICLE = 60000, CURVE = 70000, PATH = 80000, TIMELINE = 85000, SEQUENCE = 90000, TILESET = 95000, INSTANCE = 100000
export type InstanceFields = Vars & {
  id: number; object_index: number; x: number; y: number; xstart: number; ystart: number
  xprevious: number; yprevious: number; speed: number; direction: number; hspeed: number; vspeed: number
  gravity: number; gravity_direction: number; friction: number
  sprite_index: number; mask_index: number; image_xscale: number; image_yscale: number
  image_index: number; image_angle: number; image_speed: number; image_blend: number; image_alpha: number
  layer: number; depth: number; visible: number; persistent: number; solid: number; alarm: Value[]
  path_index: number; path_position: number; path_positionprevious: number; path_scale: number
  path_orientation: number; path_speed: number; path_endaction: number
  timeline_index: number; timeline_position: number; timeline_speed: number; timeline_running: number; timeline_loop: number
}
export class Instance extends Struct {
  declare placement?: string
  // Runtime event bookkeeping is deliberately outside the GML variable table.
  outsideRoom = false
  drawOrder = 0
  collisionRank = 0
  collisionSlot = -1
  motionStamp = 0
  declare id: number
  declare fields: InstanceFields
  active = true
  destroyed = false
  destroying = false
  box?: HitBox
  declare pathStart?: { x:number; y:number }
  constructor(id: number, obj: number, x: number, y: number, layer: number, depth: number) {
    super()
    this.id = id
    Object.assign(this.fields, {
      id, object_index: obj, x, y, xstart: x, ystart: y, xprevious: x, yprevious: y,
      layer, depth, visible: 1, persistent: 0, solid: 0, alarm: new Array(12).fill(-1),
      speed: 0, direction: 0, hspeed: 0, vspeed: 0, gravity: 0, gravity_direction: 270, friction: 0,
      sprite_index: -1, mask_index: -1, image_xscale: 1, image_yscale: 1, image_index: 0,
      image_angle: 0, image_speed: 1, image_blend: 0xffffff, image_alpha: 1,
    })
  }
}

const geometryKeys = new Set(['x', 'y', 'sprite_index', 'mask_index', 'image_xscale', 'image_yscale', 'image_index', 'image_angle'])
const numericFields = new Set([...geometryKeys, 'image_speed', 'image_blend', 'image_alpha', 'layer', 'depth', 'visible',
  'persistent', 'solid', 'xstart', 'ystart', 'xprevious', 'yprevious', 'speed', 'direction', 'hspeed', 'vspeed',
  'gravity', 'gravity_direction', 'friction'])
const trimTiny = (n: number) => Math.abs(n) < 1e-12 ? 0 : n

export function setVelocity(f: InstanceFields, h: number, v: number) {
  f.hspeed = trimTiny(h)
  f.vspeed = trimTiny(v)
  f.speed = Math.hypot(f.hspeed, f.vspeed)
  if (f.speed) f.direction = angleTo(f.hspeed, f.vspeed)
}
export function setPolar(f: InstanceFields, speed: number, direction: number) {
  f.speed = speed
  f.direction = normalizeAngle(direction)
  f.hspeed = trimTiny(speed * Math.cos(f.direction * DEG))
  f.vspeed = trimTiny(-speed * Math.sin(f.direction * DEG))
}
export function setField(i: Instance, name: string, value: Value) {
  const f = i.fields
  if (name === 'id' || name === 'object_index') throw new Error(`읽기 전용 변수입니다. ${name}`)
  if (name === 'alarm' && !Array.isArray(value)) throw new Error('alarm에는 배열이 필요합니다.')
  if (numericFields.has(name)) {
    const n = num(value)
    if (!Number.isFinite(n)) throw new Error(`${name}에 유한한 숫자가 필요합니다.`)
    if (geometryKeys.has(name)) i.box = undefined
    switch (name) {
      case 'speed': setPolar(f, n, f.direction); return
      case 'direction': setPolar(f, f.speed, n); return
      case 'hspeed': setVelocity(f, n, f.vspeed); return
      case 'vspeed': setVelocity(f, f.hspeed, n); return
    }
    f[name] = n
  } else f[name] = value
}
export function advance(i: Instance) {
  const f = i.fields
  if (f.friction && f.speed) {
    const speed = Math.sign(f.speed) * Math.max(0, Math.abs(f.speed) - f.friction)
    setPolar(f, speed, f.direction)
  }
  if (f.gravity) {
    setVelocity(f, f.hspeed + f.gravity * Math.cos(f.gravity_direction * DEG),
      f.vspeed - f.gravity * Math.sin(f.gravity_direction * DEG))
  }
  if (f.hspeed || f.vspeed) {
    f.x += f.hspeed
    f.y += f.vspeed
    i.box = undefined
  }
}

export interface Bounds { left: number; right: number; top: number; bottom: number }
export interface HitBox extends Bounds {
  x: number; y: number; sx: number; sy: number; c: number; s: number
  sprite?: SpriteAsset; frame: number; simple: boolean
}
export function frameOf(index: number, count: number) {
  return (Math.floor(index) % count + count) % count
}
export function bounds(i: Instance, sprites: SpriteAsset[], x = i.fields.x, y = i.fields.y, dynamic?: Map<number, { info: SpriteAsset }>): HitBox {
  const f = i.fields
  x = Math.floor(x + 1e-8)
  y = Math.floor(y + 1e-8)
  if (i.box?.x === x && i.box.y === y) return i.box
  const id = f.mask_index < 0 ? f.sprite_index : f.mask_index
  const sprite = sprites[id - SPRITE] ?? dynamic?.get(id)?.info
  const sx = f.image_xscale, sy = f.image_yscale
  const angle = f.image_angle * DEG
  const c = trimTiny(Math.cos(angle)), s = trimTiny(Math.sin(angle))
  const box: HitBox = {
    x, y, sx, sy, c, s, sprite, simple: true, frame: 0, left: x, right: x, top: y, bottom: y,
  }
  // A rectangular mask scaled to zero on one axis can be a horizontal
  // floor or a vertical barrier. Keep its remaining span and represent the
  // boundary pixel using our half-open bounds. A point has no area.
  if (sprite && (sx && sy || sprite.kind === 1 && (sx || sy))) {
    const w = (sprite.right + 1 - sprite.left) * sx, h = (sprite.bottom + 1 - sprite.top) * sy
    const a = (sprite.left - sprite.ox) * sx + w / 2, b = (sprite.top - sprite.oy) * sy + h / 2
    const cx = x + c * a + s * b, cy = y - s * a + c * b
    const rx = (Math.abs(c * w) + Math.abs(s * h)) / 2, ry = (Math.abs(c * h) + Math.abs(s * w)) / 2
    box.left = Math.floor(cx - rx + 1e-8)
    box.right = Math.ceil(cx + rx - 1e-8)
    box.top = Math.floor(cy - ry + 1e-8)
    box.bottom = Math.ceil(cy + ry - 1e-8)
    if (!sx || !sy) {
      box.right = Math.max(box.right, box.left + 1)
      box.bottom = Math.max(box.bottom, box.top + 1)
    }
    box.simple = sprite.kind === 1 || sprite.kind === 5 && !s
    if (sprite.masks) box.frame = frameOf(f.image_index, sprite.masks.length)
  }
  if (x === Math.floor(f.x + 1e-8) && y === Math.floor(f.y + 1e-8)) i.box = box
  return box
}
export function contains(b: HitBox, x: number, y: number, precise = true) {
  if (x < b.left || x >= b.right || y < b.top || y >= b.bottom || !b.sprite) return false
  if (b.simple || !precise) return true
  const sp = b.sprite
  const dx = x - b.x, dy = y - b.y
  const u = (b.c * dx - b.s * dy) / b.sx + sp.ox
  const v = (b.s * dx + b.c * dy) / b.sy + sp.oy
  if (u < sp.left || u >= sp.right + 1 || v < sp.top || v >= sp.bottom + 1) return false
  if (sp.masks) return sp.masks[b.frame][Math.floor(u) + Math.floor(v) * sp.width] === 1
  const rx = Math.abs((u - sp.left) * 2 / (sp.right + 1 - sp.left) - 1)
  const ry = Math.abs((v - sp.top) * 2 / (sp.bottom + 1 - sp.top) - 1)
  if (sp.kind === 2) return rx * rx + ry * ry <= 1
  if (sp.kind === 3) return rx + ry <= 1
  return true
}
export function overlap(a: HitBox, b: HitBox, vm: GmlVM) {
  const x0 = Math.max(a.left, b.left), y0 = Math.max(a.top, b.top)
  const x1 = Math.min(a.right, b.right), y1 = Math.min(a.bottom, b.bottom)
  if (x1 <= x0 || y1 <= y0) return false
  if (a.simple && b.simple) return true
  vm.spend((x1 - x0) * (y1 - y0))
  for (let y = y0 + 0.5; y < y1; y++) for (let x = x0 + 0.5; x < x1; x++) {
    if (contains(a, x, y) && contains(b, x, y)) return true
  }
  return false
}
export function distance(a: Bounds, b: Bounds) {
  return Math.hypot(Math.max(0, a.left - b.right, b.left - a.right), Math.max(0, a.top - b.bottom, b.top - a.bottom))
}
export function regionHits(b: HitBox, x1: number, y1: number, x2: number, y2: number, precise: boolean,
  vm: GmlVM, shape: 'circle' | 'rectangle' | 'ellipse' | 'line') {
  if (!b.sprite || b.right <= b.left || b.bottom <= b.top) return false
  const l = Math.max(b.left, Math.floor(Math.min(x1, x2))), t = Math.max(b.top, Math.floor(Math.min(y1, y2)))
  const r = Math.min(b.right, Math.floor(Math.max(x1, x2)) + 1), d = Math.min(b.bottom, Math.floor(Math.max(y1, y2)) + 1)
  if (r <= l || d <= t) return false
  if (shape === 'line') {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1))))
    vm.spend(n)
    for (let i = 0; i <= n; i++) if (contains(b, x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n, precise)) return true
    return false
  }
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2
  const rx = Math.max(0.5, Math.abs(x2 - x1) / 2), ry = Math.max(0.5, Math.abs(y2 - y1) / 2)
  const inside = (x: number, y: number) => shape === 'rectangle' || ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1
  if (!precise || b.simple) return inside(clamp(cx, l, r), clamp(cy, t, d))
  vm.spend((r - l) * (d - t))
  for (let y = t + 0.5; y < d; y++) for (let x = l + 0.5; x < r; x++) {
    if (inside(x, y) && contains(b, x, y)) return true
  }
  return false
}
