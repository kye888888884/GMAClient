import { avoidance } from '../profiles/avoidance.ts'
import { graphicsBuiltins } from '../gml/graphics3d.ts'
import { sliceBuffer } from '../gml/modelBuffers.ts'
import { liveHandles } from '../gml/roomResources.ts'
import type { MeshState, CameraMatrices } from './matrices.ts'
import type { GmlRuntime, Layer } from '../gml/runtime.ts'
import type { SpriteAsset } from '../gml/resources.ts'
import type { Transform } from '../gml/sequences.ts'
import type { RoomEffect } from './effects.ts'
import type { Registry } from '../gml/builtins.ts'
import type { GmlShader } from '../types/gml.ts'
import { bitmapText } from './bitmapText.ts'
import { fontBuiltins } from '../gml/fonts.ts'
import { asInstance } from '../gml/worldBuiltins.ts'
import { FONT, frameOf, Instance, SHADER, SPRITE } from '../gml/geometry.ts'
import { Struct, clamp, DEG, int, num, str, truth } from '../gml/values.ts'
import type { Value } from '../gml/values.ts'

// A texture is an immutable sprite frame path, a surface id, or null for white.
// Vertex layout is x,y,u,v,packed BGR,alpha. Positions are in room space.
export type Texture = string | number | null
export interface GpuOptions {
  blendEnabled?:boolean
  mask?:boolean[]
  scissor?:number[]
  alphaTest?:boolean
  alphaRef?:number
  alphaBlend?:number
  mip?:number
  repeat?:boolean
  depth?:number
}
export interface Pipeline {
  gpu?:GpuOptions
  camera?:CameraMatrices
  // World coordinates stay in effect across surface target switches.
  world?:number[]
  target: number
  blend: number
  smooth: boolean
  shader: number
  version: number
  uniforms: Map<number, Map<string, number[]>>
  samplers: Map<number, Map<string, Texture>>
  view: number[]
}
export interface RenderSink {
  readonly canvas?: OffscreenCanvas
  mesh?(texture:Texture,bytes:Uint8Array,p:Pipeline,state:MeshState):void
  releaseMesh?(bytes:Uint8Array):void
  clearDepth?(target:number,value:number):void
  effect?(effect:RoomEffect):void
  readonly supportsShaders?: boolean
  prepare(shaders: GmlShader[], preserveSurfaces?: boolean): void
  surface(id: number, w: number, h: number, format?:number): void
  supportsFormat?(format:number):boolean
  writePixels?(id:number,pixels:Uint8Array):void
  readPixels?(id:number,x:number,y:number,w:number,h:number):Uint8Array
  copy(dst: number, x: number, y: number, src: number, sx: number, sy: number, w: number, h: number): void
  release(id: number): void
  clear(target: number, colour: number, alpha: number): void
  triangles(texture: Texture, vertices: number[], state: Pipeline): void
  particleQuads?(texture: Texture, data: Float32Array, used: number, state: Pipeline): void
  measure(text: string, size: number): number
  text(text: string, size: number): { texture: Texture; width: number; height: number }
  flush(): void
}
interface Size { w: number; h: number; format?:number }
export class DrawState {
  pipeline: Pipeline = { target: 0, blend: 0, smooth: false, shader: -1, version: 0,
    uniforms: new Map(), samplers: new Map(), view: [] }
  colour = 0xffffff
  alpha = 1
  font = -1
  fontEffects = new Map<number,Struct>()
  fog = [0,0,0,0]
  halign = 0
  valign = 0
  precision = 32
  appDraw = true
  surfaces = new Map<number, Size>()
  constructor(width: number, height: number) {
    this.surfaces.set(0, { w:width, h:height })
    this.pipeline.view = [0,0,width,height]
  }
  stack: { target: number; view: number[]; camera?:CameraMatrices }[] = []
  dynamic = new Map<number, { surface: number; info: SpriteAsset }>()
  snapshots = new Map<string,number | import('../gml/virtualData.ts').SavedImage>()
  serial = 1
  handles: { shader: number; name: string }[] = []
  textures = new Map<number, Texture>()
  textureIds = new Map<Texture, number>()
  nextTexture = 1
  primitive: { mode: number; texture: Texture; vertices: number[] } | null = null
}
const white = 0xffffff
export class DrawSystem {
  private rt: GmlRuntime
  private sink?: RenderSink
  private present = false
  state: DrawState
  constructor(rt: GmlRuntime, sink?: RenderSink) {
    const { width, height } = rt.config
    this.state = new DrawState(width,height)
    if (rt.assets.streamed) {
      this.state.serial = liveHandles.surface
      this.state.nextTexture = liveHandles.texture
    }
    this.rt = rt
    this.sink = sink
    if (rt.config.roomViewport) this.resizeCanvas(width,height)
    sink?.prepare(rt.assets.shaders)
  }
  private resizeCanvas(width:number,height:number) {
    const canvas = this.sink?.canvas
    if (canvas && canvas.width !== width) canvas.width = width
    if (canvas && canvas.height !== height) canvas.height = height
  }
  setOutput(width:number,height:number) {
    const s = this.rt.state
    if (width === s.outputWidth && height === s.outputHeight) return
    this.allocateSurface(0,width,height)
    this.resizeCanvas(width,height)
    s.mouseX *= width / s.outputWidth
    s.mouseY *= height / s.outputHeight
    s.outputWidth = width
    s.outputHeight = height
  }
  get pipeline() { return this.state.pipeline }
  // Tile ranges are chosen before the GPU applies the world transform.
  // Map the viewport back to a bounding box in the tile's coordinate system.
  get localView() {
    const {view,world:m}=this.pipeline
    if (!m) return view
    const det=m[0]*m[5]-m[1]*m[4]
    if (!det || m[3] || m[7] || m[15]!==1) return view
    const [x,y,w,h]=view, cx=x+w/2-m[12], cy=y+h/2-m[13]
    const width=(Math.abs(m[5])*w+Math.abs(m[4])*h)/Math.abs(det)
    const height=(Math.abs(m[1])*w+Math.abs(m[0])*h)/Math.abs(det)
    return [(m[5]*cx-m[4]*cy)/det-width/2,(m[0]*cy-m[1]*cx)/det-height/2,width,height]
  }
  replaceShaders(shaders:GmlShader[]) { this.sink?.prepare(shaders,true) }
  get active() { return !!this.sink && (this.present || this.pipeline.target > 0) }
  get snapshotSafe() {
    const app = this.size(0)
    return this.state.surfaces.size === 1 && this.state.stack.length === 0 && app.w === this.rt.state.outputWidth && app.h === this.rt.state.outputHeight
  }
  begin(present: boolean) {
    this.present = present
    const s = this.rt.state, p = this.pipeline
    p.view = [s.viewX, s.viewY, s.viewWidth, s.viewHeight]
    p.target = 0
    if (this.active) this.sink!.clear(0, this.rt.room.scene ? 0 : this.rt.room.colour, 1)
  }
  gui() {
    const p = this.pipeline
    p.target = -1
    const s = this.rt.state
    const width = s.guiWidth || s.outputWidth, height = s.guiHeight || s.outputHeight
    p.view = [0,0,width,height]
    if (!this.active) return
    this.sink!.clear(-1, 0, 1)
    if (this.state.appDraw) {
      const { shader, blend, world } = p
      p.shader = -1
      p.blend = 0
      p.world = undefined
      this.quad(0, 0, 0, width, height, 0, 0, 0, white, 1)
      p.world = world
      p.shader = shader
      p.blend = blend
    }
  }
  end() {
    if (this.state.stack.length) throw new Error('surface_set_target 후 surface_reset_target()을 호출하세요.')
    this.sink?.flush()
    this.pipeline.target = 0
  }
  private send(texture: Texture, vertices: number[]) {
    if (!this.active) return
    if (texture !== null && texture === this.pipeline.target) throw new Error('그리는 중인 서피스를 동시에 읽을 수 없습니다.')
    this.rt.vm.spend(vertices.length / 6)
    this.sink!.triangles(texture, vertices, this.pipeline)
  }
  particleQuads(texture: Texture, blend: number, v: Float32Array, used: number) {
    if (!this.active) return
    const p = this.pipeline, before = p.blend
    if (texture !== null && texture === p.target) throw new Error('그리는 중인 서피스를 동시에 읽을 수 없습니다.')
    this.rt.vm.spend(used / 8 * 6)
    p.blend = blend
    try {
      const sink = this.sink!
      if (sink.particleQuads) return sink.particleQuads(texture,v,used,p)
      for (let i=0;i<used;i+=8) {
        const x=v[i], y=v[i+1], dx=v[i+2], dy=v[i+3], ex=v[i+4], ey=v[i+5], c=v[i+6], a=v[i+7]
        sink.triangles(texture,[
          x,y,0,0,c,a, x+dx,y+dy,1,0,c,a, x+dx+ex,y+dy+ey,1,1,c,a,
          x,y,0,0,c,a, x+dx+ex,y+dy+ey,1,1,c,a, x+ex,y+ey,0,1,c,a,
        ],p)
      }
    } finally { p.blend = before }
  }
  quad(texture: Texture, x: number, y: number, w: number, h: number, ox: number, oy: number, rot: number,
    col: number, alpha: number, u0 = 0, v0 = 0, u1 = 1, v1 = 1, c2 = col, c3 = col, c4 = col) {
    if (!this.active || alpha <= 0 || !w || !h) return
    const cs = Math.cos(rot * DEG), sn = Math.sin(rot * DEG)
    const x1 = x - ox * cs - oy * sn, y1 = y + ox * sn - oy * cs
    const x2 = x1 + w * cs, y2 = y1 - w * sn
    const x3 = x2 + h * sn, y3 = y2 + h * cs
    const x4 = x1 + h * sn, y4 = y1 + h * cs
    this.send(texture, [
      x1,y1,u0,v0,col,alpha, x2,y2,u1,v0,c2,alpha, x3,y3,u1,v1,c3,alpha,
      x1,y1,u0,v0,col,alpha, x3,y3,u1,v1,c3,alpha, x4,y4,u0,v1,c4,alpha,
    ])
  }
  spriteInfo(id: number) { return this.rt.assets.sprites[id - SPRITE] ?? this.state.dynamic.get(id)?.info }
  private source(id: number, sub: number) {
    const sprite = this.rt.assets.sprites[id - SPRITE]
    if (sprite) return { texture: sprite.frames[frameOf(sub, sprite.frames.length)] as Texture,
      w: sprite.width, h: sprite.height, ox: sprite.ox, oy: sprite.oy }
    const d = this.state.dynamic.get(id)
    if (d) return { texture: d.surface as Texture, ...this.size(d.surface), ox: d.info.ox, oy: d.info.oy }
  }
  sprite(id: number, sub: number, x: number, y: number, sx = 1, sy = 1, rot = 0, col = white, alpha = 1) {
    if (!this.active || id < 0) return
    const tex = this.source(id, sub)
    if (tex) this.quad(tex.texture, x, y, tex.w * sx, tex.h * sy, tex.ox * sx, tex.oy * sy, rot, col, alpha)
  }
  self(i: Instance) {
    const f = i.fields
    this.sprite(f.sprite_index, f.image_index, f.x, f.y, f.image_xscale, f.image_yscale, f.image_angle, f.image_blend, f.image_alpha)
  }
  effect(fx:RoomEffect) {
    if (this.active && this.pipeline.target===0) this.sink?.effect?.(fx)
  }
  transformed(id:number,frame:number,m:Transform) {
    if (!this.active || m.alpha<=0) return
    const tex=this.source(id,frame)
    if (!tex) return
    const {xx,xy,yx,yy,colour:c,alpha:a}=m
    const x=m.x-tex.ox*xx-tex.oy*yx,y=m.y-tex.ox*xy-tex.oy*yy
    const dx=tex.w*xx,dy=tex.w*xy,ex=tex.h*yx,ey=tex.h*yy
    this.send(tex.texture,[x,y,0,0,c,a, x+dx,y+dy,1,0,c,a, x+dx+ex,y+dy+ey,1,1,c,a,
      x,y,0,0,c,a, x+dx+ex,y+dy+ey,1,1,c,a, x+ex,y+ey,0,1,c,a])
  }
  background(layer: Layer) {
    const bg = layer.background
    if (!this.active || !bg || bg.visible===false) return
    if (this.rt.room.scene && bg.sprite<0) {
      const [x,y,w,h]=this.pipeline.view
      this.quad(null,x,y,w,h,0,0,0,bg.colour&0xffffff,(bg.colour>>>24)/255)
      return
    }
    if (bg.sprite<0) return
    const src = this.source(bg.sprite, bg.frame??0)
    if (!src) return
    const { width, height } = this.rt.room
    const w = bg.stretch ? width : src.w*(bg.xscale??1), h = bg.stretch ? height : src.h*(bg.yscale??1)
    if (w <= 0 || h <= 0) return
    if (this.rt.room.scene && this.pipeline.shader<0) {
      const [left,top,vw,vh]=this.localView,dx=layer.x??0,dy=layer.y??0
      const x0=bg.htiled?Math.floor((left-dx)/w):0,x1=bg.htiled?Math.ceil((left+vw-dx)/w):1
      const y0=bg.vtiled?Math.floor((top-dy)/h):0,y1=bg.vtiled?Math.ceil((top+vh-dy)/h):1
      this.rt.vm.spend((x1-x0)*(y1-y0))
      for (let j=y0;j<y1;j++) for (let i=x0;i<x1;i++) {
        this.quad(src.texture,dx+i*w,dy+j*h,w,h,0,0,0,bg.colour&0xffffff,(bg.colour>>>24)/255)
      }
      return
    }
    const first = (p: number, size: number) => ((p % size) - size) % size
    const x = bg.htiled ? first(layer.x ?? 0,w) : layer.x ?? 0
    const y = bg.vtiled ? first(layer.y ?? 0,h) : layer.y ?? 0
    for (let px = x; px < (bg.htiled ? width : x+w); px += w) {
      this.rt.vm.spend()
      for (let py = y; py < (bg.vtiled ? height : y+h); py += h) {
        this.rt.vm.spend()
        this.quad(src.texture, px, py, w, h, 0, 0, 0, bg.colour & 0xffffff, (bg.colour >>> 24)/255)
      }
    }
  }
  tiles(depth: number) {
    if (!this.active) return
    const source = this.rt.room.tileSource
    if (!source && !this.rt.bundledTemplate) return
    const size = source?.size ?? avoidance.tileSize
    const src = this.source(this.rt.id(source?.sprite ?? avoidance.tileSprite), 0)
    if (!src) return
    const [left,top,width,height] = this.localView
    const cull = this.pipeline.shader < 0
    for (const tile of this.rt.room.tiles) {
      if (tile.depth !== depth) continue
      // Custom vertex shaders can move an off-screen tile into view. Ordinary
      // tiles must not exhaust the VM vertex budget outside the camera.
      if (cull && (tile.x+size<=left || tile.y+size<=top || tile.x>=left+width || tile.y>=top+height)) continue
      const x = tile.tile * size % src.w, y = Math.floor(tile.tile * size / src.w) * size
      this.quad(src.texture, tile.x, tile.y, size, size, 0, 0, 0, white, 1, x / src.w, y / src.h, (x + size) / src.w, (y + size) / src.h)
    }
  }
  private size(id: number) {
    const size = this.state.surfaces.get(id)
    if (!size) throw new Error(`서피스 ${id}이(가) 존재하지 않습니다.`)
    return size
  }
  private allocateSurface(id: number, w: number, h: number, format=0) {
    const s = this.state
    if (format && !this.sink?.supportsFormat?.(format)) {
      this.rt.log('현재 그래픽 장치에서 지원하지 않는 서피스 형식입니다. RGBA8로 표시합니다.')
      format=0
    }
    let pixels = w * h * (1<<format)
    for (const [key, item] of s.surfaces) if (key !== id) pixels += item.w * item.h * (1<<(item.format??0))
    const limit=this.rt.assets.includedModels?.length ? 40_000_000 : 20_000_000
    if (!(w > 0 && w <= 4096 && h > 0 && h <= 4096) || pixels > limit ||
        (!s.surfaces.has(id) && s.surfaces.size >= (this.rt.assets.streamed?256:64))) {
      throw new Error('서피스 크기 또는 개수 한도를 초과했습니다.')
    }
    this.rt.vm.spend(1 + Math.ceil(w * h / 128))
    this.sink?.surface(id, w, h, format)
    s.surfaces.set(id, format ? { w, h, format } : { w, h })
  }
  private createSurface(w: number, h: number, format=0) {
    const id = this.state.serial++
    this.allocateSurface(id, w, h, format)
    return id
  }
  private transferPixels(a:Value[],upload:boolean) {
    const id=int(a[1]),{w,h,format}=this.size(id)
    if (format) throw new Error('버퍼 픽셀 전송에는 RGBA8 서피스가 필요합니다.')
    const bytes=sliceBuffer(this.rt.state.data.buffer(a[0]),int(a[2]??0),w*h*4,!upload)
    this.rt.vm.spend(1+Math.ceil(bytes.length/128))
    if (upload) this.sink?.writePixels?.(id,bytes)
    else {
      const pixels=this.sink?.readPixels?.(id,0,0,w,h)
      if (pixels) bytes.set(pixels)
      else bytes.fill(0)
    }
    return 0
  }
  private pixel(a:Value[],alpha:boolean) {
    const id=int(a[0]), {w,h}=this.size(id), x=int(a[1]), y=int(a[2])
    if (x<0 || x>=w || y<0 || y>=h) return 0
    this.rt.vm.spend(128)
    const rgba=this.sink?.readPixels?.(id,x,y,1,1)
    if (!rgba) return 0
    return rgba[0]+256*rgba[1]+65536*rgba[2]+(alpha?16777216*rgba[3]:0)
  }
  private collisionMask(a:Value[]) {
    const id=int(a[0]), item=this.state.dynamic.get(id)
    if (!item) throw new Error('동적으로 생성한 스프라이트의 충돌 마스크만 변경할 수 있습니다.')
    const info=item.info, {width:w,height:h}=info
    const mode=int(a[2]),kind=int(a[7]),tolerance=clamp(int(a[8]),0,255)
    const precise=kind===0 || kind===4
    this.rt.vm.spend(Math.ceil(w*h/8))
    const pixels=(mode===0 || precise) && this.sink?.readPixels?.(item.surface,0,0,w,h)
    let left=0,top=0,right=w-1,bottom=h-1
    let masks:Uint8Array[]|undefined
    if (pixels) {
      const mask=precise?new Uint8Array(w*h):undefined
      left=w;top=h;right=bottom=-1
      for (let y=0,i=0;y<h;y++) for (let x=0;x<w;x++,i++) {
        if (pixels[4*i+3]<=tolerance) continue
        if (mask) mask[i]=1
        left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y)
      }
      if (right<0) left=top=right=bottom=0
      if (mask) masks=[mask]
    }
    if (mode===1) {left=top=0;right=w-1;bottom=h-1}
    if (mode===2) [left,top,right,bottom]=a.slice(3,7).map(int)
    Object.assign(info,{kind,tolerance,masks,left,top,right,bottom})
    for (const i of this.rt.state.instances.values())
      if (i.fields.sprite_index===id || i.fields.mask_index===id) i.box=undefined
    return undefined
  }
  deleteSnapshot(path:string) {
    const id=this.state.snapshots.get(path)
    if (id===undefined) return false
    if (typeof id==='number') this.release(id)
    this.rt.state.data.imageChanged(path)
    return this.state.snapshots.delete(path)
  }
  savedImage(path:string) {
    const id=this.state.snapshots.get(path)
    if (typeof id!=='number') return id ?? null
    const {w,h}=this.size(id)
    const pixels=this.sink?.readPixels?.(id,0,0,w,h)
    if (!pixels) throw new Error('라이브 세이브 이미지를 읽지 못했습니다.')
    return {w,h,pixels}
  }
  private resize(id: number, w: number, h: number) {
    this.size(id)
    const s = this.state
    if (id !== 0 && this.pipeline.target === id || s.stack.some(t => t.target === id)) {
      throw new Error('사용 중인 서피스의 크기는 변경할 수 없습니다.')
    }
    this.allocateSurface(id, w, h, this.size(id).format)
    return undefined
  }
  // Coordinates in both buffers are local pixels. Clip each edge once before
  // calling either backend, so transparent texels replace the destination too.
  private copy(dst: number, x: number, y: number, src: number, sx = 0, sy = 0, width?: number, height?: number) {
    const from = this.size(src), to = this.size(dst)
    if (dst === src) throw new Error('복사할 원본과 대상 서피스를 다르게 지정하세요.')
    const left = Math.max(0, -x, -sx), top = Math.max(0, -y, -sy)
    const w = Math.min(width ?? from.w, from.w - sx, to.w - x) - left
    const h = Math.min(height ?? from.h, from.h - sy, to.h - y) - top
    if (w > 0 && h > 0) {
      this.rt.vm.spend(1 + Math.ceil(w * h / 128))
      this.sink?.copy(dst, x + left, y + top, src, sx + left, sy + top, w, h)
    }
    return undefined
  }
  private setTarget(id: number) {
    const size = this.size(id), s = this.state, p = this.pipeline
    if (s.stack.length >= 16) throw new Error('서피스 타깃 중첩 한도를 초과했습니다.')
    const prev={ target: p.target, view: p.view, camera:p.camera }
    s.stack.push(prev)
    p.camera=undefined
    p.target = id
    p.view = [0, 0, size.w, size.h]
    return 1
  }
  private resetTarget() {
    const prev = this.state.stack.pop()
    if (!prev) return 0
    Object.assign(this.pipeline, prev)
    return 1
  }
  releaseUnused(keep: Set<number>) {
    const s = this.state
    for (const [id, texture] of s.textures) {
      if (typeof texture === 'number' && keep.has(id)) keep.add(texture)
    }
    for (const [id, item] of s.dynamic) {
      if (keep.has(id)) keep.add(item.surface)
      else if (!keep.has(item.surface)) s.dynamic.delete(id)
    }
    for (const id of s.surfaces.keys()) if (id !== 0 && !keep.has(id)) this.release(id)
  }
  private release(id: number) {
    if (id === 0 || this.pipeline.target === id || this.state.stack.some(t => t.target === id)) throw new Error('활성 서피스를 해제할 수 없습니다.')
    this.sink?.release(id)
    const s = this.state
    s.surfaces.delete(id)
    const handle = s.textureIds.get(id)
    if (handle !== undefined) {
      s.textures.delete(handle)
      s.textureIds.delete(id)
      for (const samplers of s.pipeline.samplers.values()) {
        for (const [name, texture] of samplers) if (texture === id) samplers.delete(name)
      }
    }
    return undefined
  }

  line(x1: number, y1: number, x2: number, y2: number, w: number, c1: number, c2: number, alpha = this.state.alpha) {
    const dx = x2 - x1, dy = y2 - y1
    this.quad(null, x1, y1, Math.hypot(dx, dy), w, 0, w / 2, -Math.atan2(dy, dx) / DEG, c1, alpha, 0, 0, 1, 1, c2, c2, c1)
  }
  private ellipse(x: number, y: number, w: number, h: number, outline: boolean, inner: number, outer: number) {
    if (!this.active) return
    const vertices: number[] = [], a = this.state.alpha, n = this.state.precision
    let prevX = x + w, prevY = y
    for (let i = 1; i <= n; i++) {
      const angle = i * 2 * Math.PI / n
      const px = x + w * Math.cos(angle), py = y + h * Math.sin(angle)
      if (outline) this.line(prevX, prevY, px, py, 1, outer, outer)
      else vertices.push(x,y,0.5,0.5,inner,a, prevX,prevY,0,0,outer,a, px,py,1,1,outer,a)
      prevX = px
      prevY = py
    }
    if (!outline) this.send(null, vertices)
  }
  private roundrect(a:Value[],extended:boolean) {
    if (!this.active) return
    const [x1,y1,x2,y2]=a.slice(0,4).map(num)
    const cx=(x1+x2)/2,cy=(y1+y2)/2,hw=Math.abs(x2-x1)/2,hh=Math.abs(y2-y1)/2
    const rx=Math.min(hw,extended?Math.abs(num(a[4])):10)
    const ry=Math.min(hh,extended?Math.abs(num(a[5])):10)
    const outline=truth(a[extended?6:4])
    const {colour:c,alpha,precision}=this.state
    const steps=Math.ceil(precision/4),v:number[]=[]
    let px=cx+hw,py=cy-hh+ry
    for (let corner=0;corner<4;corner++) {
      const x=cx+(corner===0 || corner===3?1:-1)*(hw-rx)
      const y=cy+(corner<2?1:-1)*(hh-ry)
      for (let i=0;i<=steps;i++) {
        const t=(corner+i/steps)*Math.PI/2,dx=x+rx*Math.cos(t),dy=y+ry*Math.sin(t)
        if (outline) this.line(px,py,dx,dy,1,c,c)
        else v.push(cx,cy,0,0,c,alpha,px,py,0,0,c,alpha,dx,dy,0,0,c,alpha)
        px=dx;py=dy
      }
    }
    if (!outline) this.send(null,v)
  }
  private fontSize() {
    const size = this.rt.assets.fontInfo?.[this.state.font - FONT]?.size
    if (size && size > 0) return Math.min(size, 512) * 4 / 3
    return Number(this.rt.assetNames.get(this.state.font)?.match(/\d+$/)?.[0] ?? 12) * 4 / 3
  }
  private layout(text:string) {
    if (!this.rt.assets.streamed) return
    this.rt.vm.spend(Math.min(8192,text.length))
    return bitmapText(this.rt.assets.fontInfo?.[this.state.font-FONT],text)
  }
  private measure(text: string) {
    const size = this.fontSize()
    return this.layout(text)?.width ?? this.sink?.measure(text, size) ?? text.length * size * 0.6
  }
  private textRows(text:string,width:number) {
    const rows:string[]=[]
    for (const line of text.slice(0,8192).split(/\r?\n/)) {
      if (width<=0 || this.measure(line)<=width) {rows.push(line);continue}
      let row='',used=0
      for (const word of line.match(/\S+\s*|\s+/g)??[]) {
        const w=this.measure(word)
        if (row && used+w>width) { rows.push(row.trimEnd());row='';used=0 }
        row+=word;used+=w
      }
      rows.push(row)
    }
    return rows
  }
  private text(a: Value[], transformed = false, extended = false, coloured = false) {
    if (!this.active || !this.sink) return undefined
    const s=this.state, colour=s.colour, alpha=s.alpha
    const t = str(a[2]).slice(0,8192)
    if (!t) return undefined
    const i=extended?5:3
    const sx=transformed?num(a[i]):1, sy=transformed?num(a[i+1]):1, angle=transformed?num(a[i+2]):0
    const colourIndex=i+(transformed?3:0)
    const tint=coloured?int(a[colourIndex]):colour, opacity=coloured?num(a[colourIndex+4]):alpha
    const effect=s.fontEffects.get(s.font)?.fields
    const rows=extended ? this.textRows(t,num(a[4])) : [t]
    const spacing=extended && num(a[3])>=0 ? num(a[3]) : this.fontSize()*1.2
    try {
      for (const [index,row] of rows.entries()) {
        if (!row) continue
        const offset=(index-(rows.length-1)*s.valign/2)*spacing*sy
        const x=num(a[0])+Math.sin(angle*DEG)*offset,y=num(a[1])+Math.cos(angle*DEG)*offset
        const layout=this.layout(row)
        const tex=layout?undefined:this.sink.text(row,this.fontSize())
        const paint=(dx:number,dy:number,c:number,opacity:number)=>{
          s.colour=c
          s.alpha=opacity
          if (layout) layout.draw(this,x+dx,y+dy,sx,sy,angle)
          else if (tex) {
            const w=tex.width*sx,h=tex.height*sy
            this.quad(tex.texture,x+dx,y+dy,w,h,w*s.halign/2,h*s.valign/2,angle,c,opacity)
          }
        }
        if (effect && truth(effect.dropShadowEnable)) paint(num(effect.dropShadowOffsetX??0)*sx,
          num(effect.dropShadowOffsetY??0)*sy,int(effect.dropShadowColour??0),opacity*num(effect.dropShadowAlpha??1))
        if (effect && truth(effect.outlineEnable)) {
          const r=num(effect.outlineDistance??1)
          for (let n=0;n<8;n++) paint(Math.cos(n*Math.PI/4)*r*sx,Math.sin(n*Math.PI/4)*r*sy,int(effect.outlineColour??0),opacity)
        }
        paint(0,0,tint,opacity)
      }
    } finally {
      s.colour=colour
      s.alpha=alpha
    }
    return undefined
  }
  private handle(a: Value[]) {
    const shader = int(a[0]), name = str(a[1])
    const list = this.state.handles
    const item = this.rt.assets.shaders[shader - SHADER]
    if (!item || !(item.vertex + '\n' + item.fragment).includes(name)) return -1
    const index = list.findIndex(h => h.shader === shader && h.name === name)
    if (index >= 0) return index
    if (list.length >= 2048) throw new Error('셰이더 uniform 한도를 넘었습니다.')
    return list.push({ shader, name }) - 1
  }
  private uniform(a: Value[]) {
    const p = this.pipeline, h = this.state.handles[int(a[0])]
    if (!h) return undefined
    const data = Array.isArray(a[1]) ? a[1] : a.slice(1)
    if (data.length > 4096) throw new Error('uniform 배열이 너무 깁니다.')
    this.sink?.flush()
    if (!p.uniforms.has(h.shader)) p.uniforms.set(h.shader, new Map())
    p.uniforms.get(h.shader)!.set(h.name, data.map(num))
    p.version++
    return undefined
  }
  private textureHandle(texture: Texture) {
    if (texture === null) return -1
    const s = this.state, existing = s.textureIds.get(texture)
    if (existing !== undefined) return existing
    if (s.textures.size >= 4096) throw new Error('텍스처 한도를 넘었습니다.')
    const id = s.nextTexture++
    s.textures.set(id, texture)
    s.textureIds.set(texture, id)
    return id
  }
  private texture(handle: Value) {
    const texture = this.state.textures.get(int(handle))
    if (texture == null) throw new Error('존재하지 않거나 해제된 텍스처입니다.')
    return texture
  }
  private textureSize(handle: Value) {
    const texture = this.texture(handle)
    if (typeof texture === 'number') return this.size(texture)
    const bitmap = this.rt.assets.fontInfo?.find(f => f.bitmap?.path === texture)?.bitmap
    if (bitmap) return bitmap
    const sprite = this.rt.assets.sprites.find(sp => sp.frames.includes(texture))
    if (!sprite) throw new Error('스프라이트 텍스처를 찾을 수 없습니다.')
    return { w: sprite.width, h: sprite.height }
  }
  private finishPrimitive() {
    const p = this.state.primitive
    if (!p) throw new Error('draw_primitive_begin이 필요합니다.')
    this.state.primitive = null
    const v = p.vertices
    const vertex = (i: number) => v.slice(i * 6, i * 6 + 6)
    const n = Math.floor(v.length / 6)
    if (p.mode === 1) {
      for (let i = 0; i < n; i++) {
        const [x,y,,,c,a] = vertex(i)
        this.quad(null, x, y, 1, 1, 0, 0, 0, c, a)
      }
    } else if (p.mode === 2 || p.mode === 3) {
      for (let i = 1; i < n; i += p.mode === 2 ? 2 : 1) {
        const [x,y,,,c,a] = vertex(i - 1), [x2,y2,,,c2] = vertex(i)
        this.line(x, y, x2, y2, 1, c, c2, a)
      }
    } else {
      const result: number[] = []
      for (let i = 2; i < n; i += p.mode === 4 ? 3 : 1) {
        result.push(...vertex(p.mode === 6 ? 0 : i - 2), ...vertex(i - 1), ...vertex(i))
      }
      this.send(p.texture, result)
    }
    return undefined
  }
  builtins(): Registry {
    const s = this.state, p = s.pipeline
    const apply = (fn: (a: Value[]) => void) => (a: Value[]) => { fn(a); return undefined }
    const src = (i: Value, self: Struct) => num(i) < 0 ? num(self.fields.image_index ?? 0) : num(i)

    const tiled = (ext:boolean) => (a:Value[],self:Struct) => {
      const tex=this.source(int(a[0]),src(a[1],self))
      if (!tex) return undefined
      const sx=ext?num(a[4]):1, sy=ext?num(a[5]):1
      const w=Math.abs(sx*tex.w), h=Math.abs(sy*tex.h)
      if (!w || !h) return undefined
      const x=num(a[2])-sx*tex.ox+Math.min(0,sx*tex.w), y=num(a[3])-sy*tex.oy+Math.min(0,sy*tex.h)
      const [left,top,vw,vh]=this.localView
      const x0=x+w*Math.floor((left-x)/w), y0=y+h*Math.floor((top-y)/h)
      const cols=Math.ceil((left+vw-x0)/w),rows=Math.ceil((top+vh-y0)/h)
      if (!Number.isFinite(cols*rows) || cols*rows>65536) throw new Error('반복할 스프라이트 수가 너무 많습니다.')
      this.rt.vm.spend(cols*rows)
      for (let j=0;j<rows;j++) for (let i=0;i<cols;i++)
        this.quad(tex.texture,x0+i*w,y0+j*h,w,h,0,0,0,ext?int(a[6]):white,ext?num(a[7]):s.alpha,
          +(sx<0),+(sy<0),+(sx>0),+(sy>0))
      return undefined
    }
    const saveScreen=(part:boolean)=>apply(a=>{
      const path=str(a[0])
      const {w,h}=this.size(0)
      const [x,y,width,height]=part?a.slice(1,5).map(int):[0,0,w,h]
      const id=this.createSurface(width,height)
      this.copy(id,0,0,0,x,y,width,height)
      this.deleteSnapshot(path)
      s.snapshots.set(path,id)
      this.rt.state.data.imageChanged(path)
    })
    const rectangle = (a: Value[], gradient = false) => {
      const x = num(a[0]), y = num(a[1]), x2 = num(a[2]), y2 = num(a[3])
      const [a1, a2, a3, a4] = gradient ? a.slice(4, 8).map(int) : [s.colour, s.colour, s.colour, s.colour]
      if (truth(a[gradient ? 8 : 4])) {
        this.line(x,y,x2,y,1,a1,a2)
        this.line(x2,y,x2,y2,1,a2,a3)
        this.line(x2,y2,x,y2,1,a3,a4)
        this.line(x,y2,x,y,1,a4,a1)
      } else this.quad(null,x,y,x2-x,y2-y,0,0,0,a1,s.alpha,0,0,1,1,a2,a3,a4)
    }
    const general = (surface:boolean) => (a:Value[],self:Struct) => {
      const id=int(a[0]), start=surface?1:2
      const tex=surface?{...this.size(id),texture:id}:this.source(id,src(a[1],self))
      if (!tex) return undefined
      const [l,t,w,h,x,y,sx,sy,rot]=a.slice(start,start+9).map(num)
      const c=start+9
      this.quad(tex.texture,x,y,w*sx,h*sy,0,0,rot,int(a[c]),num(a[c+4]),
        l/tex.w,t/tex.h,(l+w)/tex.w,(t+h)/tex.h,int(a[c+1]),int(a[c+2]),int(a[c+3]))
      return undefined
    }
    const part = (surface: boolean, ext: boolean) => (a: Value[], self: Struct) => {
      const id = int(a[0]), start = surface ? 1 : 2
      const tex = surface ? { ...this.size(id), texture: id } : this.source(id, src(a[1], self))
      if (!tex) return undefined
      const [l, t, w, h, x, y] = a.slice(start, start + 6).map(num)
      this.quad(tex.texture, x, y, w * (ext ? num(a[start + 6]) : 1), h * (ext ? num(a[start + 7]) : 1),
        0, 0, 0, ext ? int(a[start + 8]) : white, ext ? num(a[start + 9]) : s.alpha, l / tex.w, t / tex.h, (l + w) / tex.w, (t + h) / tex.h)
      return undefined
    }
    const vertex = (tex: boolean, col: boolean) => apply(a => {
      const i = tex ? 4 : 2
      const v = s.primitive?.vertices
      if (!v || v.length > 393216) throw new Error('프리미티브 시작 또는 정점 개수를 확인하세요.')
      v.push(num(a[0]), num(a[1]), tex ? num(a[2]) : 0, tex ? num(a[3]) : 0, col ? int(a[i]) : s.colour, col ? num(a[i + 1]) : s.alpha)
    })
    const api: Registry = {
      draw_set_colour: apply(a => { s.colour = int(a[0]) }),
      draw_set_alpha: apply(a => { s.alpha = clamp(num(a[0]), 0, 1) }),
      draw_get_colour: () => s.colour,
      draw_get_alpha: () => s.alpha,
      draw_clear: apply(a => { if (this.active) this.sink!.clear(p.target, int(a[0]), 1) }),
      draw_clear_alpha: apply(a => { if (this.active) this.sink!.clear(p.target, int(a[0]), num(a[1])) }),
      draw_self: (_, self) => { this.self(asInstance(self)); return undefined },
      draw_sprite: (a, self) => {
        this.sprite(int(a[0]), src(a[1], self), num(a[2]), num(a[3]), 1, 1, 0, white, s.alpha)
        return undefined
      },
      draw_sprite_ext: (a, self) => {
        this.sprite(int(a[0]), src(a[1], self), num(a[2]), num(a[3]), num(a[4]), num(a[5]), num(a[6]), int(a[7]), num(a[8]))
        return undefined
      },
      draw_sprite_stretched: (a, self) => {
        const tex = this.source(int(a[0]), src(a[1], self))
        if (tex) this.quad(tex.texture, num(a[2]), num(a[3]), num(a[4]), num(a[5]), 0, 0, 0, white, s.alpha)
        return undefined
      },
      draw_sprite_part: part(false, false),
      draw_sprite_general: general(false),
      draw_sprite_tiled: tiled(false), draw_sprite_tiled_ext: tiled(true),
      draw_sprite_part_ext: part(false, true),
      ...this.rt.assets.streamed && graphicsBuiltins(this.rt,this.sink,id=>this.texture(id)),
      ...fontBuiltins(this.rt, path => this.textureHandle(path)),
      draw_set_font: apply(a => { s.font = int(a[0]) }),
      font_enable_effects: apply(a=>{
        const id=int(a[0])
        if (!this.rt.assets.fontInfo?.[id-FONT]) return
        if (truth(a[1]) && a[2] instanceof Struct) s.fontEffects.set(id,a[2])
        else s.fontEffects.delete(id)
      }),
      draw_set_valign: apply(a => { s.valign = [1,2].includes(int(a[0])) ? int(a[0]) : 0 }),
      draw_set_halign: apply(a => { s.halign = int(a[0]) }),
      draw_get_font: () => s.font, draw_get_valign: () => s.valign, draw_get_halign: () => s.halign,
      draw_text: a => this.text(a),
      draw_text_colour: a => this.text(a,false,false,true),
      draw_text_ext_colour: a => this.text(a,false,true,true),
      draw_text_transformed: a => this.text(a, true),
      draw_text_ext: a => this.text(a,false,true),
      draw_text_ext_transformed: a => this.text(a,true,true),
      draw_text_transformed_colour: a => this.text(a,true,false,true),
      draw_text_ext_transformed_colour: a => this.text(a,true,true,true),
      string_width: a => this.measure(str(a[0])),
      string_width_ext:a=>Math.max(0,...this.textRows(str(a[0]),num(a[2])).map(row=>this.measure(row))),
      string_height_ext:a=>{
        const rows=this.textRows(str(a[0]),num(a[2])),height=this.layout('M')?.height??Math.ceil(this.fontSize()*1.2)
        return height+(rows.length-1)*(num(a[1])<0?height:num(a[1]))
      },
      string_height: a => this.layout(str(a[0]))?.height ?? Math.ceil(this.fontSize() * 1.2) * str(a[0]).split('\n').length,
      draw_point: apply(a => this.quad(null, num(a[0]), num(a[1]), 1, 1, 0, 0, 0, s.colour, s.alpha)),
      draw_point_color: apply(a => this.quad(null, num(a[0]), num(a[1]), 1, 1, 0, 0, 0, int(a[2]), s.alpha)),
      draw_line: apply(a => this.line(num(a[0]), num(a[1]), num(a[2]), num(a[3]), 1, s.colour, s.colour)),
      draw_line_width: apply(a => this.line(num(a[0]), num(a[1]), num(a[2]), num(a[3]), num(a[4]), s.colour, s.colour)),
      draw_line_colour: apply(a => this.line(num(a[0]), num(a[1]), num(a[2]), num(a[3]), 1, int(a[4]), int(a[5]))),
      draw_line_width_colour: apply(a => this.line(num(a[0]), num(a[1]), num(a[2]), num(a[3]), num(a[4]), int(a[5]), int(a[6]))),
      draw_rectangle: apply(a => rectangle(a)),
      draw_roundrect:apply(a=>this.roundrect(a,false)),
      draw_roundrect_ext:apply(a=>this.roundrect(a,true)),
      draw_rectangle_colour: apply(a => rectangle(a, true)),
      draw_set_circle_precision: apply(a => { s.precision = clamp(int(a[0]), 4, 256) }),
      draw_circle: apply(a => this.ellipse(num(a[0]), num(a[1]), num(a[2]), num(a[2]), truth(a[3]), s.colour, s.colour)),
      draw_circle_colour: apply(a => this.ellipse(num(a[0]), num(a[1]), num(a[2]), num(a[2]), truth(a[5]), int(a[3]), int(a[4]))),
      draw_ellipse: apply(a => {
        const [x,y,x2,y2] = a.slice(0,4).map(num)
        this.ellipse((x+x2)/2,(y+y2)/2,(x2-x)/2,(y2-y)/2,truth(a[4]),s.colour,s.colour)
      }),
      draw_triangle: apply(a => {
        const [x,y,u,v,l,t] = a.slice(0,6).map(num), c = s.colour, k = s.alpha
        if (truth(a[6])) {
          this.line(x,y,u,v,1,c,c)
          this.line(u,v,l,t,1,c,c)
          this.line(l,t,x,y,1,c,c)
        } else this.send(null, [x,y,0,0,c,k, u,v,0,0,c,k, l,t,0,0,c,k])
      }),
      draw_primitive_begin: apply(a => { s.primitive = { mode: int(a[0]), texture: null, vertices: [] } }),
      draw_primitive_begin_texture: apply(a => { s.primitive = { mode: int(a[0]), texture: this.texture(a[1]), vertices: [] } }),
      draw_primitive_end: () => this.finishPrimitive(),
      draw_vertex: vertex(false, false), draw_vertex_colour: vertex(false, true),
      draw_vertex_texture: vertex(true, false), draw_vertex_texture_colour: vertex(true, true),
      gpu_set_texfilter: apply(a => { p.smooth = truth(a[0]) }),
      gpu_get_texfilter: () => Number(p.smooth),
      gpu_get_fog: () => [...s.fog],
      gpu_set_fog: apply(a=>{ s.fog=(Array.isArray(a[0])?a[0]:a).slice(0,4).map(num) }),
      gpu_set_blendmode: apply(a => { p.blend = int(a[0]);if (p.gpu?.alphaBlend!==undefined) {p.gpu={...p.gpu,alphaBlend:undefined};p.version++} }),
      gpu_get_blendmode: () => p.blend,
      gpu_set_blendmode_ext: apply(a => { p.blend = 1000 + int(a[0]) * 32 + int(a[1]);if (p.gpu?.alphaBlend!==undefined) {p.gpu={...p.gpu,alphaBlend:undefined};p.version++} }),
      application_surface_draw_enable: apply(a => { s.appDraw = truth(a[0]) }),
      application_surface_is_enabled: () => 1,
      surface_create: a => this.createSurface(int(a[0]), int(a[1]), int(a[2]??0)),
      surface_format_is_supported:a=>Number(a[0]===0 || this.sink?.supportsFormat?.(int(a[0]))===true),
      surface_get_format:a=>this.size(int(a[0])).format??0,
      buffer_set_surface:a=>this.transferPixels(a,true),
      buffer_get_surface:a=>this.transferPixels(a,false),
      surface_exists: a => Number(s.surfaces.has(int(a[0]))),
      surface_free: a => this.release(int(a[0])),
      surface_resize: a => this.resize(int(a[0]), int(a[1]), int(a[2])),
      surface_copy: a => this.copy(int(a[0]), int(a[1]), int(a[2]), int(a[3])),
      surface_copy_part: a => this.copy(int(a[0]), int(a[1]), int(a[2]), int(a[3]), int(a[4]), int(a[5]), int(a[6]), int(a[7])),
      surface_get_width: a => this.size(int(a[0])).w,
      surface_getpixel:a=>this.pixel(a,false),surface_getpixel_ext:a=>this.pixel(a,true),
      surface_get_height: a => this.size(int(a[0])).h,
      surface_get_texture: a => s.surfaces.has(int(a[0])) ? this.textureHandle(int(a[0])) : -1,
      // Studio uploads untrimmed frames as individual textures, with full UVs.
      texture_get_width: a => { this.texture(a[0]); return 1 },
      texture_is_ready:a=>+s.textures.has(int(a[0])),
      texture_get_height: a => { this.texture(a[0]); return 1 },
      texture_get_uvs: a => { this.texture(a[0]); return [0, 0, 1, 1] },
      texture_get_texel_width: a => 1 / this.textureSize(a[0]).w,
      texture_get_texel_height: a => 1 / this.textureSize(a[0]).h,
      sprite_get_uvs: a => this.source(int(a[0]), num(a[1])) ? [0, 0, 1, 1, 0, 0, 1, 1] : [],
      sprite_get_info: a => {
        const id = int(a[0]), sprite = this.spriteInfo(id)
        if (!sprite) return undefined
        const { width, height, frames } = sprite
        this.rt.vm.reserve(16 + frames.length * 12)
        this.rt.vm.spend(frames.length)
        const info = new Struct()
        Object.assign(info.fields, {
          width, height, xoffset: sprite.ox, yoffset: sprite.oy, num_subimages: frames.length,
          bbox_left: sprite.left, bbox_top: sprite.top, bbox_right: sprite.right, bbox_bottom: sprite.bottom,
          frame_speed: sprite.playbackSpeed ?? sprite.speed, frame_type: sprite.speedType ?? 1,
          frames: frames.map((_, sub) => {
            const frame = new Struct()
            Object.assign(frame.fields, {
              x: 0, y: 0, w: width, h: height, crop_width: width, crop_height: height,
              x_offset: 0, y_offset: 0, original_width: width, original_height: height,
              texture: this.textureHandle(this.source(id, sub)?.texture ?? null),
            })
            return frame
          }),
        })
        return info
      },
      surface_set_target: a => this.setTarget(int(a[0])),
      surface_reset_target: () => this.resetTarget(),
      surface_get_target: () => p.target,
      draw_surface: apply(a => {
        const id = int(a[0]), size = this.size(id)
        this.quad(id,num(a[1]),num(a[2]),size.w,size.h,0,0,0,white,s.alpha)
      }),
      draw_surface_ext: apply(a => {
        const id = int(a[0]), size = this.size(id)
        this.quad(id,num(a[1]),num(a[2]),size.w*num(a[3]),size.h*num(a[4]),0,0,num(a[5]),int(a[6]),num(a[7]))
      }),
      draw_surface_stretched: apply(a => this.quad(int(a[0]),num(a[1]),num(a[2]),num(a[3]),num(a[4]),0,0,0,white,s.alpha)),
      draw_surface_part: part(true, false), draw_surface_part_ext: part(true, true),
      draw_surface_general: general(true),
      sprite_get_texture: a => this.textureHandle(this.source(int(a[0]), num(a[1]))?.texture ?? null),
      screen_save: saveScreen(false), screen_save_part: saveScreen(true),
      sprite_add: (a,self) => {
        const path=str(a[0])
        let id=s.snapshots.get(path)
        if (id===undefined || int(a[1])>1) return -1
        // Do not allocate GPU surfaces on boot for every saved screenshot.
        if (typeof id!=='number') {
          const surface=this.createSurface(id.w,id.h)
          this.sink?.writePixels?.(surface,id.pixels)
          s.snapshots.set(path,surface)
          id=surface
        }
        const {w,h}=this.size(id)
        return api.sprite_create_from_surface([id,0,0,w,h,...a.slice(2)],self)
      },
      sprite_create_from_surface: a => {
        const source = int(a[0])
        const x = int(a[1]), y = int(a[2]), width = int(a[3]), height = int(a[4])
        const surface = this.createSurface(width, height)
        this.copy(surface, 0, 0, source, x, y, width, height)
        const id = 500_000_000 + surface
        s.dynamic.set(id, { surface, info: {
          name: 'sprite_' + id, width, height, ox: num(a[7]), oy: num(a[8]),
          left: 0, right: width - 1, top: 0, bottom: height - 1,
          frames: ['surface:' + surface], speed: 1, kind: 1, tolerance: 0,
        } })
        return id
      },
      sprite_delete: apply(a => {
        const id = int(a[0]), d = s.dynamic.get(id)
        if (!d) return
        this.release(d.surface)
        s.dynamic.delete(id)
        for (const i of this.rt.state.instances.values()) {
          if (i.fields.sprite_index === id || i.fields.mask_index === id) i.box = undefined
        }
      }),
      sprite_collision_mask:a=>this.collisionMask(a),
      shaders_are_supported: () => Number(this.sink?.supportsShaders !== false),
      shader_is_compiled: a => Number(this.sink?.supportsShaders !== false && !!this.rt.assets.shaders[int(a[0]) - SHADER]),
      shader_set: apply(a => {
        const id = int(a[0])
        if (!this.rt.assets.shaders[id - SHADER]) throw new Error('셰이더가 없습니다.')
        if (this.sink?.supportsShaders === false) throw new Error('셰이더를 실행하려면 WebGL 2와 하드웨어 가속이 필요합니다.')
        p.shader = id
      }),
      shader_reset: apply(() => { p.shader = -1 }),
      shader_current: () => p.shader,
      shader_get_uniform: a => this.handle(a),
      shader_get_sampler_index: a => this.handle(a),
      shader_set_uniform_f: a => this.uniform(a), shader_set_uniform_i: a => this.uniform(a),
      shader_set_uniform_f_array: a => this.uniform(a), shader_set_uniform_i_array: a => this.uniform(a),
      shader_set_uniform_matrix: a => this.uniform(a),
      texture_set_stage: apply(a => {
        const handle = s.handles[int(a[0])]
        if (!handle) return
        this.sink?.flush()
        if (!p.samplers.has(handle.shader)) p.samplers.set(handle.shader, new Map())
        p.samplers.get(handle.shader)!.set(handle.name, this.texture(a[1]))
        p.version++
      }),
    }
    api.gpu_set_tex_filter=api.gpu_set_texfilter
    api.gpu_set_texrepeat=api.gpu_set_tex_repeat
    api.gpu_get_texrepeat=api.gpu_get_tex_repeat
    api.gpu_get_tex_filter=api.gpu_get_texfilter
    for (const key of Object.keys(api)) if (key.includes('colour')) api[key.replace('colour', 'color')] = api[key]
    return api
  }
}
