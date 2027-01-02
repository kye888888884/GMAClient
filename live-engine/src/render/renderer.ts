import { filterFragment, type RoomEffect } from './effects.ts'
import type { GmlShader } from '../types/gml.ts'
import type { Pipeline, RenderSink, Texture } from './drawing.ts'
import type { GmlPack } from '../gml/resources.ts'
import { GmlFault } from '../gml/values.ts'
import { loadParticleTextures } from './particleTextures.ts'
import { shaderPath } from '../gml/paths.ts'
import { SHADER } from '../gml/geometry.ts'
import { injectFragmentPreamble, injectVertexPreamble } from './shaderPreamble.ts'
import { defaultVertex, defaultFragment } from './defaultShader.ts'
import { identity4, meshMatrices, type MeshState } from './matrices.ts'
import { MeshBuffers } from './meshBuffers.ts'
import { attributeNames } from './meshLayout.ts'

type Picture = OffscreenCanvas | ImageBitmap
/** Owned by one checkpoint and its renderer. Release on eviction or revision change. */
export interface SurfaceSnapshot {
  restore(renderer: PreviewRenderer): void
  dispose(): void
}
export interface PreviewRenderer extends RenderSink {
  readonly backend: string
  canvas: OffscreenCanvas
  snapshotSurfaces?(): SurfaceSnapshot
  /** Separate FBOs for speculative draws. Immutable decoded images stay shared. */
  forkForSeek?(): PreviewRenderer
  resetSurfaces(): void
  forgetImage?(path:string): void
  dispose(): void
}
export async function loadImages(pack: GmlPack) {
  const images = new Map<string, Picture>()
  const paths = pack.stream ? [] : pack.assets.sprites.flatMap(s => s.frames)
  if (!pack.stream) for (const font of pack.assets.fontInfo ?? []) if (font.bitmap) paths.push(font.bitmap.path)
  // Wait for outstanding decodes even when one fails, so late bitmaps are not leaked.
  const pending = Array.from(new Set(paths))
  const decode = async () => {
    while (pending.length) {
      const path = pending.pop()!
      const bytes = pack.files[path]
      if (!bytes) throw new Error('이미지를 찾을 수 없습니다. ' + path)
      const blob = new Blob([bytes.slice()], { type: 'image/png' })
      images.set(path,await createImageBitmap(blob, { premultiplyAlpha:'none',colorSpaceConversion:'none' }))
    }
  }
  const results = await Promise.allSettled([loadParticleTextures(images),
    ...Array.from({ length: Math.min(pending.length, 12) }, decode)])
  const error = results.find(r => r.status === 'rejected')
  if (error) { releaseImages(images); throw error.reason }
  return images
}
export function releaseImages(images: Map<string, Picture>) {
  for (const image of images.values()) if ('close' in image) image.close()
  images.clear()
}

