import type { DrawSystem, Texture } from './drawing.ts'
import { DEG } from '../gml/values.ts'

// A quad is its top-left corner, two edge vectors, packed BGR and alpha.
// Group only adjacent quads so overlapping translucent particles keep their order.
export class ParticleBatch {
  private readonly data = new Float32Array(1024 * 8)
  private used = 0
  private texture: Texture = null
  private blend = 0
  private readonly draw: DrawSystem
  private xx = 1
  private xy = 0
  private yx = 0
  private yy = 1
  private tx = 0
  private ty = 0
  private transformed = false
  submitted = 0
  constructor(draw: DrawSystem) { this.draw = draw }

  begin(x: number, y: number) {
    this.tx = x; this.ty = y
    this.xx = this.yy = 1
    this.xy = this.yx = 0
    this.transformed = false
  }
  transform(t: { x:number; y:number; scaleX:number; scaleY:number; angle:number }) {
    const { xx,xy,yx,yy } = this
    this.tx += xx*t.x + xy*t.y
    this.ty += yx*t.x + yy*t.y
    if (!t.angle && t.scaleX === 1 && t.scaleY === 1) return
    const c = Math.cos(t.angle * DEG), s = Math.sin(t.angle * DEG)
    this.xx = (xx*c - xy*s) * t.scaleX
    this.xy = (xx*s + xy*c) * t.scaleY
    this.yx = (yx*c - yy*s) * t.scaleX
    this.yy = (yx*s + yy*c) * t.scaleY
    this.transformed = true
  }

  add(texture: Texture, blend: number, x: number, y: number, w: number, h: number,
    ox: number, oy: number, angle: number, colour: number, alpha: number) {
    const cs = angle ? Math.cos(angle * DEG) : 1
    const sn = angle ? Math.sin(angle * DEG) : 0
    let left = x - ox * cs - oy * sn, top = y + ox * sn - oy * cs
    let wx = w * cs, wy = -w * sn, hx = h * sn, hy = h * cs
    if (this.transformed) {
      const {xx,xy,yx,yy} = this
      const x0 = left, x1 = wx, x2 = hx
      left = xx*x0 + xy*top; top = yx*x0 + yy*top
      wx = xx*x1 + xy*wy; wy = yx*x1 + yy*wy
      hx = xx*x2 + xy*hy; hy = yx*x2 + yy*hy
    }
    left += this.tx; top += this.ty
    const p = this.draw.pipeline
    // A world matrix or custom vertex shader may move geometry back into the view.
    if (p.shader < 0 && !p.world) {
      const v = p.view
      if (left + Math.max(0,wx) + Math.max(0,hx) <= v[0] ||
          top + Math.max(0,wy) + Math.max(0,hy) <= v[1] ||
          left + Math.min(0,wx) + Math.min(0,hx) >= v[0]+v[2] ||
          top + Math.min(0,wy) + Math.min(0,hy) >= v[1]+v[3]) return
    }
    if (this.used && (texture !== this.texture || blend !== this.blend || this.used === this.data.length)) this.flush()
    this.texture = texture
    this.blend = blend
    const v = this.data, i = this.used
    v[i] = left; v[i+1] = top; v[i+2] = wx; v[i+3] = wy
    v[i+4] = hx; v[i+5] = hy; v[i+6] = colour; v[i+7] = alpha
    this.used += 8
    this.submitted++
  }

  flush() {
    if (!this.used) return
    const n = this.used
    this.used = 0
    this.draw.particleQuads(this.texture,this.blend,this.data,n)
  }
}
