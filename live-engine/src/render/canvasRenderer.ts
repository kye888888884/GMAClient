import type { GmlShader } from '../types/gml.ts'
import type { RoomEffect } from './effects.ts'
import type { Pipeline, Texture } from './drawing.ts'
import { Textures } from './renderer.ts'
import type { PreviewRenderer } from './renderer.ts'

const css = (c: number) => 'rgb(' + (c & 255) + ',' + (c >> 8 & 255) + ',' + (c >> 16 & 255) + ')'

// Devices without WebGL can still edit, play and scrub ordinary GML projects.
// Do not silently substitute the default shader when a project calls shader_set.
export class CanvasRenderer implements PreviewRenderer {
  readonly canvas: OffscreenCanvas
  readonly backend = 'Canvas 2D'
  readonly supportsShaders = false
  private cache: Textures
  private targets = new Map<number, OffscreenCanvas>()
  private tint = new OffscreenCanvas(1, 1)
  private tinted = new Map<string,OffscreenCanvas>()
  private tintPixels = 0
  private readonly ownsImages: boolean
  constructor(canvas: OffscreenCanvas, images: Map<string, ImageBitmap | OffscreenCanvas>, ownsImages = true) {
    this.ownsImages = ownsImages
    this.canvas = canvas
    this.cache = new Textures(images, () => {})
    this.resetSurfaces()
  }
  prepare(_shaders: GmlShader[], preserveSurfaces=false) { if (!preserveSurfaces) this.resetSurfaces() }
  forgetImage() { this.tinted.clear(); this.tintPixels = 0 }
  surface(id: number, w: number, h: number) { this.targets.set(id, new OffscreenCanvas(w, h)) }
  copy(dst: number, x: number, y: number, src: number, sx: number, sy: number, w: number, h: number) {
    const ctx = this.targets.get(dst)!.getContext('2d')!
    ctx.save()
    ctx.resetTransform()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(this.targets.get(src)!, sx, sy, w, h, x, y, w, h)
    ctx.restore()
  }
  release(id: number) { this.targets.delete(id) }
  writePixels(id:number,bytes:Uint8Array) {
    const canvas=this.targets.get(id)!
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(bytes),canvas.width,canvas.height),0,0)
  }
  readPixels(id:number,x:number,y:number,w:number,h:number) {
    const data=this.targets.get(id)!.getContext('2d')!.getImageData(x,y,w,h).data
    return new Uint8Array(data.buffer,data.byteOffset,data.byteLength)
  }
  resetSurfaces() {
    this.targets.clear()
    this.targets.set(-1, this.canvas)
    this.surface(0,this.canvas.width,this.canvas.height)
  }
  forkForSeek() {
    const {width,height} = this.canvas
    return new CanvasRenderer(new OffscreenCanvas(width,height), this.cache.images,false)
  }
  snapshotSurfaces() {
    const saved = new Map<number,OffscreenCanvas>()
    for (const [id,canvas] of this.targets) if (id > 0) {
      const copy = new OffscreenCanvas(canvas.width,canvas.height)
      copy.getContext('2d')!.drawImage(canvas,0,0)
      saved.set(id,copy)
    }
    return {
      restore: (target: PreviewRenderer) => {
        if (!(target instanceof CanvasRenderer)) throw new Error('Invalid checkpoint context')
        for (const [id,copy] of saved) {
          target.surface(id,copy.width,copy.height)
          target.targets.get(id)!.getContext('2d')!.drawImage(copy,0,0)
        }
      },
      dispose: () => saved.clear(),
    }
  }
  dispose() { this.cache.dispose(this.ownsImages); this.targets.clear(); this.tinted.clear(); this.tintPixels = 0; this.scratch=undefined }
  private colourize(texture: string | number, image: ImageBitmap | OffscreenCanvas, colour: number) {
    // Particle sprites are immutable and frequently reuse the same colour.
    // Render targets are mutable and must never be served from this cache.
    const { width,height } = image, pixels = width * height
    const key = typeof texture === 'string' && !texture.startsWith('text:') && pixels <= 65_536
      ? texture + '/' + colour : undefined
    const cached = key && this.tinted.get(key)
    if (cached) return cached
    const tmp = key ? new OffscreenCanvas(width,height) : this.tint
    if (tmp.width !== width) tmp.width = width
    if (tmp.height !== height) tmp.height = height
    const t = tmp.getContext('2d')!
    t.globalCompositeOperation = 'copy'
    t.drawImage(image, 0, 0)
    t.globalCompositeOperation = 'multiply'
    t.fillStyle = css(colour)
    t.fillRect(0,0,width,height)
    t.globalCompositeOperation = 'destination-in'
    t.drawImage(image, 0, 0)
    if (key) {
      while (this.tinted.size >= 384 || this.tintPixels + pixels > 2_000_000) {
        const [name,old] = this.tinted.entries().next().value!
        this.tintPixels -= old.width * old.height
        this.tinted.delete(name)
      }
      this.tinted.set(key,tmp)
      this.tintPixels += pixels
    }
    return tmp
  }
  private scratch?:OffscreenCanvas
  effect({mode,params:[a,b,c,d]}:RoomEffect) {
    const canvas=this.targets.get(0)!, {width:w,height:h}=canvas, ctx=canvas.getContext('2d')!
    ctx.save()
    ctx.resetTransform()
    ctx.globalAlpha=1
    ctx.globalCompositeOperation='source-over'
    if (mode===0) {
      ctx.globalCompositeOperation='multiply'
      ctx.fillStyle='rgba('+[a*255,b*255,c*255,d].join(',')+')'
      ctx.fillRect(0,0,w,h)
    } else if (mode===3) {
      ctx.translate(w/2,h/2)
      ctx.scale(w/2,h/2)
      const gradient=ctx.createRadialGradient(0,0,a,0,0,b)
      for (let k=0;k<=16;k++) gradient.addColorStop(k/16,'rgba(0,0,0,'+Math.pow(k/16,c)+')')
      ctx.fillStyle=gradient
      ctx.fillRect(-1,-1,2,2)
    } else {
      const ratio=mode===2?a:1
      const sw=Math.max(1,Math.round(w/ratio)),sh=Math.max(1,Math.round(h/ratio))
      const scratch=this.scratch??=new OffscreenCanvas(sw,sh)
      if (scratch.width!==sw) scratch.width=sw
      if (scratch.height!==sh) scratch.height=sh
      const copy=scratch.getContext('2d')!
      copy.globalCompositeOperation='copy'
      copy.imageSmoothingEnabled=false
      copy.drawImage(canvas,0,0,sw,sh)
      ctx.imageSmoothingEnabled=false
      ctx.globalCompositeOperation='copy'
      if (mode===1) ctx.filter='grayscale('+a+')'
      ctx.drawImage(scratch,0,0,w,h)
    }
    ctx.restore()
  }
  flush() {}
  text(text: string, size: number) { return this.cache.text(text, size) }
  measure(text: string, size: number) { return this.cache.measure(text, size) }
  clear(target: number, colour: number, alpha: number) {
    const canvas = this.targets.get(target)!
    const ctx = canvas.getContext('2d')!
    ctx.resetTransform()
    ctx.globalCompositeOperation = 'copy'
    ctx.globalAlpha = alpha
    ctx.fillStyle = css(colour)
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  particleQuads(texture: Texture, v: Float32Array, used: number, p: Pipeline) {
    if (p.shader >= 0) throw new Error('셰이더를 실행하려면 WebGL 2를 지원하는 브라우저와 하드웨어 가속이 필요합니다.')
    const canvas = this.targets.get(p.target)!, ctx = canvas.getContext('2d')!
    const [x,y,w,h] = p.view
    const sx = canvas.width / w, sy = canvas.height / h
    const source = texture === null ? undefined : typeof texture === 'number' ? this.targets.get(texture) : this.cache.image(texture)
    if (texture !== null && !source) return
    ctx.globalCompositeOperation = p.blend === 1 ? 'lighter' : p.blend === 2 ? 'lighten' : p.blend === 3 ? 'difference' : 'source-over'
    ctx.imageSmoothingEnabled = p.smooth
    let previous = -1, image = source
    for (let i=0;i<used;i+=8) {
      const colour = v[i+6]
      if (colour !== previous) {
        if (source && texture !== null) image = colour === 0xffffff ? source : this.colourize(texture,source,colour)
        else ctx.fillStyle = css(colour)
        previous = colour
      }
      if (p.world) {
        const m=p.world
        ctx.setTransform(m[0]*sx,m[1]*sy,m[4]*sx,m[5]*sy,(m[12]-x)*sx,(m[13]-y)*sy)
        ctx.transform(v[i+2],v[i+3],v[i+4],v[i+5],v[i],v[i+1])
      } else ctx.setTransform(v[i+2]*sx,v[i+3]*sy,v[i+4]*sx,v[i+5]*sy,(v[i]-x)*sx,(v[i+1]-y)*sy)
      ctx.globalAlpha = Math.max(0,Math.min(1,v[i+7]))
      if (image) ctx.drawImage(image,0,0,1,1)
      else ctx.fillRect(0,0,1,1)
    }
  }
  triangles(texture: Texture, v: number[], p: Pipeline) {
    if (p.shader >= 0) throw new Error('셰이더를 실행하려면 WebGL 2를 지원하는 브라우저와 하드웨어 가속이 필요합니다.')
    const canvas = this.targets.get(p.target)!
    const ctx = canvas.getContext('2d')!
    const [x,y,w,h] = p.view
    const scaleX = canvas.width / w, scaleY = canvas.height / h
    ctx.setTransform(scaleX,0,0,scaleY,-x*scaleX,-y*scaleY)
    const m=p.world
    if (m) ctx.transform(m[0],m[1],m[4],m[5],m[12],m[13])
    ctx.globalCompositeOperation = p.blend === 1 ? 'lighter' : p.blend === 2 ? 'lighten' : p.blend === 3 ? 'difference' : 'source-over'
    ctx.imageSmoothingEnabled = p.smooth
    ctx.globalAlpha = Math.max(0, Math.min(1, v[5]))
    if (v.length === 36 && v[0] === v[18] && v[1] === v[19] && v[12] === v[24] && v[13] === v[25]) {
      ctx.transform(v[6]-v[0],v[7]-v[1],v[30]-v[0],v[31]-v[1],v[0],v[1])
      if (texture === null) {
        ctx.fillStyle = css(v[4])
        ctx.fillRect(0,0,1,1)
      } else {
        let image = typeof texture === 'number' ? this.targets.get(texture) : this.cache.image(texture)
        if (!image) return
        if (v[4] !== 0xffffff) image = this.colourize(texture,image,v[4])
        ctx.drawImage(image, v[2]*image.width, v[3]*image.height, (v[14]-v[2])*image.width, (v[15]-v[3])*image.height, 0,0,1,1)
      }
      return
    }
    for (let i = 0; i < v.length; i += 18) {
      ctx.fillStyle = css(v[i+4])
      ctx.beginPath()
      ctx.moveTo(v[i], v[i+1])
      ctx.lineTo(v[i+6], v[i+7])
      ctx.lineTo(v[i+12], v[i+13])
      ctx.closePath()
      ctx.fill()
    }
  }
}