export class Textures {
  readonly images: Map<string, Picture>
  private measureCtx = new OffscreenCanvas(1, 1).getContext('2d')!
  private textCache = new Map<string, OffscreenCanvas>()
  private textPixels = 0
  private onEvict: (key: string) => void
  constructor(images: Map<string, Picture>, onEvict: (key: string) => void) {
    this.images = images
    this.onEvict = onEvict
  }
  dispose(ownsImages: boolean) {
    if (ownsImages) releaseImages(this.images)
    this.textCache.clear()
    this.textPixels = 0
  }
  image(path: string): Picture | undefined {
    return this.images.get(path) ?? this.textCache.get(path)
  }
  private font(size: number) { return 'bold ' + size + 'px Arial, "Malgun Gothic", sans-serif' }
  measure(text: string, size: number) {
    this.measureCtx.font = this.font(size)
    let width = 0
    for (const line of text.slice(0, 8192).split('\n')) width = Math.max(width, this.measureCtx.measureText(line).width)
    return Math.ceil(width)
  }
  text(value: string, size: number) {
    const texture = 'text:' + size + ':' + value
    const prev = this.textCache.get(texture)
    if (prev) return { texture, width: prev.width, height: prev.height }
    const lines = value.split('\n'), h = Math.ceil(size * 1.2)
    const width = Math.min(4096, Math.max(1, this.measure(value, size) + 2))
    const height = Math.min(2048, h * lines.length)
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')!
    ctx.font = this.font(size)
    ctx.fillStyle = '#fff'
    ctx.textBaseline = 'middle'
    for (let n = 0; n * h < height; n++) ctx.fillText(lines[n], 1, (n + 0.5) * h)
    while (this.textCache.size && (this.textCache.size > 120 || this.textPixels + width * height > 4_000_000)) {
      const [key, image] = this.textCache.entries().next().value!
      this.onEvict(key)
      this.textCache.delete(key)
      this.textPixels -= image.width * image.height
    }
    this.textCache.set(texture, canvas)
    this.textPixels += width * height
    return { texture, width, height }
  }
}
type GL = WebGL2RenderingContext
interface ShaderProgram {
  program: WebGLProgram
  matrix: WebGLUniformLocation | null
  attributes: number[]
  uniforms: Map<string, { location: WebGLUniformLocation; type: number; size: number }>
}
interface Framebuffer {
  format:number
  depth?:WebGLRenderbuffer
  texture: WebGLTexture
  fbo: WebGLFramebuffer
  width: number
  height: number
}

function compile(gl: GL, shader: GmlShader): ShaderProgram {
  const program = gl.createProgram()!
  // GLSL ES 3 reserves "sample", a legal identifier in GameMaker's GLSL ES 1 shaders.
  let sampleName = '_studio_sample'
  const identifiers = new Set((shader.vertex + '\n' + shader.fragment).match(/\b_studio_sample\d*\b/g))
  for (let i = 1; identifiers.has(sampleName); i++) sampleName = '_studio_sample' + i
  const units: WebGLShader[] = []
  try {
    for (const stage of ['vertex', 'fragment'] as const) {
      const source = shader[stage]
      const fragment = stage === 'fragment'
      const file = { path: shaderPath(shader.name, stage), text: source }
      // Derivatives and fragment depth are core in WebGL 2. Keep line numbers.
      const clean = source.replace(/^[ \t]*#(?:version|region|endregion)\b.*$/gm, '')
        .replace(/^[ \t]*#extension\s+GL_(?:EXT_frag_depth|OES_standard_derivatives)\s*:\s*(?:enable|require)\b.*$/gm, '')
        .replace(/\bgl_FragDepthEXT\b/g,'gl_FragDepth').replace(/\bsample\b/g, sampleName)
      const converted = fragment ? injectFragmentPreamble(clean) : injectVertexPreamble(clean)
      const preamble = fragment
        ? '#define varying in\nout mediump vec4 _studioColor;\n#define gl_FragColor _studioColor\n#define main _studioFragment\n'
        : '#define attribute in\n#define varying out\n'
      const end=fragment?'\n#undef main\nuniform mediump float _studioAlphaRef;\nvoid main(){_studioFragment();if (_studioAlphaRef>=0.0 && _studioColor.a<=_studioAlphaRef) discard;}\n':''
      const code = '#version 300 es\n#define texture2D texture\n#define textureCube texture\n' + preamble + converted.source + end
      const unit = gl.createShader(fragment ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER)!
      units.push(unit)
      gl.shaderSource(unit, code)
      gl.compileShader(unit)
      if (!gl.getShaderParameter(unit, gl.COMPILE_STATUS)) {
        const msg = gl.getShaderInfoLog(unit) || 'GLSL 컴파일 실패'
        const match = /ERROR:\s*\d+:(\d+):\s*(.+)/.exec(msg)
        const line = Math.max(1, Number(match?.[1] ?? 1) - converted.injectedLines - 3 - (fragment ? 4 : 2))
        const offset = source.split('\n').slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0)
        throw new GmlFault(file, offset, (match?.[2] ?? msg).slice(0, 600))
      }
      gl.attachShader(program, unit)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new GmlFault({ path: shaderPath(shader.name, 'fragment'), text: shader.fragment }, 0,
        gl.getProgramInfoLog(program)?.slice(0, 600) || '셰이더 연결 실패')
    }
    const uniforms: ShaderProgram['uniforms'] = new Map()
    for (let n = 0; n < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); n++) {
      const u = gl.getActiveUniform(program, n)!
      const location = gl.getUniformLocation(program, u.name)
      const name = u.name.replace(/\[0\]$/, '')
      if (location) uniforms.set(name === sampleName ? 'sample' : name, { location, type: u.type, size: u.size })
    }
    return {
      program, matrix: gl.getUniformLocation(program, 'gm_Matrices[0]'), uniforms,
      attributes: attributeNames(shader.vertex).map(name => gl.getAttribLocation(program, name)),
    }
  } catch (err) {
    gl.deleteProgram(program)
    throw err
  } finally { for (const unit of units) gl.deleteShader(unit) }
}

