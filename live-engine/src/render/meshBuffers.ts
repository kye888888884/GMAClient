import type { MeshState } from './matrices.ts'
import { gmvbLayout } from './meshLayout.ts'

// Dedicated interleaved VBOs and sampler objects. A mesh never changes the
// wrap mode of a sprite used by a later 2D batch or by a second shader unit.
export class MeshBuffers {
  private readonly gl:WebGL2RenderingContext
  private readonly buffers=new Map<Uint8Array,WebGLBuffer>()
  private readonly samplers=new Map<boolean,WebGLSampler>()
  private size=0
  constructor(gl:WebGL2RenderingContext) { this.gl=gl }

  release(data:Uint8Array) {
    const buffer=this.buffers.get(data)
    if (!buffer) return
    this.gl.deleteBuffer(buffer)
    this.buffers.delete(data)
    this.size-=data.length
  }
  dispose() {
    for (const data of this.buffers.keys()) this.release(data)
    for (const sampler of this.samplers.values()) this.gl.deleteSampler(sampler)
    this.samplers.clear()
  }
  private repeat(linear:boolean) {
    const gl=this.gl
    let sampler=this.samplers.get(linear)
    if (!sampler) {
      sampler=gl.createSampler()??undefined
      if (!sampler) throw new Error('반복 텍스처 샘플러를 생성할 수 없습니다.')
      const filter=linear?gl.LINEAR:gl.NEAREST
      gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,filter)
      gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,filter)
      gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_S,gl.REPEAT)
      gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_T,gl.REPEAT)
      this.samplers.set(linear,sampler)
    }
    return sampler
  }
  private bind(data:Uint8Array) {
    const gl=this.gl
    let buffer=this.buffers.get(data)
    if (buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
      this.buffers.delete(data)
    } else {
      while (this.buffers.size && this.size+data.length>32*1024*1024)
        this.release(this.buffers.keys().next().value!)
      buffer=gl.createBuffer()??undefined
      if (!buffer) throw new Error('GPU 정점 버퍼를 생성할 수 없습니다.')
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
      gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW)
      this.size+=data.length
    }
    this.buffers.set(data,buffer)
  }
  draw(data:Uint8Array,attributes:number[],state:MeshState,smooth:boolean,screen:boolean) {
    const gl=this.gl
    this.bind(data)
    try {
      const layout=state.layout??gmvbLayout
      for (const {slot,components,packed,offset} of layout.attributes) {
        const attr=attributes[slot]
        if (attr===undefined || attr<0) continue
        gl.enableVertexAttribArray(attr)
        gl.vertexAttribPointer(attr,components,packed?gl.UNSIGNED_BYTE:gl.FLOAT,!!packed,layout.stride,offset)
      }
      if (attributes[2]>=0 && !layout.attributes.some(a=>a.slot===2)) gl.vertexAttrib4f(attributes[2],1,1,1,1)
      if (state.test || state.write) {
        gl.enable(gl.DEPTH_TEST)
        gl.depthFunc(state.test?gl.LEQUAL:gl.ALWAYS)
        gl.depthMask(state.write)
      }
      if (state.cull) {
        gl.enable(gl.CULL_FACE)
        gl.frontFace(screen?gl.CCW:gl.CW)
        gl.cullFace(state.cull===1?gl.BACK:gl.FRONT)
      }
      if (state.repeat) gl.bindSampler(0,this.repeat(smooth))
      const modes=[gl.POINTS,gl.LINES,gl.LINE_STRIP,gl.TRIANGLES,gl.TRIANGLE_STRIP,gl.TRIANGLE_FAN]
      gl.drawArrays(modes[(state.primitive??4)-1],0,data.length/layout.stride)
    } finally {
      if (state.repeat) gl.bindSampler(0,null)
      if (state.cull) {
        gl.disable(gl.CULL_FACE)
        gl.frontFace(gl.CCW)
        gl.cullFace(gl.BACK)
      }
      if (state.test || state.write) {
        gl.depthMask(true)
        gl.depthFunc(gl.LESS)
        gl.disable(gl.DEPTH_TEST)
      }
      for (const attr of attributes) if (attr>=0) gl.disableVertexAttribArray(attr)
    }
  }
}