const matrices = new Float32Array(16*5)
function matrixData(view: number[], screen: boolean, world?:number[]) {
  if (world) return meshMatrices(matrices,{world},view,screen)
  const [x,y,w,h] = view
  const sign = screen ? -1 : 1
  const camera = [1,0,0,0, 0,1,0,0, 0,0,1,0, -x,-y,0,1]
  const projection = [2/w,0,0,0, 0,sign*2/h,0,0, 0,0,1,0, -1,-sign,0,1]
  matrices.set(camera, 0)
  matrices.set(projection, 16)
  matrices.set(identity4, 32)
  matrices.set(camera, 48)
  matrices.set(projection, 64)
  matrices[76] -= x * 2/w
  matrices[77] -= sign * y * 2/h
  return matrices
}
function uniformWidth(gl: GL, type: number) {
  switch (type) {
    case gl.FLOAT_VEC2: case gl.BOOL_VEC2: case gl.INT_VEC2: return 2
    case gl.FLOAT_VEC3: case gl.BOOL_VEC3: case gl.INT_VEC3: return 3
    case gl.FLOAT_VEC4: case gl.BOOL_VEC4: case gl.INT_VEC4: case gl.FLOAT_MAT2: return 4
    case gl.FLOAT_MAT3: return 9
    case gl.FLOAT_MAT4: return 16
    default: return 1
  }
}

function setUniform(gl: GL, loc: WebGLUniformLocation, type: number, data: number[]) {
  switch (type) {
    case gl.FLOAT: gl.uniform1fv(loc, data); break
    case gl.FLOAT_VEC2: gl.uniform2fv(loc, data); break
    case gl.FLOAT_VEC3: gl.uniform3fv(loc, data); break
    case gl.FLOAT_VEC4: gl.uniform4fv(loc, data); break
    case gl.BOOL: case gl.INT: gl.uniform1iv(loc, data); break
    case gl.BOOL_VEC2: case gl.INT_VEC2: gl.uniform2iv(loc, data); break
    case gl.BOOL_VEC3: case gl.INT_VEC3: gl.uniform3iv(loc, data); break
    case gl.BOOL_VEC4: case gl.INT_VEC4: gl.uniform4iv(loc, data); break
    case gl.FLOAT_MAT2: gl.uniformMatrix2fv(loc, false, data); break
    case gl.FLOAT_MAT3: gl.uniformMatrix3fv(loc, false, data); break
    case gl.FLOAT_MAT4: gl.uniformMatrix4fv(loc, false, data); break
  }
}
export class WebRenderer implements PreviewRenderer {
  readonly backend = 'WebGL 2'
  readonly canvas: OffscreenCanvas
  private gl: GL
  private cache: Textures
  private textures = new Map<Texture, WebGLTexture>()
  private mipmapped=new WeakSet<WebGLTexture>()
  private surfaces = new Map<number, Framebuffer>()
  private programs = new Map<number, ShaderProgram>()
  private previous: GmlShader[] = []
  private defaultProgram: ShaderProgram
  private filterProgram?: ShaderProgram
  private buffer: WebGLBuffer
  private meshes?:MeshBuffers
  private data = new Float32Array(4096 * 6 * 8)
  private used = 0
  private queued?: Pipeline
  private texture: Texture = null
  private supportedSamplers: number

  private readonly ownsImages: boolean
  constructor(canvas: OffscreenCanvas, gl: GL, images: Map<string, Picture>, ownsImages = true) {
    this.ownsImages = ownsImages
    this.canvas = canvas
    this.gl = gl
    this.cache = new Textures(images, key => {
      this.flush()
      gl.deleteTexture(this.textures.get(key)!)
      this.textures.delete(key)
    })
    this.supportedSamplers = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)
    this.defaultProgram = compile(gl, { name: 'Default', vertex: defaultVertex, fragment: defaultFragment })
    this.buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW)
    gl.enable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    this.resetSurfaces()
  }
  forgetImage(path:string) {
    const tex = this.textures.get(path)
    if (tex) { this.flush(); this.gl.deleteTexture(tex); this.textures.delete(path) }
  }
  text(value: string, size: number) { return this.cache.text(value, size) }
  measure(value: string, size: number) { return this.cache.measure(value, size) }
  prepare(shaders: GmlShader[], preserveSurfaces=false) {
    this.flush()
    const next = new Map<number, ShaderProgram>()
    const created: ShaderProgram[] = []
    try {
      shaders.forEach((shader, i) => {
        const prev = this.previous[i], id = i + SHADER
        if (prev?.vertex === shader.vertex && prev?.fragment === shader.fragment) next.set(id, this.programs.get(id)!)
        else {
          const compiled = compile(this.gl, shader)
          created.push(compiled)
          next.set(id, compiled)
        }
      })
    } catch (err) {
      for (const p of created) this.gl.deleteProgram(p.program)
      throw err
    }
    for (const [id, p] of this.programs) if (next.get(id) !== p) this.gl.deleteProgram(p.program)
    this.programs = next
    this.previous = shaders
    if (!preserveSurfaces) this.resetSurfaces()
  }
  private allocate() {
    const gl = this.gl
    const texture = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    return texture
  }
  private bindTexture(texture: Texture, smooth: boolean, index: number,gpu?:Pipeline['gpu']) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + index)
    let tex = this.textures.get(texture)
    if (!tex) {
      if (typeof texture === 'number') throw new Error(`존재하지 않는 텍스처입니다. ${texture}`)
      tex = this.allocate()
      const img = texture && this.cache.image(texture)
      if (img) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]))
      this.textures.set(texture, tex)
    }
    gl.bindTexture(gl.TEXTURE_2D, tex)
    const filter = smooth ? gl.LINEAR : gl.NEAREST
    const mip=gpu?.mip===1 && typeof texture==='string'
    if (mip && !this.mipmapped.has(tex)) {gl.generateMipmap(gl.TEXTURE_2D);this.mipmapped.add(tex)}
    const wrap=gpu?.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrap)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? (smooth?gl.LINEAR_MIPMAP_LINEAR:gl.NEAREST_MIPMAP_NEAREST) : filter)
  }
  supportsFormat(format:number) {
    if (!format) return true
    const gl=this.gl
    return (format===1 || format===2) && !!gl.getExtension('EXT_color_buffer_float') &&
      (format===1 || !!gl.getExtension('EXT_float_blend') && !!gl.getExtension('OES_texture_float_linear'))
  }
  private framebuffer(width: number, height: number, format=0): Framebuffer {
    const gl = this.gl
    const texture = this.allocate()
    const internal=format===1?gl.RGBA16F:format===2?gl.RGBA32F:gl.RGBA8
    const type=format===1?gl.HALF_FLOAT:format===2?gl.FLOAT:gl.UNSIGNED_BYTE
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, gl.RGBA, type, null)
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo)
      gl.deleteTexture(texture)
      throw new Error('WebGL 서피스를 생성할 수 없습니다.')
    }
    return {texture, fbo, width, height, format}
  }
  surface(id: number, width: number, height: number, format=0) {
    this.flush()
    if (this.surfaces.has(id)) this.release(id)
    const target = this.framebuffer(width,height,format)
    this.surfaces.set(id, target)
    this.textures.set(id, target.texture)
    this.clear(id, 0, 0)
  }
  copy(dst: number, x: number, y: number, src: number, sx: number, sy: number, w: number, h: number) {
    this.flush()
    const gl = this.gl
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.surfaces.get(src)!.fbo)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.surfaces.get(dst)!.fbo)
    gl.blitFramebuffer(sx, sy, sx + w, sy + h, x, y, x + w, y + h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
  }
  writePixels(id:number,bytes:Uint8Array) {
    this.flush()
    const gl=this.gl, surface=this.surfaces.get(id)!
    gl.bindTexture(gl.TEXTURE_2D,surface.texture)
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,surface.width,surface.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
  }
  readPixels(id:number,x:number,y:number,w:number,h:number) {
    this.flush()
    this.bindTarget(id)
    const gl=this.gl, pixels=new Uint8Array(w*h*4)
    // FBO texture coordinates already start at the GML top-left.
    if (this.surfaces.get(id)?.format) {
      const data=new Float32Array(pixels.length)
      gl.readPixels(x,y,w,h,gl.RGBA,gl.FLOAT,data)
      for (let i=0;i<data.length;i++) pixels[i]=Math.max(0,Math.min(255,Math.round(data[i]*255)))
    } else gl.readPixels(x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    return pixels
  }
  forkForSeek() {
    // The worker serializes draws. Programs, FBOs and bindings are separate,
    // but copies remain transferable by blit inside the same WebGL context.
    return new WebRenderer(this.canvas,this.gl,this.cache.images,false)
  }
  // Copy in GPU memory. Never readPixels() or reuse a live texture as a snapshot.
  snapshotSurfaces(): SurfaceSnapshot {
    this.flush()
    const gl = this.gl
    const saved = new Map<number, Framebuffer>()
    const blit = (src: Framebuffer, dst: Framebuffer) => {
      const {width:w,height:h} = src
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,src.fbo)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,dst.fbo)
      gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST)
    }
    const dispose = () => {
      for (const copy of saved.values()) {
        gl.deleteFramebuffer(copy.fbo)
        gl.deleteTexture(copy.texture)
      }
      saved.clear()
    }
    try {
      for (const [id,surface] of this.surfaces) if (id > 0) {
        const copy = this.framebuffer(surface.width,surface.height,surface.format)
        saved.set(id,copy)
        blit(surface,copy)
      }
    } catch (error) { dispose(); throw error }
    return {dispose, restore: target => {
      if (!(target instanceof WebRenderer) || target.gl !== gl) throw new Error('Invalid checkpoint context')
      for (const [id,copy] of saved) {
        target.surface(id,copy.width,copy.height,copy.format)
        blit(copy,target.surfaces.get(id)!)
      }
    }}
  }
  release(id: number) {
    this.flush()
    const s = this.surfaces.get(id)
    if (!s) return
    this.gl.deleteTexture(s.texture)
    if (s.depth) this.gl.deleteRenderbuffer(s.depth)
    this.gl.deleteFramebuffer(s.fbo)
    this.textures.delete(id)
    this.surfaces.delete(id)
  }
  resetSurfaces() {
    // Reusing a linked shader must not retain values from a later frame
    // after an edit, restart, or seek to a point before its first assignment.
    this.flush()
    const gl = this.gl
    for (const p of this.programs.values()) {
      gl.useProgram(p.program)
      for (const [name,{ location,type,size }] of p.uniforms) {
        if (name === 'gm_Matrices' || name === 'gm_BaseTexture') continue
        if (type === gl.SAMPLER_2D) gl.uniform1iv(location,new Int32Array(size))
        else setUniform(gl,location,type,new Array(uniformWidth(gl,type) * size).fill(0))
      }
    }
    for (const id of this.surfaces.keys()) this.release(id)
    this.meshes?.dispose()
    this.meshes=undefined
    this.surface(0, this.canvas.width, this.canvas.height)
  }
  private bindTarget(id: number) {
    const gl = this.gl, s = this.surfaces.get(id)
    gl.bindFramebuffer(gl.FRAMEBUFFER, s?.fbo ?? null)
    gl.viewport(0, 0, s?.width ?? this.canvas.width, s?.height ?? this.canvas.height)
  }
  clear(target: number, colour: number, alpha: number) {
    this.flush()
    this.bindTarget(target)
    const gl = this.gl
    gl.clearColor((colour&255)/255, (colour>>8&255)/255, (colour>>16&255)/255, alpha)
    const clearZ=target===0 && this.surfaces.get(0)?.depth
    if (clearZ) gl.clearDepth(1)
    gl.clear(clearZ ? gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT)
  }
  private depthTarget(id:number) {
    const s=this.surfaces.get(id),gl=this.gl
    if (!s || s.depth) return
    const depth=gl.createRenderbuffer()
    if (!depth) throw new Error('깊이 버퍼를 할당할 수 없습니다.')
    gl.bindRenderbuffer(gl.RENDERBUFFER,depth)
    gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,s.width,s.height)
    gl.bindRenderbuffer(gl.RENDERBUFFER,null)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteRenderbuffer(depth)
      throw new Error('서피스 깊이 버퍼를 생성할 수 없습니다.')
    }
    s.depth=depth
    gl.clearDepth(1)
    gl.clear(gl.DEPTH_BUFFER_BIT)
  }
  clearDepth(target:number,value:number) {
    this.flush()
    this.bindTarget(target)
    this.depthTarget(target)
    this.gl.clearDepth(value)
    this.gl.clear(this.gl.DEPTH_BUFFER_BIT)
  }
  releaseMesh(bytes:Uint8Array) { this.meshes?.release(bytes) }
  mesh(texture:Texture,bytes:Uint8Array,p:Pipeline,state:MeshState) {
    this.flush()
    const gl=this.gl,program=this.programs.get(p.shader)??this.defaultProgram
    this.bindTarget(p.target)
    if (state.test || state.write) this.depthTarget(p.target)
    this.blend(p.blend,p.gpu?.alphaBlend)
    gl.useProgram(program.program)
    this.bindTexture(texture,p.smooth,0,p.gpu)
    this.uniforms(program,p,meshMatrices(matrices,state,p.view,p.target<0))
    this.meshes??=new MeshBuffers(gl)
    this.drawWithState(p,()=>this.meshes!.draw(bytes,program.attributes,state,p.smooth,p.target<0))
  }
  effect(fx:RoomEffect) {
    // Only rooms with enabled filters allocate this program and one reusable
    // scratch FBO. Never read pixels back to the CPU or sample the draw target.
    const {width:w,height:h}=this.surfaces.get(0)!
    const scratch=this.surfaces.get(-2)
    if (!scratch || scratch.width!==w || scratch.height!==h) this.surface(-2,w,h)
    this.copy(-2,0,0,0,0,0,w,h)
    this.filterProgram??=compile(this.gl,{name:'RoomFX',vertex:defaultVertex,fragment:filterFragment})
    const uniforms=new Map([['u_mode',[fx.mode]],['u_params',fx.params],['u_size',[w,h]]])
    const c=0xffffff
    this.triangles(-2,[0,0,0,0,c,1, w,0,1,0,c,1, w,h,1,1,c,1, 0,0,0,0,c,1, w,h,1,1,c,1, 0,h,0,1,c,1],
      {target:0,shader:-2,smooth:false,version:0,blend:0,uniforms:new Map([[-2,uniforms]]),samplers:new Map(),view:[0,0,w,h]})
    this.gl.disable(this.gl.BLEND)
    try { this.flush() } finally { this.gl.enable(this.gl.BLEND) }
  }
  private drawWithState(p:Pipeline,draw:()=>void) {
    const gpu=p.gpu
    if (!gpu) return draw()
    const gl=this.gl
    const {mask,scissor,blendEnabled}=gpu
    if (mask) gl.colorMask(mask[0],mask[1],mask[2],mask[3])
    if (blendEnabled===false) gl.disable(gl.BLEND)
    if (scissor) {
      const [x,y,w,h]=scissor
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(x,p.target<0?this.canvas.height-y-h:y,w,h)
    }
    try { draw() } finally {
      if (mask) gl.colorMask(true,true,true,true)
      if (scissor) gl.disable(gl.SCISSOR_TEST)
      if (blendEnabled===false) gl.enable(gl.BLEND)
    }
  }
  private blend(mode: number,alpha?:number) {
    const gl = this.gl
    gl.blendEquationSeparate(mode === 2 ? gl.MAX : gl.FUNC_ADD, gl.FUNC_ADD)
    if (mode===3) {
      // GM bm_subtract multiplies the destination by (1 - source),
      // including the alpha channel used by cutout surfaces.
      gl.blendFunc(gl.ZERO,gl.ONE_MINUS_SRC_COLOR)
    } else if (mode >= 1000) {
      const factors = [gl.ZERO, gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA,
        gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR, gl.SRC_ALPHA_SATURATE]
      const src=factors[(mode-1000)>>5]??gl.SRC_ALPHA, dst=factors[(mode-1000)%32]??gl.ONE_MINUS_SRC_ALPHA
      if (alpha!==undefined) gl.blendFuncSeparate(src,dst,factors[alpha>>5]??gl.ONE,factors[alpha%32]??gl.ZERO)
      else gl.blendFunc(src,dst)
    } else {
      gl.blendFuncSeparate(gl.SRC_ALPHA, mode ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }
  }
  private matchBatch(texture: Texture, state: Pipeline) {
    const q = this.queued
    if (q && (texture !== this.texture || q.target !== state.target || q.shader !== state.shader ||
        q.smooth !== state.smooth || q.blend !== state.blend || q.version !== state.version ||
        q.view !== state.view || q.world !== state.world)) this.flush()
  }
  particleQuads(texture: Texture, v: Float32Array, used: number, state: Pipeline) {
    this.matchBatch(texture,state)
    const data = this.data
    for (let i=0;i<used;i+=8) {
      if (this.used + 48 > data.length) this.flush()
      if (!this.used) {
        this.texture = texture
        this.queued = { ...state }
      }
      const x=v[i], y=v[i+1], dx=v[i+2], dy=v[i+3], ex=v[i+4], ey=v[i+5], c=v[i+6], a=v[i+7]
      const r=(c & 255)/255, g=(c >> 8 & 255)/255, b=(c >> 16 & 255)/255
      let j = this.used
      for (let k=0;k<6;k++) {
        const u = k===1 || k===2 || k===4 ? 1 : 0, t = k===2 || k>=4 ? 1 : 0
        data[j++] = x + u*dx + t*ex
        data[j++] = y + u*dy + t*ey
        data[j++] = u; data[j++] = t
        data[j++] = r; data[j++] = g; data[j++] = b; data[j++] = a
      }
      this.used = j
    }
  }
  triangles(texture: Texture, vertices: number[], state: Pipeline) {
    if (vertices.length % 18 !== 0) throw new Error('삼각형 정점 수가 올바르지 않습니다.')
    this.matchBatch(texture,state)
    for (let i = 0; i < vertices.length; i += 6) {
      if (this.used >= this.data.length) this.flush()
      if (!this.used) {
        this.texture = texture
        this.queued = { ...state }
      }
      const c = vertices[i+4], data = this.data
      data[this.used++] = vertices[i]
      data[this.used++] = vertices[i+1]
      data[this.used++] = vertices[i+2]
      data[this.used++] = vertices[i+3]
      data[this.used++] = (c & 255) / 255
      data[this.used++] = (c >> 8 & 255) / 255
      data[this.used++] = (c >> 16 & 255) / 255
      data[this.used++] = vertices[i+5]
    }
  }
  flush() {
    if (!this.queued || !this.used) return
    const gl = this.gl, p = this.queued
    const program = p.shader===-2 ? this.filterProgram! : this.programs.get(p.shader) ?? this.defaultProgram
    const count = this.used
    this.used = 0
    this.queued = undefined
    this.bindTarget(p.target)
    this.blend(p.blend,p.gpu?.alphaBlend)
    gl.useProgram(program.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, count)
    const attributes = program.attributes
    for (let i = 0; i < 3; i++) {
      if (attributes[i] < 0) continue
      gl.enableVertexAttribArray(attributes[i])
      gl.vertexAttribPointer(attributes[i], i === 2 ? 4 : 2, gl.FLOAT, false, 32, i*8)
    }
    if (attributes[3] >= 0) {
      gl.disableVertexAttribArray(attributes[3])
      gl.vertexAttrib3f(attributes[3], 0, 0, 1)
    }
    this.bindTexture(this.texture, p.smooth, 0,p.gpu)
    this.uniforms(program,p,program.matrix ? matrixData(p.view,p.target<0,p.world) : matrices)
    this.drawWithState(p,()=>gl.drawArrays(gl.TRIANGLES, 0, count/8))
    for (const attr of attributes) if (attr >= 0) gl.disableVertexAttribArray(attr)
  }
  private uniforms(program:ShaderProgram,p:Pipeline,transforms:Float32Array) {
    const gl=this.gl
    if (program.matrix) {
      const size = program.uniforms.get('gm_Matrices')?.size ?? 5
      gl.uniformMatrix4fv(program.matrix, false, transforms, 0, 16 * Math.min(size,5))
    }
    const uniforms = p.uniforms.get(p.shader), samplers = p.samplers.get(p.shader)
    let unit = 1
    for (const [name, { location, type, size }] of program.uniforms) {
      if (name === '_studioAlphaRef') gl.uniform1f(location,p.gpu?.alphaTest?(p.gpu.alphaRef??0)/255:-1)
      else if (name === 'gm_BaseTexture') gl.uniform1i(location, 0)
      else if (type === gl.SAMPLER_2D && samplers?.has(name)) {
        if (unit >= this.supportedSamplers) throw new Error('GPU 텍스처 유닛 한도를 넘었습니다.')
        const tex = samplers.get(name)!
        if (tex === p.target) throw new Error('셰이더 입력과 그리기 대상이 같은 서피스입니다.')
        this.bindTexture(tex, p.smooth, unit,p.gpu)
        gl.uniform1i(location, unit++)
      } else if (uniforms?.has(name)) {
        const data = uniforms.get(name)!, width = uniformWidth(gl,type)
        if (data.length % width || !data.length || data.length > size * width) {
          throw new Error(`셰이더 uniform ${name}의 원소 수를 확인하세요. ${width}개씩 최대 ${size}세트입니다.`)
        }
        setUniform(gl, location, type, data)
      }
    }
  }
  dispose() {
    this.used = 0
    this.meshes?.dispose()
    for (const id of this.surfaces.keys()) this.release(id)
    for (const t of this.textures.values()) this.gl.deleteTexture(t)
    for (const p of this.programs.values()) this.gl.deleteProgram(p.program)
    if (this.filterProgram) this.gl.deleteProgram(this.filterProgram.program)
    this.gl.deleteProgram(this.defaultProgram.program)
    this.gl.deleteBuffer(this.buffer)
    this.textures.clear()
    this.programs.clear()
    this.cache.dispose(this.ownsImages)
  }
}
